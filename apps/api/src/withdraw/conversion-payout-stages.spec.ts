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
    expect(partner[1]).toEqual(purchaseTermsPayoutExpression());
    expect(purchaseTermsPayoutExpression()).toEqual(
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
                $cond: [
                  { $gt: ['$$payoutAfterFee', '$terms_max_cap'] },
                  '$terms_max_cap',
                  '$$payoutAfterFee',
                ],
              },
              '$$payoutAfterFee',
            ],
          },
        },
      }),
    );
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

  it('leaves the Max cap stage untouched (the 503 policy check still runs)', () => {
    expect(Object.keys(stages[0].$addFields as object)).toEqual([
      'max_cap',
      'catalog_policy_resolved',
    ]);
  });
});
