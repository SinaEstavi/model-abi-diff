import assert from 'node:assert/strict';
import test from 'node:test';
import { parseArtifactObject, scanArtifacts } from '../dist/index.js';

function scanOpenAi(raw, surface = 'openai-responses-strict', options = {}) {
  const artifact = parseArtifactObject(raw, 'test-openai.json');
  assert.ok(artifact, 'Expected artifact to parse');
  return scanArtifacts([artifact], { targets: [surface], ...options });
}

test('OpenAI strict: clean strict object schema produces zero diagnostics', () => {
  const report = scanOpenAi({
    type: 'object',
    additionalProperties: false,
    properties: {
      id: { type: 'string' },
      note: { type: ['string', 'null'] },
      status: { type: 'string', enum: ['open', 'closed'] },
    },
    required: ['id', 'note', 'status'],
  });

  assert.equal(report.summary.totalDiagnostics, 0);
});

test('OpenAI strict: rejects missing additionalProperties, dynamic additionalProperties, and incomplete required', () => {
  const report = scanOpenAi({
    type: 'object',
    properties: {
      id: { type: 'string' },
      optionalField: { type: 'string' },
      meta: {
        type: 'object',
        additionalProperties: { type: 'string' },
        properties: { tag: { type: 'string' } },
        required: ['tag'],
      },
    },
    required: ['id'],
  });

  const diags = report.artifacts[0].diagnostics;
  const addlRejects = diags.filter((d) => d.ruleId === 'OPENAI-RESP-001');
  const reqRejects = diags.filter((d) => d.ruleId === 'OPENAI-RESP-002');

  assert.equal(addlRejects.length, 2);
  assert.ok(addlRejects.every((d) => d.classification === 'REJECT'));
  assert.equal(reqRejects.length, 1);
  assert.equal(reqRejects[0].jsonPointer, '/required');
  assert.match(reqRejects[0].detail ?? '', /optionalField/);
  assert.match(reqRejects[0].detail ?? '', /meta/);
});

test('OpenAI strict: rejects non-object root, oneOf, and $ref with siblings while flagging default as UNKNOWN', () => {
  const report = scanOpenAi({
    type: 'array',
    items: {
      type: 'object',
      additionalProperties: false,
      properties: {
        choice: {
          oneOf: [{ type: 'string' }, { type: 'integer' }],
          default: 'a',
        },
        nested: {
          $ref: '#/$defs/Item',
          description: 'Sibling description disallowed in strict mode',
        },
      },
      required: ['choice', 'nested'],
    },
    $defs: {
      Item: {
        type: 'object',
        additionalProperties: false,
        properties: { name: { type: 'string' } },
        required: ['name'],
      },
    },
  });

  const diags = report.artifacts[0].diagnostics;
  const byId = new Map(diags.map((d) => [d.ruleId, d]));
  assert.equal(byId.get('OPENAI-RESP-003')?.classification, 'REJECT', 'Expected root object rejection');
  assert.equal(byId.get('OPENAI-RESP-004')?.classification, 'UNKNOWN', 'Expected default keyword UNKNOWN advisory');
  assert.equal(byId.get('OPENAI-RESP-004')?.lastVerified, '2026-12-24');
  assert.equal(byId.get('OPENAI-RESP-005')?.classification, 'REJECT', 'Expected oneOf rejection');
  assert.equal(byId.get('OPENAI-RESP-007')?.classification, 'REJECT', 'Expected $ref sibling rejection');
});

