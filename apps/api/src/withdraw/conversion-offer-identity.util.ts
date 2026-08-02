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
 * offer/global fallback.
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
      { $ifNull: ['$catalog_max_cap', null] },
      { $ifNull: ['$offer.max_cap', globalMaxCap] },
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
          {
            $eq: [
              '$catalog_currency',
              { $toUpper: { $ifNull: ['$currency', 'THB'] } },
            ],
          },
        ],
      },
      true,
    ],
  };
}
