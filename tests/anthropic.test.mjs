import assert from 'node:assert/strict';
import test from 'node:test';
import { ANTHROPIC_RULES, parseArtifactObject, scanArtifacts } from '../dist/index.js';

function scanAnthropic(raw, surface = 'anthropic-messages-output-config', options = {}) {
  const artifact = parseArtifactObject(raw, 'test-anthropic.json');
  assert.ok(artifact, 'Expected artifact to parse');
  return scanArtifacts([artifact], { targets: [surface], ...options });
}

test('Anthropic strict: clean output_config request with additionalProperties: false and full required passes', () => {
  const report = scanAnthropic({
    model: 'claude-sonnet-4-5',
    output_config: {
      format: {
        type: 'json_schema',
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            summary: { type: 'string' },
            items: { type: 'array', minItems: 1, items: { type: 'string' } },
          },
          required: ['summary', 'items'],
        },
      },
    },
  });

  assert.equal(report.summary.totalDiagnostics, 0);
});

test('Anthropic strict: allows optional properties natively, rejects missing additionalProperties and undeclared required keys', () => {
  const optionalSchema = {
    type: 'object',
    additionalProperties: false,
    properties: {
      a: { type: 'string' },
      b: { type: 'string' },
    },
    required: ['a'],
  };

  const outOptional = scanAnthropic(optionalSchema, 'anthropic-messages-output-config');
  assert.equal(outOptional.summary.totalDiagnostics, 0, 'Optional properties should PASS cleanly on output_config');

  const toolOptional = scanAnthropic(optionalSchema, 'anthropic-tools-strict');
  assert.equal(toolOptional.summary.totalDiagnostics, 0, 'Optional properties should PASS cleanly on tools-strict');

  const invalidSchema = {
    type: 'object',
    properties: {
      a: { type: 'string' },
      b: { type: 'string' },
    },
    required: ['a', 'undeclared_key'],
  };

  const outReport = scanAnthropic(invalidSchema, 'anthropic-messages-output-config');
  const outIds = new Set(outReport.artifacts[0].diagnostics.map((d) => d.ruleId));
  assert.ok(outIds.has('ANTHROPIC-OUT-001'));
  assert.ok(outIds.has('ANTHROPIC-OUT-002'));

  const toolReport = scanAnthropic(invalidSchema, 'anthropic-tools-strict');
  const toolIds = new Set(toolReport.artifacts[0].diagnostics.map((d) => d.ruleId));
  assert.ok(toolIds.has('ANTHROPIC-TOOL-001'));
  assert.ok(toolIds.has('ANTHROPIC-TOOL-002'));
});

test('Anthropic rules use claude-4+ modelFamily and flag bounded recursive $ref as UNKNOWN', () => {
  assert.ok(ANTHROPIC_RULES.length > 0);
  for (const rule of ANTHROPIC_RULES) {
    assert.equal(rule.modelFamily, 'claude-4+', `Expected claude-4+ modelFamily on ${rule.id}`);
    assert.ok(
      !rule.message.includes('output_config.format.json_schema'),
      `Rule ${rule.id} should reference output_config.format, not nonexistent output_config.format.json_schema`,
    );
  }

  const boundedRecursive = {
    type: 'object',
    additionalProperties: false,
    properties: {
      root: { $ref: '#/$defs/Node' },
    },
    required: ['root'],
    $defs: {
      Node: {
        type: 'object',
        additionalProperties: false,
        properties: {
          label: { type: 'string' },
          children: { type: 'array', items: { $ref: '#/$defs/Node' } },
        },
        required: ['label'],
      },
    },
  };

  const outReport = scanAnthropic(boundedRecursive, 'anthropic-messages-output-config');
  assert.equal(outReport.summary.counts.REJECT, 0);
  assert.ok(
    outReport.artifacts[0].diagnostics.some(
      (d) => d.ruleId === 'ANTHROPIC-OUT-010' && d.classification === 'UNKNOWN',
    ),
    'Expected bounded recursive $ref to emit ANTHROPIC-OUT-010 UNKNOWN advisory',
  );

  const toolReport = scanAnthropic(boundedRecursive, 'anthropic-tools-strict');
  assert.equal(toolReport.summary.counts.REJECT, 0);
  assert.ok(
    toolReport.artifacts[0].diagnostics.some(
      (d) => d.ruleId === 'ANTHROPIC-TOOL-010' && d.classification === 'UNKNOWN',
    ),
    'Expected bounded recursive $ref to emit ANTHROPIC-TOOL-010 UNKNOWN advisory',
  );

  // Bounded recursive $ref wrapped one level deep (depth 4) should emit ONLY ANTHROPIC-OUT-010 UNKNOWN,
  // not a contradictory REJECT from ANTHROPIC-OUT-003.
  const wrappedBoundedRecursive = {
    type: 'object',
    additionalProperties: false,
    properties: {
      data: {
        type: 'object',
        additionalProperties: false,
        properties: {
          root: { $ref: '#/$defs/Node' },
        },
        required: ['root'],
      },
    },
    required: ['data'],
    $defs: boundedRecursive.$defs,
  };
  const wrappedReport = scanAnthropic(wrappedBoundedRecursive, 'anthropic-messages-output-config');
  assert.equal(wrappedReport.summary.counts.REJECT, 0);
  assert.equal(
    wrappedReport.artifacts[0].diagnostics.filter((d) => d.ruleId === 'ANTHROPIC-OUT-010').length,
    1,
  );
});

