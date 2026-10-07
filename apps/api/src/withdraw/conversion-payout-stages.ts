import type { PipelineStage } from 'mongoose';

import { cutMoney2Expression } from './cut-money';
import {
  buildConversionMaxCapExpression,
  buildConversionPolicyResolvedExpression,
} from './conversion-offer-identity.util';
import { SYNTHETIC_PAYOUT_OFFER_NAMES } from './synthetic-payout-conversion';

/**
 * #2848: the ONE aggregation definition of what a conversion pays a member
 * (`payoutNew`), shared by the wallet (`listCheckWithdrawNew`), the admin
 * conversion list (`getConversionAll`) and the customer purchase list
 * (`getConversationAllPage`). Before this, each carried its own copy, and the
 * two lists drifted from the wallet: they exempted only quest prizes from the
 * fee and Max cap, and the admin list capped purchases made before the Max cap
 * was ever shown to customers. Support and members then read an amount the
 * wallet does not pay.
 *
 * Run after the source-pinned `offers` `$lookup` + `$unwind` (the second stage
 * reads `$offer.max_cap` through `max_cap`). The rule, in order:
 *
 *  1. Payouts GoGoCash minted (`SYNTHETIC_PAYOUT_OFFER_NAMES`, or any row
 *     flagged `quest_synthetic_reward`) are paid in full — the same predicate
 *     as `isFeeExemptConversion`, which the withdrawal gate uses.
 *  2. #3106: when `terms_fee_percent` is present, use that fee and
 *     `terms_max_cap` (omit = fee-only). Otherwise live FeeRate + disclosure.
 *  3. Everything else pays `payout - payout * fee% / 100`, then Max cap, then
 *     cut to 2 decimals (never round).
 *
 * The JS twin is `effectiveMaxCap` + `cappedConversionNet` +
 * `resolveConversionNetTerms` (withdraw-conversion-cap.ts);
 * test/conversion-payout-parity.e2e-spec.ts runs these stages on a real
 * MongoDB and checks every row against it.
 */
export function buildConversionPayoutStages(args: {
  /** `FeeRate.system`, the fee percentage GoGoCash keeps. */
  feeSystemPercent: number;
  /** `FeeRate.max_cap`, the global safety limit. */
  feeMaxCap: number;
  /** `resolveMaxCapEnforceFrom(process.env.MAX_CAP_ENFORCE_FROM)`. */
  maxCapEnforceFrom: Date;
  /**
   * #2845 upsize cap start; omitted reads `UPSIZE_MAX_CAP_ENFORCE_FROM`,
   * null means not enforced.
   */
  upsizeEnforceFrom?: Date | null;
}): PipelineStage.AddFields[] {
  const livePayoutAfterFee = {
    $subtract: [
      '$payout',
      {
        $divide: [{ $multiply: ['$payout', args.feeSystemPercent] }, 100],
      },
    ],
  };
  const termsPayoutAfterFee = {
    $subtract: [
      '$payout',
      {
        $divide: [{ $multiply: ['$payout', '$terms_fee_percent'] }, 100],
      },
    ],
  };
  const liveCapped = {
    $let: {
      vars: {
        payoutAfterFee: livePayoutAfterFee,
        conversionAt: {
          $ifNull: ['$datetime_conversion', new Date(0)],
        },
      },
      in: {
        $cond: [
          { $lt: ['$$conversionAt', args.maxCapEnforceFrom] },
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
  };
  const termsCapped = {
    $let: {
      vars: { payoutAfterFee: termsPayoutAfterFee },
      in: {
        $cond: [
          {
            $and: [
              { $isNumber: '$terms_max_cap' },
              { $gt: ['$terms_max_cap', 0] },
            ],
          },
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
  };

  return [
    {
      $addFields: {
        max_cap:
          'upsizeEnforceFrom' in args
            ? buildConversionMaxCapExpression(
                args.feeMaxCap,
                args.upsizeEnforceFrom ?? null,
              )
            : buildConversionMaxCapExpression(args.feeMaxCap),
        catalog_policy_resolved: buildConversionPolicyResolvedExpression(),
      },
    },
    {
      $addFields: {
        payoutNew: {
          $cond: [
            {
              $or: [
                { $in: ['$offer_name', SYNTHETIC_PAYOUT_OFFER_NAMES] },
                { $eq: ['$quest_synthetic_reward', true] },
              ],
            },
            cutMoney2Expression('$payout'),
            cutMoney2Expression({
              $cond: [
                { $isNumber: '$terms_fee_percent' },
                termsCapped,
                liveCapped,
              ],
            }),
          ],
        },
      },
    },
  ];
}
