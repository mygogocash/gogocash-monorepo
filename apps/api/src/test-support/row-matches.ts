/**
 * Evaluates a users-collection filter against one row. Only the operators the
 * "who else signs in with this Firebase login?" checks send are supported
 * (erasure's live-owner check, #2802, and the link-time check, #2804);
 * anything else throws, so a changed query fails loudly instead of matching by
 * chance.
 *
 * Mongo semantics where `matchesMongoFilter` differs: `null` also matches a
 * missing field, and `$ne` compares by value, so two `ObjectId` instances of
 * the same id are equal.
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
    if (typeof expected === 'string') return row[key] === expected;
    const operators = expected as Record<string, unknown>;
    if (Object.keys(operators).length === 1 && '$ne' in operators) {
      return String(row[key]) !== String(operators.$ne);
    }
    throw new Error(`rowMatches: unsupported filter on "${key}"`);
  });
}
