import assert from 'node:assert/strict';
import test from 'node:test';
import { parseArtifactObject, scanArtifacts } from '../dist/index.js';

function scanGemini(raw, surface = 'gemini-interactions-2026-05') {
  const artifact = parseArtifactObject(raw, 'test-gemini.json');
  assert.ok(artifact, 'Expected artifact to parse');
  return scanArtifacts([artifact], { targets: [surface] });
}

test('Gemini Interactions 2026-05: natively supported JSON Schema features produce ZERO diagnostics', () => {
  const report = scanGemini({
    model: 'gemini-3.8-flash',
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          nullable_note: { type: ['string', 'null'] },
          created_at: { type: 'string', format: 'date-time' },
          birth_date: { type: 'string', format: 'date' },
          alarm_time: { type: 'string', format: 'time' },
          priority: { type: 'string', enum: ['low', 'medium', 'high'] },
          score: { type: 'number', minimum: 0, maximum: 100 },
          coords: {
            type: 'array',
            prefixItems: [{ type: 'number' }, { type: 'number' }],
            minItems: 2,
            maxItems: 2,
          },
          tree: { $ref: '#/$defs/Employee' },
        },
        required: ['nullable_note', 'created_at', 'priority', 'score', 'coords', 'tree'],
        $defs: {
          Employee: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              manager: { anyOf: [{ $ref: '#/$defs/Employee' }, { type: 'null' }] },
              reports: { type: 'array', items: { $ref: '#/$defs/Employee' } },
              assistant: { $ref: '#/$defs/Employee' },
            },
            required: ['name', 'manager', 'reports'],
          },
        },
      },
    },
  });

  assert.equal(report.summary.totalDiagnostics, 0);
  const cycles = report.artifacts[0].schemas[0].metrics.cycles;
  assert.ok(cycles.length >= 2, 'Expected bounded recursion cycles to be tracked');
  assert.ok(cycles.every((c) => c.bounded), 'All cycles should be recognized as bounded');
});

test('Gemini Interactions 2026-05: rejects May 2026 removed response_mime_type, response_schema, and bare response_format', () => {
  const legacyReq = scanGemini({
    model: 'gemini-3.8-flash',
    response_mime_type: 'application/json',
    response_format: {
      type: 'object',
      properties: { summary: { type: 'string' } },
    },
  });

  const int001 = legacyReq.artifacts[0].diagnostics.filter((d) => d.ruleId === 'GEMINI-INT-001');
  assert.equal(int001.length, 2);
  assert.ok(int001.every((d) => d.classification === 'REJECT'));

  const legacySchemaReq = scanGemini({
    model: 'gemini-3.8-flash',
    generation_config: {
      response_mime_type: 'application/json',
      response_schema: {
        type: 'object',
        properties: { ok: { type: 'boolean' } },
      },
    },
  });
  assert.ok(
    legacySchemaReq.artifacts[0].diagnostics.some(
      (d) => d.ruleId === 'GEMINI-INT-001' && d.jsonPointer === '/generation_config/response_mime_type',
    ),
  );
  assert.ok(
    legacySchemaReq.artifacts[0].diagnostics.some(
      (d) => d.ruleId === 'GEMINI-INT-001' && d.jsonPointer === '/generation_config/response_schema',
    ),
  );
});

test('Gemini Interactions 2026-05: classifies all verified unenforced keywords (and snake_case) as SILENT_STRIP, never REJECT', () => {
  const report = scanGemini({
    type: 'object',
    minProperties: 1,
    maxProperties: 10,
    min_properties: 1,
    properties: {
      title: { type: 'string', minLength: 3, maxLength: 60, min_length: 2 },
      tags: {
        type: 'array',
        uniqueItems: true,
        unique_items: true,
        contains: { type: 'string' },
        minContains: 1,
        maxContains: 5,
        items: { type: 'string' },
      },
    },
  });

  assert.equal(report.summary.counts.REJECT, 0);
  assert.equal(report.summary.counts.UNKNOWN, 0);
  assert.equal(report.summary.counts.SILENT_STRIP, 11);
  assert.ok(report.artifacts[0].diagnostics.every((d) => d.ruleId === 'GEMINI-INT-002'));
});