test('OpenAI strict: enforces official nesting depth boundary (> 10 levels triggers REJECT, 10 passes)', () => {
  function buildNested(levels) {
    let inner = { type: 'string' };
    for (let i = 0; i < levels; i += 1) {
      inner = {
        type: 'object',
        additionalProperties: false,
        properties: { [`l${i}`]: inner },
        required: [`l${i}`],
      };
    }
    return inner;
  }

  const depth6 = scanOpenAi(buildNested(6));
  assert.equal(depth6.summary.totalDiagnostics, 0, 'Depth 6 must pass under official 10-level limit');

  const depth10 = scanOpenAi(buildNested(10));
  assert.equal(
    depth10.artifacts[0].diagnostics.filter((d) => d.ruleId === 'OPENAI-RESP-006').length,
    0,
    'Depth 10 must pass',
  );

  const depth11 = scanOpenAi(buildNested(11));
  const depthDiags = depth11.artifacts[0].diagnostics.filter((d) => d.ruleId === 'OPENAI-RESP-006');
  assert.equal(depthDiags.length, 1);
  assert.equal(depthDiags[0].classification, 'REJECT');
  assert.match(depthDiags[0].detail ?? '', /11/);
  assert.equal(
    depthDiags[0].sourceUrl,
    'https://developers.openai.com/api/docs/guides/structured-outputs#objects-have-limitations-on-nesting-depth-and-size',
  );

  // Verify openai-chat-strict shares the 10-pass / 11-reject boundary and demotes non-strict tools to UNKNOWN
  assert.equal(scanOpenAi(buildNested(10), 'openai-chat-strict').summary.totalDiagnostics, 0);
  const chatDepth11 = scanOpenAi(buildNested(11), 'openai-chat-strict').artifacts[0].diagnostics.filter(
    (d) => d.ruleId === 'OPENAI-CHAT-006',
  );
  assert.equal(chatDepth11.length, 1);
  assert.equal(chatDepth11[0].classification, 'REJECT');

  const nonStrictDepth11Tool = scanOpenAi(
    {
      model: 'gpt-4o',
      tools: [{ type: 'function', function: { name: 'deep_tool', parameters: buildNested(11) } }],
    },
    'openai-chat-strict',
  );
  assert.equal(nonStrictDepth11Tool.summary.counts.REJECT, 0);
  assert.ok(
    nonStrictDepth11Tool.artifacts[0].diagnostics.some(
      (d) => d.ruleId === 'OPENAI-CHAT-006' && d.classification === 'UNKNOWN',
    ),
  );

  // Depth 11 reached across a memoized $ref chain (visited shallow at depth 2, then deep at depth 7 + 4)
  function nestLeaf(levels, leaf) {
    let cur = leaf;
    for (let i = 0; i < levels; i += 1) {
      cur = {
        type: 'object',
        additionalProperties: false,
        properties: { [`n${i}`]: cur },
        required: [`n${i}`],
      };
    }
    return cur;
  }
  const refDepth11 = scanOpenAi({
    type: 'object',
    additionalProperties: false,
    properties: {
      shallow: nestLeaf(1, { $ref: '#/$defs/Sub' }),
      deep: nestLeaf(6, { $ref: '#/$defs/Sub' }),
    },
    required: ['shallow', 'deep'],
    $defs: { Sub: nestLeaf(4, { type: 'string' }) },
  });
  assert.ok(
    refDepth11.artifacts[0].diagnostics.some(
      (d) => d.ruleId === 'OPENAI-RESP-006' && d.classification === 'REJECT' && /11/.test(d.detail ?? ''),
    ),
    'Expected memoized $ref chain reaching depth 11 to trigger OPENAI-RESP-006',
  );
});

