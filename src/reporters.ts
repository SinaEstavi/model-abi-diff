import { getRuleById } from './rules/index.js';
import {
  PACKAGE_NAME,
  PACKAGE_VERSION,
  REPOSITORY_URL,
  type ApiSurface,
  type ArtifactReport,
  type Classification,
  type Diagnostic,
  type RuleFreshnessReport,
  type RuleMetadata,
  type ScanReport,
} from './types.js';

function countBySurface(
  diagnostics: readonly Diagnostic[],
  surface: ApiSurface,
): { REJECT: number; SILENT_STRIP: number; UNKNOWN: number } {
  let REJECT = 0;
  let SILENT_STRIP = 0;
  let UNKNOWN = 0;
  for (const d of diagnostics) {
    if (d.apiSurface !== surface) continue;
    if (d.classification === 'REJECT') REJECT += 1;
    else if (d.classification === 'SILENT_STRIP') SILENT_STRIP += 1;
    else UNKNOWN += 1;
  }
  return { REJECT, SILENT_STRIP, UNKNOWN };
}

function formatMatrixCell(counts: {
  REJECT: number;
  SILENT_STRIP: number;
  UNKNOWN: number;
}): string {
  const parts: string[] = [];
  if (counts.REJECT > 0) parts.push(`REJECT(${counts.REJECT})`);
  if (counts.SILENT_STRIP > 0) parts.push(`STRIP(${counts.SILENT_STRIP})`);
  if (counts.UNKNOWN > 0) parts.push(`UNK(${counts.UNKNOWN})`);
  return parts.length === 0 ? 'PASS' : parts.join(' ');
}

function renderAsciiTable(headers: readonly string[], rows: readonly (readonly string[])[]): string {
  const widths = headers.map((h, i) => {
    let max = h.length;
    for (const row of rows) {
      const cell = row[i] ?? '';
      if (cell.length > max) max = cell.length;
    }
    return max;
  });

  const sep = `+${widths.map((w) => '-'.repeat(w + 2)).join('+')}+`;
  const renderRow = (cells: readonly string[]): string =>
    `|${cells.map((c, i) => ` ${c.padEnd(widths[i] ?? c.length)} `).join('|')}|`;

  const lines: string[] = [sep, renderRow(headers), sep];
  for (const row of rows) {
    lines.push(renderRow(row));
  }
  lines.push(sep);
  return lines.join('\n');
}

function shortSurfaceHeader(surface: ApiSurface): string {
  switch (surface) {
    case 'openai-responses-strict':
      return 'openai-responses';
    case 'openai-chat-strict':
      return 'openai-chat';
    case 'anthropic-messages-output-config':
      return 'anthropic-output';
    case 'anthropic-tools-strict':
      return 'anthropic-tools';
    case 'gemini-interactions-2026-05':
      return 'gemini-interactions';
    case 'gemini-generate-content-legacy':
      return 'gemini-legacy';
  }
}

