import { analyzeSchemaComplexity } from '../complexity.js';
import {
  ALL_API_SURFACES,
  DEFAULT_TARGET_SURFACES,
  PROVIDER_DEFAULT_SURFACE,
  type ApiSurface,
  type ArtifactReport,
  type ComplexityMetrics,
  type Diagnostic,
  type EvaluateOptions,
  type ParsedArtifact,
  type ProviderId,
  type RuleFreshnessEntry,
  type RuleFreshnessReport,
  type RuleMetadata,
  type SchemaMetricSummary,
} from '../types.js';
import { ANTHROPIC_RULES, evaluateAnthropic } from './anthropic.js';
import { GEMINI_RULES, evaluateGemini } from './gemini.js';
import { OPENAI_RULES, evaluateOpenAi } from './openai.js';

export const ALL_RULES: readonly RuleMetadata[] = [
  ...OPENAI_RULES,
  ...ANTHROPIC_RULES,
  ...GEMINI_RULES,
];

const RULE_BY_ID = new Map<string, RuleMetadata>(ALL_RULES.map((r) => [r.id, r]));

export function getRuleById(id: string): RuleMetadata | undefined {
  return RULE_BY_ID.get(id);
}

const VALID_SURFACE_SET = new Set<string>(ALL_API_SURFACES);

export function resolveTargetSurfaces(rawTargets?: string): ApiSurface[] {
  if (!rawTargets || rawTargets.trim() === '') {
    return [...DEFAULT_TARGET_SURFACES];
  }

  const resolved: ApiSurface[] = [];
  const seen = new Set<ApiSurface>();

  const add = (surface: ApiSurface): void => {
    if (!seen.has(surface)) {
      seen.add(surface);
      resolved.push(surface);
    }
  };

  for (const token of rawTargets.split(',')) {
    const normalized = token.trim().toLowerCase();
    if (normalized === '') {
      continue;
    }
    if (normalized === 'all') {
      for (const s of ALL_API_SURFACES) {
        add(s);
      }
    } else if (normalized === 'openai' || normalized === 'anthropic' || normalized === 'gemini') {
      add(PROVIDER_DEFAULT_SURFACE[normalized]);
    } else if (VALID_SURFACE_SET.has(normalized)) {
      add(normalized as ApiSurface);
    } else {
      throw new Error(
        `Unknown target "${token.trim()}". Expected provider (openai, anthropic, gemini), "all", or API surface (${ALL_API_SURFACES.join(', ')}).`,
      );
    }
  }

  if (resolved.length === 0) {
    throw new Error('No valid target providers or API surfaces were specified.');
  }

  return resolved;
}

export function parseProviderId(raw: string): ProviderId {
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'openai' || normalized === 'anthropic' || normalized === 'gemini') {
    return normalized;
  }
  throw new Error(`Unknown provider "${raw}". Expected one of: openai, anthropic, gemini.`);
}