test('OpenAI strict: separates unsupported limit REJECT keywords from nuanced UNKNOWN constraint diagnostics', () => {
  const report = scanOpenAi({
    type: 'object',
    additionalProperties: false,
    minProperties: 1,
    maxProperties: 10,
    properties: {
      code: { type: 'string', minLength: 3, maxLength: 10, pattern: '^[A-Z]+$' },
      amount: { type: 'number', minimum: 0, maximum: 100, multipleOf: 0.5 },
      when: { type: 'string', format: 'date-time' },
      tags: {
        type: 'array',
        items: { type: 'string' },
        uniqueItems: true,
        contains: { type: 'string' },
        minContains: 1,
        maxContains: 3,
      },
    },
    required: ['code', 'amount', 'when', 'tags'],
  });

  const diags = report.artifacts[0].diagnostics;
  assert.equal(report.summary.counts.REJECT, 6); // minProperties, maxProperties, uniqueItems, contains, minContains, maxContains
  assert.equal(report.summary.counts.SILENT_STRIP, 0);
  assert.equal(report.summary.counts.UNKNOWN, 7); // minLength, maxLength, pattern, minimum, maximum, multipleOf, format
  assert.ok(
    diags.some(
      (d) =>
        d.ruleId === 'OPENAI-RESP-008' &&
        d.classification === 'REJECT' &&
        d.jsonPointer === '/properties/tags/uniqueItems' &&
        d.lastVerified === '2026-12-24',
    ),
  );
  assert.ok(
    diags.some(
      (d) =>
        d.ruleId === 'OPENAI-RESP-008' &&
        d.classification === 'REJECT' &&
        d.jsonPointer === '/properties/tags/contains',
    ),
  );
  assert.ok(
    diags.some(
      (d) =>
        d.ruleId === 'OPENAI-RESP-009' &&
        d.classification === 'UNKNOWN' &&
        d.jsonPointer === '/properties/code/minLength' &&
        d.lastVerified === '2026-12-24',
    ),
  );
  assert.ok(diags.some((d) => d.classification === 'UNKNOWN' && d.jsonPointer === '/properties/code/pattern'));

  // Non-strict Chat tool demotes OPENAI-CHAT-008 unsupported limit keywords to UNKNOWN unless --assume-strict
  const nonStrictLimitTool = {
    model: 'gpt-4o',
    tools: [
      {
        type: 'function',
        function: {
          name: 'tag_items',
          parameters: {
            type: 'object',
            additionalProperties: false,
            properties: {
              tags: { type: 'array', items: { type: 'string' }, uniqueItems: true },
            },
            required: ['tags'],
          },
        },
      },
    ],
  };
  const chatLimitDefault = scanOpenAi(nonStrictLimitTool, 'openai-chat-strict');
  assert.equal(chatLimitDefault.summary.counts.REJECT, 0);
  assert.ok(
    chatLimitDefault.artifacts[0].diagnostics.some(
      (d) => d.ruleId === 'OPENAI-CHAT-008' && d.classification === 'UNKNOWN',
    ),
  );
  const chatLimitAssumed = scanOpenAi(nonStrictLimitTool, 'openai-chat-strict', { assumeStrict: true });
  assert.ok(
    chatLimitAssumed.artifacts[0].diagnostics.some(
      (d) => d.ruleId === 'OPENAI-CHAT-008' && d.classification === 'REJECT',
    ),
  );
});

test('OpenAI Responses & Chat: clean structured output requests pass with zero diagnostics (no noisy refusal_handling key required)', () => {
  const chatReq = {
    model: 'gpt-5',
    response_format: {
      type: 'json_schema',
      json_schema: {
        name: 'Answer',
        strict: true,
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: { answer: { type: 'string' } },
          required: ['answer'],
        },
      },
    },
  };
  assert.equal(scanOpenAi(chatReq, 'openai-responses-strict').summary.totalDiagnostics, 0);
  assert.equal(scanOpenAi(chatReq, 'openai-chat-strict').summary.totalDiagnostics, 0);

  const responsesReq = {
    model: 'gpt-5',
    text: {
      format: {
        type: 'json_schema',
        name: 'Answer',
        strict: true,
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: { answer: { type: 'string' } },
          required: ['answer'],
        },
      },
    },
  };
  assert.equal(scanOpenAi(responsesReq, 'openai-responses-strict').summary.totalDiagnostics, 0);
});

