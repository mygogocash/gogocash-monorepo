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

  it('pins manual rows to their click-time cap, fails closed when absent, and reads a cap of 0 as Off (#2837)', () => {
    expect(buildConversionMaxCapExpression(500)).toEqual({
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
                {
                  $and: [
                    { $isNumber: '$catalog_max_cap' },
                    { $gt: ['$catalog_max_cap', 0] },
                  ],
                },
                '$catalog_max_cap',
                500,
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
            500,
          ],
        },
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
    });
  });

  // #1912 item 1: FX ingest rewrites `currency` to USD and keeps the claimed
  // value in `original_currency`. The snapshot must be compared to the CLAIMED
  // currency, or every FX-normalised manual row fails the policy gate and
  // checkWithdraw 503s the member's entire balance, permanently.
  it('compares the catalog snapshot against the claimed currency, not the FX-rewritten one', () => {
    // Mirrors the $ifNull chain in the expression above.
    const evaluate = (row: {
      catalog_currency?: string;
      currency?: string;
      original_currency?: string;
    }) =>
      row.catalog_currency ===
      (row.original_currency ?? row.currency ?? 'THB').toUpperCase();

    // A THB manual row normalised to USD at ingest still resolves.
    expect(
      evaluate({
        catalog_currency: 'THB',
        currency: 'USD',
        original_currency: 'THB',
      }),
    ).toBe(true);
    // A never-normalised THB row is unchanged.
    expect(evaluate({ catalog_currency: 'THB', currency: 'THB' })).toBe(true);
    // A genuine mismatch still fails closed.
    expect(
      evaluate({
        catalog_currency: 'THB',
        currency: 'USD',
        original_currency: 'VND',
      }),
    ).toBe(false);
  });
});