export function evaluateArtifact(
  artifact: ParsedArtifact,
  targets: readonly ApiSurface[],
  options: EvaluateOptions = {},
): ArtifactReport {
  const complexityByPointer = new Map<string, ComplexityMetrics>();
  const schemas: SchemaMetricSummary[] = [];

  for (const extracted of artifact.schemas) {
    const metrics = analyzeSchemaComplexity(extracted.schema, extracted.pointerPrefix);
    complexityByPointer.set(extracted.pointerPrefix, metrics);
    schemas.push({
      name: extracted.name,
      role: extracted.role,
      pointerPrefix: extracted.pointerPrefix === '' ? '/' : extracted.pointerPrefix,
      metrics,
    });
  }

  const diagnostics: Diagnostic[] = [];

  for (const surface of targets) {
    switch (surface) {
      case 'openai-responses-strict':
      case 'openai-chat-strict':
        diagnostics.push(...evaluateOpenAi(artifact, surface, complexityByPointer, options));
        break;
      case 'anthropic-messages-output-config':
      case 'anthropic-tools-strict':
        diagnostics.push(...evaluateAnthropic(artifact, surface, complexityByPointer, options));
        break;
      case 'gemini-interactions-2026-05':
      case 'gemini-generate-content-legacy':
        diagnostics.push(...evaluateGemini(artifact, surface, complexityByPointer));
        break;
    }
  }

  return {
    filePath: artifact.filePath,
    kind: artifact.kind,
    schemas,
    diagnostics,
  };
}

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseUtcDateMs(isoDate: string): number | null {
  const match = ISO_DATE_RE.exec(isoDate);
  if (!match) {
    return null;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const ms = Date.UTC(year, month - 1, day);
  const check = new Date(ms);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return ms;
}

const MS_PER_DAY = 86_400_000;

export function checkRuleFreshness(
  maxAgeDays: number,
  referenceDate?: string,
  rules: readonly RuleMetadata[] = ALL_RULES,
): RuleFreshnessReport {
  if (!Number.isInteger(maxAgeDays) || maxAgeDays < 0) {
    throw new Error(`--max-age-days must be a non-negative integer, received: ${maxAgeDays}`);
  }

  const refStr = referenceDate ?? new Date().toISOString().slice(0, 10);
  const refMs = parseUtcDateMs(refStr);
  if (refMs === null) {
    throw new Error(`Invalid reference date "${refStr}". Expected YYYY-MM-DD.`);
  }

  const entries: RuleFreshnessEntry[] = [];
  let staleCount = 0;

  for (const rule of rules) {
    if (!/^https:\/\/\S+$/i.test(rule.sourceUrl)) {
      staleCount += 1;
      entries.push({
        ruleId: rule.id,
        provider: rule.provider,
        apiSurface: rule.apiSurface,
        lastVerified: rule.lastVerified,
        ageDays: null,
        stale: true,
        reason: 'Invalid or missing HTTPS sourceUrl provenance metadata',
        sourceUrl: rule.sourceUrl,
      });
      continue;
    }

    const verifiedMs = parseUtcDateMs(rule.lastVerified);
    if (verifiedMs === null) {
      staleCount += 1;
      entries.push({
        ruleId: rule.id,
        provider: rule.provider,
        apiSurface: rule.apiSurface,
        lastVerified: rule.lastVerified,
        ageDays: null,
        stale: true,
        reason: 'Invalid or missing lastVerified date (expected YYYY-MM-DD)',
        sourceUrl: rule.sourceUrl,
      });
      continue;
    }

    const ageDays = Math.floor((refMs - verifiedMs) / MS_PER_DAY);
    if (ageDays < -1) {
      staleCount += 1;
      entries.push({
        ruleId: rule.id,
        provider: rule.provider,
        apiSurface: rule.apiSurface,
        lastVerified: rule.lastVerified,
        ageDays,
        stale: true,
        reason: `lastVerified (${rule.lastVerified}) is in the future relative to ${refStr}`,
        sourceUrl: rule.sourceUrl,
      });
    } else if (ageDays > maxAgeDays) {
      staleCount += 1;
      entries.push({
        ruleId: rule.id,
        provider: rule.provider,
        apiSurface: rule.apiSurface,
        lastVerified: rule.lastVerified,
        ageDays,
        stale: true,
        reason: `Rule age (${ageDays}d) exceeds --max-age-days (${maxAgeDays}d)`,
        sourceUrl: rule.sourceUrl,
      });
    } else {
      entries.push({
        ruleId: rule.id,
        provider: rule.provider,
        apiSurface: rule.apiSurface,
        lastVerified: rule.lastVerified,
        ageDays: Math.max(0, ageDays),
        stale: false,
        sourceUrl: rule.sourceUrl,
      });
    }
  }

  return {
    referenceDate: refStr,
    maxAgeDays,
    totalRules: rules.length,
    staleCount,
    passed: staleCount === 0,
    entries,
  };
}