test('OpenAI strict: enforces official > 5,000 properties, > 1,000 enum values, > 120,000 string chars, and > 250-value single string enum > 15,000 chars limits as UNKNOWN', () => {
  const LIMITS_URL =
    'https://developers.openai.com/api/docs/guides/structured-outputs#objects-have-limitations-on-nesting-depth-and-size';

  const makeProps = (count) => {
    const properties = {};
    const required = [];
    for (let i = 0; i < count; i += 1) {
      const k = `p${i}`;
      properties[k] = { type: 'string' };
      required.push(k);
    }
    return { type: 'object', additionalProperties: false, properties, required };
  };
  assert.equal(scanOpenAi(makeProps(5_000)).summary.totalDiagnostics, 0, '5,000 properties must pass');
  const overProps = scanOpenAi(makeProps(5_001));
  assert.equal(overProps.summary.counts.REJECT, 0);
  assert.ok(
    overProps.artifacts[0].diagnostics.some(
      (d) =>
        d.ruleId === 'OPENAI-RESP-011' &&
        d.classification === 'UNKNOWN' &&
        d.sourceUrl === LIMITS_URL,
    ),
    'Expected 5,001 properties to emit OPENAI-RESP-011',
  );

  const makeEnum = (count) => ({
    type: 'object',
    additionalProperties: false,
    properties: {
      code: { type: 'string', enum: Array.from({ length: count }, (_, i) => `v${i}`) },
    },
    required: ['code'],
  });
  assert.equal(scanOpenAi(makeEnum(1_000)).summary.totalDiagnostics, 0, '1,000 enum values must pass');
  const overEnums = scanOpenAi(makeEnum(1_001));
  assert.equal(overEnums.summary.counts.REJECT, 0);
  assert.ok(
    overEnums.artifacts[0].diagnostics.some(
      (d) => d.ruleId === 'OPENAI-RESP-011' && d.classification === 'UNKNOWN',
    ),
    'Expected 1,001 enum values to emit OPENAI-RESP-011',
  );

  // Property name "s" (1 char) + const string (target - 1 chars) = exact totalStringChars boundary
  const makeChars = (totalChars) => ({
    type: 'object',
    additionalProperties: false,
    properties: { s: { type: 'string', const: 'a'.repeat(totalChars - 1) } },
    required: ['s'],
  });
  assert.equal(
    scanOpenAi(makeChars(120_000)).summary.totalDiagnostics,
    0,
    '120,000 total string chars must pass',
  );
  const overStringChars = scanOpenAi(makeChars(120_001));
  assert.equal(overStringChars.summary.counts.REJECT, 0);
  assert.ok(
    overStringChars.artifacts[0].diagnostics.some(
      (d) => d.ruleId === 'OPENAI-RESP-011' && d.classification === 'UNKNOWN',
    ),
    'Expected > 120,000 total string chars to emit OPENAI-RESP-011',
  );

  // Single large string enum rule: > 250 values in one enum property => combined string length <= 15,000 chars
  const buildStringEnumValues = (count, totalChars) => {
    const baseLen = Math.floor(totalChars / count);
    const remainder = totalChars % count;
    return Array.from({ length: count }, (_, i) => {
      const targetLen = baseLen + (i < remainder ? 1 : 0);
      const prefix = `v${i}_`;
      assert.ok(targetLen >= prefix.length, 'targetLen must accommodate unique prefix');
      return prefix + 'x'.repeat(targetLen - prefix.length);
    });
  };
  const makeSizedStringEnum = (count, totalChars) => ({
    type: 'object',
    additionalProperties: false,
    properties: {
      code: { type: 'string', enum: buildStringEnumValues(count, totalChars) },
    },
    required: ['code'],
  });

  assert.equal(
    scanOpenAi(makeSizedStringEnum(251, 15_000)).summary.totalDiagnostics,
    0,
    'Single 251-value string enum with exact 15,000 combined chars must pass',
  );

  const overSingleLargeEnum = scanOpenAi(makeSizedStringEnum(251, 15_001));
  assert.equal(overSingleLargeEnum.summary.counts.REJECT, 0);
  const singleEnumDiags = overSingleLargeEnum.artifacts[0].diagnostics.filter(
    (d) => d.ruleId === 'OPENAI-RESP-011' && d.classification === 'UNKNOWN',
  );
  assert.equal(singleEnumDiags.length, 1);
  assert.equal(singleEnumDiags[0].jsonPointer, '/properties/code/enum');
  assert.equal(singleEnumDiags[0].sourceUrl, LIMITS_URL);
  assert.match(singleEnumDiags[0].detail ?? '', /251/);
  assert.match(singleEnumDiags[0].detail ?? '', /15001/);

  // Same check on openai-chat-strict
  assert.ok(
    scanOpenAi(makeSizedStringEnum(251, 15_001), 'openai-chat-strict').artifacts[0].diagnostics.some(
      (d) => d.ruleId === 'OPENAI-CHAT-011' && d.jsonPointer === '/properties/code/enum',
    ),
    'Expected openai-chat-strict to emit OPENAI-CHAT-011 for oversized single string enum',
  );

  // 250 values with > 15,000 chars is NOT subject to the > 250 single-enum cap (only the 120,000 aggregate cap)
  assert.equal(
    scanOpenAi(makeSizedStringEnum(250, 15_001)).summary.totalDiagnostics,
    0,
    'Single 250-value string enum with 15,001 chars must pass',
  );

  // Two separate 251-value string enums each <= 15,000 chars (combined 20,000 > 15,000) must BOTH pass
  const twoSeparateEnums = {
    type: 'object',
    additionalProperties: false,
    properties: {
      first: { type: 'string', enum: buildStringEnumValues(251, 10_000) },
      second: { type: 'string', enum: buildStringEnumValues(251, 10_000) },
    },
    required: ['first', 'second'],
  };
  assert.equal(
    scanOpenAi(twoSeparateEnums).summary.totalDiagnostics,
    0,
    'Per-enum 15,000 char cap must not falsely aggregate across separate enum properties',
  );

  // Numeric-only enum with 251 values must pass
  const numericEnum = {
    type: 'object',
    additionalProperties: false,
    properties: {
      bucket: { type: 'integer', enum: Array.from({ length: 251 }, (_, i) => i) },
    },
    required: ['bucket'],
  };
  assert.equal(scanOpenAi(numericEnum).summary.totalDiagnostics, 0);

  // Mixed enum with 1 long string (15,001 chars) + 250 integers has only 1 string value -> must NOT false-flag
  const mixedEnum = {
    type: 'object',
    additionalProperties: false,
    properties: {
      mixed: { enum: ['a'.repeat(15_001), ...Array.from({ length: 250 }, (_, i) => i)] },
    },
    required: ['mixed'],
  };
  assert.equal(
    scanOpenAi(mixedEnum).summary.totalDiagnostics,
    0,
    'Mixed enum with 1 string + 250 integers must not trigger > 250 string enum rule',
  );

  // Nullable strict enum (type: ["string", "null"]): 250 strings + null passes; 251 strings + null flags
  const nullable250 = {
    type: 'object',
    additionalProperties: false,
    properties: {
      opt: { type: ['string', 'null'], enum: [...buildStringEnumValues(250, 15_001), null] },
    },
    required: ['opt'],
  };
  assert.equal(
    scanOpenAi(nullable250).summary.totalDiagnostics,
    0,
    'Nullable enum with 250 string values + null must pass',
  );

  const nullable251 = {
    type: 'object',
    additionalProperties: false,
    properties: {
      opt: { type: ['string', 'null'], enum: [...buildStringEnumValues(251, 15_001), null] },
    },
    required: ['opt'],
  };
  const nullable251Diags = scanOpenAi(nullable251).artifacts[0].diagnostics.filter(
    (d) => d.ruleId === 'OPENAI-RESP-011' && d.jsonPointer === '/properties/opt/enum',
  );
  assert.equal(nullable251Diags.length, 1);
  assert.match(nullable251Diags[0].detail ?? '', /251 string values/);

  // Single large string enum inside $defs and inside Responses text.format.schema emits canonical pointer
  const defLargeEnum = scanOpenAi({
    type: 'object',
    additionalProperties: false,
    properties: { code: { $ref: '#/$defs/Code' } },
    required: ['code'],
    $defs: { Code: { type: 'string', enum: buildStringEnumValues(251, 15_001) } },
  });
  assert.ok(
    defLargeEnum.artifacts[0].diagnostics.some(
      (d) => d.ruleId === 'OPENAI-RESP-011' && d.jsonPointer === '/$defs/Code/enum',
    ),
  );

  const responsesLargeEnum = scanOpenAi({
    model: 'gpt-5',
    text: {
      format: {
        type: 'json_schema',
        name: 'BigEnum',
        strict: true,
        schema: makeSizedStringEnum(251, 15_001),
      },
    },
  });
  assert.ok(
    responsesLargeEnum.artifacts[0].diagnostics.some(
      (d) => d.ruleId === 'OPENAI-RESP-011' && d.jsonPointer === '/text/format/schema/properties/code/enum',
    ),
  );

  // Aggregate totalStringChars combining ALL FOUR official sources (property names + $defs names + enum values + const)
  const makeAllFourStringSources = (extra) => {
    const longProp = 'p'.repeat(29_997); // + 'p' + 'e' + 'c' = 30,000 property name chars
    const longDef = `D${'d'.repeat(29_999)}`; // 30,000 definition name chars
    return {
      type: 'object',
      additionalProperties: false,
      properties: {
        [longProp]: { type: 'string' },
        p: { $ref: `#/$defs/${longDef}` },
        e: { type: 'string', enum: Array.from({ length: 10 }, (_, i) => `${i}${'e'.repeat(2_999)}`) }, // 30,000 enum chars
        c: { type: 'string', const: 'z'.repeat(30_000 + extra) }, // 30,000 + extra const chars
      },
      required: [longProp, 'p', 'e', 'c'],
      $defs: { [longDef]: { type: 'string' } },
    };
  };
  assert.equal(
    scanOpenAi(makeAllFourStringSources(0)).summary.totalDiagnostics,
    0,
    'Exact 120,000 combined chars across props + $defs + enum + const must pass',
  );
  assert.ok(
    scanOpenAi(makeAllFourStringSources(1)).artifacts[0].diagnostics.some(
      (d) => d.ruleId === 'OPENAI-RESP-011' && /120001/.test(d.detail ?? ''),
    ),
    '120,001 combined chars across props + $defs + enum + const must emit OPENAI-RESP-011',
  );

  // Nested 5,000 / 5,001 properties across child objects & 1,000 / 1,001 enums split across 5 properties
  const makeNestedProps = (total) => {
    const properties = {};
    const required = [];
    const buckets = 10;
    const rem = total - buckets;
    const per = Math.floor(rem / buckets);
    const mod = rem % buckets;
    for (let b = 0; b < buckets; b += 1) {
      const bName = `b${b}`;
      const subProps = {};
      const subReq = [];
      const cnt = per + (b < mod ? 1 : 0);
      for (let i = 0; i < cnt; i += 1) {
        const k = `k${i}`;
        subProps[k] = { type: 'string' };
        subReq.push(k);
      }
      properties[bName] = { type: 'object', additionalProperties: false, properties: subProps, required: subReq };
      required.push(bName);
    }
    return { type: 'object', additionalProperties: false, properties, required };
  };
  assert.equal(scanOpenAi(makeNestedProps(5_000)).summary.totalDiagnostics, 0);
  assert.ok(
    scanOpenAi(makeNestedProps(5_001)).artifacts[0].diagnostics.some((d) => d.ruleId === 'OPENAI-RESP-011'),
  );

  const makeSplitEnums = (total) => {
    const properties = {};
    const required = [];
    for (let b = 0; b < 5; b += 1) {
      const cnt = Math.floor(total / 5) + (b < total % 5 ? 1 : 0);
      const name = `e${b}`;
      properties[name] = { type: 'string', enum: Array.from({ length: cnt }, (_, i) => `v${i}`) };
      required.push(name);
    }
    return { type: 'object', additionalProperties: false, properties, required };
  };
  assert.equal(scanOpenAi(makeSplitEnums(1_000)).summary.totalDiagnostics, 0);
  assert.ok(
    scanOpenAi(makeSplitEnums(1_001)).artifacts[0].diagnostics.some((d) => d.ruleId === 'OPENAI-RESP-011'),
  );
});