test('Gemini Interactions 2026-05: rejects unbounded required recursion and minItems > 0 recursion', () => {
  const requiredCycle = scanGemini({
    type: 'object',
    properties: {
      node: { $ref: '#/$defs/Loop' },
    },
    required: ['node'],
    $defs: {
      Loop: {
        type: 'object',
        properties: {
          next: { $ref: '#/$defs/Loop' },
        },
        required: ['next'],
      },
    },
  });
  const reqCycleDiags = requiredCycle.artifacts[0].diagnostics.filter(
    (d) => d.ruleId === 'GEMINI-INT-003',
  );
  assert.equal(reqCycleDiags.length, 1);
  assert.equal(reqCycleDiags[0].classification, 'REJECT');
  assert.match(reqCycleDiags[0].detail ?? '', /required property/);

  const minItemsCycle = scanGemini({
    type: 'object',
    properties: {
      children: {
        type: 'array',
        minItems: 1,
        items: { $ref: '#' },
      },
    },
    required: ['children'],
  });
  const arrayCycleDiags = minItemsCycle.artifacts[0].diagnostics.filter(
    (d) => d.ruleId === 'GEMINI-INT-003',
  );
  assert.equal(arrayCycleDiags.length, 1);
  assert.equal(arrayCycleDiags[0].classification, 'REJECT');
  assert.match(arrayCycleDiags[0].detail ?? '', /minItems > 0/);

  const mutualUnbounded = scanGemini({
    type: 'object',
    properties: { a: { $ref: '#/$defs/A' } },
    required: ['a'],
    $defs: {
      A: {
        type: 'object',
        properties: { b: { $ref: '#/$defs/B' } },
        required: ['b'],
      },
      B: {
        type: 'object',
        properties: { a: { $ref: '#/$defs/A' } },
        required: ['a'],
      },
    },
  });
  assert.ok(
    mutualUnbounded.artifacts[0].diagnostics.some(
      (d) => d.ruleId === 'GEMINI-INT-003' && d.classification === 'REJECT',
    ),
    'Expected unbounded mutual recursion A -> B -> A to be rejected',
  );

  const mutualBounded = scanGemini({
    type: 'object',
    properties: { a: { $ref: '#/$defs/A' } },
    required: ['a'],
    $defs: {
      A: {
        type: 'object',
        properties: { b: { $ref: '#/$defs/B' } },
        required: ['b'],
      },
      B: {
        type: 'object',
        properties: { a: { $ref: '#/$defs/A' } },
      },
    },
  });
  assert.equal(
    mutualBounded.artifacts[0].diagnostics.filter((d) => d.ruleId === 'GEMINI-INT-003').length,
    0,
    'Expected optional edge in mutual recursion A -> B -> A? to be bounded',
  );
});

test('Gemini Interactions 2026-05: flags state-machine complexity limits on excessive minItems/maxItems duplication', () => {
  const report = scanGemini({
    type: 'object',
    properties: {
      events: {
        type: 'array',
        minItems: 10,
        maxItems: 30,
        items: { type: 'string' },
      },
    },
    required: ['events'],
  });

  assert.ok(
    report.artifacts[0].diagnostics.some(
      (d) => d.ruleId === 'GEMINI-INT-004' && d.classification === 'REJECT',
    ),
  );
});

test('Gemini Interactions 2026-05: tools + structured output passes on Gemini 3/4, rejects Gemini 2.5, marks unknown model as UNKNOWN', () => {
  const makeRequest = (model) => ({
    ...(model !== undefined ? { model } : {}),
    tools: [{ type: 'google_search' }],
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: {
        type: 'object',
        properties: { winner: { type: 'string' } },
        required: ['winner'],
      },
    },
  });

  assert.equal(scanGemini(makeRequest('gemini-4-carbon')).summary.totalDiagnostics, 0);
  assert.equal(scanGemini(makeRequest('gemini-3.8-flash')).summary.totalDiagnostics, 0);

  const oldModel = scanGemini(makeRequest('gemini-2.5-flash'));
  assert.ok(
    oldModel.artifacts[0].diagnostics.some(
      (d) => d.ruleId === 'GEMINI-INT-005' && d.classification === 'REJECT',
    ),
  );

  const unrecognizedModel = scanGemini(makeRequest('custom-partner-model'));
  assert.ok(
    unrecognizedModel.artifacts[0].diagnostics.some(
      (d) => d.ruleId === 'GEMINI-INT-006' && d.classification === 'UNKNOWN',
    ),
  );

  const missingModel = scanGemini(makeRequest(undefined));
  assert.ok(
    missingModel.artifacts[0].diagnostics.some(
      (d) => d.ruleId === 'GEMINI-INT-006' && d.classification === 'UNKNOWN',
    ),
  );
});

test('Gemini Interactions 2026-05: flags undocumented string format as UNKNOWN', () => {
  const report = scanGemini({
    type: 'object',
    properties: {
      email: { type: 'string', format: 'email' },
      ts: { type: 'string', format: 'date-time' },
    },
    required: ['email', 'ts'],
  });

  const formatDiags = report.artifacts[0].diagnostics.filter((d) => d.ruleId === 'GEMINI-INT-007');
  assert.equal(formatDiags.length, 1);
  assert.equal(formatDiags[0].classification, 'UNKNOWN');
  assert.equal(formatDiags[0].jsonPointer, '/properties/email/format');
});

