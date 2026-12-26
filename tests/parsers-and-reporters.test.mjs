import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  ALL_RULES,
  analyzeSchemaComplexity,
  checkRuleFreshness,
  formatJson,
  formatMarkdown,
  formatSarif,
  joinPointer,
  parseArtifactObject,
  resolveLocalRef,
  resolveTargetSurfaces,
  scanArtifacts,
} from '../dist/index.js';
import { parseArtifactObject as parseArtifactObjectBrowserSafe } from '../dist/parse-object.js';

test('MCP tools/list parser extracts inputSchema and outputSchema from both direct and JSON-RPC envelopes', () => {
  const direct = parseArtifactObject(
    {
      tools: [
        {
          name: 'calc',
          inputSchema: { type: 'object', properties: { x: { type: 'number' } } },
          outputSchema: { type: 'object', properties: { y: { type: 'number' } } },
        },
      ],
    },
    'mcp.json',
  );
  assert.equal(direct?.kind, 'mcp-tools-list');
  assert.equal(direct?.schemas.length, 2);
  assert.equal(direct?.schemas[0].pointerPrefix, '/tools/0/inputSchema');
  assert.equal(direct?.schemas[1].pointerPrefix, '/tools/0/outputSchema');

  const rpc = parseArtifactObject(
    {
      jsonrpc: '2.0',
      id: 1,
      result: {
        tools: [
          {
            name: 'ping',
            inputSchema: { type: 'object', properties: {} },
          },
        ],
      },
    },
    'mcp-rpc.json',
  );
  assert.equal(rpc?.kind, 'mcp-tools-list');
  assert.equal(rpc?.schemas[0].pointerPrefix, '/result/tools/0/inputSchema');

  // Provider request containing messages + text.format + MCP-shaped tools (without model)
  // must parse as provider-request and preserve BOTH schemas.
  const requestWithMcpTools = parseArtifactObject(
    {
      messages: [{ role: 'user', content: 'hello' }],
      text: {
        format: {
          type: 'json_schema',
          name: 'Answer',
          schema: { type: 'object', properties: { ok: { type: 'boolean' } } },
        },
      },
      tools: [
        {
          name: 'lookup',
          inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
        },
      ],
    },
    'req-with-mcp-tools.json',
  );
  assert.equal(requestWithMcpTools?.kind, 'provider-request');
  assert.equal(requestWithMcpTools?.schemas.length, 2);
  assert.equal(requestWithMcpTools?.schemas[0].pointerPrefix, '/text/format/schema');
  assert.equal(requestWithMcpTools?.schemas[1].pointerPrefix, '/tools/0/inputSchema');
});

test('RFC 6901 pointer escaping and local $ref resolution handle slashes and tildes without double-escaping', () => {
  const schema = {
    type: 'object',
    properties: {
      'a/b~c': { $ref: '#/$defs/node~1v~01' },
    },
    required: ['a/b~c'],
    $defs: {
      'node/v~1': {
        type: 'object',
        properties: {
          loop: { $ref: '#/$defs/node~1v~01' },
        },
        required: ['loop'],
      },
    },
  };

  const resolved = resolveLocalRef(schema, '#/$defs/node~1v~01');
  assert.ok(resolved);
  assert.equal(resolved.pointer, '/$defs/node~1v~01');
  assert.equal(joinPointer('', 'properties', 'a/b~c'), '/properties/a~1b~0c');

  const metrics = analyzeSchemaComplexity(schema);
  assert.equal(metrics.cycles.length, 1);
  assert.equal(metrics.cycles[0].bounded, false);
  assert.equal(metrics.cycles[0].pointer, '/$defs/node~1v~01/properties/loop');
});

test('Diamond $ref DAG terminates rapidly under visit budget without hanging', () => {
  const defs = {};
  for (let i = 0; i < 20; i += 1) {
    defs[`L${i}`] =
      i === 19
        ? { type: 'string' }
        : {
            type: 'object',
            additionalProperties: false,
            properties: {
              left: { $ref: `#/$defs/L${i + 1}` },
              right: { $ref: `#/$defs/L${i + 1}` },
            },
            required: ['left', 'right'],
          };
  }
  const start = Date.now();
  const metrics = analyzeSchemaComplexity({ $ref: '#/$defs/L0', $defs: defs });
  const elapsedMs = Date.now() - start;

  assert.ok(elapsedMs < 500, `Expected diamond DAG analysis < 500ms, got ${elapsedMs}ms`);
  assert.equal(metrics.cycles.length, 0);
});

