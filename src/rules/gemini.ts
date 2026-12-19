import { formatJsonPreview, joinPointer } from '../json-pointer.js';
import { walkSchemaNodes } from '../complexity.js';
import type {
  ComplexityMetrics,
  Diagnostic,
  ParsedArtifact,
  RuleMetadata,
} from '../types.js';

export type GeminiSurface = 'gemini-interactions-2026-05' | 'gemini-generate-content-legacy';

const LAST_VERIFIED = '2026-12-08';
const STRUCTURED_OUTPUT_URL = 'https://ai.google.dev/gemini-api/docs/structured-output';
const BREAKING_CHANGES_URL =
  'https://ai.google.dev/gemini-api/docs/interactions-breaking-changes-may-2026';

// Exact verified auto-stripped keywords (and snake_case variants) per Dec 2026 Gemini API docs.
const GEMINI_SILENT_STRIP_KEYWORDS = [
  'minLength',
  'maxLength',
  'minProperties',
  'maxProperties',
  'uniqueItems',
  'contains',
  'minContains',
  'maxContains',
  'min_length',
  'max_length',
  'min_properties',
  'max_properties',
  'unique_items',
  'min_contains',
  'max_contains',
] as const;

const GEMINI_DOCUMENTED_STRING_FORMATS = new Set(['date-time', 'date', 'time']);

const GEMINI_UNDOCUMENTED_SCHEMA_KEYWORDS = [
  'patternProperties',
  'if',
  'then',
  'else',
  'not',
  'dependentRequired',
  'dependentSchemas',
  'propertyNames',
] as const;

