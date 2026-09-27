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
 * Manual conversions use the cap snapshotted at click time; a missing manual
 * snapshot stays null so the policy gate fails closed. Non-manual rows read
 * the offer's cap live.
 *
 * #2837: only a positive cap is a cap. A cap of 0 or below means the Max cap
 * switch is Off, and the global safety limit applies, the same rule as
 * `effectiveMaxCap`.
 */
export function buildConversionMaxCapExpression(globalMaxCap: number) {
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
          {
            $cond: [
              { $gt: ['$catalog_max_cap', 0] },
              '$catalog_max_cap',
              globalMaxCap,
            ],
          },
          null,
        ],
      },
      {
        $cond: [
          {
            $and: [
              { $isNumber: '$offer.max_cap' },
              { $gt: ['$offer.max_cap', 0] },
            ],
          },
          '$offer.max_cap',
          globalMaxCap,
        ],
      },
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