test('Rule registry provenance invariants: unique IDs, strict 3-way classification, HTTPS sourceUrl, valid date', () => {
  const ids = new Set();
  const allowedClasses = new Set(['REJECT', 'SILENT_STRIP', 'UNKNOWN']);

  assert.ok(ALL_RULES.length >= 30, `Expected rich multi-provider rule catalog, got ${ALL_RULES.length}`);

  for (const rule of ALL_RULES) {
    assert.ok(!ids.has(rule.id), `Duplicate rule ID: ${rule.id}`);
    ids.add(rule.id);
    assert.ok(allowedClasses.has(rule.classification), `Invalid class on ${rule.id}`);
    assert.match(rule.sourceUrl, /^https:\/\//, `Expected HTTPS sourceUrl on ${rule.id}`);
    assert.match(rule.lastVerified, /^\d{4}-\d{2}-\d{2}$/, `Expected ISO date on ${rule.id}`);
    assert.ok(rule.message.length > 10, `Empty message on ${rule.id}`);
    assert.ok(rule.suggestion.length > 10, `Empty suggestion on ${rule.id}`);
    assert.ok(rule.modelFamily.length > 2, `Empty modelFamily on ${rule.id}`);
  }
});

test('checkRuleFreshness enforces max-age-days and rejects stale, invalid, or future dates', () => {
  const corrected = ALL_RULES.filter((r) => r.lastVerified === '2026-12-24');
  const baseline = ALL_RULES.filter((r) => r.lastVerified === '2026-12-08');
  assert.equal(ALL_RULES.length, 64);
  assert.equal(corrected.length, 10);
  assert.equal(baseline.length, 54);

  const fresh = checkRuleFreshness(60, '2026-12-24');
  assert.equal(fresh.passed, true);
  assert.equal(fresh.staleCount, 0);

  const stale = checkRuleFreshness(60, '2027-03-01');
  assert.equal(stale.passed, false);
  assert.equal(stale.staleCount, ALL_RULES.length);

  const malformed = checkRuleFreshness(60, '2026-12-24', [
    { ...ALL_RULES[0], lastVerified: 'not-a-date' },
  ]);
  assert.equal(malformed.passed, false);
  assert.equal(malformed.staleCount, 1);

  const future = checkRuleFreshness(60, '2026-12-24', [
    { ...ALL_RULES[0], lastVerified: '2027-01-01' },
  ]);
  assert.equal(future.passed, false);

  assert.throws(() => checkRuleFreshness(-1, '2026-12-24'));
});

test('SARIF 2.1.0 reporter produces valid schema structure, level mappings, and JSON pointers', () => {
  const artifact = parseArtifactObject(
    {
      model: 'gemini-2.5-flash',
      response_mime_type: 'application/json',
      tools: [
        {
          name: 'ping',
          input_schema: {
            type: 'object',
            properties: {
              q: { type: 'string', minLength: 2, format: 'email' },
            },
          },
        },
      ],
      response_format: {
        type: 'object',
        properties: { ok: { type: 'boolean' } },
      },
    },
    'schemas/sample.json',
  );
  assert.ok(artifact);

  const report = scanArtifacts([artifact], {
    targets: resolveTargetSurfaces('openai,anthropic,gemini'),
  });

  const sarif = JSON.parse(formatSarif(report));
  assert.equal(sarif.$schema, 'https://json.schemastore.org/sarif-2.1.0.json');
  assert.equal(sarif.version, '2.1.0');
  assert.equal(sarif.runs.length, 1);

  const run = sarif.runs[0];
  assert.equal(run.tool.driver.name, 'model-abi-diff');
  assert.ok(Array.isArray(run.tool.driver.rules) && run.tool.driver.rules.length > 0);
  assert.ok(Array.isArray(run.results) && run.results.length > 0);

  const driverRuleIds = new Set(run.tool.driver.rules.map((r) => r.id));
  const levelsSeen = new Set();

  for (const res of run.results) {
    assert.ok(driverRuleIds.has(res.ruleId), `Result ruleId ${res.ruleId} missing from driver.rules`);
    levelsSeen.add(res.level);
    assert.equal(res.locations[0].physicalLocation.artifactLocation.uri, 'schemas/sample.json');
    assert.equal(res.locations[0].logicalLocations[0].kind, 'json-pointer');
    assert.ok(res.locations[0].logicalLocations[0].fullyQualifiedName.startsWith('/'));
  }

  assert.ok(levelsSeen.has('error'), 'Expected REJECT -> error');
  assert.ok(levelsSeen.has('warning'), 'Expected SILENT_STRIP -> warning');
  assert.ok(levelsSeen.has('note'), 'Expected UNKNOWN -> note');
});

test('Markdown and JSON reporters include static heuristic disclaimer and accurate totals', () => {
  const artifact = parseArtifactObject(
    { type: 'object', properties: { x: { type: 'string', minLength: 2 } } },
    'schemas/x.schema.json',
  );
  assert.ok(artifact);

  const report = scanArtifacts([artifact], { targets: ['gemini-interactions-2026-05'] });
  const md = formatMarkdown(report);
  assert.match(md, /Static Heuristic Notice/);
  assert.match(md, /SILENT_STRIP=1/);
  assert.match(md, /GEMINI-INT-002/);

  const parsedJson = JSON.parse(formatJson(report));
  assert.equal(parsedJson.summary.counts.SILENT_STRIP, 1);
  assert.match(parsedJson.disclaimer, /not runtime guarantees/i);
});

test('Parsers handle OpenAI Responses text.format, Gemini function_declarations, dangling $ref, and empty objects safely', () => {
  const responsesReq = parseArtifactObject(
    {
      model: 'gpt-5',
      text: {
        format: {
          type: 'json_schema',
          name: 'Summary',
          strict: true,
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: {},
          },
        },
      },
    },
    'responses.json',
  );
  assert.equal(responsesReq?.kind, 'provider-request');
  assert.equal(responsesReq?.schemas.length, 1);
  assert.equal(responsesReq?.schemas[0].pointerPrefix, '/text/format/schema');
  const respReport = scanArtifacts([responsesReq], { targets: ['openai-responses-strict'] });
  assert.equal(respReport.summary.totalDiagnostics, 0);

  const geminiTools = parseArtifactObject(
    {
      model: 'gemini-4-neon',
      tools: [
        {
          function_declarations: [
            {
              name: 'get_stock',
              parameters_json_schema: {
                type: 'object',
                properties: {
                  symbol: { type: 'string', minLength: 1 },
                  ext: { $ref: '#/$defs/DoesNotExist' },
                  remote: { $ref: 'https://example.com/schema.json' },
                },
                required: ['symbol'],
              },
            },
          ],
        },
      ],
    },
    'gemini-tools.json',
  );
  assert.equal(geminiTools?.schemas.length, 1);
  assert.equal(
    geminiTools?.schemas[0].pointerPrefix,
    '/tools/0/function_declarations/0/parameters_json_schema',
  );
  const gemReport = scanArtifacts([geminiTools], { targets: ['gemini-interactions-2026-05'] });
  assert.equal(gemReport.summary.counts.REJECT, 0);
  assert.equal(gemReport.summary.counts.SILENT_STRIP, 1);
});

