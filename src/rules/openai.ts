import { formatJsonPreview, isJsonObject, isStringArray, joinPointer, resolveLocalRef } from '../json-pointer.js';
import { isObjectSchemaNode, walkSchemaNodes } from '../complexity.js';
import type {
  Classification,
  ComplexityMetrics,
  Diagnostic,
  EvaluateOptions,
  ParsedArtifact,
  RuleMetadata,
} from '../types.js';

export type OpenAiSurface = 'openai-responses-strict' | 'openai-chat-strict';

const LAST_VERIFIED = '2026-12-08';
/** Date the rules on OpenAI strict schema limits and "default" were corrected against upstream docs and issue reports. */
const CORRECTED = '2026-12-24';
const STRUCTURED_OUTPUTS_URL = 'https://platform.openai.com/docs/guides/structured-outputs';
const STRUCTURED_OUTPUTS_LIMITS_URL =
  'https://developers.openai.com/api/docs/guides/structured-outputs#objects-have-limitations-on-nesting-depth-and-size';
const FUNCTION_CALLING_URL = 'https://platform.openai.com/docs/guides/function-calling';
const REASONING_URL = 'https://platform.openai.com/docs/guides/reasoning';

const OPENAI_MAX_NESTING_DEPTH = 10;
const OPENAI_MAX_TOTAL_PROPERTIES = 5_000;
const OPENAI_MAX_TOTAL_ENUM_VALUES = 1_000;
const OPENAI_MAX_TOTAL_STRING_CHARS = 120_000;
const OPENAI_LARGE_ENUM_VALUE_THRESHOLD = 250;
const OPENAI_LARGE_ENUM_MAX_STRING_CHARS = 15_000;

/** The API rejects these keywords in strict schemas with HTTP 400. */
const UNSUPPORTED_LIMIT_KEYWORDS = [
  'minProperties',
  'maxProperties',
  'uniqueItems',
  'contains',
  'minContains',
  'maxContains',
] as const;

/** Documented as supported, but not for fine-tuned models. */
const NUANCED_CONSTRAINT_KEYWORDS = [
  'minLength',
  'maxLength',
  'pattern',
  'format',
  'minimum',
  'maximum',
  'multipleOf',
] as const;

const UNSUPPORTED_STRICT_KEYWORDS = [
  'allOf',
  'not',
  'patternProperties',
  'if',
  'then',
  'else',
  'dependentRequired',
  'dependentSchemas',
  'propertyNames',
] as const;

const ROOT_REF_ALLOWED_SIBLINGS = new Set(['$schema', '$defs', 'definitions']);

