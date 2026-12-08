#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeExitCode, scanPaths } from './engine.js';
import {
  formatJson,
  formatMarkdown,
  formatRuleFreshnessTable,
  formatSarif,
  formatTable,
} from './reporters.js';
import { checkRuleFreshness, parseProviderId, resolveTargetSurfaces } from './rules/index.js';
import {
  ALL_API_SURFACES,
  PACKAGE_NAME,
  PACKAGE_VERSION,
  type OutputFormat,
  type ProviderId,
  type ScanReport,
} from './types.js';

const USAGE = `${PACKAGE_NAME} v${PACKAGE_VERSION}
Offline static compatibility linter for JSON Schemas, MCP tool manifests, and LLM request configs.

Usage:
  model-abi-diff scan <path...> [options]
  model-abi-diff check-rules [--max-age-days <n>] [--reference-date <YYYY-MM-DD>] [--format <table|json>]
  model-abi-diff demo [--format <table|markdown|json|sarif>] [--to <targets>] [--assume-strict] [--strict-exit]
  model-abi-diff --help | --version

Commands:
  scan          Scan one or more JSON files or directories recursively.
  check-rules   Verify every vendor rule's lastVerified date is within --max-age-days (default: 60).
  demo          Run a 100% offline local demonstration against 3 bundled realistic fixtures.

Scan Options:
  --from <provider>             Optional source provider hint (openai, anthropic, gemini).
  --to <targets>                Comma-separated providers (openai, anthropic, gemini), "all", or API surfaces:
                                ${ALL_API_SURFACES.join(', ')}
                                (default: openai,anthropic,gemini)
  --format <fmt>                Output format: table | markdown | json | sarif (default: table).
  -o, --output <file>           Write output report to a file in addition to stdout (or instead of stdout when SARIF/JSON).
  --assume-strict               Enforce strict-only tool rules (e.g. additionalProperties: false) on Chat/Anthropic tools and MCP manifests even when "strict": true is omitted.
  --fail-on-silent-strip        Exit with code 1 if any SILENT_STRIP diagnostics are found.
  --fail-on-unknown             Exit with code 1 if any UNKNOWN diagnostics are found.

Exit Codes:
  0  Compatible (or all rules fresh in check-rules; demo defaults to 0 unless --strict-exit)
  1  One or more REJECT diagnostics found (or SILENT_STRIP / UNKNOWN with fail flags; stale rule in check-rules)
  2  CLI usage, file I/O, or JSON parse error
`;

function parseFormat(raw: string): OutputFormat {
  const normalized = raw.trim().toLowerCase();
  if (
    normalized === 'table' ||
    normalized === 'markdown' ||
    normalized === 'json' ||
    normalized === 'sarif'
  ) {
    return normalized;
  }
  throw new Error(
    `Invalid --format "${raw}". Expected one of: table, markdown, json, sarif.`,
  );
}

function renderReport(report: ScanReport, format: OutputFormat): string {
  switch (format) {
    case 'table':
      return formatTable(report);
    case 'markdown':
      return formatMarkdown(report);
    case 'json':
      return formatJson(report);
    case 'sarif':
      return formatSarif(report);
  }
}

function requireNextArg(args: readonly string[], index: number, flag: string): string {
  const value = args[index + 1];
  if (value === undefined || value.startsWith('-')) {
    throw new Error(`Flag "${flag}" requires a value.`);
  }
  return value;
}

