/**
 * Resolve the GoGoCash catalogue row whose customer-facing rules apply to a
 * conversion.
 *
 * Provider IDs remain the immutable network identity on `source + offer_id`.
 * A verified manual activation additionally carries the manual catalogue
 * identity, which owns display copy and financial policy such as `max_cap`.
 */
export function buildConversionOfferLookupVariables() {
  return {
    oid: { $ifNull: ['$catalog_offer_id', '$offer_id'] },
    src: {
      $ifNull: ['$catalog_offer_source', { $ifNull: ['$source', 'involve'] }],
    },
  };
}

/**
 * Manual conversions use the cap snapshotted at click time. Missing manual
 * policy is fail-closed at zero; only non-manual rows keep the legacy
 * offer/global fallback. A cap of 0 or less is Off (#2837), so it falls back
 * to the global cap, the same as `effectiveMaxCap`.
 */
export function buildConversionMaxCapExpression(globalMaxCap: number) {
  const capOrGlobal = (field: string) => ({
    $cond: [
      { $and: [{ $isNumber: field }, { $gt: [field, 0] }] },
      field,
      globalMaxCap,
    ],
  });
  return {
    $cond: [
      {
        $or: [
          { $eq: ['$catalog_offer_source', 'manual'] },
          { $eq: ['$attribution_source', 'shop_detail_manual'] },
        ],
      },
      {
        $cond: [
          { $isNumber: '$catalog_max_cap' },
          capOrGlobal('$catalog_max_cap'),
          null,
        ],
      },
      capOrGlobal('$offer.max_cap'),
    ],
  };
}

export function buildConversionPolicyResolvedExpression() {
  return {
    $cond: [
      {
        $or: [
          { $eq: ['$catalog_offer_source', 'manual'] },
          { $eq: ['$attribution_source', 'shop_detail_manual'] },
        ],
      },
      {
        $and: [
          { $isNumber: '$catalog_max_cap' },
          { $gte: ['$catalog_max_cap', 0] },
          { $gt: ['$catalog_policy_version', 0] },
          // Compare against the currency the row was CLAIMED in, not the one it
          // is stored in. FX ingest rewrites `currency` to USD and preserves
          // the pre-conversion value in `original_currency`, while
          // `catalog_currency` is a write-once snapshot taken at click time.
          // Comparing the snapshot to the rewritten `currency` makes the gate
          // fail for every FX-normalised manual row, and because this
          // expression feeds `checkWithdraw`, an unresolved policy 503s the
          // member's ENTIRE balance — permanently, with no self-healing path.
          // Unreachable while the manual catalog is THB-only, but it arms the
          // moment a non-THB manual offer exists, which the Laos plan requires
          // (#1912 item 1).
          {
            $eq: [
              '$catalog_currency',
              {
                $toUpper: {
                  $ifNull: [
                    '$original_currency',
                    { $ifNull: ['$currency', 'THB'] },
                  ],
                },
              },
            ],
          },
        ],
      },
      true,
    ],
  };
}
