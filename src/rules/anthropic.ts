import { formatJsonPreview, isJsonObject, isStringArray, joinPointer } from '../json-pointer.js';
import { isObjectSchemaNode, walkSchemaNodes } from '../complexity.js';
import type {
  Classification,
  ComplexityMetrics,
  Diagnostic,
  EvaluateOptions,
  ParsedArtifact,
  RuleMetadata,
} from '../types.js';

export type AnthropicSurface = 'anthropic-messages-output-config' | 'anthropic-tools-strict';

const LAST_VERIFIED = '2026-12-08';
/** Date the rules on Anthropic strict schema limits were corrected against upstream docs. */
const CORRECTED = '2026-12-24';
const STRUCTURED_OUTPUTS_URL =
  'https://docs.anthropic.com/en/docs/build-with-claude/structured-outputs';
const TOOL_USE_URL =
  'https://docs.anthropic.com/en/docs/build-with-claude/tool-use/implement-tool-use';
const EXTENDED_THINKING_URL =
  'https://docs.anthropic.com/en/docs/build-with-claude/extended-thinking';

/** The API accepts these and does not enforce them. */
const ANTHROPIC_STRIPPED_KEYWORDS = ['minLength', 'maxLength'] as const;

/** The documentation does not say what happens to these. */
const ANTHROPIC_UNDOCUMENTED_KEYWORDS = ['minProperties', 'maxProperties'] as const;

/** A raw request with one of these gets HTTP 400. */
const ANTHROPIC_UNSUPPORTED_KEYWORDS = [
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'multipleOf',
  'maxItems',
  'uniqueItems',
  'contains',
  'minContains',
  'maxContains',
  'oneOf',
  'not',
  'patternProperties',
  'if',
  'then',
  'else',
  'dependentRequired',
  'dependentSchemas',
  'propertyNames',
] as const;