function buildCommonRules(surface: OpenAiSurface): readonly RuleMetadata[] {
  const prefix = surface === 'openai-responses-strict' ? 'OPENAI-RESP' : 'OPENAI-CHAT';
  const surfaceLabel =
    surface === 'openai-responses-strict'
      ? 'OpenAI Responses API (strict: true)'
      : 'OpenAI Chat Completions API (strict: true)';

  return [
    {
      id: `${prefix}-001`,
      provider: 'openai',
      apiSurface: surface,
      modelFamily: 'gpt-4o / gpt-5 / o-series',
      classification: 'REJECT',
      sourceUrl: STRUCTURED_OUTPUTS_URL,
      lastVerified: LAST_VERIFIED,
      message: `Static heuristic: ${surfaceLabel} requires "additionalProperties": false on every object schema node.`,
      suggestion: 'Set "additionalProperties": false on this object node (dynamic dictionary maps are not allowed in strict mode).',
    },
    {
      id: `${prefix}-002`,
      provider: 'openai',
      apiSurface: surface,
      modelFamily: 'gpt-4o / gpt-5 / o-series',
      classification: 'REJECT',
      sourceUrl: STRUCTURED_OUTPUTS_URL,
      lastVerified: LAST_VERIFIED,
      message: `Static heuristic: ${surfaceLabel} requires every key in "properties" to be listed in "required" and rejects undeclared keys in "required".`,
      suggestion: 'Add all property keys to "required" and model optional fields as nullable (e.g. "type": ["string", "null"] or "anyOf": [..., { "type": "null" }]).',
    },
    {
      id: `${prefix}-003`,
      provider: 'openai',
      apiSurface: surface,
      modelFamily: 'gpt-4o / gpt-5 / o-series',
      classification: 'REJECT',
      sourceUrl: STRUCTURED_OUTPUTS_URL,
      lastVerified: LAST_VERIFIED,
      message: `Static heuristic: ${surfaceLabel} requires the root schema to be an object ("type": "object").`,
      suggestion: 'Wrap top-level arrays, primitives, or unions inside a root object property (e.g. { "type": "object", "properties": { "result": ... } }).',
    },
    {
      id: `${prefix}-004`,
      provider: 'openai',
      apiSurface: surface,
      modelFamily: 'gpt-4o / gpt-5 / o-series',
      classification: 'UNKNOWN',
      sourceUrl: STRUCTURED_OUTPUTS_URL,
      lastVerified: CORRECTED,
      message: `Static heuristic: The documentation of ${surfaceLabel} does not mention "default". OpenAI's own API has been seen to accept it, and Azure has been reported to refuse it.`,
      suggestion: 'Strict mode wants every field in the answer, so a default never applies. Remove "default" and fill the value in with application code, or describe it in "description".',
    },
    {
      id: `${prefix}-005`,
      provider: 'openai',
      apiSurface: surface,
      modelFamily: 'gpt-4o / gpt-5 / o-series',
      classification: 'REJECT',
      sourceUrl: STRUCTURED_OUTPUTS_URL,
      lastVerified: LAST_VERIFIED,
      message: `Static heuristic: "oneOf" is not supported in ${surfaceLabel}.`,
      suggestion: 'Replace "oneOf" with "anyOf" using mutually exclusive discriminator properties.',
    },
    {
      id: `${prefix}-006`,
      provider: 'openai',
      apiSurface: surface,
      modelFamily: 'gpt-4o / gpt-5 / o-series',
      classification: 'REJECT',
      sourceUrl: STRUCTURED_OUTPUTS_LIMITS_URL,
      lastVerified: LAST_VERIFIED,
      message: `Static heuristic: Schema nesting depth exceeds OpenAI Structured Outputs official limit (> ${OPENAI_MAX_NESTING_DEPTH} levels).`,
      suggestion: `Flatten deeply nested object/array structures to ${OPENAI_MAX_NESTING_DEPTH} or fewer nesting levels.`,
    },
    {
      id: `${prefix}-007`,
      provider: 'openai',
      apiSurface: surface,
      modelFamily: 'gpt-4o / gpt-5 / o-series',
      classification: 'REJECT',
      sourceUrl: STRUCTURED_OUTPUTS_URL,
      lastVerified: LAST_VERIFIED,
      message: `Static heuristic: "$ref" nodes with sibling keywords (such as "description" or "title") are rejected in ${surfaceLabel}.`,
      suggestion: 'Move sibling metadata onto the referenced definition inside "$defs" or wrap the reference without sibling keywords.',
    },
    {
      id: `${prefix}-008`,
      provider: 'openai',
      apiSurface: surface,
      modelFamily: 'gpt-4o / gpt-5 / o-series',
      classification: 'REJECT',
      sourceUrl: STRUCTURED_OUTPUTS_URL,
      lastVerified: CORRECTED,
      message: `Static heuristic: Keyword is not supported for strict schemas in ${surfaceLabel}, and the request fails with HTTP 400.`,
      suggestion: 'Take the keyword out, describe the limit in "description", and check property counts and array contents in client-side validation (e.g. Zod or Pydantic) after parsing.',
    },
    {
      id: `${prefix}-009`,
      provider: 'openai',
      apiSurface: surface,
      modelFamily: 'gpt-4o / gpt-5 / o-series',
      classification: 'UNKNOWN',
      sourceUrl: STRUCTURED_OUTPUTS_URL,
      lastVerified: CORRECTED,
      message: `Static heuristic: ${surfaceLabel} supports this keyword, but not with fine-tuned models, and the details vary across model snapshots.`,
      suggestion: 'Verify this constraint against your pinned model snapshot and keep client-side validation as the source of truth.',
    },
    {
      id: `${prefix}-011`,
      provider: 'openai',
      apiSurface: surface,
      modelFamily: 'gpt-4o / gpt-5 / o-series',
      classification: 'UNKNOWN',
      sourceUrl: STRUCTURED_OUTPUTS_LIMITS_URL,
      lastVerified: LAST_VERIFIED,
      message: `Static heuristic: Schema property, enum, or string-length cardinality exceeds OpenAI documented Structured Outputs limits (> 5,000 total properties, > 1,000 total enum values, > 120,000 total string chars, or > 15,000 combined chars in a single string enum with > 250 values).`,
      suggestion: 'Reduce total object properties (<= 5,000), total enum values (<= 1,000), combined property/definition/enum/const string length (<= 120,000 chars), and keep any single > 250-value string enum <= 15,000 combined chars to avoid strict grammar compilation errors.',
    },
    {
      id: `${prefix}-014`,
      provider: 'openai',
      apiSurface: surface,
      modelFamily: 'gpt-4o / gpt-5 / o-series',
      classification: 'REJECT',
      sourceUrl: STRUCTURED_OUTPUTS_URL,
      lastVerified: LAST_VERIFIED,
      message: `Static heuristic: JSON Schema keyword (allOf, not, patternProperties, if/then/else, dependentRequired/dependentSchemas, or propertyNames) is not supported in ${surfaceLabel}.`,
      suggestion: 'Rewrite conditional/dynamic schema logic using explicit object properties and "anyOf" unions, and enforce cross-field invariants in application code.',
    },
    {
      id: `${prefix}-015`,
      provider: 'openai',
      apiSurface: surface,
      modelFamily: 'gpt-4o / gpt-5 / o-series',
      classification: 'REJECT',
      sourceUrl: STRUCTURED_OUTPUTS_URL,
      lastVerified: LAST_VERIFIED,
      message: `Static heuristic: Request uses non-OpenAI structured output fields ("output_config", "response_mime_type", or "response_schema") rejected by ${surfaceLabel}.`,
      suggestion:
        surface === 'openai-responses-strict'
          ? 'Use "text": { "format": { "type": "json_schema", "name": "...", "strict": true, "schema": { ... } } } on the OpenAI Responses API.'
          : 'Use "response_format": { "type": "json_schema", "json_schema": { "name": "...", "strict": true, "schema": { ... } } } on Chat Completions.',
    },
    {
      id: `${prefix}-TRUNCATED`,
      provider: 'openai',
      apiSurface: surface,
      modelFamily: 'gpt-4o / gpt-5 / o-series',
      classification: 'UNKNOWN',
      sourceUrl: STRUCTURED_OUTPUTS_URL,
      lastVerified: LAST_VERIFIED,
      message: 'Static recursion/complexity analysis hit safety cap; results may be incomplete.',
      suggestion: 'Simplify deeply nested structures or dense $ref graphs and validate the schema directly against your pinned OpenAI snapshot.',
    },
  ];
}

