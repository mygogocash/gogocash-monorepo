import {
  buildConversionMaxCapExpression,
  buildConversionOfferLookupVariables,
  buildConversionPolicyResolvedExpression,
  conversionConfiguredMaxCap,
  loadOfferMaxCapIndex,
  OfferMaxCapIndexMissingError,
  tryLoadOfferMaxCapIndex,
} from './conversion-offer-identity.util';
import { payoutNewOf } from '../test-support/payout-new-evaluator';
import { buildUpsizeMaxCapExpression } from './upsize-max-cap';

describe('buildConversionOfferLookupVariables', () => {
  it('prefers verified catalogue attribution and preserves the legacy provider fallback', () => {
    expect(buildConversionOfferLookupVariables()).toEqual({
      oid: { $ifNull: ['$catalog_offer_id', '$offer_id'] },
      src: {
        $ifNull: ['$catalog_offer_source', { $ifNull: ['$source', 'involve'] }],
      },
    });
  });

  it('pins manual rows to their click-time cap and fails closed when absent; with the upsize cap enforced, a live upsize cap wins inside its window (#2845)', () => {
    const upsizeFrom = new Date('2026-10-01T00:00:00.000Z');
    expect(buildConversionMaxCapExpression(500, upsizeFrom)).toEqual({
      $cond: [
        {
          $or: [
            { $eq: ['$catalog_offer_source', 'manual'] },
            { $eq: ['$attribution_source', 'shop_detail_manual'] },
          ],
        },
        // #2837 / D1: a snapshot of 0 or below is Off; a missing one is null.
        {
          $cond: [
            { $isNumber: '$catalog_max_cap' },
            {
              $cond: [
                { $gt: ['$catalog_max_cap', 0] },
                '$catalog_max_cap',
                500,
              ],
            },
            null,
          ],
        },
        {
          // #2845: a live upsize cap wins for purchases inside its window.
          $ifNull: [
            buildUpsizeMaxCapExpression(upsizeFrom),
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
        },
      ],
    });
  });

  it('#2845: with the upsize cap not enforced, the expression is exactly the pre-#2845 rule', () => {
    const upsizeFrom = new Date('2026-10-01T00:00:00.000Z');
    const enforced = buildConversionMaxCapExpression(500, upsizeFrom) as {
      $cond: [unknown, unknown, { $ifNull: [unknown, unknown] }];
    };
    expect(buildConversionMaxCapExpression(500, null)).toEqual({
      $cond: [
        enforced.$cond[0],
        enforced.$cond[1],
        enforced.$cond[2].$ifNull[1],
      ],
    });
    expect(
      JSON.stringify(buildConversionMaxCapExpression(500, null)),
    ).not.toContain('upsize');
    // #2837 / D1: a base cap of 0 or below is Off, so the global limit applies.
    expect(enforced.$cond[2].$ifNull[1]).toEqual({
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

/*
 * #2847: the JS twin the referral engine uses. It must pick the same cap the
 * wallet's $lookup + buildConversionMaxCapExpression pick; the real-Mongo
 * parity spec (test/conversion-payout-parity.e2e-spec.ts) proves the pair.
 */
describe('loadOfferMaxCapIndex + conversionConfiguredMaxCap', () => {
  const offerModel = (offers: Record<string, unknown>[]) => ({
    find: jest.fn(() => ({ lean: async () => offers })),
  });

  it('reads every partner offer of a batch in one query and skips manual rows', async () => {
    const model = offerModel([]);
    await loadOfferMaxCapIndex(model, [
      { offer_id: 1, source: 'involve' },
      { offer_id: 1, source: 'optimise' },
      { offer_id: 2 },
      // Manual: its cap is the click-time snapshot, never the live offer.
      { offer_id: 3, catalog_offer_source: 'manual', catalog_max_cap: 9 },
      { offer_id: 4, attribution_source: 'shop_detail_manual' },
      // Not a number: the wallet's type-strict $eq can never join it.
      { offer_id: '5' },
    ]);
    expect(model.find).toHaveBeenCalledTimes(1);
    expect(model.find).toHaveBeenCalledWith(
      { offer_id: { $in: [1, 2] } },
      {
        offer_id: 1,
        source: 1,
        max_cap: 1,
        upsize_max_cap: 1,
        upsize_start_date: 1,
        upsize_end_date: 1,
        upsize_start_time: 1,
        upsize_end_time: 1,
      },
    );
  });

  it('makes no query when nothing in the batch joins a partner offer', async () => {
    const model = offerModel([]);
    const index = await loadOfferMaxCapIndex(model, [
      { catalog_offer_source: 'manual', catalog_max_cap: 50 },
    ]);
    expect(model.find).not.toHaveBeenCalled();
    expect(index.size).toBe(0);
  });

  it("pins the join to the conversion's source, defaulting both sides to involve", async () => {
    const index = await loadOfferMaxCapIndex(
      offerModel([
        { offer_id: 7, source: 'involve', max_cap: 50 },
        { offer_id: 7, source: 'optimise', max_cap: 80 },
        // Legacy offer with no source reads as involve, as in the $lookup.
        { offer_id: 8, max_cap: 30 },
      ]),
      [{ offer_id: 7 }, { offer_id: 8 }],
    );
    expect(conversionConfiguredMaxCap({ offer_id: 7 }, index)).toBe(50);
    expect(
      conversionConfiguredMaxCap({ offer_id: 7, source: 'optimise' }, index),
    ).toBe(80);
    expect(
      conversionConfiguredMaxCap(
        { offer_id: 99, catalog_offer_id: 7, catalog_offer_source: 'optimise' },
        index,
      ),
    ).toBe(80);
    expect(conversionConfiguredMaxCap({ offer_id: 8 }, index)).toBe(30);
  });

  it('hands back the stored cap uninterpreted, leaving the positive-cap rule to effectiveMaxCap', async () => {
    const index = await loadOfferMaxCapIndex(
      offerModel([
        { offer_id: 1, source: 'involve', max_cap: 0 },
        { offer_id: 2, source: 'involve', max_cap: -5 },
        { offer_id: 3, source: 'involve', max_cap: '50' },
        { offer_id: 4, source: 'involve', max_cap: null },
        { offer_id: 5, source: 'involve' },
      ]),
      [1, 2, 3, 4, 5, 6].map((offer_id) => ({ offer_id })),
    );
    expect(conversionConfiguredMaxCap({ offer_id: 1 }, index)).toBe(0);
    expect(conversionConfiguredMaxCap({ offer_id: 2 }, index)).toBe(-5);
    expect(conversionConfiguredMaxCap({ offer_id: 3 }, index)).toBeNull();
    expect(conversionConfiguredMaxCap({ offer_id: 4 }, index)).toBeNull();
    expect(conversionConfiguredMaxCap({ offer_id: 5 }, index)).toBeNull();
    // No offer at all joins.
    expect(conversionConfiguredMaxCap({ offer_id: 6 }, index)).toBeNull();
  });

  it('keeps a manual row on its snapshot even when the live offer disagrees', async () => {
    const live = await loadOfferMaxCapIndex(
      offerModel([{ offer_id: 7, source: 'manual', max_cap: 900 }]),
      [{ offer_id: 7, source: 'manual' }],
    );
    expect(live.size).toBe(1);
    expect(
      conversionConfiguredMaxCap(
        {
          catalog_offer_source: 'manual',
          catalog_offer_id: 7,
          catalog_max_cap: 50,
        },
        live,
      ),
    ).toBe(50);
    expect(
      conversionConfiguredMaxCap(
        { attribution_source: 'shop_detail_manual', catalog_max_cap: 0 },
        undefined,
      ),
    ).toBe(0);
    expect(
      conversionConfiguredMaxCap({ catalog_offer_source: 'manual' }, undefined),
    ).toBeNull();
  });

  it('fails closed for a partner row when the batch never loaded the index', () => {
    expect(() =>
      conversionConfiguredMaxCap({ offer_id: 1 }, undefined),
    ).toThrow(OfferMaxCapIndexMissingError);
  });

  it('never throws from the batch loader: no model or a failed read leaves the index unset', async () => {
    const warn = jest.fn();
    await expect(
      tryLoadOfferMaxCapIndex(undefined, [{ offer_id: 1 }], warn),
    ).resolves.toBeUndefined();
    const broken = {
      find: () => ({
        lean: async () => {
          throw new TypeError('connection reset by 10.0.0.1');
        },
      }),
    };
    await expect(
      tryLoadOfferMaxCapIndex(broken, [{ offer_id: 1 }], warn),
    ).resolves.toBeUndefined();
    // The error's kind, never its text: server errors can quote values.
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('TypeError'));
    expect(warn.mock.calls[0][0]).not.toContain('10.0.0.1');
  });
});

describe('a Max cap of 0 or below is Off (#2837 / D1)', () => {
  // The cap the max_cap stage resolves for one conversion, with the global
  // limit at 1000, read through the same evaluator the parity tests use.
  const capOf = (row: Record<string, unknown>) =>
    payoutNewOf(
      [
        {
          $addFields: { max_cap: buildConversionMaxCapExpression(1000, null) },
        },
        { $addFields: { payoutNew: '$max_cap' } },
      ],
      row,
    );

  it('a shop Max cap of 0 or below resolves to the global limit', () => {
    expect(capOf({ offer: { max_cap: 0 } })).toBe(1000);
    expect(capOf({ offer: { max_cap: -5 } })).toBe(1000);
  });

  it('a shop Max cap above 0 wins, and no shop cap resolves to the global limit', () => {
    expect(capOf({ offer: { max_cap: 50 } })).toBe(50);
    expect(capOf({})).toBe(1000);
  });

  it('a manual snapshot of 0 or below resolves to the global limit', () => {
    expect(
      capOf({
        catalog_offer_source: 'manual',
        catalog_max_cap: 0,
        offer: { max_cap: 900 },
      }),
    ).toBe(1000);
    expect(capOf({ catalog_offer_source: 'manual', catalog_max_cap: -5 })).toBe(
      1000,
    );
  });

  it('a manual snapshot above 0 wins, and a manual row with no snapshot resolves to null', () => {
    expect(
      capOf({
        catalog_offer_source: 'manual',
        catalog_max_cap: 70,
        offer: { max_cap: 900 },
      }),
    ).toBe(70);
    expect(
      capOf({ catalog_offer_source: 'manual', offer: { max_cap: 900 } }),
    ).toBeNull();
  });
});