export function formatTable(report: ScanReport): string {
  const lines: string[] = [];
  lines.push(`${report.tool} v${report.version}`);
  lines.push(`Notice: ${report.disclaimer}`);
  if (report.sourceProvider) {
    lines.push(`Source provider hint: ${report.sourceProvider}`);
  }
  lines.push(`Targets: ${report.targets.join(', ')}`);
  lines.push('');

  // 1. Compatibility Matrix
  lines.push('=== Compatibility Matrix ===');
  const headers = ['Artifact', 'Kind', ...report.targets.map(shortSurfaceHeader)];
  const rows: string[][] = report.artifacts.map((artifact) => [
    artifact.filePath,
    artifact.kind,
    ...report.targets.map((surface) => formatMatrixCell(countBySurface(artifact.diagnostics, surface))),
  ]);

  rows.push([
    `TOTAL (${report.summary.artifactCount} artifact${report.summary.artifactCount === 1 ? '' : 's'})`,
    `${report.summary.schemaCount} schema${report.summary.schemaCount === 1 ? '' : 's'}`,
    ...report.summary.bySurface.map((s) =>
      formatMatrixCell({
        REJECT: s.REJECT,
        SILENT_STRIP: s.SILENT_STRIP,
        UNKNOWN: s.UNKNOWN,
      }),
    ),
  ]);

  lines.push(renderAsciiTable(headers, rows));
  lines.push(
    `Summary: REJECT=${report.summary.counts.REJECT}  SILENT_STRIP=${report.summary.counts.SILENT_STRIP}  UNKNOWN=${report.summary.counts.UNKNOWN}  TOTAL=${report.summary.totalDiagnostics}`,
  );
  lines.push('');

  // 2. Grammar Complexity Summary
  const complexityRows: string[][] = [];
  for (const artifact of report.artifacts) {
    for (const s of artifact.schemas) {
      const unbounded = s.metrics.cycles.filter((c) => !c.bounded).length;
      const bounded = s.metrics.cycles.length - unbounded;
      const cycleSummary =
        s.metrics.cycles.length === 0
          ? 'none'
          : `${bounded} bounded / ${unbounded} unbounded`;
      complexityRows.push([
        artifact.filePath,
        `${s.name} (${s.pointerPrefix})`,
        String(s.metrics.maxDepth),
        String(s.metrics.branchingFactor),
        String(s.metrics.complexityScore),
        String(s.metrics.unionCount),
        String(s.metrics.enumValueCount),
        cycleSummary,
      ]);
    }
  }

  if (complexityRows.length > 0) {
    lines.push('=== Grammar Complexity & Cycle Analysis ===');
    lines.push(
      renderAsciiTable(
        ['Artifact', 'Schema', 'Depth', 'Branching', 'Score', 'Unions', 'Enums', '$ref Cycles'],
        complexityRows,
      ),
    );
    lines.push('');
  }

  // 3. Detailed Diagnostics
  lines.push('=== Diagnostics ===');
  if (report.summary.totalDiagnostics === 0) {
    lines.push('No compatibility issues detected for the selected target surfaces.');
  } else {
    for (const artifact of report.artifacts) {
      if (artifact.diagnostics.length === 0) {
        continue;
      }
      lines.push(`-- ${artifact.filePath} (${artifact.kind}) --`);
      for (const diag of sortDiagnostics(artifact.diagnostics)) {
        const detailPart = diag.detail ? ` | ${diag.detail}` : '';
        lines.push(
          `  [${diag.classification}] ${diag.ruleId} (${diag.apiSurface}) @ ${diag.jsonPointer}${detailPart}`,
        );
        lines.push(`    Why: ${diag.message}`);
        lines.push(`    Fix: ${diag.suggestion}`);
        lines.push(`    Ref: ${diag.sourceUrl} (verified ${diag.lastVerified})`);
      }
      lines.push('');
    }
  }

  return lines.join('\n').trimEnd() + '\n';
}

function escapeMd(text: string): string {
  return text.replaceAll('|', '\\|').replaceAll('\n', ' ');
}

export function formatMarkdown(report: ScanReport): string {
  const lines: string[] = [];
  lines.push(`# ${report.tool} v${report.version} Compatibility Report`);
  lines.push('');
  lines.push(`> **Static Heuristic Notice:** ${report.disclaimer}`);
  lines.push('');
  lines.push(
    `- **Targets:** \`${report.targets.join('`, `')}\``,
  );
  if (report.sourceProvider) {
    lines.push(`- **Source provider hint:** \`${report.sourceProvider}\``);
  }
  lines.push(
    `- **Summary:** \`REJECT=${report.summary.counts.REJECT}\` | \`SILENT_STRIP=${report.summary.counts.SILENT_STRIP}\` | \`UNKNOWN=${report.summary.counts.UNKNOWN}\``,
  );
  lines.push('');

  lines.push('## Compatibility Matrix');
  lines.push('');
  const headers = ['Artifact', 'Kind', ...report.targets.map((s) => `\`${s}\``)];
  lines.push(`| ${headers.join(' | ')} |`);
  lines.push(`| ${headers.map(() => '---').join(' | ')} |`);

  for (const artifact of report.artifacts) {
    const cells = [
      `\`${escapeMd(artifact.filePath)}\``,
      `\`${artifact.kind}\``,
      ...report.targets.map((surface) => formatMatrixCell(countBySurface(artifact.diagnostics, surface))),
    ];
    lines.push(`| ${cells.join(' | ')} |`);
  }
  lines.push('');

  lines.push('## Diagnostics');
  lines.push('');
  if (report.summary.totalDiagnostics === 0) {
    lines.push('No compatibility issues detected for the selected target surfaces.');
  } else {
    lines.push('| Class | Rule | Surface | File | JSON Pointer | Detail | Source |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- |');
    for (const artifact of report.artifacts) {
      for (const diag of sortDiagnostics(artifact.diagnostics)) {
        lines.push(
          `| \`${diag.classification}\` | \`${diag.ruleId}\` | \`${diag.apiSurface}\` | \`${escapeMd(diag.filePath)}\` | \`${escapeMd(diag.jsonPointer)}\` | ${escapeMd(diag.detail ?? diag.message)} | [docs](${diag.sourceUrl}) (${diag.lastVerified}) |`,
        );
      }
    }
  }
  lines.push('');

  return lines.join('\n');
}

