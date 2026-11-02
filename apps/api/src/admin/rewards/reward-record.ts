import { BadRequestException } from '@nestjs/common';
import { hasAtMostDecimalPlaces } from 'src/common/admin-money-amount';
import { isPartnerReversalLine } from 'src/common/partner-reversal';
import { signedWalletAdjustment } from 'src/withdraw/withdraw-wallet-ledger';

/**
 * #3483: one reward record.
 *
 * A reward, a giveaway or a compensation is a `walletadjustments` credit that
 * carries `reward_kind`, a free-text `reason` and an optional `reference`. A
 * compensation names its order through `compensation_order` (#3114, see
 * compensation-order.ts); `reference` is free text and optional for it. Older
 * grants live in two other shapes and are read, never rewritten:
 *   - `walletadjustments` credits from "Add extra cashback" whose `reason` held
 *     the preset (Giveaway / Reward) or the typed text for "Others";
 *   - `reward_conversion_quest` conversions from Create Reward and the quest
 *     rank payout, whose free-text name sits in `adv_sub1`.
 * The helpers below turn all three into one row shape, so the member page and
 * the Rewards history read them the same way.
 */

export const REWARD_KINDS = ['giveaway', 'prize', 'compensation'] as const;
export type RewardKind = (typeof REWARD_KINDS)[number];

export const REWARD_REASON_MAX = 500;
export const REWARD_REFERENCE_MAX = 200;
/** Create Reward money rule, kept for the new record: at most 2 decimals. */
const REWARD_AMOUNT_DECIMAL_PLACES = 2;

export const REWARD_CONVERSION_OFFER_NAME = 'reward_conversion_quest';

export function isRewardKind(value: unknown): value is RewardKind {
  return (
    typeof value === 'string' &&
    (REWARD_KINDS as readonly string[]).includes(value)
  );
}

export type RewardFields = {
  reward_kind: RewardKind;
  reason: string;
  reference?: string;
};

/**
 * Validate the three reward fields of a grant. Throws 400 with a message an
 * admin can act on. Whether a compensation names its order is decided by the
 * writers, not here (#3114): this only checks the shape of the free text.
 */
export function normalizeRewardFields(input: {
  reward_kind?: unknown;
  reason?: unknown;
  reference?: unknown;
}): RewardFields {
  const kind =
    typeof input.reward_kind === 'string'
      ? input.reward_kind.trim().toLowerCase()
      : '';
  if (!isRewardKind(kind)) {
    throw new BadRequestException(
      'reward_kind must be giveaway, prize or compensation',
    );
  }
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  if (!reason || reason.length > REWARD_REASON_MAX) {
    throw new BadRequestException(
      `reason must be between 1 and ${REWARD_REASON_MAX} characters`,
    );
  }
  if (
    input.reference !== undefined &&
    input.reference !== null &&
    typeof input.reference !== 'string'
  ) {
    throw new BadRequestException('reference must be text');
  }
  const reference =
    typeof input.reference === 'string' ? input.reference.trim() : '';
  if (reference.length > REWARD_REFERENCE_MAX) {
    throw new BadRequestException(
      `reference must be at most ${REWARD_REFERENCE_MAX} characters`,
    );
  }
  return {
    reward_kind: kind,
    reason,
    ...(reference ? { reference } : {}),
  };
}

export function requireRewardAmount(raw: unknown): number {
  const amount = Number(raw);
  if (
    !Number.isFinite(amount) ||
    amount <= 0 ||
    amount > 100_000_000 ||
    !hasAtMostDecimalPlaces(amount, REWARD_AMOUNT_DECIMAL_PLACES)
  ) {
    throw new BadRequestException(
      'amount must be positive, at most 100000000, and use at most 2 decimal places',
    );
  }
  return amount;
}

/**
 * Old "Add extra cashback" credits stored the picker's preset as the reason.
 * Giveaway is a giveaway; the old "Reward" preset reads as a prize. Anything
 * else was "Others" plus typed text and shows no type.
 */
export function legacyAdjustmentRewardKind(reason: unknown): RewardKind | null {
  const text = typeof reason === 'string' ? reason.trim().toLowerCase() : '';
  if (text === 'giveaway') return 'giveaway';
  if (text === 'reward') return 'prize';
  return null;
}

export type RewardRow = {
  row_kind: 'reward';
  reward_kind: RewardKind | null;
  reason: string | null;
  reference: string | null;
  given_by: string | null;
  given_at: Date | string | null;
  amount: number;
  currency: string;
  user_id: string | null;
  source: 'wallet_adjustment' | 'reward_conversion';
  source_id: string;
};

