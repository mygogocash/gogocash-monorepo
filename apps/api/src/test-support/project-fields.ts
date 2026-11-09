/**
 * What MongoDB returns for an inclusion projection: only the asked-for keys,
 * plus `_id`. A model double that returned the whole fixture whatever
 * `.select()` asked for let a field dropped from a projection pass every
 * test while the real read gave the service `undefined` (#5862 review
 * round 2, R2-M1).
 *
 * Accepts an object of `field: 1` entries, the form the services use. Any
 * other form throws, so a double cannot quietly pretend to honour one.
 */
export function projectFields<T extends Record<string, unknown>>(
  doc: T | null | undefined,
  projection: unknown,
): Partial<T> | null | undefined {
  if (
    !projection ||
    typeof projection !== 'object' ||
    Array.isArray(projection) ||
    !Object.values(projection).every((value) => value === 1)
  ) {
    throw new Error(
      'projectFields understands only an inclusion projection of { field: 1 } entries',
    );
  }
  if (!doc) return doc;
  const keep = new Set(['_id', ...Object.keys(projection)]);
  return Object.fromEntries(
    Object.entries(doc).filter(([key]) => keep.has(key)),
  ) as Partial<T>;
}
