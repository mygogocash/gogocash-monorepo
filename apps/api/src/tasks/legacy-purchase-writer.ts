import mongoose from 'mongoose';
import { conversionApprovedAt } from 'src/point/referral-bonus-launch';
import { PURCHASE_BALANCE_ONLY_ACTION } from 'src/point/purchase-balance-only';
import { legacyPurchasePointKey } from './legacy-reward-identity';
import {
  referralFriendOf,
  resolveConversionUserId,
} from 'src/withdraw/conversion-user-id.util';
import { notASyntheticPayoutFilter } from 'src/withdraw/synthetic-payout-conversion';
import {
  purchaseTermsFieldsOf,
  type PurchaseTermsFields,
} from 'src/withdraw/withdraw-conversion-cap';
import {
  conversionConfiguredMaxCap,
  type ConversionCapIdentity,
  type OfferMaxCapIndex,
} from 'src/withdraw/conversion-offer-identity.util';
import {
  isAccountClosed,
  isAccountDisabled,
  isWalletFrozen,
  MEMBER_CREDIT_STATE_PROJECTION,
} from 'src/admin/wallets/frozen-wallet-refusal';

const LEGACY_PURCHASE_RECONCILIATION_VERSION = 1;

/**
 * #5602 (founder answer A, 6 Nov 2026): every automatic payout scan ORs its
 * window with this, so a purchase the writer held for its member is still
 * found after the window has passed it by. Only the hold below sets the
 * stamp, so a purchase that was never held is scanned exactly as before.
 */
export function purchaseWindowOrHeld(window: Record<string, unknown>) {
  return {
    $or: [
      window,
      { purchase_points_held_at: mongoose.trusted({ $exists: true }) },
    ],
  };
}

export const legacyPurchaseReadyFilter = {
  legacy_point_reconciliation_status: 'ready',
  legacy_point_reconciliation_version: LEGACY_PURCHASE_RECONCILIATION_VERSION,
  legacy_point_payout_key: mongoose.trusted({
    $type: 'string' as const,
    $gt: '' as const,
  }),
  ...notASyntheticPayoutFilter,
} as const;

interface LegacyPurchaseConversion
  extends ConversionCapIdentity, PurchaseTermsFields {
  _id: unknown;
  conversion_id: number;
  source?: string;
  provider_account?: string;
  provider_conversion_id?: string;
  network_account?: string;
  user_id?: { toString(): string } | string;
  aff_sub1?: string;
  currency?: string;
  sale_amount: number;
  /** Brand's raw cashback, before GoGoCash's fee. */
  payout?: number;
  legacy_point_reconciliation_status?: string;
  legacy_point_reconciliation_version?: number;
  legacy_point_payout_key?: string;
  legacy_point_amount?: number;
  /** #3100 slice 3: set by the nightly repair's stamp; credit the balance only. */
  legacy_point_balance_only?: boolean;
  /** #5602: when the writer first held this purchase for its member. */
  purchase_points_held_at?: Date | string | null;
  /** #5602: why it was last held: closed, disabled or frozen. */
  purchase_points_hold_reason?: string;
}

/** #5602: the member row the hold reads, as the admin credits read it. */
interface MemberStateReader {
  findById(
    id: string,
    projection: typeof MEMBER_CREDIT_STATE_PROJECTION,
  ): { lean(): Promise<unknown> };
}

type PurchasePointsHoldReason = 'closed' | 'disabled' | 'frozen';

/*
 * #5602: why this member's purchase is held, or null to pay it. The checks and
 * their order are the admin credits' own (#5376, #5559): closed, disabled,
 * frozen. Anonymizing also sets `disabled`, so an anonymized account reads as
 * closed. A missing member row is not held: the hold covers closed, disabled
 * and frozen only, and such a purchase was paid before #5602 too.
 *
 * A lean read with the admin credits' projection, not their lock: this writer
 * has no transaction to take one in. A freeze that lands between this read
 * and the credit is seen on the next purchase, not this one.
 */
async function purchasePointsHoldReason(
  userModel: MemberStateReader,
  userId: string,
): Promise<PurchasePointsHoldReason | null> {
  const member = (await userModel
    .findById(userId, MEMBER_CREDIT_STATE_PROJECTION)
    .lean()) as Parameters<typeof isAccountClosed>[0] | null;
  if (!member) return null;
  if (isAccountClosed(member)) return 'closed';
  if (isAccountDisabled(member)) return 'disabled';
  if (isWalletFrozen(member)) return 'frozen';
  return null;
}