export const GEMINI_RULES: readonly RuleMetadata[] = [
  {
    id: 'GEMINI-INT-001',
    provider: 'gemini',
    apiSurface: 'gemini-interactions-2026-05',
    modelFamily: 'gemini-3 / gemini-4',
    classification: 'REJECT',
    sourceUrl: BREAKING_CHANGES_URL,
    lastVerified: LAST_VERIFIED,
    message:
      'Static heuristic: Legacy "response_mime_type", "response_schema", or bare-object "response_format" was removed in the May 2026 Interactions API breaking change (Api-Revision: 2026-05-20).',
    suggestion:
      'Remove "response_mime_type" / "response_schema" and specify "response_format": { "type": "text", "mime_type": "application/json", "schema": { ... } }.',
  },
  {
    id: 'GEMINI-INT-002',
    provider: 'gemini',
    apiSurface: 'gemini-interactions-2026-05',
    modelFamily: 'gemini-3 / gemini-4',
    classification: 'SILENT_STRIP',
    sourceUrl: `${STRUCTURED_OUTPUT_URL}#limitations`,
    lastVerified: LAST_VERIFIED,
    message:
      'Static heuristic: Gemini constrained decoding strips and ignores this validation keyword during request normalization without returning HTTP 400, causing silent validation drift.',
    suggestion:
      'Enforce this constraint in application validation after decoding (e.g. Zod .parse() or Pydantic model_validate_json()) and mention key bounds in "description" if needed.',
  },
  {
    id: 'GEMINI-INT-003',
    provider: 'gemini',
    apiSurface: 'gemini-interactions-2026-05',
    modelFamily: 'gemini-3 / gemini-4',
    classification: 'REJECT',
    sourceUrl: `${STRUCTURED_OUTPUT_URL}#simplifying-complex-schemas`,
    lastVerified: LAST_VERIFIED,
    message:
      'Static heuristic: Unbounded required recursion detected ($ref cycle through required properties or arrays with minItems > 0 without an optional or nullable escape).',
    suggestion:
      'Make at least one edge in the recursive $ref cycle optional, nullable (e.g. "anyOf": [..., { "type": "null" }]), or an array without minItems > 0.',
  },
  {
    id: 'GEMINI-INT-004',
    provider: 'gemini',
    apiSurface: 'gemini-interactions-2026-05',
    modelFamily: 'gemini-3 / gemini-4',
    classification: 'REJECT',
    sourceUrl: `${STRUCTURED_OUTPUT_URL}#simplifying-complex-schemas`,
    lastVerified: LAST_VERIFIED,
    message:
      'Static heuristic: Schema approaches Gemini grammar state-machine limits (excessive minItems/maxItems item duplication, property-name character states, enum cardinality, or overall complexity), risking 400 INVALID_ARGUMENT.',
    suggestion:
      'Lower minItems/maxItems bounds, shorten verbose property keys, trim large enums/anyOf unions, or flatten deeply nested objects.',
  },
  {
    id: 'GEMINI-INT-005',
    provider: 'gemini',
    apiSurface: 'gemini-interactions-2026-05',
    modelFamily: 'gemini-3 / gemini-4',
    classification: 'REJECT',
    sourceUrl: `${STRUCTURED_OUTPUT_URL}#tools`,
    lastVerified: LAST_VERIFIED,
    message:
      'Static heuristic: Combining tools with Structured Outputs is supported starting with Gemini 3 and Gemini 4 series models, not older Gemini 1.x/2.x model IDs.',
    suggestion:
      'Upgrade the target model to a Gemini 3 or Gemini 4 model (for example "gemini-3.8-flash" or "gemini-4-*"), or separate tool execution from structured formatting.',
  },
  {
    id: 'GEMINI-INT-006',
    provider: 'gemini',
    apiSurface: 'gemini-interactions-2026-05',
    modelFamily: 'gemini-3 / gemini-4',
    classification: 'UNKNOWN',
    sourceUrl: `${STRUCTURED_OUTPUT_URL}#tools`,
    lastVerified: LAST_VERIFIED,
    message:
      'Static heuristic: Request combines tools and Structured Outputs with an unrecognized or missing Gemini model ID; cannot confirm Gemini 3/4 compatibility statically.',
    suggestion:
      'Pin an explicit Gemini 3 or Gemini 4 series model ID (e.g. "gemini-3.8-flash" or "gemini-4-*") when combining tools with Structured Outputs.',
  },
  {
    id: 'GEMINI-INT-007',
    provider: 'gemini',
    apiSurface: 'gemini-interactions-2026-05',
    modelFamily: 'gemini-3 / gemini-4',
    classification: 'UNKNOWN',
    sourceUrl: `${STRUCTURED_OUTPUT_URL}#json-schema-support`,
    lastVerified: LAST_VERIFIED,
    message:
      'Static heuristic: String "format" value is outside Gemini documented constrained-decoding formats ("date-time", "date", "time").',
    suggestion:
      'Verify format enforcement against your pinned Gemini revision or validate the format in application code.',
  },
  {
    id: 'GEMINI-INT-008',
    provider: 'gemini',
    apiSurface: 'gemini-interactions-2026-05',
    modelFamily: 'gemini-3 / gemini-4',
    classification: 'UNKNOWN',
    sourceUrl: `${STRUCTURED_OUTPUT_URL}#json-schema-support`,
    lastVerified: LAST_VERIFIED,
    message:
      'Static heuristic: JSON Schema keyword (patternProperties, if/then/else, not, dependentRequired/dependentSchemas, or propertyNames) is outside Gemini documented structured-output JSON Schema subset and may be rejected or ignored.',
    suggestion:
      'Replace conditional/dynamic keywords with explicit properties and "anyOf" unions, and verify against your pinned Gemini revision.',
  },
  {
    id: 'GEMINI-INT-TRUNCATED',
    provider: 'gemini',
    apiSurface: 'gemini-interactions-2026-05',
    modelFamily: 'gemini-3 / gemini-4',
    classification: 'UNKNOWN',
    sourceUrl: `${STRUCTURED_OUTPUT_URL}#simplifying-complex-schemas`,
    lastVerified: LAST_VERIFIED,
    message: 'Static recursion/complexity analysis hit safety cap; results may be incomplete.',
    suggestion:
      'Simplify deeply nested structures or dense $ref graphs and validate the schema directly against your pinned Gemini revision.',
  },
  {
    id: 'GEMINI-LEG-001',
    provider: 'gemini',
    apiSurface: 'gemini-generate-content-legacy',
    modelFamily: 'gemini-2.0 / gemini-2.5',
    classification: 'REJECT',
    sourceUrl: STRUCTURED_OUTPUT_URL,
    lastVerified: LAST_VERIFIED,
    message:
      'Static heuristic: Legacy generateContent Schema proto rejects sibling keywords alongside "anyOf".',
    suggestion:
      'Remove sibling keywords next to "anyOf" or migrate to the modern Gemini Interactions API ("gemini-interactions-2026-05").',
  },
  {
    id: 'GEMINI-LEG-002',
    provider: 'gemini',
    apiSurface: 'gemini-generate-content-legacy',
    modelFamily: 'gemini-2.0 / gemini-2.5',
    classification: 'REJECT',
    sourceUrl: STRUCTURED_OUTPUT_URL,
    lastVerified: LAST_VERIFIED,
    message:
      'Static heuristic: Legacy generateContent response_schema proto does not support JSON Schema type arrays, "$ref"/"$defs", or "prefixItems".',
    suggestion:
      'Use "nullable": true with singular types for legacy generateContent, or migrate to Gemini Interactions API ("response_format") which natively supports these keywords.',
  },
  {
    id: 'GEMINI-LEG-003',
    provider: 'gemini',
    apiSurface: 'gemini-generate-content-legacy',
    modelFamily: 'gemini-2.0 / gemini-2.5',
    classification: 'SILENT_STRIP',
    sourceUrl: `${STRUCTURED_OUTPUT_URL}#limitations`,
    lastVerified: LAST_VERIFIED,
    message:
      'Static heuristic: Validation keyword is not enforced by Gemini constrained decoding and is silently stripped/ignored without returning HTTP 400.',
    suggestion:
      'Validate this constraint in application code after JSON parsing.',
  },
  {
    id: 'GEMINI-LEG-004',
    provider: 'gemini',
    apiSurface: 'gemini-generate-content-legacy',
    modelFamily: 'gemini-2.0 / gemini-2.5',
    classification: 'REJECT',
    sourceUrl: `${STRUCTURED_OUTPUT_URL}#simplifying-complex-schemas`,
    lastVerified: LAST_VERIFIED,
    message:
      'Static heuristic: Unbounded required recursion detected ($ref cycle through required properties or arrays with minItems > 0).',
    suggestion:
      'Make the recursive edge optional/nullable or remove minItems > 0.',
  },
  {
    id: 'GEMINI-LEG-005',
    provider: 'gemini',
    apiSurface: 'gemini-generate-content-legacy',
    modelFamily: 'gemini-2.0 / gemini-2.5',
    classification: 'REJECT',
    sourceUrl: `${STRUCTURED_OUTPUT_URL}#simplifying-complex-schemas`,
    lastVerified: LAST_VERIFIED,
    message:
      'Static heuristic: Schema approaches Gemini grammar state-machine limits (excessive minItems/maxItems duplication, property-name character budget, enum size, or overall complexity).',
    suggestion:
      'Reduce minItems/maxItems bounds, shorten property keys, and simplify nested unions.',
  },
  {
    id: 'GEMINI-LEG-TRUNCATED',
    provider: 'gemini',
    apiSurface: 'gemini-generate-content-legacy',
    modelFamily: 'gemini-2.0 / gemini-2.5',
    classification: 'UNKNOWN',
    sourceUrl: `${STRUCTURED_OUTPUT_URL}#simplifying-complex-schemas`,
    lastVerified: LAST_VERIFIED,
    message: 'Static recursion/complexity analysis hit safety cap; results may be incomplete.',
    suggestion:
      'Simplify deeply nested structures or dense $ref graphs and validate the schema directly against your pinned Gemini model.',
  },
];

