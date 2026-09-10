import { legacyPurchasePointKey } from './legacy-reward-identity';
import { resolveConversionUserId } from 'src/withdraw/conversion-user-id.util';
import { notASyntheticPayoutFilter } from 'src/withdraw/synthetic-payout-conversion';

const LEGACY_PURCHASE_RECONCILIATION_VERSION = 1;

export const legacyPurchaseReadyFilter = {
  legacy_point_reconciliation_status: 'ready',
  legacy_point_reconciliation_version: LEGACY_PURCHASE_RECONCILIATION_VERSION,
  legacy_point_payout_key: { $type: 'string', $gt: '' },
  ...notASyntheticPayoutFilter,
} as const;

interface LegacyPurchaseConversion {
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
   * This conversion's own Max cap, denormalised from the offer catalogue, and
   * the moment it happened. The hook needs both to work out what the friend
   * actually received: the cap only applies on or after the disclosure cutoff.
   */
  sourceMaxCap?: number | null;
  sourceDatetimeConversion?: Date | string | number | null;
  sourceCurrency: string;
  sourceConversionId: number;
  sourcePayoutKey: string;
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

export async function awardReconciledPurchaseConversion(
  conversion: LegacyPurchaseConversion,
  dependencies: {
    conversionModel: ConversionStateModel;
    pointService: PointWriter;
    thbPerUsd: number;
    now?: Date;
    referralBonus?: ReferralBonusHook;
    notify?: PurchaseNotifyHook;
  },
) {
  const payoutKey = assertReadyIdentity(conversion);
  const userId = resolveConversionUserId(conversion);
  const currency = String(conversion.currency || 'THB').toUpperCase();
  if (!['THB', 'USD'].includes(currency)) {
    throw new Error(`Purchase conversion currency ${currency} is unsupported`);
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
        legacy_point_amount: { $exists: false },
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
    undefined,
    payoutKey,
  );
  const completedAt = dependencies.now ?? new Date();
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
      await dependencies.referralBonus({
        refereeUserId: userId,
        sourceRawPayout: Number(conversion.payout ?? 0),
        sourceMaxCap: (conversion as { catalog_max_cap?: number | null })
          .catalog_max_cap,
        sourceDatetimeConversion: (
          conversion as { datetime_conversion?: Date | string | null }
        ).datetime_conversion,
        sourceCurrency: String(conversion.currency ?? 'THB'),
        sourceConversionId: conversion.conversion_id,
        sourcePayoutKey: payoutKey,
      });
    } catch {
      // Intentionally silent at this layer: see above. The bonus writer is
      // idempotent, so a later manual/ops replay of the same payout key is
      // safe if one is needed.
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