interface ConversionStateModel {
  updateOne(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
  ): Promise<{ modifiedCount?: number; matchedCount?: number }>;
  findOne(filter: Record<string, unknown>): {
    lean(): Promise<LegacyPurchaseConversion | null>;
  };
}

interface PointWriter {
  addPointsToUser(
    userId: string,
    points: number,
    conversionId: number,
    action?: string,
    idempotencyKey?: string,
  ): Promise<unknown>;
  /** #3100: true when the ledger already credits this purchase under another key. */
  hasOtherPurchaseCredit(
    userId: string,
    conversionId: number,
    payoutKey: string,
  ): Promise<boolean>;
}

function assertReadyIdentity(conversion: LegacyPurchaseConversion) {
  const payoutKey = legacyPurchasePointKey(
    conversion as unknown as Record<string, unknown>,
  );
  if (
    conversion.legacy_point_reconciliation_status !== 'ready' ||
    conversion.legacy_point_reconciliation_version !==
      LEGACY_PURCHASE_RECONCILIATION_VERSION ||
    conversion.legacy_point_payout_key !== payoutKey
  ) {
    throw new Error('Purchase conversion is not reconciled for payout');
  }
  return payoutKey;
}

/**
 * Optional follow-on invoked strictly AFTER the referee's cashback is durably
 * completed. Kept as an injected callback so this purchase writer stays
 * dependency-free and the referral bonus (MONEY / R0) is unit-tested in
 * isolation. Absence = no referral side effects (backward compatible).
 */
export type ReferralBonusHook = (input: {
  refereeUserId: string;
  /** #4336: the other ids the friend is the same person as (see the writer). */
  refereeSameAs?: readonly string[];
  /**
   * The BRAND's raw cashback on this purchase — the conversion's `payout`,
   * before GoGoCash's fee.
   *
   * This used to be the base for the bonus, on the reasoning that the inviter's
   * share comes out of GoGoCash's fee so "using the friend's net would silently
   * underpay it". Reversed on 2026-09-10: raw payout is a figure no member ever
   * sees, so the promise could not be worded honestly. The bonus is now a share
   * of what the friend actually received, and the rate rose 10 → 15 to answer
   * that underpayment worry (0.15 x 0.70 = 10.5% of raw, against 10%).
   *
   * Still passed because the audit row records it.
   */
  sourceRawPayout: number;
  /**
   * The Max cap configured for this conversion, chosen as the wallet chooses
   * it (`conversionConfiguredMaxCap`): a manual row's click-time snapshot, a
   * partner row's live `offer.max_cap` (#2847). And the moment it happened.
   * The hook needs both to work out what the friend actually received: the
   * cap only applies on or after the disclosure cutoff.
   *
   * The cap is a thunk the hook calls only once payouts are not on hold and
   * the friend qualified at sign-up (#3101). Without the batch's offer index
   * it throws to fail closed, and resolving it here would throw before the
   * hook could answer 'disabled' — spending a retry attempt while payouts are
   * held.
   */
  sourceMaxCap?: () => number | null;
  sourceDatetimeConversion?: Date | string | number | null;
  /** The row's `createdAt`: Max cap judges an undated row by it (SEC-9). */
  sourceFirstStoredAt?: Date | string | number | null;
  /**
   * #3106 — the purchase's saved brand terms. When present the friend was
   * paid on them, cut to 2 decimals, and the hook takes the share of that.
   */
  sourcePurchaseTerms?: PurchaseTermsFields | null;
  sourceCurrency: string;
  sourceConversionId: number;
  sourcePayoutKey: string;
  /**
   * When the NETWORK APPROVED this purchase, which is the date the referral
   * programme's start line is drawn against — not the day the friend shopped.
   * Null only when the row carries no date at all.
   */
  sourceApprovedAt?: Date | null;
}) => Promise<unknown>;

/**
 * Optional member notification for confirmed cashback, invoked strictly AFTER
 * the conversion is completed. Same injected-callback shape as
 * `ReferralBonusHook` so this writer stays dependency-free; absence = silent
 * (backward compatible). The payout key is passed through as the occurrence
 * identity so the notification layer's idempotency fence matches the money
 * ledger's.
 */
export type PurchaseNotifyHook = (input: {
  userId: string;
  amount: number;
  conversionId: number;
  payoutKey: string;
}) => Promise<unknown>;

import {
  planReferralBonusSweep,
  referralDispatchErrorKind,
} from 'src/point/referral-bonus-sweep';