const CHAT_SPECIFIC_RULES: readonly RuleMetadata[] = [
  {
    id: 'OPENAI-CHAT-012',
    provider: 'openai',
    apiSurface: 'openai-chat-strict',
    modelFamily: 'o1 / o3 / o4-mini / gpt-5',
    classification: 'REJECT',
    sourceUrl: REASONING_URL,
    lastVerified: LAST_VERIFIED,
    message: 'Static heuristic: The nested "reasoning" object belongs to the Responses API and is rejected on Chat Completions.',
    suggestion: 'Use top-level "reasoning_effort" on Chat Completions, or migrate the request to the OpenAI Responses API.',
  },
  {
    id: 'OPENAI-CHAT-013',
    provider: 'openai',
    apiSurface: 'openai-chat-strict',
    modelFamily: 'o1 / o3 / o4-mini / gpt-5',
    classification: 'REJECT',
    sourceUrl: FUNCTION_CALLING_URL,
    lastVerified: LAST_VERIFIED,
    message: 'Static heuristic: Chat Completions reasoning configuration is paired with incompatible function tool forcing or non-default sampling parameters.',
    suggestion: 'Avoid forcing "tool_choice" ("required"/named function) or custom "temperature" alongside reasoning parameters on Chat Completions, or migrate to Responses API.',
  },
];