test('Anthropic non-strict tools & MCP manifests demote strict-only checks to UNKNOWN unless strict: true or --assume-strict', () => {
  const nonStrictToolRequest = {
    model: 'claude-sonnet-4-5',
    tools: [
      {
        name: 'search_docs',
        input_schema: {
          type: 'object',
          properties: {
            query: { type: 'string' },
          },
          required: ['query'],
        },
      },
    ],
  };

  const defaultToolsSurface = scanAnthropic(nonStrictToolRequest, 'anthropic-tools-strict');
  assert.equal(defaultToolsSurface.summary.counts.REJECT, 0);
  assert.ok(
    defaultToolsSurface.artifacts[0].diagnostics.some(
      (d) => d.ruleId === 'ANTHROPIC-TOOL-001' && d.classification === 'UNKNOWN',
    ),
  );

  const assumeStrictTools = scanAnthropic(nonStrictToolRequest, 'anthropic-tools-strict', {
    assumeStrict: true,
  });
  assert.ok(
    assumeStrictTools.artifacts[0].diagnostics.some(
      (d) => d.ruleId === 'ANTHROPIC-TOOL-001' && d.classification === 'REJECT',
    ),
  );

  const explicitStrictTool = {
    model: 'claude-sonnet-4-5',
    tools: [
      {
        name: 'strict_search',
        strict: true,
        input_schema: {
          type: 'object',
          properties: { query: { type: 'string' } },
          required: ['query'],
        },
      },
    ],
  };
  const explicitStrictReport = scanAnthropic(explicitStrictTool, 'anthropic-tools-strict');
  assert.ok(
    explicitStrictReport.artifacts[0].diagnostics.some(
      (d) => d.ruleId === 'ANTHROPIC-TOOL-001' && d.classification === 'REJECT',
    ),
  );

  // Explicit output_config.format stays REJECT while sibling non-strict tool is demoted to UNKNOWN
  const mixedReq = {
    model: 'claude-sonnet-4-5',
    tools: [
      {
        name: 'non_strict_helper',
        input_schema: {
          type: 'object',
          properties: { q: { type: 'string' } },
        },
      },
    ],
    output_config: {
      format: {
        type: 'json_schema',
        schema: {
          type: 'object',
          properties: { answer: { type: 'string' }, note: { type: 'string' } },
          required: ['answer'],
        },
      },
    },
  };
  const mixedReport = scanAnthropic(mixedReq, 'anthropic-messages-output-config');
  const mixedDiags = mixedReport.artifacts[0].diagnostics;
  assert.ok(
    mixedDiags.some(
      (d) =>
        d.ruleId === 'ANTHROPIC-OUT-001' &&
        d.classification === 'REJECT' &&
        d.jsonPointer === '/output_config/format/schema',
    ),
    'Explicit output_config.format must stay REJECT',
  );
  assert.ok(
    mixedDiags.some(
      (d) =>
        d.ruleId === 'ANTHROPIC-OUT-001' &&
        d.classification === 'UNKNOWN' &&
        d.jsonPointer === '/tools/0/input_schema',
    ),
    'Sibling tool without strict: true must demote to UNKNOWN',
  );
  assert.equal(
    mixedDiags.filter((d) => d.ruleId === 'ANTHROPIC-OUT-002').length,
    0,
    'Optional properties in output_config.format must not trigger ANTHROPIC-OUT-002',
  );

  // MCP tools/list manifest must not false-REJECT by default
  const mcpManifest = {
    tools: [
      {
        name: 'list_items',
        inputSchema: {
          type: 'object',
          properties: { limit: { type: 'integer' } },
        },
      },
    ],
  };
  assert.equal(scanAnthropic(mcpManifest, 'anthropic-tools-strict').summary.counts.REJECT, 0);
  assert.equal(
    scanAnthropic(mcpManifest, 'anthropic-messages-output-config').summary.counts.REJECT,
    0,
  );
  assert.equal(
    scanAnthropic(mcpManifest, 'anthropic-tools-strict', { assumeStrict: true }).summary.counts
      .REJECT,
    1,
  );

  // Hybrid Anthropic request: strict: false stays skipped even under --assume-strict
  const hybridAnthropic = {
    model: 'claude-sonnet-4-5',
    tools: [
      {
        name: 'opt_out',
        strict: false,
        input_schema: { type: 'object', properties: { a: { type: 'string' } } },
      },
      {
        name: 'default_tool',
        input_schema: { type: 'object', properties: { b: { type: 'string' } } },
      },
      {
        name: 'strict_tool',
        strict: true,
        input_schema: { type: 'object', properties: { c: { type: 'string' } } },
      },
    ],
  };
  const hybridDefault = scanAnthropic(hybridAnthropic, 'anthropic-tools-strict');
  assert.equal(hybridDefault.summary.counts.REJECT, 1);
  assert.equal(hybridDefault.summary.counts.UNKNOWN, 1);
  assert.ok(hybridDefault.artifacts[0].diagnostics.every((d) => !d.jsonPointer.startsWith('/tools/0/')));

  const hybridAssumed = scanAnthropic(hybridAnthropic, 'anthropic-tools-strict', {
    assumeStrict: true,
  });
  assert.equal(hybridAssumed.summary.counts.REJECT, 2);
  assert.equal(hybridAssumed.summary.counts.UNKNOWN, 0);
  assert.ok(hybridAssumed.artifacts[0].diagnostics.every((d) => !d.jsonPointer.startsWith('/tools/0/')));
});

