/**
 * Test double for `offerModel.exists`, the calls the #3118 cashback guards
 * make (`assertInvolveProgrammeAllowsCashback` and
 * `assertInvolveWrappedProgrammeAllowsCashback`). `programmeRows(rows)` answers
 * `{ _id: 'offer-row' }` when a row matches the filter, else `null`.
 * `programmeDistinct(rows)` answers `offerModel.distinct` the same way.
 *
 * The matcher evaluates only the filter shapes those guards send: `offer_id`,
 * `provider_offer_id`, a `$or` over those two, `source` with `$in` (where
 * `null` also matches a missing field, as in Mongo), and
 * `cashback_allowed: false`. Any other key throws, so a changed query fails
 * loudly instead of matching by chance.
 */
function offerRowMatches(
  row: Record<string, unknown>,
  filter: Record<string, unknown>,
): boolean {
  return Object.entries(filter).every(([key, expected]) => {
    const isObject = typeof expected === 'object' && expected !== null;
    if (key === '$or') {
      return (expected as Record<string, unknown>[]).some((clause) =>
        offerRowMatches(row, clause),
      );
    }
    if (key === 'offer_id' || key === 'provider_offer_id') {
      return row[key] === expected;
    }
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

/**
 * Test double for `offerModel.distinct(field, filter)`, the read
 * `assertInvolveCardAllowsCashback` makes for the programmes a card wraps.
 * Answers the distinct values of `field` (missing and null left out) over
 * the rows the filter matches, with the same matcher, and the same throw on
 * an unsupported filter key, as `programmeRows`.
 */
export function programmeDistinct(rows: Record<string, unknown>[]) {
  return async (
    field: string,
    filter: Record<string, unknown>,
  ): Promise<unknown[]> => {
    const values: unknown[] = [];
    for (const row of rows) {
      if (!offerRowMatches(row, filter)) continue;
      const value = row[field];
      if (value === undefined || value === null) continue;
      if (!values.includes(value)) values.push(value);
    }
    return values;
  };
}