export const OPENAI_RULES: readonly RuleMetadata[] = [
  ...buildCommonRules('openai-responses-strict'),
  ...buildCommonRules('openai-chat-strict'),
  ...CHAT_SPECIFIC_RULES,
];

const OPENAI_RULE_MAP = new Map<string, RuleMetadata>(
  OPENAI_RULES.map((rule) => [rule.id, rule]),
);

function makeDiagnostic(
  ruleId: string,
  filePath: string,
  jsonPointer: string,
  detail?: string,
  classificationOverride?: Classification,
): Diagnostic {
  const rule = OPENAI_RULE_MAP.get(ruleId);
  if (!rule) {
    throw new Error(`Unknown OpenAI rule ID: ${ruleId}`);
  }
  return {
    ruleId: rule.id,
    provider: rule.provider,
    apiSurface: rule.apiSurface,
    modelFamily: rule.modelFamily,
    classification: classificationOverride ?? rule.classification,
    filePath,
    jsonPointer,
    message: rule.message,
    suggestion: rule.suggestion,
    sourceUrl: rule.sourceUrl,
    lastVerified: rule.lastVerified,
    ...(detail !== undefined ? { detail } : {}),
  };
}

function isOpenAiReasoningModel(model: string | undefined): boolean {
  if (!model) {
    return false;
  }
  return /^(o1|o3|o4|gpt-5)(-|$)/i.test(model);
}

