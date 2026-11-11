import mongoose from 'mongoose';
import type { PipelineStage } from 'mongoose';

import {
  buildConversionMaxCapExpression,
  buildConversionPolicyResolvedExpression,
} from './conversion-offer-identity.util';
import { isCashbackLockEnabled } from './cashback-lock';
import { cutMoney2Expression } from './cut-money';
import { SYNTHETIC_PAYOUT_OFFER_NAMES } from './synthetic-payout-conversion';
import {
  conversionCapTimeExpression,
  offCapOf,
} from './withdraw-conversion-cap';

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
 *     `max_cap` (`buildConversionMaxCapExpression`), where a cap of 0 or below
 *     is Off and reads as `feeMaxCap` (#2837 / D1). The time judged is
 *     `conversionCapTimeExpression()` (SEC-9): the purchase time, else the
 *     row's `createdAt`, else now, so an undated row is capped.
 *  4. #3106: a purchase stored with its brand terms (`terms_fee_percent`,
 *     written once at first ingest) pays on THOSE terms instead of steps 2-3:
 *     `payout - payout * terms_fee_percent / 100`, capped at `terms_max_cap`
 *     when there is one above 0; a saved cap of 0 or below is Off and caps at
 *     `feeMaxCap` (#2837 / D1). Then cut to 2 decimals. Steps 2-3 are unchanged
 *     and uncut for every purchase without saved terms, so no amount a member
 *     already has moves.
 *  5. #3106: while CASHBACK_LOCK_ENABLED is `1`, a purchase locked at
 *     Confirmed (`locked_cashback`) pays that amount instead of steps 2-4
 *     (`lockedCashbackOf` in cashback-lock.ts is the JS twin). Off, the stages
 *     are exactly steps 1-4.
 *
 * The JS twin is `effectiveMaxCap` + `cappedConversionNet`, and
 * `storedPurchaseTerms` + `purchaseTermsNet` for step 4
 * (withdraw-conversion-cap.ts); test/conversion-payout-parity.e2e-spec.ts runs
 * steps 1-4 on a real MongoDB and checks every row against it. Step 5 is
 * checked against its JS twin in conversion-payout-stages.spec.ts only.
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
  // Steps 2-4: what a purchase pays, on its saved terms or the live ones.
  const purchasePayout: Record<string, unknown> = mongoose.trusted({
    $cond: [
      { $isNumber: '$terms_fee_percent' },
      purchaseTermsPayoutExpression(args.feeMaxCap),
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
  });
  // Step 5 (#3106): read on every build, so a Railway change applies.
  const lockOn = isCashbackLockEnabled();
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
        payoutNew: mongoose.trusted({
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
            lockOn ? lockedCashbackExpression(purchasePayout) : purchasePayout,
          ],
        }),
      },
    },
  ];
}

/**
 * #3106 — step 4 above: what a purchase with saved brand terms pays. The JS
 * twin is `purchaseTermsNet(payout, storedPurchaseTerms(row, feeMaxCap))`. A
 * saved cap above 0 caps at itself; one at or below 0 is Off and caps at
 * `offCapOf(feeMaxCap)`: the global limit, or 0 when it is not readable
 * (#2837 / D1). No saved cap is uncapped.
 */
export function purchaseTermsPayoutExpression(
  feeMaxCap: number,
): Record<string, unknown> {
  const offCap = offCapOf(feeMaxCap);
  return cutMoney2Expression({
    $let: {
      vars: {
        payoutAfterFee: mongoose.trusted({
          $subtract: [
            '$payout',
            {
              $divide: [{ $multiply: ['$payout', '$terms_fee_percent'] }, 100],
            },
          ],
        }),
      },
      in: mongoose.trusted({
        $cond: [
          { $isNumber: '$terms_max_cap' },
          {
            $let: {
              vars: {
                cap: {
                  $cond: [
                    { $gt: ['$terms_max_cap', 0] },
                    '$terms_max_cap',
                    offCap,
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
      }),
    },
  });
}

/**
 * #3106 — step 5: the MongoDB twin of `lockedCashbackOf`. While the lock
 * switch is on, an order carrying a locked cashback (a number at or above
 * 0) pays it; anything else pays `otherwise`, steps 2-4.
 */
function lockedCashbackExpression(
  otherwise: Record<string, unknown>,
): Record<string, unknown> {
  return mongoose.trusted({
    $cond: [
      {
        $and: [
          { $isNumber: '$locked_cashback' },
          { $gte: ['$locked_cashback', 0] },
        ],
      },
      '$locked_cashback',
      otherwise,
    ],
  });
}