export async function awardReconciledPurchaseConversion(
  conversion: LegacyPurchaseConversion,
  dependencies: {
    conversionModel: ConversionStateModel;
    pointService: PointWriter;
    /*
     * #5602: the members, read for the hold. Required, so no automatic payer
     * can pay a closed, disabled or frozen member by leaving it out.
     */
    userModel: MemberStateReader;
    thbPerUsd: number;
    now?: Date;
    referralBonus?: ReferralBonusHook;
    /*
     * The referral RATE in force right now, resolved once per purchase.
     *
     * The inviter earns this % of what their friend earned. The friend's side
     * is a live calculation shared with the wallet — it moves with the wallet,
     * which is what keeps the two in step. The rate is different: an operator
     * edits it from the admin screen, and that edit must never reach backwards
     * into a bonus somebody already earned. So it is pinned here, at the moment
     * the purchase completed, and every attempt after that pays at the pinned
     * rate rather than at tonight's.
     */
    referralBonusPercent?: () => Promise<number>;
    /*
     * The live Max cap of every partner offer in this batch, loaded ONCE by
     * the caller (`loadOfferMaxCapIndex`) so the bonus is a share of what the
     * wallet pays the friend (#2847). Absent with a bonus hook wired and
     * payouts on, a partner purchase's bonus fails closed and the sweep comes
     * back for it: guessing the global safety limit is the overpayment this
     * replaced.
     */
    offerMaxCaps?: OfferMaxCapIndex;
    notify?: PurchaseNotifyHook;
  },
) {
  const payoutKey = assertReadyIdentity(conversion);
  const userId = resolveConversionUserId(conversion);
  const currency = String(conversion.currency || 'THB').toUpperCase();
  if (!['THB', 'USD'].includes(currency)) {
    throw new Error(`Purchase conversion currency ${currency} is unsupported`);
  }
  // #3100: the retired job paid this purchase with no idempotency key.
  if (
    await dependencies.pointService.hasOtherPurchaseCredit(
      userId,
      conversion.conversion_id,
      payoutKey,
    )
  ) {
    return {
      payout_key: payoutKey,
      amount: null,
      skipped: 'legacy_point_exists',
    } as const;
  }
  // #3100: never price a USD purchase without a usable rate. A missing rate
  // used to throw and stop the night; a rate of 0 completed the row with 0.
  if (
    currency === 'USD' &&
    !Number.isFinite(conversion.legacy_point_amount) &&
    !(Number.isFinite(dependencies.thbPerUsd) && dependencies.thbPerUsd > 0)
  ) {
    return {
      payout_key: payoutKey,
      amount: null,
      skipped: 'no_usd_rate',
    } as const;
  }
  /*
   * #5602 (founder answer A, "hold", 6 Nov 2026): a closed, disabled or frozen
   * member's purchase is not paid now and not dropped. Nothing is credited,
   * completed, frozen or owed to the inviter; the row stays unpaid and carries
   * a hold stamp, which every automatic scan matches whatever the window
   * (`purchaseWindowOrHeld`), so the first run after the member is open again
   * pays it, once, through the same payout key and completion fence as any
   * purchase. It comes after the two skips above, so a purchase the retired
   * job already paid is never stamped, and before the first write, so a hold
   * writes nothing else.
   */
  const holdReason = await purchasePointsHoldReason(
    dependencies.userModel,
    userId,
  );
  if (holdReason) {
    // Written only when it changes, so a long hold does not touch the row
    // (and its `updatedAt`) every night. `$min` keeps the first hold time.
    // `hold_recorded` tells the payers so, so they log a held row when its
    // hold starts or changes, not on every night it stays held: an erased
    // account never opens again, and its rows would otherwise log forever.
    const holdRecorded =
      conversion.purchase_points_held_at == null ||
      conversion.purchase_points_hold_reason !== holdReason;
    if (holdRecorded) {
      await dependencies.conversionModel.updateOne(
        {
          _id: conversion._id,
          add_point: mongoose.trusted({ $ne: true }),
          legacy_point_reconciliation_status: 'ready',
          legacy_point_payout_key: payoutKey,
        },
        {
          $min: { purchase_points_held_at: dependencies.now ?? new Date() },
          $set: { purchase_points_hold_reason: holdReason },
        },
      );
    }
    return {
      payout_key: payoutKey,
      amount: null,
      skipped: 'member_on_hold',
      hold_reason: holdReason,
      hold_recorded: holdRecorded,
      member_id: userId,
    } as const;
  }
  let amount = conversion.legacy_point_amount;
  if (!Number.isFinite(amount)) {
    const computed = Math.floor(
      currency === 'USD'
        ? Number(conversion.sale_amount) * dependencies.thbPerUsd
        : Number(conversion.sale_amount),
    );
    if (!Number.isSafeInteger(computed) || computed < 0) {
      throw new Error('Purchase conversion Point amount is invalid');
    }
    const freeze = await dependencies.conversionModel.updateOne(
      {
        _id: conversion._id,
        legacy_point_reconciliation_status: 'ready',
        legacy_point_reconciliation_version:
          LEGACY_PURCHASE_RECONCILIATION_VERSION,
        legacy_point_payout_key: payoutKey,
        legacy_point_amount: mongoose.trusted({ $exists: false }),
      },
      { $set: { legacy_point_amount: computed } },
    );
    if (freeze.modifiedCount === 1) {
      amount = computed;
    } else {
      const winner = await dependencies.conversionModel
        .findOne({ _id: conversion._id })
        .lean();
      if (!winner) throw new Error('Purchase conversion disappeared');
      assertReadyIdentity(winner);
      amount = winner.legacy_point_amount;
    }
  }
  if (!Number.isSafeInteger(amount) || Number(amount) < 0) {
    throw new Error('Frozen purchase Point amount is invalid');
  }

  await dependencies.pointService.addPointsToUser(
    userId,
    Number(amount),
    conversion.conversion_id,
    // #3100 slice 3: a purchase the nightly repair stamped credits the balance
    // only, under its own action, so no leaderboard month counts it (founder,
    // 2 and 30 Oct 2026). Same payout key: a replay is a no-op, and a replay
    // under the other action is refused by the ledger, never a second credit.
    conversion.legacy_point_balance_only === true
      ? PURCHASE_BALANCE_ONLY_ACTION
      : undefined,
    payoutKey,
  );
  const completedAt = dependencies.now ?? new Date();
  /*
   * Resolved BEFORE the completion write so the rate recorded is the one that
   * applied when this purchase was earned. Best effort: a rate we cannot read
   * must not stop a member's own cashback completing, so it falls through to
   * the hook's own live lookup and simply is not pinned.
   */
  let pinnedPercent: number | undefined;
  if (dependencies.referralBonus && dependencies.referralBonusPercent) {
    try {
      const resolved = await dependencies.referralBonusPercent();
      if (Number.isFinite(resolved)) pinnedPercent = Number(resolved);
    } catch {
      pinnedPercent = undefined;
    }
  }
  const completion = await dependencies.conversionModel.updateOne(
    {
      _id: conversion._id,
      legacy_point_reconciliation_status: 'ready',
      legacy_point_reconciliation_version:
        LEGACY_PURCHASE_RECONCILIATION_VERSION,
      legacy_point_payout_key: payoutKey,
      legacy_point_amount: Number(amount),
    },
    {
      $set: {
        add_point: true,
        legacy_point_reconciliation_status: 'completed',
        legacy_point_completed_at: completedAt,
        /*
         * The inviter's bonus is owed from this moment, and saying so HERE —
         * in the write that completes the purchase, before the bonus is even
         * attempted — is the whole guarantee. Recording it from the failure
         * handler below would only cover failures where that handler runs; a
         * killed process, an evicted pod, or the handler throwing all leave
         * nothing behind. This mark survives every one of them, and the sweep
         * that settles it reads this field.
         *
         * Only when a bonus hook is wired: without one there is no referral
         * side effect to owe, and #2346's backward-compatibility contract says
         * this writer stays inert then.
         */
        ...(dependencies.referralBonus
          ? {
              referral_bonus_dispatch_status: 'pending',
              /*
               * Started here, not left absent. A range test never matches a
               * field that is not there, so without this a purchase whose
               * bonus died before the failure handler ran — the precise crash
               * this record exists for — would sit owed and invisible to the
               * nightly sweep forever.
               */
              referral_bonus_dispatch_attempts: 0,
              ...(pinnedPercent === undefined
                ? {}
                : { referral_bonus_dispatch_percent: pinnedPercent }),
            }
          : {}),
      },
    },
  );
  if (completion.matchedCount === 0) {
    const winner = await dependencies.conversionModel
      .findOne({ _id: conversion._id })
      .lean();
    if (
      winner?.legacy_point_reconciliation_status !== 'completed' ||
      winner.legacy_point_payout_key !== payoutKey ||
      winner.legacy_point_amount !== amount
    ) {
      throw new Error('Purchase conversion completion fence was lost');
    }
  }

  // Referee cashback is now durably credited + the conversion is completed.
  // Pay the referrer their percentage (idempotent + audited inside the hook).
  // Only reachable for approved+completed conversions, so reversals never pay.
  //
  // #2346 — swallow failures here the same way notify does below. The stamp
  // above already took this conversion out of the payout scan
  // (`add_point: true`), so a thrown bonus would permanently skip this
  // referrer AND abort the rest of the night's batch. Ledger + audit keys
  // are idempotent; a transient hiccup (including audit E11000) must not
  // look like an un-reconciled cashback.
  if (dependencies.referralBonus) {
    try {
      const outcome = await dependencies.referralBonus({
        // Exactly one rate per purchase, not one per attempt.
        ...(pinnedPercent === undefined
          ? {}
          : { percentOverride: pinnedPercent }),
        // #4336 review round 1 money M3: the account whose tag or click made
        // the order, never the account a merge moved it to.
        refereeUserId: referralFriendOf(
          conversion as { merged_from_user_id?: unknown },
          userId,
        ),
        refereeSameAs: [userId],
        sourceRawPayout: Number(conversion.payout ?? 0),
        // Lazy: asked for only once payouts are on (see ReferralBonusHook).
        sourceMaxCap: () =>
          conversionConfiguredMaxCap(conversion, dependencies.offerMaxCaps),
        sourceDatetimeConversion: (
          conversion as { datetime_conversion?: Date | string | null }
        ).datetime_conversion,
        sourceFirstStoredAt: (
          conversion as { createdAt?: Date | string | null }
        ).createdAt,
        sourcePurchaseTerms: purchaseTermsFieldsOf(conversion),
        sourceCurrency: String(conversion.currency ?? 'THB'),
        sourceConversionId: conversion.conversion_id,
        sourcePayoutKey: payoutKey,
        // Approval, not shopping: the line the programme launched on is drawn
        // against the same date the per-friend limit counts.
        sourceApprovedAt: conversionApprovedAt(
          conversion as unknown as Record<string, unknown>,
        ),
      });
      /*
       * Exactly one definition of what settles, shared with the nightly sweep.
       *
       * 'settled' is not 'paid': no inviter, a self-invite, a friend stamped
       * not eligible at sign-up ('ineligible', #3101) and a friend past their
       * tenth paying purchase are all correct answers, and each has to be
       * distinguishable from a bonus that failed. And 'disabled' settles
       * NOTHING — it is the emergency hold saying "not now", so it stays owed
       * and comes back. Writing that one down as finished would mean
       * releasing the hold never pays the purchases made while it was on.
       * 'awaiting_stamp' (a friend with no sign-up stamp yet) waits the same
       * way, until the backfill stamps the account.
       */
      await dependencies.conversionModel.updateOne(
        { _id: conversion._id },
        planReferralBonusSweep({
          outcome: String(
            (outcome as { status?: unknown } | undefined)?.status ?? 'unknown',
          ),
          attempts: 0,
          now: completedAt,
        }),
      );
    } catch (error) {
      // Still silent to the CALLER: see above. Throwing from here would abandon
      // the rest of the night's payments for every other member.
      //
      // What is no longer silent is the record. The completion write above
      // already marked this conversion 'pending', so the sweep comes back for
      // it regardless — which is why this write is allowed to be best-effort.
      // Losing it costs a reason and a backoff, never the bonus itself.
      try {
        await dependencies.conversionModel.updateOne(
          { _id: conversion._id },
          planReferralBonusSweep({
            failed: true,
            errorKind: referralDispatchErrorKind(error),
            attempts: 0,
            now: completedAt,
          }),
        );
      } catch {
        // Best effort by design — 'pending' is the guarantee, not this.
      }
    }
  }

  // Notification is the last step and is swallowed on failure: the money is
  // already durably credited and the conversion already marked completed, so a
  // mail outage must not make this look like an un-reconciled conversion the
  // next cron pass would reprocess.
  if (dependencies.notify) {
    try {
      await dependencies.notify({
        userId,
        amount: Number(amount),
        conversionId: conversion.conversion_id,
        payoutKey,
      });
    } catch {
      // Intentionally silent: see above. The notification ledger records the
      // failure on the dispatch side.
    }
  }

  return { payout_key: payoutKey, amount: Number(amount) };
}
