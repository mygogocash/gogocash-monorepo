import type { PipelineStage } from 'mongoose';

import {
  buildConversionMaxCapExpression,
  buildConversionPolicyResolvedExpression,
} from './conversion-offer-identity.util';
import { SYNTHETIC_PAYOUT_OFFER_NAMES } from './synthetic-payout-conversion';
import { conversionCapTimeExpression } from './withdraw-conversion-cap';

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
 *  2. Everything else pays `payout - payout * fee% / 100`.
 *  3. From the enforcement cutoff (`maxCapEnforceFrom`, #998) that is capped at
 *     `max_cap` (`buildConversionMaxCapExpression`). The time judged is
 *     `conversionCapTimeExpression()` (SEC-9): the purchase time, else the
 *     row's `createdAt`, else now, so an undated row is capped.
 *
 * The JS twin is `effectiveMaxCap` + `cappedConversionNet`
 * (withdraw-conversion-cap.ts); test/conversion-payout-parity.e2e-spec.ts runs
 * these stages on a real MongoDB and checks every row against it.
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
            // Must mirror isFeeExemptConversion, or the number a member
            // reads differs from the balance they can actually withdraw.
            {
              $or: [
                { $in: ['$offer_name', SYNTHETIC_PAYOUT_OFFER_NAMES] },
                { $eq: ['$quest_synthetic_reward', true] },
              ],
            },
            '$payout',
            {
              $let: {
                vars: {
                  payoutAfterFee: {
                    $subtract: [
                      '$payout',
                      {
                        $divide: [
                          { $multiply: ['$payout', args.feeSystemPercent] },
                          100,
                        ],
                      },
                    ],
                  },
                  // #998 + SEC-9: the same time effectiveMaxCap judges —
                  // purchase time, else first stored, else capped.
                  conversionAt: conversionCapTimeExpression(),
                },
                in: {
                  $cond: [
                    // Pre-disclosure: FeeRate.system only — no Max cap.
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
            },
          ],
        },
      },
    },
  ];
}
