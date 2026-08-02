import {
  buildConversionMaxCapExpression,
  buildConversionOfferLookupVariables,
  buildConversionPolicyResolvedExpression,
} from './conversion-offer-identity.util';

describe('buildConversionOfferLookupVariables', () => {
  it('prefers verified catalogue attribution and preserves the legacy provider fallback', () => {
    expect(buildConversionOfferLookupVariables()).toEqual({
      oid: { $ifNull: ['$catalog_offer_id', '$offer_id'] },
      src: {
        $ifNull: ['$catalog_offer_source', { $ifNull: ['$source', 'involve'] }],
      },
    });
  });

  it('pins manual rows to their click-time cap and fails closed when absent', () => {
    expect(buildConversionMaxCapExpression(500)).toEqual({
      $cond: [
        {
          $or: [
            { $eq: ['$catalog_offer_source', 'manual'] },
            { $eq: ['$attribution_source', 'shop_detail_manual'] },
          ],
        },
        { $ifNull: ['$catalog_max_cap', null] },
        { $ifNull: ['$offer.max_cap', 500] },
      ],
    });
  });

  it('requires a complete same-currency manual policy snapshot', () => {
    expect(buildConversionPolicyResolvedExpression()).toEqual({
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
    });
  });
});
