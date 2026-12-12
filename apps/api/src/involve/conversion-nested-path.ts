type Row = Record<string, unknown>;

/*
 * A path segment of `__proto__`, `constructor` or `prototype` would walk into
 * an object's prototype. Every path here comes from the adapter's own update
 * calls, so such a segment is a bug: fail loudly rather than skip it. The
 * check sits inline at each property access so static analysis sees it guard
 * the write.
 */
function unsafePath(path: string): Error {
  return new Error(`unsafe update path: ${JSON.stringify(path)}`);
}

function assertSafePath(path: string): string[] {
  const parts = path.split('.');
  for (const part of parts) {
    if (
      part === '__proto__' ||
      part === 'constructor' ||
      part === 'prototype'
    ) {
      throw unsafePath(path);
    }
  }
  return parts;
}

/** Set `path` on `target`, copying each nested object on the way down. */
export function setNestedPath(target: Row, path: string, value: unknown): void {
  const parts = assertSafePath(path);
  let cur: Row = target;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const part = parts[i]!;
    if (
      part === '__proto__' ||
      part === 'constructor' ||
      part === 'prototype'
    ) {
      throw unsafePath(path);
    }
    const existing = cur[part];
    if (!existing || typeof existing !== 'object' || Array.isArray(existing)) {
      cur[part] = {};
    } else {
      cur[part] = { ...(existing as Row) };
    }
    cur = cur[part] as Row;
  }
  const leaf = parts[parts.length - 1]!;
  if (leaf === '__proto__' || leaf === 'constructor' || leaf === 'prototype') {
    throw unsafePath(path);
  }
  cur[leaf] = value;
}

/** Delete `path` from `target`; a missing parent leaves it unchanged. */
export function unsetNestedPath(target: Row, path: string): void {
  const parts = assertSafePath(path);
  let cur: Row = target;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const part = parts[i]!;
    if (
      part === '__proto__' ||
      part === 'constructor' ||
      part === 'prototype'
    ) {
      throw unsafePath(path);
    }
    const existing = cur[part];
    if (!existing || typeof existing !== 'object') return;
    cur = existing as Row;
  }
  const leaf = parts[parts.length - 1]!;
  if (leaf === '__proto__' || leaf === 'constructor' || leaf === 'prototype') {
    throw unsafePath(path);
  }
  delete cur[leaf];
}
