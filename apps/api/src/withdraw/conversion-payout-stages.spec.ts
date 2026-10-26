import {
  buildConversionPayoutStages,
  purchaseTermsPayoutExpression,
} from './conversion-payout-stages';
import { cutMoney2Expression } from './cut-money';
import { SYNTHETIC_PAYOUT_OFFER_NAMES } from './synthetic-payout-conversion';
import {
  conversionCapTimeExpression,
  DEFAULT_MAX_CAP_ENFORCE_FROM,
} from './withdraw-conversion-cap';
import { payoutNewOf } from '../test-support/payout-new-evaluator';

/*
 * #3106 — the wallet's payoutNew gains ONE branch: a purchase stored with its
 * brand terms pays on them, cut to 2 decimals. Everything else must be the
 * expression main shipped, byte for byte, so no amount a member already has
 * moves. The legacy branch below is a literal copy of main's (#2848 + SEC-9).
 */
describe('buildConversionPayoutStages — purchase-time terms (#3106)', () => {
  const stages = buildConversionPayoutStages({
    feeSystemPercent: 30,
    feeMaxCap: 1000,
    maxCapEnforceFrom: DEFAULT_MAX_CAP_ENFORCE_FROM,
    upsizeEnforceFrom: null,
  });
  const payoutNew = (stages[1].$addFields as Record<string, any>).payoutNew;

  it('pays GoGoCash-minted payouts in full, uncut, as before', () => {
    expect(payoutNew.$cond[0]).toEqual({
      $or: [
        { $in: ['$offer_name', SYNTHETIC_PAYOUT_OFFER_NAMES] },
        { $eq: ['$quest_synthetic_reward', true] },
      ],
    });
    expect(payoutNew.$cond[1]).toBe('$payout');
  });

  it('pays a purchase with saved terms on those terms, cut', () => {
    const partner = payoutNew.$cond[2].$cond;
    expect(partner[0]).toEqual({ $isNumber: '$terms_fee_percent' });
    expect(partner[1]).toEqual(purchaseTermsPayoutExpression(1000));
    expect(purchaseTermsPayoutExpression(1000)).toEqual(
      cutMoney2Expression({
        $let: {
          vars: {
            payoutAfterFee: {
              $subtract: [
                '$payout',
                {
                  $divide: [
                    { $multiply: ['$payout', '$terms_fee_percent'] },
                    100,
                  ],
                },
              ],
            },
          },
          in: {
            $cond: [
              { $isNumber: '$terms_max_cap' },
              {
                // #2837 / D1: a saved cap above 0 caps; 0 or below is Off.
                $let: {
                  vars: {
                    cap: {
                      $cond: [
                        { $gt: ['$terms_max_cap', 0] },
                        '$terms_max_cap',
                        1000,
                      ],
                    },
                  },
                  in: {
                    $cond: [
                      { $gt: ['$$payoutAfterFee', '$$cap'] },
                      '$$cap',
                      '$$payoutAfterFee',
                    ],
                  },
                },
              },
              '$$payoutAfterFee',
            ],
          },
        },
      }),
    );
  });

  it('a saved cap of 0 or below is Off: the global limit caps the line, not 0 (#2837 / D1)', () => {
    const pipeline = stages as unknown as Record<string, unknown>[];
    expect(
      payoutNewOf(pipeline, {
        payout: 2000,
        terms_fee_percent: 30,
        terms_max_cap: 0,
      }),
    ).toBe(1000);
    expect(
      payoutNewOf(pipeline, {
        payout: 2000,
        terms_fee_percent: 30,
        terms_max_cap: 80,
      }),
    ).toBe(80);
  });

  it('keeps main expression, uncut, for every purchase without saved terms', () => {
    const legacy = payoutNew.$cond[2].$cond[2];
    expect(legacy).toEqual({
      $let: {
        vars: {
          payoutAfterFee: {
            $subtract: [
              '$payout',
              { $divide: [{ $multiply: ['$payout', 30] }, 100] },
            ],
          },
          conversionAt: conversionCapTimeExpression(),
        },
        in: {
          $cond: [
            { $lt: ['$$conversionAt', DEFAULT_MAX_CAP_ENFORCE_FROM] },
            '$$payoutAfterFee',
            {
              $cond: [
                { $gt: ['$$payoutAfterFee', '$max_cap'] },
                '$max_cap',
                '$$payoutAfterFee',
              ],
            },
          ],
        },
      },
    });
    expect(JSON.stringify(legacy)).not.toContain('$trunc');
  });

  it('with no readable global limit, an Off cap pays nothing in the stages (#2837 / D1)', () => {
    const unreadable = buildConversionPayoutStages({
      feeSystemPercent: 30,
      feeMaxCap: Number.POSITIVE_INFINITY,
      maxCapEnforceFrom: DEFAULT_MAX_CAP_ENFORCE_FROM,
      upsizeEnforceFrom: null,
    }) as unknown as Record<string, unknown>[];
    const post = new Date('2026-09-01T00:00:00.000Z');
    expect(
      payoutNewOf(unreadable, {
        payout: 2000,
        datetime_conversion: post,
        offer: { max_cap: 0 },
      }),
    ).toBe(0);
    expect(
      payoutNewOf(unreadable, {
        payout: 2000,
        datetime_conversion: post,
        terms_fee_percent: 30,
        terms_max_cap: 0,
      }),
    ).toBe(0);
    // No shop cap keeps the global limit: unlimited, so the after-fee net stands.
    expect(
      payoutNewOf(unreadable, {
        payout: 2000,
        datetime_conversion: post,
        offer: {},
      }),
    ).toBe(1400);
    // A manual click snapshot of 0 is Off too: it pays 0, not the unlimited limit.
    expect(
      payoutNewOf(unreadable, {
        payout: 2000,
        datetime_conversion: post,
        catalog_offer_source: 'manual',
        catalog_max_cap: 0,
      }),
    ).toBe(0);
  });

  it('leaves the Max cap stage untouched (the 503 policy check still runs)', () => {
    expect(Object.keys(stages[0].$addFields as object)).toEqual([
      'max_cap',
      'catalog_policy_resolved',
    ]);
  });
});
