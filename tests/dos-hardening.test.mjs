import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ALL_API_SURFACES,
  analyzeSchemaComplexity,
  evaluateAnthropic,
  evaluateArtifact,
  evaluateGemini,
  evaluateOpenAi,
  parseArtifactObject,
  resolveLocalRef,
  walkSchemaNodes,
} from '../dist/index.js';
import { formatJsonPreview } from '../dist/json-pointer.js';

function artifactFor(schema) {
  const artifact = parseArtifactObject(schema, 'limits.schema.json');
  assert.ok(artifact);
  return artifact;
}

function checkTruncation(schema) {
  const report = evaluateArtifact(artifactFor(schema), ALL_API_SURFACES);
  assert.equal(report.schemas[0].metrics.truncated, true);
  const warnings = report.diagnostics.filter((d) => d.ruleId.endsWith('-TRUNCATED'));
  assert.deepEqual(warnings.map((d) => d.apiSurface), ALL_API_SURFACES);
  for (const warning of warnings) assert.equal(warning.classification, 'UNKNOWN');
}

test('physical and logical depth limits cover combinators that do not increase schema depth', () => {
  let schema = { type: 'string' };
  for (let i = 0; i < 2048; i++) schema = { allOf: [schema] };
  let count = 0;
  assert.equal(walkSchemaNodes(schema, '', () => count++), true);
  assert.equal(count, 512);
  checkTruncation({ type: 'object', allOf: [schema] });
});

test('a physical-only depth cutoff warns even when provider callers supply no metrics', () => {
  let schema = { type: 'object' };
  // The logical DFS does not follow "not".
  for (let i = 0; i < 600; i++) schema = { not: schema };
  schema.type = 'object';
  checkTruncation(schema);
  const artifact = artifactFor(schema);
  for (const [evaluate, surface] of [
    [evaluateOpenAi, 'openai-responses-strict'],
    [evaluateAnthropic, 'anthropic-messages-output-config'],
    [evaluateGemini, 'gemini-interactions-2026-05'],
  ]) {
    const diagnostics = evaluate(artifact, surface, new Map());
    assert.ok(diagnostics.some((d) => d.ruleId.endsWith('-TRUNCATED') && d.classification === 'UNKNOWN'));
  }
});

test('physical walk includes the root in its 50,000-node budget independently of DFS visits', () => {
  const patternProperties = Object.create(null);
  for (let i = 0; i < 49_999; i++) patternProperties[i] = {};
  const schema = { type: 'object', patternProperties };
  assert.equal(analyzeSchemaComplexity(schema).truncated, false);
  patternProperties.extra = {};
  let visits = 0;
  assert.equal(walkSchemaNodes(schema, '', () => visits++), true);
  assert.equal(visits, 50_000);
  assert.equal(analyzeSchemaComplexity(schema).truncated, true);
});

// Each level doubles the escape proof work but adds only three physical nodes.
// The ordinary logical DFS can memoize the acyclic references.
function diamond(levels, copies = 1) {
  const $defs = { leaf: { type: 'string' } };
  let ref = '#/$defs/leaf';
  for (let i = 0; i < levels; i++) {
    $defs['d' + i] = { allOf: [{ $ref: ref }, { $ref: ref }] };
    ref = '#/$defs/d' + i;
  }
  const allOf = Array.from({ length: copies }, () => ({ anyOf: [{ $ref: ref }] }));
  return { type: 'object', $defs, allOf };
}

test('diamond $refs hit the per-branch escape budget unless a direct escape exists', () => {
  assert.equal(analyzeSchemaComplexity(diamond(10)).truncated, false);
  const schema = diamond(24);
  checkTruncation(schema);
  schema.allOf[0].anyOf.push({ type: 'null' });
  assert.equal(analyzeSchemaComplexity(schema).truncated, false);
});

test('escape proofs share the 32,768-step budget within one analysis only', () => {
  // 2,046 steps per proof, each below the 4,096-step branch limit.
  assert.equal(analyzeSchemaComplexity(diamond(9, 17)).truncated, true);
  assert.equal(analyzeSchemaComplexity(diamond(9, 16)).truncated, false);
});

