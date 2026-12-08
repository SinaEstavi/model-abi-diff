export type Classification = 'REJECT' | 'SILENT_STRIP' | 'UNKNOWN';

export type ProviderId = 'openai' | 'anthropic' | 'gemini';

export type ApiSurface =
  | 'openai-responses-strict'
  | 'openai-chat-strict'
  | 'anthropic-messages-output-config'
  | 'anthropic-tools-strict'
  | 'gemini-interactions-2026-05'
  | 'gemini-generate-content-legacy';

export type ArtifactKind = 'json-schema' | 'mcp-tools-list' | 'provider-request';

export type SchemaRole =
  | 'standalone'
  | 'structured-output'
  | 'tool-input'
  | 'tool-output';

export type OutputFormat = 'table' | 'markdown' | 'json' | 'sarif';

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonObject | JsonArray;
export interface JsonObject {
  [key: string]: JsonValue;
}
export type JsonArray = JsonValue[];

export const PACKAGE_NAME = 'model-abi-diff';
export const PACKAGE_VERSION = '0.1.0';
export const REPOSITORY_URL = 'https://github.com/SinaEstavi/model-abi-diff';

export const HEURISTIC_DISCLAIMER =
  'Diagnostics are version-pinned static compatibility heuristics derived from vendor documentation, not runtime guarantees. Always validate against pinned model snapshots and enforce critical constraints in application code.';

export const ALL_API_SURFACES: readonly ApiSurface[] = [
  'openai-responses-strict',
  'openai-chat-strict',
  'anthropic-messages-output-config',
  'anthropic-tools-strict',
  'gemini-interactions-2026-05',
  'gemini-generate-content-legacy',
] as const;

export const DEFAULT_TARGET_SURFACES: readonly ApiSurface[] = [
  'openai-responses-strict',
  'anthropic-messages-output-config',
  'gemini-interactions-2026-05',
] as const;

export const PROVIDER_DEFAULT_SURFACE: Readonly<Record<ProviderId, ApiSurface>> = {
  openai: 'openai-responses-strict',
  anthropic: 'anthropic-messages-output-config',
  gemini: 'gemini-interactions-2026-05',
};

export interface RuleMetadata {
  readonly id: string;
  readonly provider: ProviderId;
  readonly apiSurface: ApiSurface;
  readonly modelFamily: string;
  readonly classification: Classification;
  readonly sourceUrl: string;
  readonly lastVerified: string;
  readonly message: string;
  readonly suggestion: string;
}

export interface Diagnostic {
  readonly ruleId: string;
  readonly provider: ProviderId;
  readonly apiSurface: ApiSurface;
  readonly modelFamily: string;
  readonly classification: Classification;
  readonly filePath: string;
  readonly jsonPointer: string;
  readonly message: string;
  readonly suggestion: string;
  readonly sourceUrl: string;
  readonly lastVerified: string;
  readonly detail?: string;
}

export interface ExtractedSchema {
  readonly name: string;
  readonly pointerPrefix: string;
  readonly schema: JsonObject;
  readonly role: SchemaRole;
  readonly strict?: boolean;
}

export type NormalizedToolChoice =
  | 'auto'
  | 'none'
  | 'any'
  | 'required'
  | 'tool'
  | 'other';