test('Anthropic strict: rejects excessive compiled grammar complexity (high enum + deep unions)', () => {
  const bigEnum = Array.from({ length: 45 }, (_, i) => `CODE_${i}`);
  const report = scanAnthropic({
    type: 'object',
    additionalProperties: false,
    properties: {
      code: { type: 'string', enum: bigEnum },
      payload: {
        anyOf: [
          { type: 'string' },
          { type: 'integer' },
          { type: 'boolean' },
          { type: 'null' },
        ],
      },
    },
    required: ['code', 'payload'],
  });

  const complexDiags = report.artifacts[0].diagnostics.filter((d) => d.ruleId === 'ANTHROPIC-OUT-003');
  assert.equal(complexDiags.length, 1);
  assert.equal(complexDiags[0].classification, 'REJECT');
});

test('Anthropic strict: classifies minLength/maxLength as SILENT_STRIP, minProperties/maxProperties as UNKNOWN, numeric/array/oneOf limits as REJECT, and allows minItems: 0|1', () => {
  const report = scanAnthropic({
    type: 'object',
    additionalProperties: false,
    minProperties: 1,
    maxProperties: 10,
    properties: {
      name: { type: 'string', minLength: 2, maxLength: 50 },
      score: { type: 'number', minimum: 0, maximum: 100, multipleOf: 5 },
      choice: { oneOf: [{ type: 'string' }, { type: 'integer' }] },
      okList: { type: 'array', minItems: 1, items: { type: 'string' } },
      bigList: {
        type: 'array',
        minItems: 3,
        maxItems: 10,
        uniqueItems: true,
        contains: { type: 'string' },
        items: { type: 'string' },
      },
    },
    required: ['name', 'score', 'choice', 'okList', 'bigList'],
  });

  const diags = report.artifacts[0].diagnostics;
  const stripPointers = diags
    .filter((d) => d.classification === 'SILENT_STRIP')
    .map((d) => d.jsonPointer);
  const unknownPointers = diags
    .filter((d) => d.classification === 'UNKNOWN')
    .map((d) => d.jsonPointer);
  const rejectPointers = diags
    .filter((d) => d.classification === 'REJECT')
    .map((d) => d.jsonPointer);

  assert.deepEqual(stripPointers.sort(), ['/properties/name/maxLength', '/properties/name/minLength']);
  assert.deepEqual(unknownPointers.sort(), ['/maxProperties', '/minProperties']);
  assert.ok(rejectPointers.includes('/properties/score/minimum'));
  assert.ok(rejectPointers.includes('/properties/score/maximum'));
  assert.ok(rejectPointers.includes('/properties/score/multipleOf'));
  assert.ok(rejectPointers.includes('/properties/choice/oneOf'));
  assert.ok(rejectPointers.includes('/properties/bigList/minItems'));
  assert.ok(rejectPointers.includes('/properties/bigList/maxItems'));
  assert.ok(rejectPointers.includes('/properties/bigList/uniqueItems'));
  assert.ok(rejectPointers.includes('/properties/bigList/contains'));
  assert.ok(!rejectPointers.includes('/properties/okList/minItems'));
  assert.ok(!stripPointers.includes('/properties/okList/minItems'));

  assert.ok(
    diags.some((d) => d.ruleId === 'ANTHROPIC-OUT-004' && d.lastVerified === '2026-12-24'),
  );
  assert.ok(
    diags.some((d) => d.ruleId === 'ANTHROPIC-OUT-009' && d.lastVerified === '2026-12-24'),
  );

  // Non-strict tool demotes ANTHROPIC-TOOL-009 numeric/array REJECTs to UNKNOWN unless --assume-strict
  const nonStrictLimitTool = {
    model: 'claude-sonnet-4-5',
    tools: [
      {
        name: 'rank_items',
        input_schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            limit: { type: 'integer', minimum: 1 },
            tags: { type: 'array', minItems: 2, items: { type: 'string' } },
          },
          required: ['limit', 'tags'],
        },
      },
    ],
  };
  const toolDefault = scanAnthropic(nonStrictLimitTool, 'anthropic-tools-strict');
  assert.equal(toolDefault.summary.counts.REJECT, 0);
  assert.equal(
    toolDefault.artifacts[0].diagnostics.filter(
      (d) => d.ruleId === 'ANTHROPIC-TOOL-009' && d.classification === 'UNKNOWN',
    ).length,
    2,
  );
  const toolAssumed = scanAnthropic(nonStrictLimitTool, 'anthropic-tools-strict', { assumeStrict: true });
  assert.equal(toolAssumed.summary.counts.REJECT, 2);
});