test('long reference chains truncate even at shallow physical and logical nesting', () => {
  const $defs = { leaf: { type: 'boolean' } };
  let ref = '#/$defs/leaf';
  for (let i = 0; i < 600; i++) {
    $defs['r' + i] = { $ref: ref };
    ref = '#/$defs/r' + i;
  }
  const schema = { type: 'object', $defs, anyOf: [{ $ref: ref }] };
  assert.equal(walkSchemaNodes(schema, '', () => {}), false);
  checkTruncation(schema);
});

test('local pointers reject inherited keys and still resolve explicitly declared JSON keys', () => {
  for (const key of ['__proto__', 'constructor', 'toString']) {
    const ref = '#/$defs/' + key;
    const target = { type: 'string' };
    const own = { [key]: target };
    assert.equal(resolveLocalRef({ $defs: {} }, ref), null);
    assert.equal(resolveLocalRef({ $defs: Object.create(own) }, ref), null);
    assert.equal(resolveLocalRef({ $defs: own }, ref).target, target);
  }
});

test('escape analysis ignores inherited const values and inherited property schemas', () => {
  const bounded = (branch) =>
    analyzeSchemaComplexity({ anyOf: [{ $ref: '#' }, branch] }).cycles[0].bounded;
  assert.equal(bounded(Object.create({ const: 'ok' })), false);
  assert.equal(bounded({ const: 'ok' }), true);
  const properties = Object.create({ constructor: { $ref: '#' } });
  assert.equal(bounded({ type: 'object', properties, required: ['constructor'] }), true);
});

test('multi-KB schema values produce bounded diagnostic details across providers', () => {
  const data = 'x'.repeat(8192);
  const schema = {
    type: 'object',
    additionalProperties: { description: data },
    default: data,
    contains: { title: data },
  };
  const { diagnostics } = evaluateArtifact(artifactFor(schema), ALL_API_SURFACES);
  for (const [prefix, key, count] of [
    ['Observed additionalProperties: ', 'additionalProperties', 4],
    ['Found default value: ', 'default', 2],
    ['Keyword "contains": ', 'contains', 2],
  ]) {
    const matches = diagnostics.filter((d) => d.detail?.startsWith(prefix));
    assert.equal(matches.length, count);
    const preview = formatJsonPreview(schema[key]);
    assert.ok(preview.length <= 240 && preview.endsWith('…'));
    for (const { detail } of matches) {
      assert.ok(detail.startsWith(prefix + preview));
      assert.ok(detail.length <= 300);
    }
  }
});

test('preview preserves compact JSON, shared subtrees, and exact-fit values', () => {
  const shared = { 'a"b': ['\n', '🌐', null, true, -0, 1.5] };
  const value = { shared, again: shared, omitted: undefined, array: [undefined, NaN] };
  const json = JSON.stringify(value);
  assert.equal(formatJsonPreview(value), json);
  assert.equal(formatJsonPreview(value, json.length), json);
});

test('preview counts the ellipsis and never splits UTF-16 pairs in keys or values', () => {
  for (const value of ['🌐'.repeat(1024), { ['🌐'.repeat(1024)]: 1 }, ['a🌐b'.repeat(1024)]]) {
    assert.equal(formatJsonPreview(value, 0), '');
    for (let limit = 1; limit <= 32; limit++) {
      const preview = formatJsonPreview(value, limit);
      assert.ok(preview.length <= limit);
      assert.ok(preview.endsWith('…'));
      assert.ok(preview.isWellFormed());
    }
  }
});

test('preview stops before unrelated values, cycles and deeply nested descendants', () => {
  const long = 'x'.repeat(1024);
  const fail = () => assert.fail('preview read a value past its budget');
  const object = { first: long };
  const array = [long];
  Object.defineProperty(object, 'next', { enumerable: true, get: fail });
  Object.defineProperty(array, 1, { enumerable: true, get: fail });
  const cycle = {};
  cycle.self = cycle;
  let deep = {};
  for (let i = 0; i < 10_000; i++) deep = [deep];
  for (const value of [object, array, cycle, deep]) {
    const preview = formatJsonPreview(value);
    assert.ok(preview.length <= 240 && preview.endsWith('…'));
  }
  assert.ok(formatJsonPreview(deep).length < 20);
});
