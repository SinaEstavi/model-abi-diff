import { collectJsonFiles, normalizeDisplayPath, parseArtifactFile } from './parsers.js';
import { evaluateArtifact } from './rules/index.js';
import {
  DEFAULT_TARGET_SURFACES,
  HEURISTIC_DISCLAIMER,
  PACKAGE_NAME,
  PACKAGE_VERSION,
  type ApiSurface,
  type ArtifactReport,
  type ClassificationCounts,
  type ParsedArtifact,
  type ProviderId,
  type ScanReport,
  type SurfaceSummary,
} from './types.js';

export interface ScanOptions {
  readonly targets?: readonly ApiSurface[];
  readonly sourceProvider?: ProviderId;
  readonly baseDir?: string;
  readonly assumeStrict?: boolean;
}

export interface ExitCodeOptions {
  readonly failOnSilentStrip?: boolean;
  readonly failOnUnknown?: boolean;
}

export interface PathScanResult {
  readonly report: ScanReport;
  readonly errors: readonly string[];
  readonly skippedFiles: readonly string[];
}

function surfaceToProvider(surface: ApiSurface): ProviderId {
  if (surface.startsWith('openai-')) return 'openai';
  if (surface.startsWith('anthropic-')) return 'anthropic';
  return 'gemini';
}

export function scanArtifacts(
  artifacts: readonly ParsedArtifact[],
  options: ScanOptions = {},
): ScanReport {
  const targets = options.targets && options.targets.length > 0
    ? [...options.targets]
    : [...DEFAULT_TARGET_SURFACES];

  const evalOptions =
    options.assumeStrict !== undefined ? { assumeStrict: options.assumeStrict } : {};
  const artifactReports: ArtifactReport[] = artifacts.map((artifact) =>
    evaluateArtifact(artifact, targets, evalOptions),
  );

  let rejectCount = 0;
  let silentStripCount = 0;
  let unknownCount = 0;
  let schemaCount = 0;

  const surfaceBuckets = new Map<
    ApiSurface,
    { REJECT: number; SILENT_STRIP: number; UNKNOWN: number }
  >();
  for (const surface of targets) {
    surfaceBuckets.set(surface, { REJECT: 0, SILENT_STRIP: 0, UNKNOWN: 0 });
  }

  for (const report of artifactReports) {
    schemaCount += report.schemas.length;
    for (const diag of report.diagnostics) {
      if (diag.classification === 'REJECT') rejectCount += 1;
      else if (diag.classification === 'SILENT_STRIP') silentStripCount += 1;
      else unknownCount += 1;

      const bucket = surfaceBuckets.get(diag.apiSurface);
      if (bucket) {
        bucket[diag.classification] += 1;
      }
    }
  }

  const counts: ClassificationCounts = {
    REJECT: rejectCount,
    SILENT_STRIP: silentStripCount,
    UNKNOWN: unknownCount,
  };

  const bySurface: SurfaceSummary[] = targets.map((surface) => {
    const bucket = surfaceBuckets.get(surface) ?? { REJECT: 0, SILENT_STRIP: 0, UNKNOWN: 0 };
    return {
      provider: surfaceToProvider(surface),
      apiSurface: surface,
      REJECT: bucket.REJECT,
      SILENT_STRIP: bucket.SILENT_STRIP,
      UNKNOWN: bucket.UNKNOWN,
      total: bucket.REJECT + bucket.SILENT_STRIP + bucket.UNKNOWN,
    };
  });

  return {
    tool: PACKAGE_NAME,
    version: PACKAGE_VERSION,
    disclaimer: HEURISTIC_DISCLAIMER,
    generatedAt: new Date().toISOString(),
    ...(options.sourceProvider !== undefined ? { sourceProvider: options.sourceProvider } : {}),
    targets,
    artifacts: artifactReports,
    summary: {
      artifactCount: artifactReports.length,
      schemaCount,
      counts,
      bySurface,
      totalDiagnostics: rejectCount + silentStripCount + unknownCount,
    },
  };
}

export function scanPaths(
  inputPaths: readonly string[],
  options: ScanOptions = {},
): PathScanResult {
  const collection = collectJsonFiles(inputPaths);
  const errors = [...collection.errors];
  const skippedFiles: string[] = [];
  const artifacts: ParsedArtifact[] = [];

  for (const filePath of collection.files) {
    const isExplicit = collection.explicitFiles.has(filePath);
    try {
      const parsed = parseArtifactFile(filePath, options.baseDir);
      if (parsed === null) {
        const display = normalizeDisplayPath(filePath, options.baseDir);
        if (isExplicit) {
          errors.push(
            `File "${display}" is valid JSON but does not match a JSON Schema, MCP tools/list manifest, or provider request config.`,
          );
        } else {
          skippedFiles.push(display);
        }
      } else {
        artifacts.push(parsed);
      }
    } catch (err) {
      const display = normalizeDisplayPath(filePath, options.baseDir);
      const message = err instanceof Error ? err.message : String(err);
      if (isExplicit || filePath.toLowerCase().endsWith('.schema.json')) {
        errors.push(`Failed to parse "${display}": ${message}`);
      } else {
        skippedFiles.push(`${display} (parse error: ${message})`);
      }
    }
  }

  const report = scanArtifacts(artifacts, options);
  return { report, errors, skippedFiles };
}

export function computeExitCode(
  report: ScanReport,
  options: ExitCodeOptions = {},
): number {
  if (report.summary.counts.REJECT > 0) {
    return 1;
  }
  if (options.failOnSilentStrip && report.summary.counts.SILENT_STRIP > 0) {
    return 1;
  }
  if (options.failOnUnknown && report.summary.counts.UNKNOWN > 0) {
    return 1;
  }
  return 0;
}
