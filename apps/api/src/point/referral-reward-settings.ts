import { readStoredDate } from './referral-bonus-launch';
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
  /**
   * Days a referred friend has, from signing up, to make a counting purchase.
   *
   * Stamped onto the friend at registration rather than read live, so changing
   * it never shortens a window somebody was already promised (#2598). This is
   * the value newly referred friends will be given.
   */
  friend_purchase_window_days: number;
  /**
   * The operator brake. `true` stops referral bonus payouts immediately.
   *
   * Deliberately a brake and not a switch. `REFERRAL_BONUS_ENABLED` is opt-in —
   * only the literal 'true' pays — so a missing or mistyped variable can never
   * silently start moving money. A database field called `enabled` would read
   * as a second way to turn payouts ON and would quietly undo that guarantee.
   * Both must allow a payout; either alone can stop one.
   */
  referral_bonus_paused: boolean;
  /**
   * When the programme started paying, or null before it ever has.
   *
   * Stamped once by the system the first time the bonus is seen switched on,
   * never typed by an operator and never rewritten. A later pause and restart
   * must not move the line, because moving it would silently re-open every
   * purchase the programme had already declined to pay for.
   */
  inviter_bonus_started_at: Date | null;
  /**
   * A special bonus earning period, or nulls when none is running.
   *
   * Inside it the per-friend limit does not apply, for the cohort the period
   * recruited: a friend who JOINED inside it earns their inviter on every
   * purchase APPROVED inside it. When it closes, those friends go back to the
   * ordinary rules with their allowance intact — the payouts made inside the
   * period are marked so they never spend it.
   */
  bonus_period_starts_at: Date | null;
  bonus_period_ends_at: Date | null;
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
  // The number the customer copy already promises, so introducing the setting
  // changes nothing a member was told.
  friend_purchase_window_days: 90,
  referral_bonus_paused: false,
  // No line until the programme is switched on for the first time, and no line
  // means no launch gate — which is exactly the behaviour that shipped before
  // this field existed.
  inviter_bonus_started_at: null,
  // No period running. The ordinary per-friend limit applies to everybody,
  // which is what the engine did before periods existed.
  bonus_period_starts_at: null,
  bonus_period_ends_at: null,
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

  const windowDays = input.friend_purchase_window_days;
  if (
    !isNumber(windowDays) ||
    windowDays < 1 ||
    !Number.isInteger(windowDays)
  ) {
    errors.push({
      field: 'friend_purchase_window_days',
      reason:
        'This must be a whole number of days, 1 or more. A zero would close the window before the friend could shop at all.',
    });
  }

  return errors;
}

/**
 * Everything wrong with a PARTIAL draft — only the fields it actually carries.
 *
 * A record may legitimately hold one number and not the others: the rate falls
 * back to the fee singleton, the other two to the shipped defaults. Judging an
 * absent field would refuse a save that set only the cap, so absence is not a
 * problem to report here; it is answered by the fallback chain instead.
 */
export function validateInviterRewardPatch(
  patch: Partial<InviterRewardSettings>,
): InviterRewardError[] {
  const present = new Set(
    (Object.keys(patch) as (keyof InviterRewardSettings)[]).filter(
      (field) => patch[field] !== undefined,
    ),
  );
  // Not all fields are numbers any more — the brake is a boolean — so the
  // assignment is widened rather than cast to one shape.
  const filled: InviterRewardSettings = { ...REFERRAL_REWARD_DEFAULTS };
  for (const field of present) {
    (filled as unknown as Record<string, unknown>)[field] = patch[field];
  }
  return validateInviterRewardSettings(filled).filter((error) =>
    present.has(error.field as keyof InviterRewardSettings),
  );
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
  /*
   * ZERO IS AN ANSWER, NOT A FAULT. An environment switches the bonus off by
   * putting 0 on the fee row, and that predates this record entirely. Read as
   * invalid it would fall back to the shipped 15% — so simply deploying this
   * would start paying a bonus somebody had deliberately stopped.
   *
   * An operator still cannot TYPE a zero: `validateInviterRewardSettings`
   * keeps refusing it, because in a text box a zero is far more likely to be a
   * slip than a decision. Reading and writing are judged differently on
   * purpose; this is the reading side.
   */
  const percent = stored?.inviter_reward_percent;
  const cap = stored?.inviter_max_cap;
  const conversions = stored?.inviter_max_conversions;
  const windowDays = stored?.friend_purchase_window_days;

  return {
    inviter_reward_percent:
      isNumber(percent) && percent >= 0 && percent <= 100
        ? percent
        : REFERRAL_REWARD_DEFAULTS.inviter_reward_percent,
    inviter_max_cap:
      isNumber(cap) && cap >= 0
        ? cap
        : REFERRAL_REWARD_DEFAULTS.inviter_max_cap,
    inviter_max_conversions:
      isNumber(conversions) && Number.isInteger(conversions) && conversions >= 1
        ? conversions
        : REFERRAL_REWARD_DEFAULTS.inviter_max_conversions,
    friend_purchase_window_days:
      isNumber(windowDays) && Number.isInteger(windowDays) && windowDays >= 1
        ? windowDays
        : REFERRAL_REWARD_DEFAULTS.friend_purchase_window_days,
    // Exactly `true` pauses; everything else leaves payouts running. The
    // inverse of the env var's idiom, for the same reason — the unclear case
    // must be the one that does not change what is already happening.
    referral_bonus_paused: stored?.referral_bonus_paused === true,
    inviter_bonus_started_at: readStoredDate(stored?.inviter_bonus_started_at),
    bonus_period_starts_at: readStoredDate(stored?.bonus_period_starts_at),
    bonus_period_ends_at: readStoredDate(stored?.bonus_period_ends_at),
  };
}