function buildCommonRules(surface: AnthropicSurface): readonly RuleMetadata[] {
  const prefix = surface === 'anthropic-messages-output-config' ? 'ANTHROPIC-OUT' : 'ANTHROPIC-TOOL';
  const docUrl =
    surface === 'anthropic-messages-output-config' ? STRUCTURED_OUTPUTS_URL : TOOL_USE_URL;
  const surfaceLabel =
    surface === 'anthropic-messages-output-config'
      ? 'Anthropic Messages output_config.format (type: "json_schema")'
      : 'Anthropic strict tool definitions (strict: true)';

  return [
    {
      id: `${prefix}-001`,
      provider: 'anthropic',
      apiSurface: surface,
      modelFamily: 'claude-4+',
      classification: 'REJECT',
      sourceUrl: docUrl,
      lastVerified: LAST_VERIFIED,
      message: `Static heuristic: ${surfaceLabel} requires "additionalProperties": false on object schema nodes.`,
      suggestion: 'Add "additionalProperties": false to every object node in the strict schema.',
    },
    {
      id: `${prefix}-002`,
      provider: 'anthropic',
      apiSurface: surface,
      modelFamily: 'claude-4+',
      classification: 'REJECT',
      sourceUrl: docUrl,
      lastVerified: LAST_VERIFIED,
      message: `Static heuristic: ${surfaceLabel} rejects "required" entries referencing property names not declared in object "properties".`,
      suggestion: 'Remove undeclared keys from "required" or declare them in "properties" (Anthropic natively supports optional properties omitted from "required").',
    },
    {
      id: `${prefix}-003`,
      provider: 'anthropic',
      apiSurface: surface,
      modelFamily: 'claude-4+',
      classification: 'REJECT',
      sourceUrl: STRUCTURED_OUTPUTS_URL,
      lastVerified: LAST_VERIFIED,
      message: `Static heuristic: Estimated compiled grammar complexity exceeds conservative Anthropic limits (high risk of "Schema is too complex" / "compiled grammar is too large").`,
      suggestion: 'Reduce union/anyOf branching, shrink large enums, flatten nested objects, and eliminate unbounded recursive $ref cycles.',
    },
    {
      id: `${prefix}-004`,
      provider: 'anthropic',
      apiSurface: surface,
      modelFamily: 'claude-4+',
      classification: 'SILENT_STRIP',
      sourceUrl: STRUCTURED_OUTPUTS_URL,
      lastVerified: CORRECTED,
      message: `Static heuristic: Constraint is accepted but not enforced by Anthropic constrained decoding, or the documentation does not mention it.`,
      suggestion: 'Keep the constraint documented in "description" for model guidance and enforce it in application-side validation after decoding.',
    },
    {
      id: `${prefix}-005`,
      provider: 'anthropic',
      apiSurface: surface,
      modelFamily: 'claude-4+',
      classification: 'REJECT',
      sourceUrl: EXTENDED_THINKING_URL,
      lastVerified: LAST_VERIFIED,
      message: 'Static heuristic: Extended thinking ("thinking" enabled) cannot be combined with forced "tool_choice" ("any", "required", or specific "tool").',
      suggestion: 'Set "tool_choice": { "type": "auto" } or { "type": "none" } when extended thinking is enabled, or disable thinking when forcing a tool call.',
    },
    {
      id: `${prefix}-006`,
      provider: 'anthropic',
      apiSurface: surface,
      modelFamily: 'claude-4+',
      classification: 'UNKNOWN',
      sourceUrl: EXTENDED_THINKING_URL,
      lastVerified: LAST_VERIFIED,
      message: 'Static heuristic: Combining extended "thinking", "tools", and "output_config" requires preserving thinking blocks across tool-use turns and has model-version-dependent behavior.',
      suggestion: 'Verify your multi-turn agent loop passes unmodified thinking blocks back on tool results and test structured output termination on your pinned Claude snapshot.',
    },
    {
      id: `${prefix}-007`,
      provider: 'anthropic',
      apiSurface: surface,
      modelFamily: 'claude-4+',
      classification: 'UNKNOWN',
      sourceUrl: STRUCTURED_OUTPUTS_URL,
      lastVerified: LAST_VERIFIED,
      message: 'Static heuristic: Non-ASCII characters detected in strict tool names, property keys, enum literals, or regex patterns (JSON unicode-escaping / tokenizer edge-case advisory).',
      suggestion: 'Prefer ASCII identifiers for property keys and tool names, and test non-ASCII enum literals against your pinned Claude snapshot.',
    },
    {
      id: `${prefix}-009`,
      provider: 'anthropic',
      apiSurface: surface,
      modelFamily: 'claude-4+',
      classification: 'REJECT',
      sourceUrl: STRUCTURED_OUTPUTS_URL,
      lastVerified: CORRECTED,
      message: `Static heuristic: Keyword is not supported in ${surfaceLabel}, and a raw request fails with HTTP 400. Most SDK helpers take limits on numbers and lists out first and move them into "description".`,
      suggestion: 'Write limits into "description" and check them after decoding. Express variants with explicit properties and "anyOf" unions, and validate conditional/cross-field rules in application code.',
    },
    {
      id: `${prefix}-010`,
      provider: 'anthropic',
      apiSurface: surface,
      modelFamily: 'claude-4+',
      classification: 'UNKNOWN',
      sourceUrl: STRUCTURED_OUTPUTS_URL,
      lastVerified: LAST_VERIFIED,
      message: 'Static heuristic: Recursive "$ref" schemas are documented as restricted/unsupported in Anthropic constrained decoding and may be rejected at runtime.',
      suggestion: 'Unroll recursive schemas to a fixed depth or validate recursive structures in application code, and test against your pinned Claude snapshot.',
    },
    {
      id: `${prefix}-TRUNCATED`,
      provider: 'anthropic',
      apiSurface: surface,
      modelFamily: 'claude-4+',
      classification: 'UNKNOWN',
      sourceUrl: STRUCTURED_OUTPUTS_URL,
      lastVerified: LAST_VERIFIED,
      message: 'Static recursion/complexity analysis hit safety cap; results may be incomplete.',
      suggestion: 'Simplify deeply nested structures or dense $ref graphs and validate the schema directly against your pinned Claude snapshot.',
    },
  ];
}