test('Anthropic request: rejects thinking + forced tool_choice, allows thinking + auto or disabled thinking', () => {
  const forcedAny = scanAnthropic({
    model: 'claude-sonnet-4-5',
    thinking: { type: 'enabled', budget_tokens: 2048 },
    tool_choice: { type: 'any' },
    tools: [
      {
        name: 'get_weather',
        input_schema: {
          type: 'object',
          additionalProperties: false,
          properties: { city: { type: 'string' } },
          required: ['city'],
        },
      },
    ],
  });
  assert.ok(
    forcedAny.artifacts[0].diagnostics.some(
      (d) => d.ruleId === 'ANTHROPIC-OUT-005' && d.classification === 'REJECT',
    ),
  );

  const forcedAuto = scanAnthropic({
    model: 'claude-sonnet-4-5',
    thinking: { type: 'enabled', budget_tokens: 2048 },
    tool_choice: { type: 'auto' },
    tools: [
      {
        name: 'get_weather',
        input_schema: {
          type: 'object',
          additionalProperties: false,
          properties: { city: { type: 'string' } },
          required: ['city'],
        },
      },
    ],
  });
  assert.equal(
    forcedAuto.artifacts[0].diagnostics.filter((d) => d.ruleId === 'ANTHROPIC-OUT-005').length,
    0,
  );

  const disabledThinking = scanAnthropic({
    model: 'claude-sonnet-4-5',
    thinking: { type: 'disabled' },
    tool_choice: { type: 'tool', name: 'get_weather' },
    tools: [
      {
        name: 'get_weather',
        input_schema: {
          type: 'object',
          additionalProperties: false,
          properties: { city: { type: 'string' } },
          required: ['city'],
        },
      },
    ],
  });
  assert.equal(
    disabledThinking.artifacts[0].diagnostics.filter((d) => d.ruleId === 'ANTHROPIC-OUT-005').length,
    0,
  );
});