export interface RequestContext {
  readonly provider?: string;
  readonly model?: string;
  readonly modelPointer?: string;
  readonly hasTools: boolean;
  readonly toolCount: number;
  readonly toolTypes: readonly string[];
  readonly toolChoiceKind?: NormalizedToolChoice;
  readonly toolChoicePointer?: string;
  readonly hasThinking: boolean;
  readonly thinkingPointer?: string;
  readonly hasReasoningObject: boolean;
  readonly reasoningObjectPointer?: string;
  readonly hasReasoningEffort: boolean;
  readonly reasoningEffortPointer?: string;
  readonly hasTemperature: boolean;
  readonly temperatureValue?: number;
  readonly temperaturePointer?: string;
  readonly hasStructuredOutput: boolean;
  readonly structuredOutputPointer?: string;
  readonly hasOutputConfig: boolean;
  readonly outputConfigPointer?: string;
  readonly hasTextFormat: boolean;
  readonly textFormatPointer?: string;
  readonly hasResponseFormat: boolean;
  readonly responseFormatPointer?: string;
  readonly hasBareSchemaResponseFormat: boolean;
  readonly hasOpenAiJsonSchemaResponseFormat: boolean;
  readonly hasInvalidInteractionsResponseFormat: boolean;
  readonly invalidInteractionsResponseFormatPointer?: string;
  readonly hasLegacyResponseMimeType: boolean;
  readonly legacyResponseMimeTypePointer?: string;
  readonly hasLegacyResponseSchema: boolean;
  readonly legacyResponseSchemaPointer?: string;
  readonly hasLegacyImageConfig: boolean;
  readonly legacyImageConfigPointer?: string;
  readonly nonAsciiPointer?: string;
  readonly nonAsciiSample?: string;
}

export interface EvaluateOptions {
  readonly assumeStrict?: boolean;
}

export interface ParsedArtifact {
  readonly filePath: string;
  readonly kind: ArtifactKind;
  readonly raw: JsonObject;
  readonly schemas: readonly ExtractedSchema[];
  readonly requestContext?: RequestContext;
}

export interface RefCycle {
  readonly pointer: string;
  readonly targetRef: string;
  readonly bounded: boolean;
  readonly viaRequired: boolean;
  readonly viaPositiveMinItems: boolean;
}

export interface ComplexityMetrics {
  readonly maxDepth: number;
  readonly objectCount: number;
  readonly propertyCount: number;
  readonly totalPropertyNameChars: number;
  readonly totalStringChars: number;
  readonly optionalPropertyCount: number;
  readonly unionCount: number;
  readonly enumValueCount: number;
  readonly maxEnumSize: number;
  readonly arrayBoundDuplication: number;
  readonly numericBoundCount: number;
  readonly refCount: number;
  readonly cycles: readonly RefCycle[];
  readonly branchingFactor: number;
  readonly complexityScore: number;
  readonly truncated: boolean;
}

export interface SchemaMetricSummary {
  readonly name: string;
  readonly role: SchemaRole;
  readonly pointerPrefix: string;
  readonly metrics: ComplexityMetrics;
}

export interface ArtifactReport {
  readonly filePath: string;
  readonly kind: ArtifactKind;
  readonly schemas: readonly SchemaMetricSummary[];
  readonly diagnostics: readonly Diagnostic[];
}

export interface ClassificationCounts {
  readonly REJECT: number;
  readonly SILENT_STRIP: number;
  readonly UNKNOWN: number;
}

export interface SurfaceSummary extends ClassificationCounts {
  readonly provider: ProviderId;
  readonly apiSurface: ApiSurface;
  readonly total: number;
}

export interface ScanSummary {
  readonly artifactCount: number;
  readonly schemaCount: number;
  readonly counts: ClassificationCounts;
  readonly bySurface: readonly SurfaceSummary[];
  readonly totalDiagnostics: number;
}

export interface ScanReport {
  readonly tool: string;
  readonly version: string;
  readonly disclaimer: string;
  readonly generatedAt: string;
  readonly sourceProvider?: ProviderId;
  readonly targets: readonly ApiSurface[];
  readonly artifacts: readonly ArtifactReport[];
  readonly summary: ScanSummary;
}

export interface RuleFreshnessEntry {
  readonly ruleId: string;
  readonly provider: ProviderId;
  readonly apiSurface: ApiSurface;
  readonly lastVerified: string;
  readonly ageDays: number | null;
  readonly stale: boolean;
  readonly reason?: string;
  readonly sourceUrl: string;
}

export interface RuleFreshnessReport {
  readonly referenceDate: string;
  readonly maxAgeDays: number;
  readonly totalRules: number;
  readonly staleCount: number;
  readonly passed: boolean;
  readonly entries: readonly RuleFreshnessEntry[];
}
