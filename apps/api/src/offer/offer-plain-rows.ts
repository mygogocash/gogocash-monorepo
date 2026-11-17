/**
 * Lean rows carry ObjectId instances. The offer module's read ports do not
 * hand them out: an identifier leaves as a 24-hex string, so no bson value
 * crosses a port (#6463 Part 9). Dates stay dates. Only plain objects and
 * arrays are walked, so any other value (a `Date`, a `Buffer`, a decimal)
 * leaves the way it came.
 */
export function plainRows(rows: readonly unknown[]): Record<string, unknown>[] {
  return rows.map((row) => plainValue(row) as Record<string, unknown>);
}

function plainValue(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (isObjectId(value)) return value.toHexString();
  if (Array.isArray(value)) return value.map((item) => plainValue(item));
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return value;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    out[key] = plainValue(item);
  }
  return out;
}

function isObjectId(value: object): value is { toHexString(): string } {
  const candidate = value as { _bsontype?: unknown; toHexString?: unknown };
  return (
    candidate._bsontype === 'ObjectId' &&
    typeof candidate.toHexString === 'function'
  );
}