test('Gemini Legacy generateContent: rejects anyOf with siblings, type arrays, $ref, and prefixItems', () => {
  const report = scanGemini(
    {
      type: 'object',
      properties: {
        choice: {
          description: 'Sibling description disallowed next to anyOf in legacy Schema proto',
          anyOf: [{ type: 'string' }, { type: 'integer' }],
        },
        nullableField: { type: ['string', 'null'] },
        tuple: { type: 'array', prefixItems: [{ type: 'string' }] },
        refField: { $ref: '#/$defs/Sub' },
      },
      $defs: {
        Sub: { type: 'object', properties: { x: { type: 'string' } } },
      },
    },
    'gemini-generate-content-legacy',
  );

  const ids = new Set(report.artifacts[0].diagnostics.map((d) => d.ruleId));
  assert.ok(ids.has('GEMINI-LEG-001'));
  assert.ok(ids.has('GEMINI-LEG-002'));
  assert.ok(report.artifacts[0].diagnostics.every((d) => d.classification === 'REJECT'));
});

test('Gemini Interactions 2026-05: supports polymorphic array response_format, models/ prefix, and camelCase SDK fields', () => {
  const polyReport = scanGemini({
    model: 'models/gemini-3.8-flash',
    tools: [
      {
        functionDeclarations: [
          {
            name: 'lookup_item',
            parametersJsonSchema: {
              type: 'object',
              properties: { sku: { type: 'string', minLength: 3 } },
              required: ['sku'],
            },
          },
        ],
      },
    ],
    response_format: [
      {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            title: { type: 'string', maxLength: 80 },
            tree: { $ref: '#/$defs/Node' },
          },
          required: ['title', 'tree'],
          $defs: {
            Node: {
              type: 'object',
              properties: {
                next: { anyOf: [{ $ref: '#/$defs/Node' }, { const: null }] },
              },
              required: ['next'],
            },
          },
        },
      },
      { type: 'image', mime_type: 'image/jpeg' },
    ],
  });

  assert.equal(polyReport.summary.counts.REJECT, 0);
  assert.equal(polyReport.summary.counts.UNKNOWN, 0);
  assert.equal(polyReport.summary.counts.SILENT_STRIP, 2);
  const pointers = polyReport.artifacts[0].diagnostics.map((d) => d.jsonPointer);
  assert.ok(pointers.includes('/response_format/0/schema/properties/title/maxLength'));
  assert.ok(pointers.includes('/tools/0/functionDeclarations/0/parametersJsonSchema/properties/sku/minLength'));

  const legacyPrefixed = scanGemini({
    model: 'models/gemini-2.5-flash',
    tools: [{ type: 'google_search' }],
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: { type: 'object', properties: { ok: { type: 'boolean' } } },
    },
  });
  assert.ok(
    legacyPrefixed.artifacts[0].diagnostics.some(
      (d) => d.ruleId === 'GEMINI-INT-005' && d.classification === 'REJECT',
    ),
  );
});

test('Gemini Interactions 2026-05: rejects malformed response_format, legacy image_config, OpenAI text.format, Draft-7 tuple cycles, and flags undocumented keywords as UNKNOWN', () => {
  const malformedRf = scanGemini({
    model: 'gemini-3.8-flash',
    generation_config: { image_config: { aspect_ratio: '1:1' } },
    response_format: {
      schema: {
        type: 'object',
        properties: { ok: { type: 'boolean' } },
        patternProperties: { '^x-': { type: 'string' } },
      },
    },
  });
  const rfIds = malformedRf.artifacts[0].diagnostics.map((d) => `${d.ruleId}:${d.classification}`);
  assert.ok(rfIds.filter((x) => x === 'GEMINI-INT-001:REJECT').length === 2);
  assert.ok(rfIds.includes('GEMINI-INT-008:UNKNOWN'));

  const textFormat = scanGemini({
    model: 'gemini-3.8-flash',
    text: {
      format: {
        type: 'json_schema',
        name: 'Resp',
        strict: true,
        schema: { type: 'object', properties: { a: { type: 'string' } } },
      },
    },
  });
  assert.ok(
    textFormat.artifacts[0].diagnostics.some(
      (d) => d.ruleId === 'GEMINI-INT-001' && d.jsonPointer === '/text/format',
    ),
  );

  const tupleCycle = scanGemini({
    type: 'array',
    minItems: 1,
    items: [{ $ref: '#' }],
  });
  assert.ok(
    tupleCycle.artifacts[0].diagnostics.some(
      (d) => d.ruleId === 'GEMINI-INT-003' && d.classification === 'REJECT',
    ),
  );
});