test('OpenAI Chat vs Responses non-strict tool handling: Chat tools & MCP demote to UNKNOWN without strict: true, Responses & response_format stay REJECT', () => {
  const nonStrictChatReq = {
    model: 'gpt-4o',
    tools: [
      {
        type: 'function',
        function: {
          name: 'search_items',
          parameters: {
            type: 'object',
            properties: {
              query: { type: 'string' },
              limit: { type: 'integer', default: 10 },
            },
            required: ['query'],
          },
        },
      },
    ],
  };

  const chatDefault = scanOpenAi(nonStrictChatReq, 'openai-chat-strict');
  assert.equal(chatDefault.summary.counts.REJECT, 0, 'Non-strict Chat tool must not REJECT by default');
  assert.ok(
    chatDefault.artifacts[0].diagnostics.some(
      (d) => d.ruleId === 'OPENAI-CHAT-001' && d.classification === 'UNKNOWN',
    ),
  );
  assert.ok(
    chatDefault.artifacts[0].diagnostics.some(
      (d) => d.ruleId === 'OPENAI-CHAT-002' && d.classification === 'UNKNOWN',
    ),
  );
  assert.ok(
    chatDefault.artifacts[0].diagnostics.some(
      (d) => d.ruleId === 'OPENAI-CHAT-004' && d.classification === 'UNKNOWN',
    ),
  );

  const chatAssumeStrict = scanOpenAi(nonStrictChatReq, 'openai-chat-strict', {
    assumeStrict: true,
  });
  assert.equal(chatAssumeStrict.summary.counts.REJECT, 2, 'Expected --assume-strict to enforce REJECT on 001 and 002');
  assert.ok(
    chatAssumeStrict.artifacts[0].diagnostics.some(
      (d) => d.ruleId === 'OPENAI-CHAT-004' && d.classification === 'UNKNOWN',
    ),
    'Expected default keyword to remain UNKNOWN even under --assume-strict',
  );

  // Explicit strict: true on Chat tool must REJECT
  const strictChatReq = {
    model: 'gpt-4o',
    tools: [
      {
        type: 'function',
        function: {
          name: 'strict_items',
          strict: true,
          parameters: {
            type: 'object',
            properties: { query: { type: 'string' } },
          },
        },
      },
    ],
  };
  assert.ok(scanOpenAi(strictChatReq, 'openai-chat-strict').summary.counts.REJECT >= 2);

  // Explicit response_format on Chat stays REJECT even when strict is omitted
  const explicitRfReq = {
    model: 'gpt-4o',
    response_format: {
      type: 'json_schema',
      json_schema: {
        name: 'Out',
        schema: {
          type: 'object',
          properties: { ok: { type: 'boolean' } },
        },
      },
    },
  };
  assert.ok(scanOpenAi(explicitRfReq, 'openai-chat-strict').summary.counts.REJECT >= 2);

  // MCP tools/list manifest: demoted on openai-chat-strict, stays REJECT on openai-responses-strict
  const mcpManifest = {
    tools: [
      {
        name: 'lookup',
        inputSchema: {
          type: 'object',
          properties: { id: { type: 'string' }, limit: { type: 'integer', default: 5 } },
          required: ['id'],
        },
      },
    ],
  };
  assert.equal(scanOpenAi(mcpManifest, 'openai-chat-strict').summary.counts.REJECT, 0);
  assert.equal(scanOpenAi(mcpManifest, 'openai-chat-strict', { assumeStrict: true }).summary.counts.REJECT, 2);
  assert.equal(scanOpenAi(mcpManifest, 'openai-responses-strict').summary.counts.REJECT, 2);

  // Non-strict Chat tool with undeclared required key keeps REJECT while optional properties demote to UNKNOWN
  const invalidRequiredChatTool = {
    model: 'gpt-4o',
    tools: [
      {
        type: 'function',
        function: {
          name: 'bad_req_tool',
          parameters: {
            type: 'object',
            additionalProperties: false,
            properties: {
              query: { type: 'string' },
              optional_limit: { type: 'integer' },
            },
            required: ['query', 'typo_undeclared'],
          },
        },
      },
    ],
  };
  const badReqDiags = scanOpenAi(invalidRequiredChatTool, 'openai-chat-strict').artifacts[0].diagnostics;
  assert.ok(
    badReqDiags.some(
      (d) =>
        d.ruleId === 'OPENAI-CHAT-002' &&
        d.classification === 'REJECT' &&
        (d.detail ?? '').includes('typo_undeclared'),
    ),
    'Undeclared required key on non-strict Chat tool must remain REJECT',
  );
  assert.ok(
    badReqDiags.some(
      (d) =>
        d.ruleId === 'OPENAI-CHAT-002' &&
        d.classification === 'UNKNOWN' &&
        (d.detail ?? '').includes('optional_limit'),
    ),
    'Optional property omitted from required on non-strict Chat tool must demote to UNKNOWN',
  );

  // Hybrid Chat request: explicit strict: false stays skipped even with --assume-strict
  const hybridChat = {
    model: 'gpt-4o',
    tools: [
      {
        type: 'function',
        function: {
          name: 'explicit_false',
          strict: false,
          parameters: { type: 'object', properties: { a: { type: 'string' } } },
        },
      },
      {
        type: 'function',
        function: {
          name: 'omitted_strict',
          parameters: { type: 'object', properties: { b: { type: 'string' } } },
        },
      },
      {
        type: 'function',
        function: {
          name: 'explicit_true',
          strict: true,
          parameters: { type: 'object', properties: { c: { type: 'string' } } },
        },
      },
    ],
  };
  const hybridDefault = scanOpenAi(hybridChat, 'openai-chat-strict');
  assert.equal(hybridDefault.summary.counts.REJECT, 2);
  assert.equal(hybridDefault.summary.counts.UNKNOWN, 2);
  assert.ok(
    hybridDefault.artifacts[0].diagnostics.every((d) => !d.jsonPointer.startsWith('/tools/0/')),
    'Explicit strict: false tool must not emit diagnostics',
  );

  const hybridAssumed = scanOpenAi(hybridChat, 'openai-chat-strict', { assumeStrict: true });
  assert.equal(hybridAssumed.summary.counts.REJECT, 4);
  assert.equal(hybridAssumed.summary.counts.UNKNOWN, 0);
  assert.ok(
    hybridAssumed.artifacts[0].diagnostics.every((d) => !d.jsonPointer.startsWith('/tools/0/')),
    'Explicit strict: false must remain opted out even when --assume-strict is passed',
  );
});