const textOrNull = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value.trim() : null;

/** A `walletadjustments` CREDIT as a reward row; debits are not rewards, and neither is a partner take-back or restore line (#3107). */
export function rewardRowFromAdjustment(
  adjustment: Record<string, unknown>,
): RewardRow | null {
  if (adjustment.type !== 'credit') return null;
  // #3107 review r2 LOW 5: a partner restore line is a credit but not a reward.
  if (isPartnerReversalLine(adjustment)) return null;
  const kind = isRewardKind(adjustment.reward_kind)
    ? adjustment.reward_kind
    : legacyAdjustmentRewardKind(adjustment.reason);
  return {
    row_kind: 'reward',
    reward_kind: kind,
    reason: textOrNull(adjustment.reason),
    reference: textOrNull(adjustment.reference),
    given_by: textOrNull(adjustment.admin_name),
    given_at: (adjustment.createdAt as Date | string | undefined) ?? null,
    amount: Number(adjustment.amount ?? 0),
    currency: String(adjustment.currency || 'USD').toUpperCase(),
    user_id: adjustment.user_id ? String(adjustment.user_id) : null,
    source: 'wallet_adjustment',
    source_id: String(adjustment._id),
  };
}

/**
 * #3107 review r2 LOW 5: a system take-back or restore line (D3-B) as a row of
 * the admin member Conversions tab, shown as what it is and never as a reward.
 * `payout` is the line's effect on the balance as the withdraw gate applies it
 * (`signedWalletAdjustment`): minus the amount for a take-back, plus the
 * amount for a restore. Like every wallet line row it is display only: it is
 * already in the balance through `walletAdjustmentSumThb` and is never added
 * to the status buckets or totals. `conversion_id` and `offer_name` are the
 * order's number and shop, so the row sits beside its order. null for every
 * other adjustment.
 */
export function partnerReversalRowFromAdjustment(
  adjustment: Record<string, unknown>,
): Record<string, unknown> | null {
  if (!isPartnerReversalLine(adjustment)) return null;
  const line = adjustment.partner_reversal as Record<string, unknown>;
  const kind =
    line.kind === 'take_back' || line.kind === 'restore' ? line.kind : null;
  if (kind === null) return null;
  const signed = signedWalletAdjustment(adjustment);
  const at = (adjustment.createdAt as Date | string | undefined) ?? null;
  return {
    _id: String(adjustment._id),
    row_kind: 'partner_reversal',
    partner_reversal_kind: kind,
    // 18B (#4812): an inviter's referral bonus taken back or given back.
    ...(line.subject === 'referral_bonus'
      ? { partner_reversal_subject: 'referral_bonus' }
      : {}),
    conversion_id: textOrNull(line.conversion_id),
    offer_name: textOrNull(line.brand),
    reason: textOrNull(adjustment.reason),
    source: 'wallet_adjustment',
    // Applied to the balance, as every wallet line row reads.
    conversion_status: 'approved',
    currency: signed.currency,
    payout: signed.amount,
    payoutNew: signed.amount,
    sale_amount: 0,
    datetime_conversion: at,
    given_at: at,
  };
}

/**
 * An old `reward_conversion_quest` conversion as a reward row. Quest-linked
 * payouts (`adv_sub3` holds the quest id) read as Prize; the free-text name
 * becomes the reason. `givenBy` comes from the grant's activity row, because
 * the conversion only kept the admin id.
 */
export function rewardRowFromConversion(
  conversion: Record<string, unknown>,
  givenBy: string | null,
): RewardRow {
  return {
    row_kind: 'reward',
    reward_kind: textOrNull(conversion.adv_sub3) ? 'prize' : null,
    reason: textOrNull(conversion.adv_sub1),
    reference: null,
    given_by: givenBy,
    given_at:
      (conversion.datetime_conversion as Date | string | undefined) ?? null,
    amount: Number(conversion.payout ?? 0),
    currency: String(conversion.currency || 'THB').toUpperCase(),
    user_id: conversion.user_id ? String(conversion.user_id) : null,
    source: 'reward_conversion',
    source_id: String(conversion._id),
  };
}

/**
 * Server switch for the Create Reward write (#3483 step 8). Off (the
 * default, and anything but the literal `1`) keeps today's approved
 * conversion write, which is the rollback. On writes the reward record.
 */
export const REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED_ENV =
  'REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED';

export function isRewardGrantToWalletAdjustmentEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env[REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED_ENV] === '1';
}