const OUTPUT_CONFIG_SPECIFIC_RULES: readonly RuleMetadata[] = [
  {
    id: 'ANTHROPIC-OUT-008',
    provider: 'anthropic',
    apiSurface: 'anthropic-messages-output-config',
    modelFamily: 'claude-4+',
    classification: 'REJECT',
    sourceUrl: STRUCTURED_OUTPUTS_URL,
    lastVerified: LAST_VERIFIED,
    message: 'Static heuristic: Request uses non-Anthropic structured output fields ("response_format", "text.format", "response_mime_type", or "response_schema") instead of Anthropic "output_config.format".',
    suggestion: 'Migrate structured output configuration to "output_config": { "format": { "type": "json_schema", "schema": { ... } } }.',
  },
];

export const ANTHROPIC_RULES: readonly RuleMetadata[] = [
  ...buildCommonRules('anthropic-messages-output-config'),
  ...OUTPUT_CONFIG_SPECIFIC_RULES,
  ...buildCommonRules('anthropic-tools-strict'),
];

const ANTHROPIC_RULE_MAP = new Map<string, RuleMetadata>(
  ANTHROPIC_RULES.map((rule) => [rule.id, rule]),
);

function makeDiagnostic(
  ruleId: string,
  filePath: string,
  jsonPointer: string,
  detail?: string,
  classificationOverride?: Classification,
): Diagnostic {
  const rule = ANTHROPIC_RULE_MAP.get(ruleId);
  if (!rule) {
    throw new Error(`Unknown Anthropic rule ID: ${ruleId}`);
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

export function evaluateAnthropic(
  artifact: ParsedArtifact,
  surface: AnthropicSurface,
  complexityByPointer: ReadonlyMap<string, ComplexityMetrics>,
  options: EvaluateOptions = {},
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const prefix = surface === 'anthropic-messages-output-config' ? 'ANTHROPIC-OUT' : 'ANTHROPIC-TOOL';
  const assumeStrict = options.assumeStrict === true;

  for (const extracted of artifact.schemas) {
    if (extracted.strict === false) {
      continue;
    }

    const isToolSchema = extracted.role === 'tool-input' || extracted.role === 'tool-output';
    const demoteStrictToUnknown = isToolSchema && extracted.strict !== true && !assumeStrict;
    const strictClass: Classification | undefined = demoteStrictToUnknown ? 'UNKNOWN' : undefined;
    const strictSuffix = demoteStrictToUnknown
      ? ' (strict: true not set on tool; would fail if enabled with strict: true — pass --assume-strict to enforce)'
      : '';

    const rootPointer = extracted.pointerPrefix === '' ? '/' : extracted.pointerPrefix;

    const walkTruncated = walkSchemaNodes(extracted.schema, extracted.pointerPrefix, ({ node, pointer }) => {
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

        // Anthropic output_config.format and strict tools natively allow optional
        // properties (omitted from "required"). Only reject invalid schemas where
        // "required" references a property name not declared in "properties".
        const propKeys = isJsonObject(node.properties) ? Object.keys(node.properties) : [];
        const propKeySet = new Set(propKeys);
        const requiredList = isStringArray(node.required) ? node.required : [];
        const extra = requiredList.filter((k) => !propKeySet.has(k));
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
      }

      for (const kw of ANTHROPIC_UNSUPPORTED_KEYWORDS) {
        if (Object.hasOwn(node, kw)) {
          diagnostics.push(
            makeDiagnostic(
              `${prefix}-009`,
              artifact.filePath,
              joinPointer(pointer, kw),
              `Unsupported strict keyword "${kw}"${strictSuffix}`,
              strictClass,
            ),
          );
        }
      }

      for (const kw of ANTHROPIC_STRIPPED_KEYWORDS) {
        if (Object.hasOwn(node, kw)) {
          diagnostics.push(
            makeDiagnostic(
              `${prefix}-004`,
              artifact.filePath,
              joinPointer(pointer, kw),
              `Keyword "${kw}": ${formatJsonPreview(node[kw])}`,
            ),
          );
        }
      }

      for (const kw of ANTHROPIC_UNDOCUMENTED_KEYWORDS) {
        if (Object.hasOwn(node, kw)) {
          diagnostics.push(
            makeDiagnostic(
              `${prefix}-004`,
              artifact.filePath,
              joinPointer(pointer, kw),
              `Keyword "${kw}": ${formatJsonPreview(node[kw])} (not documented)`,
              'UNKNOWN',
            ),
          );
        }
      }

      if (typeof node.minItems === 'number' && node.minItems > 1) {
        diagnostics.push(
          makeDiagnostic(
            `${prefix}-009`,
            artifact.filePath,
            joinPointer(pointer, 'minItems'),
            `Keyword "minItems": ${node.minItems} (only 0 and 1 are supported)${strictSuffix}`,
            strictClass,
          ),
        );
      }
    });

    // Rule 003, 010, and TRUNCATED: Grammar complexity & recursive $ref checks
    const metrics = complexityByPointer.get(extracted.pointerPrefix);
    if (metrics) {
      const unboundedCycle = metrics.cycles.find((c) => !c.bounded);
      const complexReasons: string[] = [];
      if (unboundedCycle) {
        complexReasons.push(`unbounded $ref cycle (${unboundedCycle.targetRef})`);
      }
      if (metrics.complexityScore > 120) {
        complexReasons.push(`complexityScore=${metrics.complexityScore} (>120)`);
      }
      if (metrics.unionCount >= 12) {
        complexReasons.push(`unionCount=${metrics.unionCount} (>=12)`);
      }
      if (metrics.enumValueCount >= 40 && metrics.unionCount >= 4) {
        complexReasons.push(
          `high enum cardinality (${metrics.enumValueCount}) combined with unions (${metrics.unionCount})`,
        );
      }

      if (complexReasons.length > 0) {
        diagnostics.push(
          makeDiagnostic(
            `${prefix}-003`,
            artifact.filePath,
            unboundedCycle?.pointer ?? rootPointer,
            `${complexReasons.join('; ')}${strictSuffix}`,
            strictClass,
          ),
        );
      }

      for (const cycle of metrics.cycles) {
        if (cycle.bounded) {
          diagnostics.push(
            makeDiagnostic(
              `${prefix}-010`,
              artifact.filePath,
              cycle.pointer,
              `Bounded recursive $ref cycle to "${cycle.targetRef}" (Anthropic documents recursive schemas as restricted/unsupported)`,
            ),
          );
        }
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

  // Request & multi-feature intersection rules
  const ctx = artifact.requestContext;
  if (ctx) {
    if (artifact.kind === 'provider-request') {
      const hasForcedToolChoice =
        ctx.toolChoiceKind === 'any' ||
        ctx.toolChoiceKind === 'required' ||
        ctx.toolChoiceKind === 'tool';

      if (ctx.hasThinking && hasForcedToolChoice) {
        diagnostics.push(
          makeDiagnostic(
            `${prefix}-005`,
            artifact.filePath,
            ctx.toolChoicePointer ?? ctx.thinkingPointer ?? '/tool_choice',
            `thinking enabled with tool_choice="${ctx.toolChoiceKind}"`,
          ),
        );
      }

      if (ctx.hasThinking && ctx.hasTools && (ctx.hasOutputConfig || ctx.hasStructuredOutput)) {
        diagnostics.push(
          makeDiagnostic(
            `${prefix}-006`,
            artifact.filePath,
            ctx.outputConfigPointer ?? ctx.structuredOutputPointer ?? ctx.thinkingPointer ?? '/',
            'Multi-feature request combines thinking + tools + structured output',
          ),
        );
      }

      if (
        surface === 'anthropic-messages-output-config' &&
        !ctx.hasOutputConfig &&
        (ctx.hasResponseFormat ||
          ctx.hasTextFormat ||
          ctx.hasLegacyResponseMimeType ||
          ctx.hasLegacyResponseSchema)
      ) {
        const ptr =
          ctx.responseFormatPointer ??
          ctx.textFormatPointer ??
          ctx.legacyResponseMimeTypePointer ??
          ctx.legacyResponseSchemaPointer ??
          '/';
        diagnostics.push(
          makeDiagnostic(
            'ANTHROPIC-OUT-008',
            artifact.filePath,
            ptr,
            'Expected Anthropic "output_config.format" envelope for structured output',
          ),
        );
      }
    }

    if (ctx.nonAsciiPointer !== undefined) {
      diagnostics.push(
        makeDiagnostic(
          `${prefix}-007`,
          artifact.filePath,
          ctx.nonAsciiPointer,
          `Detected non-ASCII value "${ctx.nonAsciiSample ?? ''}"`,
        ),
      );
    }
  }

  return diagnostics;
}