export function formatJson(report: ScanReport): string {
  return `${JSON.stringify(report, null, 2)}\n`;
}

function classificationToSarifLevel(classification: Classification): 'error' | 'warning' | 'note' {
  switch (classification) {
    case 'REJECT':
      return 'error';
    case 'SILENT_STRIP':
      return 'warning';
    case 'UNKNOWN':
      return 'note';
  }
}

function toSarifRuleName(ruleId: string): string {
  return ruleId
    .split(/[^A-Za-z0-9]+/)
    .filter((part) => part.length > 0)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join('');
}

function toSarifArtifactLocation(filePath: string): { uri: string; uriBaseId?: string } {
  const normalized = filePath.replaceAll('\\', '/');
  if (/^[A-Za-z]:\//.test(normalized)) {
    const drive = normalized.slice(0, 2);
    const rest = normalized
      .slice(3)
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/');
    return { uri: `file:///${drive}/${rest}` };
  }
  if (normalized.startsWith('/')) {
    const rest = normalized
      .slice(1)
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/');
    return { uri: `file:///${rest}` };
  }
  const encoded = normalized
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  return { uri: encoded, uriBaseId: '%SRCROOT%' };
}

export function formatSarif(report: ScanReport): string {
  const usedRuleMap = new Map<string, RuleMetadata>();
  const orderedDiagnostics: Diagnostic[] = [];

  for (const artifact of report.artifacts) {
    for (const diag of sortDiagnostics(artifact.diagnostics)) {
      orderedDiagnostics.push(diag);
      const ruleMeta = getRuleById(diag.ruleId);
      if (ruleMeta && !usedRuleMap.has(ruleMeta.id)) {
        usedRuleMap.set(ruleMeta.id, ruleMeta);
      }
    }
  }

  const sortedRules = [...usedRuleMap.values()].sort((a, b) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
  );
  const ruleIndexById = new Map<string, number>(
    sortedRules.map((rule, idx) => [rule.id, idx]),
  );

  const rules = sortedRules.map((rule) => ({
    id: rule.id,
    name: toSarifRuleName(rule.id),
    shortDescription: {
      text: rule.message,
    },
    help: {
      text: `${rule.suggestion} Official documentation: ${rule.sourceUrl} (verified ${rule.lastVerified}).`,
    },
    helpUri: rule.sourceUrl,
    defaultConfiguration: {
      level: classificationToSarifLevel(rule.classification),
    },
    properties: {
      provider: rule.provider,
      apiSurface: rule.apiSurface,
      modelFamily: rule.modelFamily,
      classification: rule.classification,
      lastVerified: rule.lastVerified,
    },
  }));

  const results: Array<Record<string, unknown>> = orderedDiagnostics.map((diag) => {
    const messageText = [
      diag.message,
      diag.detail ? `Observed: ${diag.detail}.` : undefined,
      `Suggestion: ${diag.suggestion}`,
    ]
      .filter((part): part is string => part !== undefined)
      .join(' ');

    const ruleIndex = ruleIndexById.get(diag.ruleId);

    return {
      ruleId: diag.ruleId,
      ...(ruleIndex !== undefined ? { ruleIndex } : {}),
      level: classificationToSarifLevel(diag.classification),
      message: {
        text: messageText,
      },
      locations: [
        {
          physicalLocation: {
            artifactLocation: toSarifArtifactLocation(diag.filePath),
            region: {
              startLine: 1,
            },
          },
          logicalLocations: [
            {
              name: diag.jsonPointer,
              fullyQualifiedName: diag.jsonPointer,
              kind: 'json-pointer',
            },
          ],
        },
      ],
      properties: {
        classification: diag.classification,
        provider: diag.provider,
        apiSurface: diag.apiSurface,
        modelFamily: diag.modelFamily,
        jsonPointer: diag.jsonPointer,
        suggestion: diag.suggestion,
        sourceUrl: diag.sourceUrl,
        lastVerified: diag.lastVerified,
      },
    };
  });

  const sarif = {
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs: [
      {
        tool: {
          driver: {
            name: PACKAGE_NAME,
            version: PACKAGE_VERSION,
            semanticVersion: PACKAGE_VERSION,
            informationUri: REPOSITORY_URL,
            rules,
          },
        },
        results,
        properties: {
          disclaimer: report.disclaimer,
          targets: report.targets,
          summary: report.summary,
        },
      },
    ],
  };

  return `${JSON.stringify(sarif, null, 2)}\n`;
}