test('Memoized DFS catches cycles behind large diamond DAGs, mixed mutual recursion, and computes exact maxDepth', () => {
  const defs = {};
  for (let i = 0; i < 16; i += 1) {
    defs[`D${i}`] =
      i === 15
        ? { type: 'string' }
        : {
            type: 'object',
            properties: {
              l: { $ref: `#/$defs/D${i + 1}` },
              r: { $ref: `#/$defs/D${i + 1}` },
            },
            required: ['l', 'r'],
          };
  }
  defs.BadLoop = {
    type: 'object',
    properties: { self: { $ref: '#/$defs/BadLoop' } },
    required: ['self'],
  };

  const dagPlusCycle = {
    type: 'object',
    properties: {
      shortcut: { $ref: '#/$defs/D10' },
      dag: { $ref: '#/$defs/D0' },
      loop: { $ref: '#/$defs/BadLoop' },
    },
    required: ['shortcut', 'dag', 'loop'],
    $defs: defs,
  };
  const metrics = analyzeSchemaComplexity(dagPlusCycle);
  assert.equal(metrics.maxDepth, 16);
  assert.equal(metrics.cycles.length, 1);
  assert.equal(metrics.cycles[0].bounded, false);
  assert.equal(metrics.cycles[0].targetRef, '#/$defs/BadLoop');

  // Mixed mutual recursion: A -> B (optional) AND A -> B (required), B -> A (required)
  const mixed = analyzeSchemaComplexity({
    type: 'object',
    properties: { start: { $ref: '#/$defs/A' } },
    required: ['start'],
    $defs: {
      A: {
        type: 'object',
        properties: { optB: { $ref: '#/$defs/B' }, reqB: { $ref: '#/$defs/B' } },
        required: ['reqB'],
      },
      B: {
        type: 'object',
        properties: { a: { $ref: '#/$defs/A' } },
        required: ['a'],
      },
    },
  });
  assert.ok(mixed.cycles.some((c) => c.bounded));
  assert.ok(mixed.cycles.some((c) => !c.bounded));

  // Unreferenced $def referencing non-cyclic root must not emit a false cycle
  const unrefToRoot = analyzeSchemaComplexity({
    type: 'object',
    properties: { ok: { type: 'string' } },
    required: ['ok'],
    $defs: {
      Wrapper: {
        type: 'object',
        properties: { inner: { $ref: '#' } },
        required: ['inner'],
      },
    },
  });
  assert.equal(unrefToRoot.cycles.length, 0);
});