export function evaluateOpenAi(
  artifact: ParsedArtifact,
  surface: OpenAiSurface,
  complexityByPointer: ReadonlyMap<string, ComplexityMetrics>,
  options: EvaluateOptions = {},
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const prefix = surface === 'openai-responses-strict' ? 'OPENAI-RESP' : 'OPENAI-CHAT';
  const assumeStrict = options.assumeStrict === true;

  for (const extracted of artifact.schemas) {
    // Respect explicit opt-out from strict mode (e.g. tool or response_format with strict: false)
    if (extracted.strict === false) {
      continue;
    }

    // Chat Completions tools default to strict: false (unlike Responses API where tools default to strict: true).
    // Demote strict-only tool checks to UNKNOWN when strict is omitted unless --assume-strict is set.
    const isToolSchema = extracted.role === 'tool-input' || extracted.role === 'tool-output';
    const demoteStrictToUnknown =
      surface === 'openai-chat-strict' &&
      isToolSchema &&
      extracted.strict !== true &&
      !assumeStrict;
    const strictClass: Classification | undefined = demoteStrictToUnknown ? 'UNKNOWN' : undefined;
    const strictSuffix = demoteStrictToUnknown
      ? ' (strict: true not set on tool; would fail if enabled with strict: true — pass --assume-strict to enforce)'
      : '';

    const rootPointer = extracted.pointerPrefix === '' ? '/' : extracted.pointerPrefix;
    const root = extracted.schema;

    // Rule 003: Root schema must be object (following local $ref chains safely)
    let rootIsObject = root.type === 'object';
    if (!rootIsObject && typeof root.$ref === 'string') {
      let curRef: string | undefined = root.$ref;
      const seenRefs = new Set<string>();
      while (curRef && !seenRefs.has(curRef) && seenRefs.size < 16) {
        seenRefs.add(curRef);
        const resolved = resolveLocalRef(root, curRef);
        if (!resolved) {
          break;
        }
        if (resolved.target.type === 'object') {
          rootIsObject = true;
          break;
        }
        curRef = typeof resolved.target.$ref === 'string' ? resolved.target.$ref : undefined;
      }
    }
    if (!rootIsObject) {
      const observedType =
        typeof root.type === 'string'
          ? root.type
          : Array.isArray(root.type)
            ? formatJsonPreview(root.type)
            : Array.isArray(root.anyOf)
              ? 'anyOf'
              : Array.isArray(root.oneOf)
                ? 'oneOf'
                : 'unspecified';
      diagnostics.push(
        makeDiagnostic(
          `${prefix}-003`,
          artifact.filePath,
          rootPointer,
          `Observed root type: ${observedType}`,
        ),
      );
    }

    // Physical node walk
    const walkTruncated = walkSchemaNodes(root, extracted.pointerPrefix, ({ node, pointer, isRoot }) => {
      // Rule 001 & 002: Object strictness
      if (isObjectSchemaNode(node)) {
        if (node.additionalProperties !== false) {
          const observed =
            !Object.hasOwn(node, 'additionalProperties')
              ? 'omitted'
              : formatJsonPreview(node.additionalProperties);
          diagnostics.push(
            makeDiagnostic(
              `${prefix}-001`,
              artifact.filePath,
              pointer,
              `Observed additionalProperties: ${observed}${strictSuffix}`,
              strictClass,
            ),
          );
        }

        const propKeys = isJsonObject(node.properties) ? Object.keys(node.properties) : [];
        const propKeySet = new Set(propKeys);
        const requiredList = isStringArray(node.required) ? node.required : [];
        const requiredSet = new Set(requiredList);

        const missing = propKeys.filter((k) => !requiredSet.has(k));
        const extra = requiredList.filter((k) => !propKeySet.has(k));
        if (demoteStrictToUnknown) {
          if (extra.length > 0) {
            diagnostics.push(
              makeDiagnostic(
                `${prefix}-002`,
                artifact.filePath,
                joinPointer(pointer, 'required'),
                `Extra required keys not declared in properties: ${extra.join(', ')}`,
              ),
            );
          }
          if (missing.length > 0) {
            diagnostics.push(
              makeDiagnostic(
                `${prefix}-002`,
                artifact.filePath,
                joinPointer(pointer, 'required'),
                `Missing required keys: ${missing.join(', ')}${strictSuffix}`,
                strictClass,
              ),
            );
          }
        } else if (missing.length > 0 || extra.length > 0) {
          const parts: string[] = [];
          if (missing.length > 0) {
            parts.push(`Missing required keys: ${missing.join(', ')}`);
          }
          if (extra.length > 0) {
            parts.push(`Extra required keys not declared in properties: ${extra.join(', ')}`);
          }
          diagnostics.push(
            makeDiagnostic(
              `${prefix}-002`,
              artifact.filePath,
              joinPointer(pointer, 'required'),
              parts.join('; '),
            ),
          );
        }
      }

      // Rule 004: default keyword
      if (Object.hasOwn(node, 'default')) {
        diagnostics.push(
          makeDiagnostic(
            `${prefix}-004`,
            artifact.filePath,
            joinPointer(pointer, 'default'),
            `Found default value: ${formatJsonPreview(node.default)}`,
          ),
        );
      }

      // Rule 005: oneOf combinator
      if (Array.isArray(node.oneOf)) {
        diagnostics.push(
          makeDiagnostic(
            `${prefix}-005`,
            artifact.filePath,
            joinPointer(pointer, 'oneOf'),
            `oneOf has ${node.oneOf.length} branch(es)${strictSuffix}`,
            strictClass,
          ),
        );
      }

      // Rule 007: $ref with sibling keywords ($schema/$defs/definitions are valid on the root node)
      if (typeof node.$ref === 'string') {
        const siblingKeys = Object.keys(node).filter(
          (k) => k !== '$ref' && !(isRoot && ROOT_REF_ALLOWED_SIBLINGS.has(k)),
        );
        if (siblingKeys.length > 0) {
          diagnostics.push(
            makeDiagnostic(
              `${prefix}-007`,
              artifact.filePath,
              pointer,
              `$ref "${node.$ref}" has sibling keyword(s): ${siblingKeys.join(', ')}${strictSuffix}`,
              strictClass,
            ),
          );
        }
      }

      // Rule 014: Unsupported strict JSON Schema keywords
      for (const kw of UNSUPPORTED_STRICT_KEYWORDS) {
        if (Object.hasOwn(node, kw)) {
          diagnostics.push(
            makeDiagnostic(
              `${prefix}-014`,
              artifact.filePath,
              joinPointer(pointer, kw),
              `Unsupported strict keyword "${kw}"${strictSuffix}`,
              strictClass,
            ),
          );
        }
      }

      // Rule 008: Unsupported limit keywords (HTTP 400 in strict mode)
      for (const kw of UNSUPPORTED_LIMIT_KEYWORDS) {
        if (Object.hasOwn(node, kw)) {
          diagnostics.push(
            makeDiagnostic(
              `${prefix}-008`,
              artifact.filePath,
              joinPointer(pointer, kw),
              `Keyword "${kw}": ${formatJsonPreview(node[kw])}${strictSuffix}`,
              strictClass,
            ),
          );
        }
      }

      // Rule 009: UNKNOWN nuanced keywords
      for (const kw of NUANCED_CONSTRAINT_KEYWORDS) {
        if (Object.hasOwn(node, kw)) {
          diagnostics.push(
            makeDiagnostic(
              `${prefix}-009`,
              artifact.filePath,
              joinPointer(pointer, kw),
              `Keyword "${kw}": ${formatJsonPreview(node[kw])}`,
            ),
          );
        }
      }

      // Rule 011 (per-enum): Single string enum with > 250 string values cannot exceed 15,000 combined chars
      if (Array.isArray(node.enum) && node.enum.length > OPENAI_LARGE_ENUM_VALUE_THRESHOLD) {
        let stringValueCount = 0;
        let enumStringChars = 0;
        for (const val of node.enum) {
          if (typeof val === 'string') {
            stringValueCount += 1;
            enumStringChars += val.length;
          }
        }
        if (
          stringValueCount > OPENAI_LARGE_ENUM_VALUE_THRESHOLD &&
          enumStringChars > OPENAI_LARGE_ENUM_MAX_STRING_CHARS
        ) {
          diagnostics.push(
            makeDiagnostic(
              `${prefix}-011`,
              artifact.filePath,
              joinPointer(pointer, 'enum'),
              `Single string enum has ${stringValueCount} string values (> ${OPENAI_LARGE_ENUM_VALUE_THRESHOLD}) with ${enumStringChars} combined string chars (limit: ${OPENAI_LARGE_ENUM_MAX_STRING_CHARS})`,
            ),
          );
        }
      }
    });

    // Complexity-based rules
    const metrics = complexityByPointer.get(extracted.pointerPrefix);
    if (metrics) {
      if (metrics.maxDepth > OPENAI_MAX_NESTING_DEPTH) {
        diagnostics.push(
          makeDiagnostic(
            `${prefix}-006`,
            artifact.filePath,
            rootPointer,
            `Measured nesting depth: ${metrics.maxDepth} (limit: ${OPENAI_MAX_NESTING_DEPTH})${strictSuffix}`,
            strictClass,
          ),
        );
      }
      if (
        metrics.propertyCount > OPENAI_MAX_TOTAL_PROPERTIES ||
        metrics.enumValueCount > OPENAI_MAX_TOTAL_ENUM_VALUES ||
        metrics.totalStringChars > OPENAI_MAX_TOTAL_STRING_CHARS
      ) {
        diagnostics.push(
          makeDiagnostic(
            `${prefix}-011`,
            artifact.filePath,
            rootPointer,
            `Measured ${metrics.propertyCount} properties (limit: ${OPENAI_MAX_TOTAL_PROPERTIES}), ${metrics.enumValueCount} enum values (limit: ${OPENAI_MAX_TOTAL_ENUM_VALUES}), ${metrics.totalStringChars} total string chars (limit: ${OPENAI_MAX_TOTAL_STRING_CHARS})`,
          ),
        );
      }
    }
    if (walkTruncated || metrics?.truncated) {
      diagnostics.push(
        makeDiagnostic(
          `${prefix}-TRUNCATED`,
          artifact.filePath,
          rootPointer,
          walkTruncated
            ? 'Schema traversal reached its depth or node limit.'
            : 'Logical depth, DFS visits or recursion escape analysis reached a safety limit.',
        ),
      );
    }
  }

  // Request-level rules
  const ctx = artifact.requestContext;
  if (artifact.kind === 'provider-request' && ctx) {
    if (ctx.hasOutputConfig) {
      diagnostics.push(
        makeDiagnostic(
          `${prefix}-015`,
          artifact.filePath,
          ctx.outputConfigPointer ?? '/output_config',
          'Anthropic "output_config" parameter is not recognized by OpenAI APIs',
        ),
      );
    }
    if (ctx.hasLegacyResponseMimeType) {
      diagnostics.push(
        makeDiagnostic(
          `${prefix}-015`,
          artifact.filePath,
          ctx.legacyResponseMimeTypePointer ?? '/response_mime_type',
          'Gemini "response_mime_type" parameter is not recognized by OpenAI APIs',
        ),
      );
    }
    if (ctx.hasLegacyResponseSchema) {
      diagnostics.push(
        makeDiagnostic(
          `${prefix}-015`,
          artifact.filePath,
          ctx.legacyResponseSchemaPointer ?? '/response_schema',
          'Gemini "response_schema" parameter is not recognized by OpenAI APIs',
        ),
      );
    }

    if (surface === 'openai-chat-strict') {
      if (ctx.hasReasoningObject) {
        diagnostics.push(
          makeDiagnostic(
            'OPENAI-CHAT-012',
            artifact.filePath,
            ctx.reasoningObjectPointer ?? '/reasoning',
            'Responses API "reasoning" object is not valid on Chat Completions',
          ),
        );
      }

      const usesReasoningConfig =
        ctx.hasReasoningEffort || ctx.hasReasoningObject || isOpenAiReasoningModel(ctx.model);
      const hasForcedToolChoice =
        ctx.toolChoiceKind === 'required' ||
        ctx.toolChoiceKind === 'any' ||
        ctx.toolChoiceKind === 'tool';
      const hasNonDefaultTemp = ctx.hasTemperature && ctx.temperatureValue !== 1;

      if (usesReasoningConfig && ctx.hasTools && (hasForcedToolChoice || hasNonDefaultTemp)) {
        const reasons: string[] = [];
        if (hasForcedToolChoice) {
          reasons.push(`forced tool_choice ("${ctx.toolChoiceKind}")`);
        }
        if (hasNonDefaultTemp) {
          reasons.push(`temperature=${ctx.temperatureValue}`);
        }
        diagnostics.push(
          makeDiagnostic(
            'OPENAI-CHAT-013',
            artifact.filePath,
            ctx.toolChoicePointer ?? ctx.reasoningEffortPointer ?? '/tools',
            `Reasoning configuration paired with Chat Completions tools and ${reasons.join(' + ')}`,
          ),
        );
      }
    }
  }

  return diagnostics;
}
