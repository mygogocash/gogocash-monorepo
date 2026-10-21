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
   * The Referral bonus switch on the admin Referral page (#3101): whether a
   * friend who signs up NOW earns their inviter a bonus.
   *
   * It is copied onto every new account as `User.referral_bonus_eligible`, and
   * payouts are decided from that copy, never from this live value. Turning it
   * off therefore never stops paying for friends who signed up while it was
   * on, and turning it on never pays for friends who signed up while it was
   * off.
   *
   * It replaced the `REFERRAL_BONUS_ENABLED` environment variable and keeps
   * that variable's opt-in rule: only the literal `true` is on, so a fresh
   * database or an unreadable value never starts qualifying friends.
   */
  referral_bonus_enabled: boolean;
  /**
   * The emergency hold, the "pay later" button (#2598, kept by #3101).
   *
   * `true` holds EVERY referral bonus payment without settling any of them:
   * a held purchase stays owed and is paid on the first nightly pass after
   * the hold is released. It does not change who qualifies; that is
   * `referral_bonus_enabled`.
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
  /**
   * The campaign's OWN numbers, active only while it runs.
   *
   * The everyday fields above are the foundation; these are the short window's
   * settings. Null means the campaign says nothing about that number, so the
   * everyday one applies inside the window too — a campaign changes what it
   * was actually given, never more.
   *
   * `bonus_period_max_conversions` reads a ZERO as "no limit", the way the
   * everyday ceiling reads a zero as "no ceiling". `inviter_max_conversions`
   * refuses a zero outright, so no spelling means both things.
   *
   * `bonus_period_max_cap` may be tighter OR looser than the everyday
   * ceiling — the owner's call, 2026-09-21: a campaign is free to bound its
   * own cost.
   */
  bonus_period_max_conversions: number | null;
  bonus_period_max_cap: number | null;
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
  // Off until an operator turns it on: no new sign-up qualifies by default.
  referral_bonus_enabled: false,
  referral_bonus_paused: false,
  // No line until the programme is switched on for the first time, and no line
  // means no launch gate — which is exactly the behaviour that shipped before
  // this field existed.
  inviter_bonus_started_at: null,
  // No period running. The ordinary per-friend limit applies to everybody,
  // which is what the engine did before periods existed.
  bonus_period_starts_at: null,
  bonus_period_ends_at: null,
  // No campaign numbers, so the everyday ones above are the only ones there
  // are — the behaviour that shipped before campaigns existed.
  bonus_period_max_conversions: null,
  bonus_period_max_cap: null,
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
    // Exactly `true` is on. Anything else is off, so an unreadable value never
    // starts qualifying new sign-ups for a payout (#3101).
    referral_bonus_enabled: stored?.referral_bonus_enabled === true,
    // Exactly `true` holds; everything else leaves payouts running. The
    // inverse of the switch's idiom, for the same reason — the unclear case
    // must be the one that does not change what is already happening.
    referral_bonus_paused: stored?.referral_bonus_paused === true,
    inviter_bonus_started_at: readStoredDate(stored?.inviter_bonus_started_at),
    bonus_period_starts_at: readStoredDate(stored?.bonus_period_starts_at),
    bonus_period_ends_at: readStoredDate(stored?.bonus_period_ends_at),
    bonus_period_max_conversions: readCampaignNumber(
      stored?.bonus_period_max_conversions,
      { integer: true },
    ),
    bonus_period_max_cap: readCampaignNumber(stored?.bonus_period_max_cap),
  };
}

/**
 * One of a campaign's own numbers, or null when it never set that one.
 *
 * Zero survives, because on a campaign a zero is a decision — "no limit", "no
 * ceiling" — and not an empty box. Anything negative or unreadable becomes
 * null, so the everyday number applies rather than one nobody chose.
 */
function readCampaignNumber(
  value: unknown,
  opts: { integer?: boolean } = {},
): number | null {
  if (!isNumber(value) || value < 0) return null;
  if (opts.integer && !Number.isInteger(value)) return null;
  return value;
}

/**
 * What an operator may save as a special bonus period.
 *
 * Judged on the record the save would LEAVE, like its neighbours, so a caller
 * sending one field cannot land a combination nobody would have chosen.
 *
 * BOTH DATES OR NEITHER. Half a period is treated as no period by the engine,
 * so a save that stored one date would appear to work and quietly do nothing —
 * the failure an operator finds out about by reading a payout report weeks
 * later. Neither date is fine: that is how a campaign is switched off.
 *
 * A CEILING MAY BE TIGHTER THAN THE EVERYDAY ONE. The owner settled that on
 * 2026-09-21 — a campaign is free to bound its own cost, and refusing a
 * smaller number here would take that away.
 */
export function validateBonusPeriodPatch(
  patch: Partial<InviterRewardSettings>,
): InviterRewardError[] {
  const errors: InviterRewardError[] = [];
  const from = patch.bonus_period_starts_at ?? null;
  const to = patch.bonus_period_ends_at ?? null;

  if (from && !to) {
    errors.push({
      field: 'bonus_period_ends_at',
      reason:
        'A special bonus period needs both dates. One on its own does nothing at all.',
    });
  }
  if (to && !from) {
    errors.push({
      field: 'bonus_period_starts_at',
      reason:
        'A special bonus period needs both dates. One on its own does nothing at all.',
    });
  }
  if (from && to && to.getTime() < from.getTime()) {
    errors.push({
      field: 'bonus_period_ends_at',
      reason: 'The period cannot end before it starts.',
    });
  }

  const conversions = patch.bonus_period_max_conversions;
  if (
    conversions !== undefined &&
    conversions !== null &&
    (!isNumber(conversions) ||
      conversions < 0 ||
      !Number.isInteger(conversions))
  ) {
    errors.push({
      field: 'bonus_period_max_conversions',
      reason:
        'Earned conversions during the period must be a whole number, or 0 for no limit.',
    });
  }

  const cap = patch.bonus_period_max_cap;
  if (cap !== undefined && cap !== null && (!isNumber(cap) || cap < 0)) {
    errors.push({
      field: 'bonus_period_max_cap',
      reason:
        'The period ceiling cannot be negative. Use 0 for no ceiling at all.',
    });
  }

  return errors;
}