test('Parser edge cases, shared JS sub-schemas, provenance check, and SARIF RFC 3986 encoding', () => {
  assert.equal(parseArtifactObject({ enum: ['A', 'B'] }, 'enum.json')?.kind, 'json-schema');
  assert.equal(parseArtifactObject({ const: 'ok' }, 'const.json')?.kind, 'json-schema');
  assert.equal(parseArtifactObject({}, 'empty.schema.json')?.kind, 'json-schema');
  assert.equal(
    parseArtifactObject(
      {
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        model: 'User',
        type: 'object',
        properties: { a: { type: 'string' } },
      },
      'user.schema.json',
    )?.kind,
    'json-schema',
  );
  assert.equal(parseArtifactObject({ input: 'Enter name', system: 'Settings' }, 'en.json'), null);

  // Shared JS sub-schema object must be visited at both property paths
  const shared = { type: 'string', minLength: 5 };
  const sharedArtifact = parseArtifactObject(
    {
      type: 'object',
      additionalProperties: false,
      properties: { a: shared, b: shared },
      required: ['a', 'b'],
    },
    'shared.schema.json',
  );
  assert.ok(sharedArtifact);
  const sharedReport = scanArtifacts([sharedArtifact], {
    targets: ['gemini-interactions-2026-05'],
  });
  assert.equal(sharedReport.summary.counts.SILENT_STRIP, 2);

  // checkRuleFreshness must reject non-HTTPS sourceUrl provenance
  const badUrl = checkRuleFreshness(60, '2026-12-08', [
    { ...ALL_RULES[0], sourceUrl: 'http://insecure.example/docs' },
  ]);
  assert.equal(badUrl.passed, false);
  assert.equal(badUrl.staleCount, 1);

  // SARIF URI encoding, uriBaseId, region, ruleIndex, and PascalCase rule name
  const spacedArtifact = parseArtifactObject(
    { type: 'object', properties: { a: { type: 'string' } } },
    'my schemas/order #1.schema.json',
  );
  assert.ok(spacedArtifact);
  const sarif = JSON.parse(
    formatSarif(scanArtifacts([spacedArtifact], { targets: ['openai-responses-strict'] })),
  );
  const run = sarif.runs[0];
  const firstResult = run.results[0];
  assert.equal(
    firstResult.locations[0].physicalLocation.artifactLocation.uri,
    'my%20schemas/order%20%231.schema.json',
  );
  assert.equal(firstResult.locations[0].physicalLocation.artifactLocation.uriBaseId, '%SRCROOT%');
  assert.equal(firstResult.locations[0].physicalLocation.region.startLine, 1);
  assert.equal(typeof firstResult.ruleIndex, 'number');
  assert.equal(run.tool.driver.rules[firstResult.ruleIndex].id, firstResult.ruleId);
  assert.match(run.tool.driver.rules[firstResult.ruleIndex].name, /^[A-Z][A-Za-z0-9]+$/);
});

