/**
 * Evaluates a users-collection filter against one row. Only the operators the
 * "who else signs in with this Firebase login?" checks send are supported
 * (erasure's live-owner check, #2802, the link-time check, #2804, the
 * phone-number holder check, #2803, and the registration check, #4430);
 * anything else throws, so a changed query fails loudly instead of matching by
 * chance.
 *
 * Mongo semantics where `matchesMongoFilter` differs: `null` also matches a
 * missing field, and `$ne` compares by value, so two `ObjectId` instances of
 * the same id are equal. A string matches an array field that contains it,
 * as in Mongo.
 */
export function rowMatches(
  row: Record<string, unknown>,
  filter: Record<string, unknown>,
): boolean {
  return Object.entries(filter).every(([key, expected]) => {
    if (key === '$or') {
      return (expected as Array<Record<string, unknown>>).some((branch) =>
        rowMatches(row, branch),
      );
    }
    if (expected === null) return row[key] == null;
    if (typeof expected === 'string') {
      const value = row[key];
      return Array.isArray(value)
        ? value.includes(expected)
        : value === expected;
    }
    const operators = expected as Record<string, unknown>;
    if (Object.keys(operators).length === 1 && '$ne' in operators) {
      return String(row[key]) !== String(operators.$ne);
    }
    if (Object.keys(operators).length === 1 && '$in' in operators) {
      return (operators.$in as unknown[]).includes(row[key]);
    }
    // `{ $eq: s, $type: 'string' }` is what the Firebase-login lookups send so
    // each clause can use its partial index. The `$type` adds no match that
    // `$eq` on a string does not already have, so the pair is judged as `$eq`.
    if (
      Object.keys(operators).sort().join(',') === '$eq,$type' &&
      operators.$type === 'string'
    ) {
      const value = row[key];
      return Array.isArray(value)
        ? value.includes(operators.$eq)
        : value === operators.$eq;
    }
    throw new Error(`rowMatches: unsupported filter on "${key}"`);
  });
}