const GEMINI_RULE_MAP = new Map<string, RuleMetadata>(
  GEMINI_RULES.map((rule) => [rule.id, rule]),
);

function makeDiagnostic(
  ruleId: string,
  filePath: string,
  jsonPointer: string,
  detail?: string,
): Diagnostic {
  const rule = GEMINI_RULE_MAP.get(ruleId);
  if (!rule) {
    throw new Error(`Unknown Gemini rule ID: ${ruleId}`);
  }
  return {
    ruleId: rule.id,
    provider: rule.provider,
    apiSurface: rule.apiSurface,
    modelFamily: rule.modelFamily,
    classification: rule.classification,
    filePath,
    jsonPointer,
    message: rule.message,
    suggestion: rule.suggestion,
    sourceUrl: rule.sourceUrl,
    lastVerified: rule.lastVerified,
    ...(detail !== undefined ? { detail } : {}),
  };
}

function classifyGeminiModelForToolsAndStructuredOutput(
  model: string | undefined,
): 'supported' | 'legacy-unsupported' | 'unknown' {
  if (!model || model.trim() === '') {
    return 'unknown';
  }
  const normalized = model.trim().replace(/^models\//i, '');
  // Gemini 3 and Gemini 4 series (e.g. gemini-3.8-flash, gemini-3-pro, gemini-4-carbon, gemini-4-neon)
  if (/^gemini-(3(\.\d+)?|4(\.\d+)?)(-|$)/i.test(normalized)) {
    return 'supported';
  }
  // Older Gemini 1.x / 2.x / gemini-pro / gemini-flash-legacy
  if (/^gemini-(1(\.\d+)?|2(\.\d+)?|pro|ultra|nano)(-|$)/i.test(normalized)) {
    return 'legacy-unsupported';
  }
  return 'unknown';
}

export function evaluateGemini(
  artifact: ParsedArtifact,
  surface: GeminiSurface,
  complexityByPointer: ReadonlyMap<string, ComplexityMetrics>,
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const isModern = surface === 'gemini-interactions-2026-05';

  // Request-level rules for Interactions API
  const ctx = artifact.requestContext;
  if (isModern && artifact.kind === 'provider-request' && ctx) {
    if (ctx.hasLegacyResponseMimeType) {
      diagnostics.push(
        makeDiagnostic(
          'GEMINI-INT-001',
          artifact.filePath,
          ctx.legacyResponseMimeTypePointer ?? '/response_mime_type',
          'Found legacy "response_mime_type" field removed in Api-Revision: 2026-05-20',
        ),
      );
    }
    if (ctx.hasLegacyResponseSchema) {
      diagnostics.push(
        makeDiagnostic(
          'GEMINI-INT-001',
          artifact.filePath,
          ctx.legacyResponseSchemaPointer ?? '/response_schema',
          'Found legacy "response_schema" field removed in Api-Revision: 2026-05-20',
        ),
      );
    }
    if (ctx.hasBareSchemaResponseFormat) {
      diagnostics.push(
        makeDiagnostic(
          'GEMINI-INT-001',
          artifact.filePath,
          ctx.responseFormatPointer ?? '/response_format',
          'Bare JSON Schema object in "response_format" must be wrapped in { "type": "text", "mime_type": "application/json", "schema": ... }',
        ),
      );
    }
    if (ctx.hasOpenAiJsonSchemaResponseFormat) {
      diagnostics.push(
        makeDiagnostic(
          'GEMINI-INT-001',
          artifact.filePath,
          ctx.responseFormatPointer ?? '/response_format',
          'OpenAI "response_format.type = json_schema" shape is incompatible with Gemini Interactions "response_format" ({ "type": "text", "mime_type": "application/json", "schema": ... })',
        ),
      );
    }
    if (ctx.hasInvalidInteractionsResponseFormat) {
      diagnostics.push(
        makeDiagnostic(
          'GEMINI-INT-001',
          artifact.filePath,
          ctx.invalidInteractionsResponseFormatPointer ?? ctx.responseFormatPointer ?? '/response_format',
          'Gemini Interactions "response_format" schema entry must include "type": "text" and "mime_type": "application/json"',
        ),
      );
    }
    if (ctx.hasLegacyImageConfig) {
      diagnostics.push(
        makeDiagnostic(
          'GEMINI-INT-001',
          artifact.filePath,
          ctx.legacyImageConfigPointer ?? '/generation_config/image_config',
          'Legacy "generation_config.image_config" was moved to "response_format": { "type": "image", ... } in Api-Revision: 2026-05-20',
        ),
      );
    }
    if (ctx.hasTextFormat && !ctx.hasResponseFormat) {
      diagnostics.push(
        makeDiagnostic(
          'GEMINI-INT-001',
          artifact.filePath,
          ctx.textFormatPointer ?? '/text/format',
          'OpenAI Responses "text.format" envelope is incompatible with Gemini Interactions; use "response_format": { "type": "text", "mime_type": "application/json", "schema": ... }',
        ),
      );
    }
    if (
      ctx.hasOutputConfig &&
      !ctx.hasResponseFormat &&
      !ctx.hasLegacyResponseMimeType &&
      !ctx.hasLegacyResponseSchema
    ) {
      diagnostics.push(
        makeDiagnostic(
          'GEMINI-INT-001',
          artifact.filePath,
          ctx.outputConfigPointer ?? '/output_config',
          'Anthropic "output_config" envelope is incompatible with Gemini Interactions; use "response_format": { "type": "text", "mime_type": "application/json", "schema": ... }',
        ),
      );
    }

    if (ctx.hasTools && ctx.hasStructuredOutput) {
      const modelSupport = classifyGeminiModelForToolsAndStructuredOutput(ctx.model);
      if (modelSupport === 'legacy-unsupported') {
        diagnostics.push(
          makeDiagnostic(
            'GEMINI-INT-005',
            artifact.filePath,
            ctx.modelPointer ?? '/model',
            `Model "${ctx.model}" is pre-Gemini-3; tools + structured output requires Gemini 3 or Gemini 4 series`,
          ),
        );
      } else if (modelSupport === 'unknown') {
        diagnostics.push(
          makeDiagnostic(
            'GEMINI-INT-006',
            artifact.filePath,
            ctx.modelPointer ?? '/',
            ctx.model
              ? `Unrecognized model ID "${ctx.model}" for Gemini 3/4 tools + structured output check`
              : 'No target Gemini model ID specified in request config',
          ),
        );
      }
    }
  }

  for (const extracted of artifact.schemas) {
    const rootPointer = extracted.pointerPrefix === '' ? '/' : extracted.pointerPrefix;

    const walkTruncated = walkSchemaNodes(extracted.schema, extracted.pointerPrefix, ({ node, pointer }) => {
      // Verified SILENT_STRIP keywords (both modern and legacy)
      for (const kw of GEMINI_SILENT_STRIP_KEYWORDS) {
        if (Object.hasOwn(node, kw)) {
          diagnostics.push(
            makeDiagnostic(
              isModern ? 'GEMINI-INT-002' : 'GEMINI-LEG-003',
              artifact.filePath,
              joinPointer(pointer, kw),
              `Keyword "${kw}": ${formatJsonPreview(node[kw])} (silently stripped without HTTP 400)`,
            ),
          );
        }
      }

      if (isModern) {
        // Natively supported on Gemini Interactions:
        // type: ["string", "null"], bounded $ref/$defs, minItems, maxItems,
        // minimum, maximum, prefixItems, format (date-time|date|time), enum, additionalProperties.
        // Only warn UNKNOWN on undocumented string `format` values.
        if (typeof node.format === 'string' && !GEMINI_DOCUMENTED_STRING_FORMATS.has(node.format)) {
          diagnostics.push(
            makeDiagnostic(
              'GEMINI-INT-007',
              artifact.filePath,
              joinPointer(pointer, 'format'),
              `Undocumented string format "${node.format}" (documented: date-time, date, time)`,
            ),
          );
        }

        for (const kw of GEMINI_UNDOCUMENTED_SCHEMA_KEYWORDS) {
          if (Object.hasOwn(node, kw)) {
            diagnostics.push(
              makeDiagnostic(
                'GEMINI-INT-008',
                artifact.filePath,
                joinPointer(pointer, kw),
                `Undocumented Gemini JSON Schema keyword "${kw}"`,
              ),
            );
          }
        }
      } else {
        // Legacy generateContent rules
        if (Array.isArray(node.anyOf)) {
          const siblings = Object.keys(node).filter((k) => k !== 'anyOf');
          if (siblings.length > 0) {
            diagnostics.push(
              makeDiagnostic(
                'GEMINI-LEG-001',
                artifact.filePath,
                pointer,
                `anyOf has sibling keyword(s): ${siblings.join(', ')}`,
              ),
            );
          }
        }

        if (Array.isArray(node.type)) {
          diagnostics.push(
            makeDiagnostic(
              'GEMINI-LEG-002',
              artifact.filePath,
              joinPointer(pointer, 'type'),
              `Array type ${formatJsonPreview(node.type)} requires legacy "nullable": true or modern Interactions API`,
            ),
          );
        }
        if (typeof node.$ref === 'string') {
          diagnostics.push(
            makeDiagnostic(
              'GEMINI-LEG-002',
              artifact.filePath,
              joinPointer(pointer, '$ref'),
              `"$ref" (${node.$ref}) is not supported in legacy generateContent Schema proto`,
            ),
          );
        }
        if (Array.isArray(node.prefixItems)) {
          diagnostics.push(
            makeDiagnostic(
              'GEMINI-LEG-002',
              artifact.filePath,
              joinPointer(pointer, 'prefixItems'),
              '"prefixItems" is not supported in legacy generateContent Schema proto',
            ),
          );
        }
      }
    });

    // Complexity & recursion checks
    const metrics = complexityByPointer.get(extracted.pointerPrefix);
    if (metrics) {
      // Unbounded required recursion (bounded recursion is natively supported — NOT flagged!)
      for (const cycle of metrics.cycles) {
        if (!cycle.bounded) {
          const causes: string[] = [];
          if (cycle.viaRequired) {
            causes.push('required property');
          }
          if (cycle.viaPositiveMinItems) {
            causes.push('array with minItems > 0');
          }
          diagnostics.push(
            makeDiagnostic(
              isModern ? 'GEMINI-INT-003' : 'GEMINI-LEG-004',
              artifact.filePath,
              cycle.pointer,
              `Unbounded cycle to "${cycle.targetRef}" via ${causes.join(' and ') || 'mandatory path'}`,
            ),
          );
        }
      }

      // State-machine complexity heuristic
      const stateReasons: string[] = [];
      if (metrics.arrayBoundDuplication > 25) {
        stateReasons.push(`arrayBoundDuplication=${metrics.arrayBoundDuplication} (>25)`);
      }
      if (metrics.totalPropertyNameChars > 1200) {
        stateReasons.push(`totalPropertyNameChars=${metrics.totalPropertyNameChars} (>1200)`);
      }
      if (metrics.enumValueCount > 100) {
        stateReasons.push(`enumValueCount=${metrics.enumValueCount} (>100)`);
      }
      if (metrics.complexityScore > 140) {
        stateReasons.push(`complexityScore=${metrics.complexityScore} (>140)`);
      }

      if (stateReasons.length > 0) {
        diagnostics.push(
          makeDiagnostic(
            isModern ? 'GEMINI-INT-004' : 'GEMINI-LEG-005',
            artifact.filePath,
            rootPointer,
            stateReasons.join('; '),
          ),
        );
      }
    }
    if (walkTruncated || metrics?.truncated) {
      diagnostics.push(
        makeDiagnostic(
          isModern ? 'GEMINI-INT-TRUNCATED' : 'GEMINI-LEG-TRUNCATED',
          artifact.filePath,
          rootPointer,
          walkTruncated
            ? 'Schema traversal reached its depth or node limit.'
            : 'Logical depth, DFS visits or recursion escape analysis reached a safety limit.',
        ),
      );
    }
  }

  return diagnostics;
}
