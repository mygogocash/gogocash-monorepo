/**
 * Test double for `offerModel.exists`, the one call the #3118 cashback guard
 * (`assertInvolveProgrammeAllowsCashback`) makes. `programmeRows(rows)` answers
 * `{ _id: 'offer-row' }` when a row matches the filter, else `null`.
 *
 * The matcher evaluates only the filter shapes that guard sends: `offer_id`,
 * `source` with `$in` (where `null` also matches a missing field, as in Mongo),
 * and `cashback_allowed: false`. Any other key throws, so a changed query fails
 * loudly instead of matching by chance.
 */
function offerRowMatches(
  row: Record<string, unknown>,
  filter: Record<string, unknown>,
): boolean {
  return Object.entries(filter).every(([key, expected]) => {
    const isObject = typeof expected === 'object' && expected !== null;
    if (key === 'offer_id') return row.offer_id === expected;
    if (
      key === 'source' &&
      isObject &&
      Array.isArray((expected as { $in?: unknown }).$in)
    ) {
      // Mongo: null in $in also matches a missing field (legacy Involve rows).
      return (expected as { $in: unknown[] }).$in.includes(row.source ?? null);
    }
    if (key === 'cashback_allowed' && expected === false) {
      return row.cashback_allowed === false;
    }
    throw new Error(`offerRowMatches: unsupported filter on "${key}"`);
  });
}

export function programmeRows(rows: Record<string, unknown>[]) {
  return async (
    filter: Record<string, unknown>,
  ): Promise<{ _id: string } | null> =>
    rows.some((row) => offerRowMatches(row, filter))
      ? { _id: 'offer-row' }
      : null;
}