test('Complexity safety caps (MAX_LOGICAL_DEPTH and MAX_DFS_VISITS) emit *-TRUNCATED UNKNOWN diagnostics across all surfaces', () => {
  // 1. Trigger MAX_LOGICAL_DEPTH (64) with a 66-level nested schema
  let deepSchema = { type: 'string' };
  for (let i = 0; i < 66; i += 1) {
    deepSchema = {
      type: 'object',
      additionalProperties: false,
      properties: { n: deepSchema },
      required: ['n'],
    };
  }

  const deepMetrics = analyzeSchemaComplexity(deepSchema);
  assert.equal(deepMetrics.truncated, true);

  const deepArtifact = parseArtifactObject(deepSchema, 'deep.schema.json');
  assert.ok(deepArtifact);
  const deepReport = scanArtifacts([deepArtifact], {
    targets: resolveTargetSurfaces('all'),
  });

  const expectedTruncatedIds = [
    'OPENAI-RESP-TRUNCATED',
    'OPENAI-CHAT-TRUNCATED',
    'ANTHROPIC-OUT-TRUNCATED',
    'ANTHROPIC-TOOL-TRUNCATED',
    'GEMINI-INT-TRUNCATED',
    'GEMINI-LEG-TRUNCATED',
  ];
  for (const id of expectedTruncatedIds) {
    const diag = deepReport.artifacts[0].diagnostics.find((d) => d.ruleId === id);
    assert.ok(diag, `Expected ${id} diagnostic on deep truncated schema`);
    assert.equal(diag.classification, 'UNKNOWN');
    assert.match(diag.message, /Static recursion\/complexity analysis hit safety cap/i);
  }

  // Verify SARIF includes *-TRUNCATED rules cleanly at level "note"
  const sarif = JSON.parse(formatSarif(deepReport));
  const truncResult = sarif.runs[0].results.find((r) => r.ruleId === 'GEMINI-INT-TRUNCATED');
  assert.ok(truncResult);
  assert.equal(truncResult.level, 'note');

  // 2. Trigger MAX_DFS_VISITS (20,000) via an unmemoizable cyclic branching graph with depth < 64
  const defs = {};
  const chainLen = 15;
  for (let i = 0; i < chainLen; i += 1) {
    const nextRef = i === chainLen - 1 ? '#/$defs/C0' : `#/$defs/C${i + 1}`;
    defs[`C${i}`] = {
      type: 'object',
      additionalProperties: false,
      properties: {
        a: { $ref: nextRef },
        b: { $ref: nextRef },
      },
      required: ['a'],
    };
  }
  const visitCapSchema = {
    type: 'object',
    additionalProperties: false,
    properties: { entry: { $ref: '#/$defs/C0' } },
    required: ['entry'],
    $defs: defs,
  };
  const visitMetrics = analyzeSchemaComplexity(visitCapSchema);
  assert.equal(visitMetrics.truncated, true, 'Expected cyclic branching graph to hit MAX_DFS_VISITS cap');

  const visitArtifact = parseArtifactObject(visitCapSchema, 'visit-cap.schema.json');
  assert.ok(visitArtifact);
  const visitReport = scanArtifacts([visitArtifact], {
    targets: ['gemini-interactions-2026-05'],
  });
  assert.ok(
    visitReport.artifacts[0].diagnostics.some(
      (d) => d.ruleId === 'GEMINI-INT-TRUNCATED' && d.classification === 'UNKNOWN',
    ),
  );
});