export function formatRuleFreshnessTable(report: RuleFreshnessReport): string {
  const lines: string[] = [];
  lines.push(
    `Rule Freshness Check (reference=${report.referenceDate}, maxAgeDays=${report.maxAgeDays})`,
  );
  lines.push(
    `Status: ${report.passed ? 'PASS' : 'FAIL'} (${report.totalRules - report.staleCount}/${report.totalRules} fresh, ${report.staleCount} stale)`,
  );
  lines.push('');

  if (report.staleCount > 0) {
    const staleRows = report.entries
      .filter((e) => e.stale)
      .map((e) => [
        e.ruleId,
        e.apiSurface,
        e.lastVerified || '(missing)',
        e.ageDays === null ? 'invalid' : `${e.ageDays}d`,
        e.reason ?? 'stale',
      ]);
    lines.push(
      renderAsciiTable(['Rule ID', 'API Surface', 'Last Verified', 'Age', 'Reason'], staleRows),
    );
  } else {
    const bySurface = new Map<
      ApiSurface,
      { count: number; oldestVerified: string; maxAge: number }
    >();
    for (const entry of report.entries) {
      const existing = bySurface.get(entry.apiSurface);
      const age = entry.ageDays ?? 0;
      if (!existing) {
        bySurface.set(entry.apiSurface, {
          count: 1,
          oldestVerified: entry.lastVerified,
          maxAge: age,
        });
      } else {
        existing.count += 1;
        if (entry.lastVerified < existing.oldestVerified) {
          existing.oldestVerified = entry.lastVerified;
        }
        if (age > existing.maxAge) {
          existing.maxAge = age;
        }
      }
    }

    const rows = [...bySurface.entries()].map(([surface, info]) => [
      surface,
      String(info.count),
      info.oldestVerified,
      `${info.maxAge}d`,
      'OK',
    ]);
    lines.push(
      renderAsciiTable(['API Surface', 'Rules', 'Oldest Verified', 'Max Age', 'Status'], rows),
    );
  }

  return `${lines.join('\n')}\n`;
}

const CLASSIFICATION_ORDER: Readonly<Record<Classification, number>> = {
  REJECT: 0,
  SILENT_STRIP: 1,
  UNKNOWN: 2,
};

function sortDiagnostics(diagnostics: readonly Diagnostic[]): Diagnostic[] {
  return [...diagnostics].sort((a, b) => {
    const clsDiff = CLASSIFICATION_ORDER[a.classification] - CLASSIFICATION_ORDER[b.classification];
    if (clsDiff !== 0) return clsDiff;
    if (a.apiSurface !== b.apiSurface) return a.apiSurface < b.apiSurface ? -1 : 1;
    if (a.ruleId !== b.ruleId) return a.ruleId < b.ruleId ? -1 : 1;
    if (a.jsonPointer !== b.jsonPointer) return a.jsonPointer < b.jsonPointer ? -1 : 1;
    return 0;
  });
}

export function formatArtifactReportSummary(artifact: ArtifactReport): string {
  return `${artifact.filePath}: ${artifact.diagnostics.length} diagnostic(s)`;
}
