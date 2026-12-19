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
      if (!Object.hasOwn(current, decoded)) {
        return null;
      }
      const next: JsonValue | undefined = current[decoded];
      if (next === undefined) {
        return null;
      }
      current = next;
    } else if (Array.isArray(current)) {
      const idx = Number(decoded);
      if (!Number.isInteger(idx) || idx < 0 || idx >= current.length || !Object.hasOwn(current, idx)) {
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

const MAX_PREVIEW_DEPTH = 6;

function safePrefix(text: string, length: number): string {
  if (text.length <= length) return text;
  const last = text.charCodeAt(length - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? length - 1 : length);
}

/** Preview JSON data without serializing whole subtrees. The ellipsis counts toward the limit. */
export function formatJsonPreview(value: unknown, maxLength = 240): string {
  const limit = Number.isFinite(maxLength) ? Math.floor(maxLength) : 240;
  if (limit <= 0) return '';
  let out = '';
  const active = new Set<object>();

  function append(text: string): boolean {
    const remaining = limit - out.length;
    out += safePrefix(text, remaining);
    return text.length <= remaining;
  }

  function quoted(text: string): boolean {
    // Bound both keys and string values before allocating their escaped form.
    const prefix = safePrefix(text, limit - out.length);
    return append(JSON.stringify(prefix)) && prefix.length === text.length;
  }

  function write(val: unknown, depth: number): boolean {
    if (typeof val === 'string') return quoted(val);
    if (typeof val === 'boolean' || typeof val === 'number') return append(JSON.stringify(val));
    if (val === null || typeof val !== 'object') return append('null');
    if (depth >= MAX_PREVIEW_DEPTH || active.has(val)) return false;

    active.add(val);
    try {
      if (Array.isArray(val)) {
        if (!append('[')) return false;
        for (let i = 0; i < val.length; i += 1) {
          if (i > 0 && !append(',')) return false;
          if (out.length >= limit || !write(val[i], depth + 1)) return false;
        }
        return append(']');
      }

      if (!append('{')) return false;
      let first = true;
      // Object.entries would read every value before the first budget check.
      for (const key in val) {
        if (!Object.hasOwn(val, key)) continue;
        if (out.length >= limit) return false;
        const item = (val as Record<string, unknown>)[key];
        if (item === undefined || typeof item === 'function' || typeof item === 'symbol') continue;
        if (!first && !append(',')) return false;
        first = false;
        if (!quoted(key) || !append(':') || !write(item, depth + 1)) return false;
      }
      return append('}');
    } finally {
      active.delete(val);
    }
  }

  const complete = value === undefined || typeof value === 'function' || typeof value === 'symbol'
    ? append('undefined')
    : write(value, 0);
  return complete ? out : safePrefix(out, limit - 1) + '…';
}