test('OpenAI Chat strict: flags Responses reasoning object and reasoning_effort + forced tool_choice conflict', () => {
  const report = scanOpenAi(
    {
      model: 'o3',
      reasoning: { effort: 'high' },
      reasoning_effort: 'high',
      temperature: 0.2,
      tool_choice: 'required',
      tools: [
        {
          type: 'function',
          function: {
            name: 'fetch_price',
            strict: true,
            parameters: {
              type: 'object',
              additionalProperties: false,
              properties: { ticker: { type: 'string' } },
              required: ['ticker'],
            },
          },
        },
      ],
    },
    'openai-chat-strict',
  );

  const ids = new Set(report.artifacts[0].diagnostics.map((d) => d.ruleId));
  assert.ok(ids.has('OPENAI-CHAT-012'), 'Expected Responses reasoning object rejection');
  assert.ok(ids.has('OPENAI-CHAT-013'), 'Expected reasoning + forced tool_choice + temperature rejection');
});

test('OpenAI strict: allows root $ref chains with $schema/$defs and respects explicit strict: false opt-out', () => {
  const rootRefReport = scanOpenAi({
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $ref: '#/$defs/Alias',
    $defs: {
      Alias: { $ref: '#/$defs/Order' },
      Order: {
        type: 'object',
        additionalProperties: false,
        properties: { id: { type: 'string' } },
        required: ['id'],
      },
    },
  });
  assert.equal(rootRefReport.summary.totalDiagnostics, 0);

  const nonStrictToolReport = scanOpenAi(
    {
      model: 'gpt-4o',
      tools: [
        {
          type: 'function',
          function: {
            name: 'legacy_tool',
            strict: false,
            parameters: {
              type: 'object',
              properties: { optional_arg: { type: 'string' } },
            },
          },
        },
      ],
    },
    'openai-chat-strict',
  );
  assert.equal(nonStrictToolReport.summary.totalDiagnostics, 0);
});