test('Anthropic request: flags thinking + tools + output_config as UNKNOWN and non-ASCII enum/keys as UNKNOWN', () => {
  const report = scanAnthropic({
    model: 'claude-sonnet-4-5',
    thinking: { type: 'enabled', budget_tokens: 2048 },
    tool_choice: { type: 'auto' },
    tools: [
      {
        name: 'lookup_city',
        input_schema: {
          type: 'object',
          additionalProperties: false,
          properties: { city: { type: 'string', enum: ['Zürich', 'London'] } },
          required: ['city'],
        },
      },
    ],
    output_config: {
      format: {
        type: 'json_schema',
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: { status: { type: 'string' } },
          required: ['status'],
        },
      },
    },
  });

  const diags = report.artifacts[0].diagnostics;
  assert.ok(diags.some((d) => d.ruleId === 'ANTHROPIC-OUT-006' && d.classification === 'UNKNOWN'));
  assert.ok(diags.some((d) => d.ruleId === 'ANTHROPIC-OUT-007' && d.classification === 'UNKNOWN'));
});

test('Anthropic output_config: rejects OpenAI response_format envelope without output_config', () => {
  const report = scanAnthropic({
    model: 'claude-sonnet-4-5',
    response_format: {
      type: 'json_schema',
      json_schema: {
        name: 'Result',
        strict: true,
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: { ok: { type: 'boolean' } },
          required: ['ok'],
        },
      },
    },
  });

  assert.ok(
    report.artifacts[0].diagnostics.some(
      (d) => d.ruleId === 'ANTHROPIC-OUT-008' && d.classification === 'REJECT',
    ),
  );
});

test('Anthropic strict: rejects OpenAI text.format envelope, unsupported keywords, extra required keys, and flags non-ASCII const; respects strict: false', () => {
  const textFormatReport = scanAnthropic({
    model: 'gpt-5',
    text: {
      format: {
        type: 'json_schema',
        name: 'Summary',
        strict: true,
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: { city: { const: 'München' } },
          required: ['city', 'phantom'],
          patternProperties: { '^x-': { type: 'string' } },
          not: { type: 'null' },
        },
      },
    },
  });
  const ids = new Set(textFormatReport.artifacts[0].diagnostics.map((d) => d.ruleId));
  assert.ok(ids.has('ANTHROPIC-OUT-008'), 'Expected OpenAI text.format envelope rejection');
  assert.ok(ids.has('ANTHROPIC-OUT-009'), 'Expected unsupported keywords rejection');
  assert.ok(ids.has('ANTHROPIC-OUT-002'), 'Expected extra required key rejection');
  assert.ok(ids.has('ANTHROPIC-OUT-007'), 'Expected non-ASCII const UNKNOWN advisory');

  const optOut = scanAnthropic(
    {
      model: 'claude-sonnet-4-5',
      tools: [
        {
          name: 'relaxed_tool',
          strict: false,
          input_schema: {
            type: 'object',
            properties: { query: { type: 'string' } },
          },
        },
      ],
    },
    'anthropic-tools-strict',
  );
  assert.equal(optOut.summary.totalDiagnostics, 0);
});
