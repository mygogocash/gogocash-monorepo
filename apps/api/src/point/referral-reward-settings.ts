import { REFERRAL_BONUS_DEFAULT_PERCENT } from './referral-bonus';

/**
 * The three numbers behind the inviter's reward, as an operator sets them.
 *
 * MONEY (R0). These replace values that used to be spread across the fee
 * singleton and the source: the rate lived on `FeeRate.referral_bonus_percent`,
 * the ten-conversion ceiling was a constant, and a per-payout cap did not exist
 * at all. Every default below is what a fresh environment starts with, so a
 * wrong one does not fail loudly — it quietly pays the wrong amount from the
 * first conversion onwards.
 *
 * THE ZERO. `inviter_max_cap` of 0 means NO CEILING, not a ceiling of nothing.
 * The admin screen prints a plain `0` by the owner's call (2026-09-11), so
 * nothing on screen says which way it reads — which is exactly why it is
 * settled here and pinned by tests. Read the other way, the shipped default
 * would cap every payout at zero and inviters would earn nothing from the day
 * the feature was switched on.
 */

export interface InviterRewardSettings {
  /** Share of the friend's cashback, 0 < n <= 100. */
  inviter_reward_percent: number;
  /** Ceiling on a single payout, in the payout's own currency. 0 = none. */
  inviter_max_cap: number;
  /** How many of one friend's approved conversions pay the inviter. */
  inviter_max_conversions: number;
}

export interface InviterRewardError {
  field: string;
  reason: string;
}

/**
 * What the engine pays with nothing configured — deliberately identical to the
 * behaviour before this record existed, so introducing it changes no payout.
 */
export const REFERRAL_REWARD_DEFAULTS: InviterRewardSettings = {
  inviter_reward_percent: REFERRAL_BONUS_DEFAULT_PERCENT,
  inviter_max_cap: 0,
  inviter_max_conversions: 10,
};

function isNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * Trim a payout to the ceiling, or leave it alone when there is none.
 *
 * A cap that is absent, zero, or unreadable all mean "no ceiling" — the same
 * answer, because the alternative for an unreadable cap is to invent a limit
 * nobody set. It can only ever reduce: a cap above the payout is not a top-up.
 */
export function applyInviterCap(
  amount: number,
  cap: number | null | undefined,
): number {
  if (!isNumber(cap) || cap <= 0) return amount;
  return Math.min(amount, cap);
}

/** Everything wrong with a draft, or an empty array. */
export function validateInviterRewardSettings(
  input: Partial<InviterRewardSettings>,
): InviterRewardError[] {
  const errors: InviterRewardError[] = [];

  const percent = input.inviter_reward_percent;
  if (!isNumber(percent) || percent <= 0 || percent > 100) {
    errors.push({
      field: 'inviter_reward_percent',
      reason:
        'The reward must be greater than 0 and no more than 100. A zero would advertise a bonus nobody earns.',
    });
  }

  const cap = input.inviter_max_cap;
  if (!isNumber(cap) || cap < 0) {
    errors.push({
      field: 'inviter_max_cap',
      reason: 'The max cap must be 0 or more. Use 0 for no ceiling.',
    });
  }

  const conversions = input.inviter_max_conversions;
  if (
    !isNumber(conversions) ||
    conversions < 1 ||
    !Number.isInteger(conversions)
  ) {
    errors.push({
      field: 'inviter_max_conversions',
      reason:
        'This must be a whole number of 1 or more. At zero the reward would never pay at all.',
    });
  }

  return errors;
}

/**
 * The settings the engine should run on, from whatever is stored.
 *
 * Field by field, and re-validated: a record half-filled by a partial write
 * still runs, and a value saved under an older rule is dropped rather than
 * honoured. Falling back to the default is always safe here because the
 * defaults reproduce the behaviour that shipped before this record existed.
 */
export function resolveInviterRewardSettings(
  stored: Partial<InviterRewardSettings> | null | undefined,
): InviterRewardSettings {
  const merged: InviterRewardSettings = {
    inviter_reward_percent: isNumber(stored?.inviter_reward_percent)
      ? (stored as InviterRewardSettings).inviter_reward_percent
      : REFERRAL_REWARD_DEFAULTS.inviter_reward_percent,
    inviter_max_cap: isNumber(stored?.inviter_max_cap)
      ? (stored as InviterRewardSettings).inviter_max_cap
      : REFERRAL_REWARD_DEFAULTS.inviter_max_cap,
    inviter_max_conversions: isNumber(stored?.inviter_max_conversions)
      ? (stored as InviterRewardSettings).inviter_max_conversions
      : REFERRAL_REWARD_DEFAULTS.inviter_max_conversions,
  };

  const bad = new Set(
    validateInviterRewardSettings(merged).map((error) => error.field),
  );
  if (!bad.size) return merged;

  return {
    inviter_reward_percent: bad.has('inviter_reward_percent')
      ? REFERRAL_REWARD_DEFAULTS.inviter_reward_percent
      : merged.inviter_reward_percent,
    inviter_max_cap: bad.has('inviter_max_cap')
      ? REFERRAL_REWARD_DEFAULTS.inviter_max_cap
      : merged.inviter_max_cap,
    inviter_max_conversions: bad.has('inviter_max_conversions')
      ? REFERRAL_REWARD_DEFAULTS.inviter_max_conversions
      : merged.inviter_max_conversions,
  };
}
