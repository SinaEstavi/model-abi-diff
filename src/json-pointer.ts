import type { JsonObject, JsonValue } from './types.js';

export function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

export function escapePointerToken(token: string): string {
  return token.replaceAll('~', '~0').replaceAll('/', '~1');
}

export function unescapePointerToken(token: string): string {
  return token.replaceAll('~1', '/').replaceAll('~0', '~');
}

export function joinPointer(
  base: string,
  ...tokens: readonly (string | number)[]
): string {
  let result = base === '/' ? '' : base;
  for (const token of tokens) {
    const segment = escapePointerToken(String(token));
    result = `${result}/${segment}`;
  }
  return result === '' ? '/' : result;
}

export interface ResolvedRef {
  readonly target: JsonObject;
  readonly pointer: string;
}

export function resolveLocalRef(root: JsonObject, ref: string): ResolvedRef | null {
  if (ref === '#') {
    return { target: root, pointer: '/' };
  }
  if (!ref.startsWith('#/')) {
    return null;
  }

  const rawTokens = ref.slice(2).split('/');
  let current: JsonValue = root;
  const resolvedTokens: string[] = [];

  for (const rawToken of rawTokens) {
    const decoded = unescapePointerToken(decodeURIComponentSafe(rawToken));
    resolvedTokens.push(decoded);

    if (isJsonObject(current)) {
      if (!(decoded in current)) {
        return null;
      }
      const next: JsonValue | undefined = current[decoded];
      if (next === undefined) {
        return null;
      }
      current = next;
    } else if (Array.isArray(current)) {
      const idx = Number(decoded);
      if (!Number.isInteger(idx) || idx < 0 || idx >= current.length) {
        return null;
      }
      const next: JsonValue | undefined = current[idx];
      if (next === undefined) {
        return null;
      }
      current = next;
    } else {
      return null;
    }
  }

  if (!isJsonObject(current)) {
    return null;
  }

  return {
    target: current,
    pointer: joinPointer('', ...resolvedTokens),
  };
}

function decodeURIComponentSafe(token: string): string {
  try {
    return decodeURIComponent(token);
  } catch {
    return token;
  }
}

export function containsNonAscii(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    if (value.charCodeAt(i) > 0x7f) {
      return true;
    }
  }
  return false;
}
