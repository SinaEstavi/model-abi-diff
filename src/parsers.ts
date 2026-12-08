import fs from 'node:fs';
import path from 'node:path';
import { parseArtifactObject } from './parse-object.js';
import type { ParsedArtifact } from './types.js';

export { parseArtifactObject } from './parse-object.js';

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  'coverage',
  '.next',
  '.turbo',
]);

export interface FileCollectionResult {
  readonly files: readonly string[];
  readonly explicitFiles: ReadonlySet<string>;
  readonly errors: readonly string[];
}

export function normalizeDisplayPath(filePath: string, baseDir: string = process.cwd()): string {
  const rel = path.relative(baseDir, filePath);
  const chosen = rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : filePath;
  return chosen.split(path.sep).join('/');
}

export function collectJsonFiles(inputPaths: readonly string[]): FileCollectionResult {
  const files: string[] = [];
  const explicitFiles = new Set<string>();
  const errors: string[] = [];
  const seen = new Set<string>();

  function walkDir(dirPath: string): void {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dirPath, { withFileTypes: true });
    } catch (err) {
      errors.push(`Cannot read directory "${dirPath}": ${formatError(err)}`);
      return;
    }

    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (!IGNORED_DIRS.has(entry.name)) {
          walkDir(path.join(dirPath, entry.name));
        }
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.json')) {
        const fullPath = path.resolve(dirPath, entry.name);
        if (!seen.has(fullPath)) {
          seen.add(fullPath);
          files.push(fullPath);
        }
      }
    }
  }

  for (const rawInput of inputPaths) {
    const resolved = path.resolve(rawInput);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(resolved);
    } catch (err) {
      errors.push(`Path not found "${rawInput}": ${formatError(err)}`);
      continue;
    }

    if (stat.isDirectory()) {
      walkDir(resolved);
    } else if (stat.isFile()) {
      if (!seen.has(resolved)) {
        seen.add(resolved);
        files.push(resolved);
      }
      explicitFiles.add(resolved);
    } else {
      errors.push(`Unsupported path type "${rawInput}".`);
    }
  }

  files.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return { files, explicitFiles, errors };
}

function formatError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function parseArtifactFile(filePath: string, baseDir?: string): ParsedArtifact | null {
  const content = fs.readFileSync(filePath, 'utf8');
  const parsed: unknown = JSON.parse(content);
  return parseArtifactObject(parsed, normalizeDisplayPath(filePath, baseDir));
}