test('OpenAI strict: rejects extra required keys, unsupported strict keywords, and non-OpenAI envelopes', () => {
  const schemaReport = scanOpenAi({
    type: 'object',
    additionalProperties: false,
    properties: { a: { type: 'string' } },
    required: ['a', 'ghost_key'],
    patternProperties: { '^x-': { type: 'string' } },
    dependentRequired: { a: ['ghost_key'] },
    allOf: [{ type: 'object', additionalProperties: false, properties: {}, required: [] }],
    not: { type: 'null' },
  });
  const schemaIds = new Set(schemaReport.artifacts[0].diagnostics.map((d) => d.ruleId));
  assert.ok(schemaIds.has('OPENAI-RESP-002'), 'Expected extra required key rejection');
  assert.ok(schemaIds.has('OPENAI-RESP-014'), 'Expected unsupported strict keywords rejection');

  const envReport = scanOpenAi({
    model: 'claude-sonnet-4-5',
    response_mime_type: 'application/json',
    output_config: {
      format: {
        type: 'json_schema',
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: { ok: { type: 'boolean' } },
          required: ['ok'],
        },
      },
    },
  });
  const envRejects = envReport.artifacts[0].diagnostics.filter((d) => d.ruleId === 'OPENAI-RESP-015');
  assert.equal(envRejects.length, 2);
  assert.ok(envRejects.every((d) => d.classification === 'REJECT'));
});