function runScanCommand(args: readonly string[]): number {
  const paths: string[] = [];
  let sourceProvider: ProviderId | undefined;
  let targetsRaw: string | undefined;
  let format: OutputFormat = 'table';
  let outputFile: string | undefined;
  let assumeStrict = false;
  let failOnSilentStrip = false;
  let failOnUnknown = false;

  let optionsEnded = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (optionsEnded) {
      paths.push(arg);
      continue;
    }
    if (arg === '--') {
      optionsEnded = true;
    } else if (arg === '--from') {
      sourceProvider = parseProviderId(requireNextArg(args, i, '--from'));
      i += 1;
    } else if (arg.startsWith('--from=')) {
      sourceProvider = parseProviderId(arg.slice('--from='.length));
    } else if (arg === '--to') {
      targetsRaw = requireNextArg(args, i, '--to');
      i += 1;
    } else if (arg.startsWith('--to=')) {
      targetsRaw = arg.slice('--to='.length);
    } else if (arg === '--format') {
      format = parseFormat(requireNextArg(args, i, '--format'));
      i += 1;
    } else if (arg.startsWith('--format=')) {
      format = parseFormat(arg.slice('--format='.length));
    } else if (arg === '--output' || arg === '-o') {
      outputFile = requireNextArg(args, i, arg);
      i += 1;
    } else if (arg.startsWith('--output=')) {
      outputFile = arg.slice('--output='.length);
    } else if (arg === '--assume-strict') {
      assumeStrict = true;
    } else if (arg === '--fail-on-silent-strip') {
      failOnSilentStrip = true;
    } else if (arg === '--fail-on-unknown') {
      failOnUnknown = true;
    } else if (arg === '-h' || arg === '--help') {
      process.stdout.write(USAGE);
      return 0;
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option "${arg}" for scan command.`);
    } else {
      paths.push(arg);
    }
  }

  if (paths.length === 0) {
    throw new Error('The "scan" command requires at least one file or directory path.');
  }

  const targets = resolveTargetSurfaces(targetsRaw);
  const { report, errors } = scanPaths(paths, {
    targets,
    ...(sourceProvider !== undefined ? { sourceProvider } : {}),
    ...(assumeStrict ? { assumeStrict } : {}),
  });

  if (errors.length > 0) {
    for (const err of errors) {
      process.stderr.write(`Error: ${err}\n`);
    }
    return 2;
  }

  if (report.summary.artifactCount === 0) {
    process.stderr.write(
      'Error: No recognizable JSON Schema, MCP tools/list manifest, or provider request config files found.\n',
    );
    return 2;
  }

  const rendered = renderReport(report, format);
  if (outputFile !== undefined) {
    fs.mkdirSync(path.dirname(path.resolve(outputFile)), { recursive: true });
    fs.writeFileSync(outputFile, rendered, 'utf8');
    if (format === 'table' || format === 'markdown') {
      process.stdout.write(rendered);
    }
  } else {
    process.stdout.write(rendered);
  }

  return computeExitCode(report, { failOnSilentStrip, failOnUnknown });
}

function runCheckRulesCommand(args: readonly string[]): number {
  let maxAgeDays = 60;
  let referenceDate: string | undefined;
  let format: 'table' | 'json' = 'table';

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === '--max-age-days') {
      const val = requireNextArg(args, i, '--max-age-days');
      maxAgeDays = parseNonNegativeInt(val, '--max-age-days');
      i += 1;
    } else if (arg.startsWith('--max-age-days=')) {
      maxAgeDays = parseNonNegativeInt(arg.slice('--max-age-days='.length), '--max-age-days');
    } else if (arg === '--reference-date') {
      referenceDate = requireNextArg(args, i, '--reference-date');
      i += 1;
    } else if (arg.startsWith('--reference-date=')) {
      referenceDate = arg.slice('--reference-date='.length);
    } else if (arg === '--format') {
      const f = requireNextArg(args, i, '--format').trim().toLowerCase();
      if (f !== 'table' && f !== 'json') {
        throw new Error(`Invalid --format "${f}" for check-rules. Expected: table or json.`);
      }
      format = f;
      i += 1;
    } else if (arg.startsWith('--format=')) {
      const f = arg.slice('--format='.length).trim().toLowerCase();
      if (f !== 'table' && f !== 'json') {
        throw new Error(`Invalid --format "${f}" for check-rules. Expected: table or json.`);
      }
      format = f;
    } else if (arg === '-h' || arg === '--help') {
      process.stdout.write(USAGE);
      return 0;
    } else {
      throw new Error(`Unknown option "${arg}" for check-rules command.`);
    }
  }

  const report = checkRuleFreshness(maxAgeDays, referenceDate);
  if (format === 'json') {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    process.stdout.write(formatRuleFreshnessTable(report));
  }

  return report.passed ? 0 : 1;
}

function parseNonNegativeInt(raw: string, flag: string): number {
  if (!/^\d+$/.test(raw.trim())) {
    throw new Error(`${flag} expects a non-negative integer, received "${raw}".`);
  }
  return Number.parseInt(raw.trim(), 10);
}

function resolveBundledFixturesDir(): string {
  const currentFile = fileURLToPath(import.meta.url);
  const packageRoot = path.resolve(path.dirname(currentFile), '..');
  return path.join(packageRoot, 'fixtures');
}

function runDemoCommand(args: readonly string[]): number {
  let format: OutputFormat = 'table';
  let targetsRaw = 'openai,anthropic,gemini';
  let assumeStrict = false;
  let strictExit = false;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === '--format') {
      format = parseFormat(requireNextArg(args, i, '--format'));
      i += 1;
    } else if (arg.startsWith('--format=')) {
      format = parseFormat(arg.slice('--format='.length));
    } else if (arg === '--to') {
      targetsRaw = requireNextArg(args, i, '--to');
      i += 1;
    } else if (arg.startsWith('--to=')) {
      targetsRaw = arg.slice('--to='.length);
    } else if (arg === '--assume-strict') {
      assumeStrict = true;
    } else if (arg === '--strict-exit') {
      strictExit = true;
    } else if (arg === '-h' || arg === '--help') {
      process.stdout.write(USAGE);
      return 0;
    } else {
      throw new Error(`Unknown option "${arg}" for demo command.`);
    }
  }

  const fixturesDir = resolveBundledFixturesDir();
  const packageRoot = path.dirname(fixturesDir);
  const demoFiles = [
    path.join(fixturesDir, 'openai-ecommerce-order.schema.json'),
    path.join(fixturesDir, 'mcp-tools-list.json'),
    path.join(fixturesDir, 'multi-feature-request.json'),
  ];

  const targets = resolveTargetSurfaces(targetsRaw);
  const { report, errors } = scanPaths(demoFiles, {
    targets,
    baseDir: packageRoot,
    ...(assumeStrict ? { assumeStrict } : {}),
  });
  if (errors.length > 0) {
    for (const err of errors) {
      process.stderr.write(`Error: ${err}\n`);
    }
    return 2;
  }

  process.stdout.write(renderReport(report, format));
  return strictExit ? computeExitCode(report) : 0;
}

export function main(argv: readonly string[]): number {
  if (argv.length === 0 || argv[0] === '-h' || argv[0] === '--help') {
    process.stdout.write(USAGE);
    return 0;
  }

  if (argv[0] === '-v' || argv[0] === '--version') {
    process.stdout.write(`${PACKAGE_VERSION}\n`);
    return 0;
  }

  const [command, ...rest] = argv;
  try {
    switch (command) {
      case 'scan':
        return runScanCommand(rest);
      case 'check-rules':
        return runCheckRulesCommand(rest);
      case 'demo':
        return runDemoCommand(rest);
      default:
        process.stderr.write(`Error: Unknown command "${command}". Run "model-abi-diff --help".\n`);
        return 2;
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`Error: ${message}\n`);
    return 2;
  }
}

function isDirectCliInvocation(): boolean {
  if (process.argv[1] === undefined) {
    return false;
  }
  const currentModulePath = fileURLToPath(import.meta.url);
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(currentModulePath);
  } catch {
    return path.resolve(process.argv[1]) === path.resolve(currentModulePath);
  }
}

if (isDirectCliInvocation()) {
  const code = main(process.argv.slice(2));
  process.exit(code);
}