test('Browser-safe subpaths have zero node:* imports or Node globals and handle virtualName basenames cleanly', async () => {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

  // Recursively verify the full transitive import graph of browser-safe dist entrypoints
  const collectGraph = (entryFile, visited = new Set(), nodeSpecs = [], nodeGlobals = []) => {
    const abs = path.resolve(entryFile);
    if (visited.has(abs)) return { visited, nodeSpecs, nodeGlobals };
    visited.add(abs);
    const content = fs.readFileSync(abs, 'utf8');
    const importRe = /(?:import|export)\s+(?:[^'"]*from\s+)?['"]([^'"]+)['"]/g;
    let match;
    while ((match = importRe.exec(content)) !== null) {
      const spec = match[1];
      if (spec.startsWith('node:')) {
        nodeSpecs.push(`${spec} in ${path.relative(repoRoot, abs)}`);
      } else if (spec.startsWith('.')) {
        collectGraph(path.resolve(path.dirname(abs), spec), visited, nodeSpecs, nodeGlobals);
      }
    }
    const globalHit = content.match(/\b(process|Buffer|__dirname|__filename|require|global)\b/);
    if (globalHit) {
      nodeGlobals.push(`${globalHit[0]} in ${path.relative(repoRoot, abs)}`);
    }
    return { visited, nodeSpecs, nodeGlobals };
  };

  for (const entry of [
    path.join(repoRoot, 'dist', 'parse-object.js'),
    path.join(repoRoot, 'dist', 'rules', 'index.js'),
    path.join(repoRoot, 'dist', 'reporters.js'),
  ]) {
    const graph = collectGraph(entry);
    assert.deepEqual(graph.nodeSpecs, [], `Expected zero transitive node:* imports from ${entry}`);
    assert.deepEqual(graph.nodeGlobals, [], `Expected zero Node globals in graph of ${entry}`);
  }

  const srcParseObject = fs.readFileSync(path.join(repoRoot, 'src', 'parse-object.ts'), 'utf8');
  assert.doesNotMatch(srcParseObject, /from\s+['"]node:/);

  // Verify package.json subpath exports resolve cleanly and run parse -> evaluate end-to-end
  const parseMod = await import('model-abi-diff/parse-object');
  const rulesMod = await import('model-abi-diff/rules');
  const reportersMod = await import('model-abi-diff/reporters');
  assert.equal(parseMod.parseArtifactObject, parseArtifactObject);
  assert.equal(parseArtifactObjectBrowserSafe, parseArtifactObject);
  assert.equal(typeof rulesMod.evaluateArtifact, 'function');
  assert.equal(typeof reportersMod.formatSarif, 'function');

  const evaluated = rulesMod.evaluateArtifact(
    parseMod.parseArtifactObject({ type: 'object', properties: { a: { type: 'string' } } }, 'browser.schema.json'),
    rulesMod.resolveTargetSurfaces('openai'),
  );
  assert.ok(evaluated.diagnostics.some((d) => d.ruleId === 'OPENAI-RESP-001'));

  const posix = parseArtifactObjectBrowserSafe(
    { type: 'object', properties: { a: { type: 'string' } } },
    'schemas/nested/order.schema.json',
  );
  assert.equal(posix?.schemas[0].name, 'order.schema.json');

  const windows = parseArtifactObjectBrowserSafe(
    { type: 'object', properties: { a: { type: 'string' } } },
    'C:\\schemas\\nested\\order.schema.json',
  );
  assert.equal(windows?.schemas[0].name, 'order.schema.json');

  const trailingSlash = parseArtifactObjectBrowserSafe(
    { type: 'object', properties: { a: { type: 'string' } } },
    'schemas/dir/',
  );
  assert.equal(trailingSlash?.schemas[0].name, 'dir');

  // Edge-case virtualName inputs matching path.basename semantics
  assert.equal(parseArtifactObjectBrowserSafe({ type: 'string' }, '')?.schemas[0].name, '');
  assert.equal(parseArtifactObjectBrowserSafe({ type: 'string' }, '/')?.schemas[0].name, '');
  assert.equal(parseArtifactObjectBrowserSafe({ type: 'string' }, '///')?.schemas[0].name, '');
  assert.equal(parseArtifactObjectBrowserSafe({ type: 'string' }, 'C:\\')?.schemas[0].name, '');
  assert.equal(
    parseArtifactObjectBrowserSafe({ type: 'string' }, 'https://example.com/a/b.json')?.schemas[0].name,
    'b.json',
  );

  const defaultVirtual = parseArtifactObjectBrowserSafe({ type: 'string' });
  assert.equal(defaultVirtual?.filePath, '<memory>');
  assert.equal(defaultVirtual?.schemas[0].name, '<memory>');

  // Verify build script sets dist/cli.js executable bit (0o755)
  const cliMode = fs.statSync(path.join(repoRoot, 'dist', 'cli.js')).mode & 0o777;
  assert.equal(cliMode, 0o755, `Expected dist/cli.js mode 0755, got 0${cliMode.toString(8)}`);
});
