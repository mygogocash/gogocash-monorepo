/**
 * Daily Rewards (7-day check-in) contract, shared by the API
 * (`apps/api/src/daily-checkin`), the ad-boost permit path and the customer
 * app's v2 Home card.
 *
 * Plan: docs/superpowers/plans/2026-09-27-v2-engagement.md (owner decisions
 * D1–D8, approved 2026-09-27).
 *
 * ## Authority
 *
 * The SERVER decides the day, the cycle day and every point value. The app
 * renders what `GET /rewards/daily-checkin` returns and never derives a number
 * from this module: there is deliberately no compiled default schedule here, so
 * no client can "fall back" to points the server did not promise.
 *
 * ## Day keys
 *
 * A day key is the `YYYY-MM-DD` calendar day in Asia/Bangkok (fixed UTC+07:00,
 * no DST), the same value `bangkokCalendarDay` in `app-open-popup.ts` produces.
 * Day-key arithmetic below works on the calendar date alone through `Date.UTC`,
 * so the host timezone never enters it.
 *
 * ## Wire casing
 *
 * These responses are snake_case, exactly as the plan's Contracts table spells
 * them. The other engagement contracts (home feed, Flash Sale, floating
 * widget) are camelCase.
 */

/** The only timezone a check-in day is ever computed in. */
export const DAILY_CHECKIN_TIMEZONE = "Asia/Bangkok";

/** Hard ceiling on check-in points (base + boost) per Bangkok day. */
export const DAILY_CHECKIN_DAILY_POINT_CAP = 50;

/** Days in one check-in cycle. Day 7 is the last; the next claim is Day 1. */
export const DAILY_CHECKIN_CYCLE_LENGTH = 7;

/** Rewarded-ad placement id for the optional post-claim boost (D4). */
export const DAILY_CHECKIN_BOOST_PLACEMENT_ID = "daily_checkin_boost";

/**
 * Points-ledger `action` values. Rows use `conversion_id: 0` and a non-quest
 * key, which keeps them out of every GoGoQuest prize-rank path (D5).
 */
export const DAILY_CHECKIN_POINT_ACTIONS = [
  "daily_checkin",
  "daily_checkin_boost",
] as const;
export type DailyCheckinPointAction =
  (typeof DAILY_CHECKIN_POINT_ACTIONS)[number];

/**
 * Error `code` values the API returns in the body:
 * - `DAILY_CHECKIN_DISABLED` (404): server kill switch off; the card unmounts.
 * - `DAILY_CHECKIN_MISCONFIGURED` (503): bad `DAILY_CHECKIN_SCHEDULE` or TTL.
 * - `DAILY_CHECKIN_BOOST_UNAVAILABLE` (403): boost permit refused because today
 *   is unclaimed or the boost is already used.
 * - `DAILY_CHECKIN_SUPERSEDED` (409): the request's Bangkok day is already
 *   behind the member's ledger (a claim or read for day D arrived after day D+1
 *   was recorded, e.g. a double tap straddling midnight). Nothing was written;
 *   the app treats it like a replay and re-reads the status.
 */
export const DAILY_CHECKIN_ERROR_CODES = [
  "DAILY_CHECKIN_DISABLED",
  "DAILY_CHECKIN_MISCONFIGURED",
  "DAILY_CHECKIN_BOOST_UNAVAILABLE",
  "DAILY_CHECKIN_SUPERSEDED",
] as const;
export type DailyCheckinErrorCode = (typeof DAILY_CHECKIN_ERROR_CODES)[number];

export const DAILY_CHECKIN_DAY_STATES = ["claimed", "today", "upcoming"] as const;
export type DailyCheckinDayState = (typeof DAILY_CHECKIN_DAY_STATES)[number];

/**
 * What a cycle day pays. `points_and_withdraw_fee_waiver` appears only on Day 7
 * and only while the coupon brake (`DAILY_CHECKIN_COUPON_ENABLED`) is on;
 * otherwise Day 7 reads `points`, which is how the card knows the coupon is off.
 */
export const DAILY_CHECKIN_REWARDS = [
  "points",
  "points_and_withdraw_fee_waiver",
] as const;
export type DailyCheckinReward = (typeof DAILY_CHECKIN_REWARDS)[number];

export const DAILY_CHECKIN_COUPON_STATUSES = [
  "none",
  "active",
  "redeemed",
  "expired",
] as const;
export type DailyCheckinCouponStatus =
  (typeof DAILY_CHECKIN_COUPON_STATUSES)[number];

/** Why a member cannot receive the Day-7 free-withdrawal coupon (D6, D7). */
export const DAILY_CHECKIN_COUPON_INELIGIBLE_REASONS = [
  "phone_unverified",
  "lane_unsupported",
  "deletion_scheduled",
  "already_holding",
] as const;
export type DailyCheckinCouponIneligibleReason =
  (typeof DAILY_CHECKIN_COUPON_INELIGIBLE_REASONS)[number];

export interface DailyCheckinScheduleDay {
  /** 1-based cycle day, 1..DAILY_CHECKIN_CYCLE_LENGTH. */
  day: number;
  /** Server-configured base points for this day, an integer in 1..50. */
  points: number;
  reward: DailyCheckinReward;
}

export interface DailyCheckinDay extends DailyCheckinScheduleDay {
  state: DailyCheckinDayState;
}

export interface DailyCheckinCycle {
  current_day: number;
  claimed_today: boolean;
  streak_length: number;
  days: DailyCheckinDay[];
}

/** The optional rewarded-ad boost. `null` when ads are off for this member. */
export interface DailyCheckinBoost {
  available: boolean;
  /** `boostPointsFor(today's base)`; 0 on a 50-point day. */
  points: number;
  claimed: boolean;
}

/**
 * The member's Day-7 coupon. `code` is a bearer secret bound to this member:
 * render it, hand it to the withdraw screen through the app's one-shot
 * in-memory handoff (`apps/app/src/withdraw/withdrawCouponHandoff.ts`) and open
 * plain `/withdraw`. Never put it in any URL (including `?coupon=`), and never
 * log it or put it in analytics or push payloads.
 */
export interface DailyCheckinCoupon {
  status: DailyCheckinCouponStatus;
  code?: string;
  /** ISO-8601 instant. */
  expires_at?: string;
  /** ISO 4217 lane currency (THB bank transfer only in v1). */
  currency?: string;
  eligible: boolean;
  ineligible_reason?: DailyCheckinCouponIneligibleReason;
}

/**
 * `GET /rewards/daily-checkin`. Like the claim, it needs the latest Terms
 * (owner decision 2026-09-27): stale Terms answer
 * `428 TERMS_REACCEPTANCE_REQUIRED`, and the app asks the member to accept them.
 */
export interface DailyCheckinStatusResponse {
  day_key: string;
  timezone: typeof DAILY_CHECKIN_TIMEZONE;
  /** ISO-8601 instant of the next Bangkok midnight (the next 17:00Z). */
  next_reset_at: string;
  daily_point_cap: number;
  schedule_version: string;
  cycle: DailyCheckinCycle;
  boost: DailyCheckinBoost | null;
  coupon: DailyCheckinCoupon;
}

/** `GET /rewards/daily-checkin/schedule` (public guest preview, no Terms check). */
export interface DailyCheckinScheduleResponse {
  days: DailyCheckinScheduleDay[];
  daily_point_cap: number;
}

/**
 * `POST /rewards/daily-checkin/claim` body. Always `{}`: the member comes from
 * the session, the day from the server clock and the amount from the schedule.
 * The request must carry an `Idempotency-Key` header, stable per `day_key`.
 * Claiming needs the latest Terms; stale Terms answer
 * `428 TERMS_REACCEPTANCE_REQUIRED`.
 */
export type DailyCheckinClaimRequest = Record<string, never>;

export interface DailyCheckinGrant {
  points: number;
  cycle_day: number;
  streak_length: number;
  coupon_issued: boolean;
}

/**
 * `POST /rewards/daily-checkin/claim` 200 body. A second claim on the same day
 * returns the ORIGINAL grant with `replayed: true`; clients treat that as
 * success, never as an error.
 */
export interface DailyCheckinClaimResponse extends DailyCheckinStatusResponse {
  granted: DailyCheckinGrant;
  replayed: boolean;
}

const MIN_DAY_POINTS = 1;
const SCHEDULE_ENTRY_PATTERN = /^[1-9]\d*$/;

function isScheduleEntry(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= MIN_DAY_POINTS &&
    value <= DAILY_CHECKIN_DAILY_POINT_CAP
  );
}

/**
 * Parse the `DAILY_CHECKIN_SCHEDULE` server setting.
 *
 * Accepts exactly 7 integers in 1..50, either as a comma-separated string of
 * plain decimal integers (whitespace around an entry is ignored) or as an
 * array of numbers. Everything else — a missing value, 6 or 8 entries, 0, 51,
 * decimals, signs, exponents, leading zeros, empty entries — returns `null`,
 * which the API turns into `503 DAILY_CHECKIN_MISCONFIGURED` rather than
 * guessing a schedule.
 *
 * The result is a frozen copy, so a caller cannot mutate a cached schedule.
 */
export function parseDailyCheckinSchedule(
  raw: unknown,
): readonly number[] | null {
  let entries: unknown[];
  if (typeof raw === "string") {
    const parts = raw.split(",").map((part) => part.trim());
    if (!parts.every((part) => SCHEDULE_ENTRY_PATTERN.test(part))) return null;
    entries = parts.map(Number);
  } else if (Array.isArray(raw)) {
    entries = raw;
  } else {
    return null;
  }

  if (entries.length !== DAILY_CHECKIN_CYCLE_LENGTH) return null;
  if (!entries.every(isScheduleEntry)) return null;
  return Object.freeze([...(entries as number[])]);
}

/**
 * The optional ad boost for a day paying `base` points: `min(base, cap − base)`.
 *
 * On the approved schedule (5/10/15/20/25/35/50) this is +5/+10/+15/+20/+25/+15/0,
 * so day totals are 10/20/30/40/50/50/50 and never exceed the cap. Any input
 * that is not an integer with `1 <= base <= cap` returns 0: an unexpected value
 * grants nothing rather than something.
 */
export function boostPointsFor(
  base: number,
  cap: number = DAILY_CHECKIN_DAILY_POINT_CAP,
): number {
  if (!Number.isInteger(base) || !Number.isInteger(cap)) return 0;
  if (base < MIN_DAY_POINTS || base > cap) return 0;
  return Math.max(0, Math.min(base, cap - base));
}

const DAY_KEY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_DAY = 86_400_000;

/** Day key -> UTC midnight epoch ms of that calendar date, or null. */
function dayKeyEpochDay(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const match = DAY_KEY_PATTERN.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const ms = Date.UTC(year, month - 1, day);
  const date = new Date(ms);
  // Round-trip rejects 2026-02-30, month 13, day 00 and friends.
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return ms / MS_PER_DAY;
}

/** True for a real `YYYY-MM-DD` calendar date. */
export function isDailyCheckinDayKey(value: unknown): value is string {
  return dayKeyEpochDay(value) !== null;
}

/** The member's most recent claim, as stored in `daily_checkins`. */
export interface DailyCheckinLastClaim {
  /** Day key of the latest claim, or null when the member never claimed. */
  lastDayKey: string | null;
  /** That claim's cycle day (1..7), or null when the member never claimed. */
  lastCycleDay: number | null;
}

/**
 * Why a claim today lands on its cycle day:
 * - `first`: the member has never claimed.
 * - `consecutive`: yesterday was claimed and the cycle continues (+1).
 * - `cycle_complete`: yesterday was Day 7; the streak continues into a new
 *   cycle at Day 1.
 * - `gap`: at least one Bangkok day was missed; the cycle resets to Day 1 (D2).
 *
 * `consecutive` and `cycle_complete` continue the streak; `gap` breaks it.
 */
export type DailyCheckinClaimReason =
  | "first"
  | "consecutive"
  | "cycle_complete"
  | "gap";

export type DailyCheckinNextState =
  /** Today is already claimed: a no-op, never a second grant. */
  | { status: "claimed"; cycleDay: number }
  | { status: "claimable"; cycleDay: number; reason: DailyCheckinClaimReason };

/**
 * The D2 streak state machine.
 *
 * - same day as the last claim -> `claimed` (no-op)
 * - the day after the last claim -> `lastCycleDay + 1`, or Day 1 after Day 7
 * - any later day -> Day 1 (a missed day resets the cycle)
 * - no previous claim -> Day 1
 *
 * Points and coupons already earned are never taken back, and there are no
 * retroactive claims or streak-savers in v1.
 *
 * Throws `RangeError` on malformed input — a bad day key, a cycle day outside
 * 1..7, only one of the two fields set, or a last claim dated after today —
 * because each of those is corrupted state, and the safe response to corrupted
 * ledger state is to fail the request, not to grant.
 */
export function nextCheckinState(
  last: DailyCheckinLastClaim,
  todayKey: string,
): DailyCheckinNextState {
  const today = dayKeyEpochDay(todayKey);
  if (today === null) {
    throw new RangeError("nextCheckinState: todayKey is not a YYYY-MM-DD day");
  }

  const { lastDayKey, lastCycleDay } = last;
  if (lastDayKey === null && lastCycleDay === null) {
    return { status: "claimable", cycleDay: 1, reason: "first" };
  }
  if (lastDayKey === null || lastCycleDay === null) {
    throw new RangeError(
      "nextCheckinState: lastDayKey and lastCycleDay must both be set or both be null",
    );
  }

  const lastDay = dayKeyEpochDay(lastDayKey);
  if (lastDay === null) {
    throw new RangeError("nextCheckinState: lastDayKey is not a YYYY-MM-DD day");
  }
  if (
    !Number.isInteger(lastCycleDay) ||
    lastCycleDay < 1 ||
    lastCycleDay > DAILY_CHECKIN_CYCLE_LENGTH
  ) {
    throw new RangeError("nextCheckinState: lastCycleDay must be 1..7");
  }

  const elapsed = today - lastDay;
  if (elapsed < 0) {
    throw new RangeError("nextCheckinState: the last claim is after today");
  }
  if (elapsed === 0) {
    return { status: "claimed", cycleDay: lastCycleDay };
  }
  if (elapsed === 1) {
    return lastCycleDay === DAILY_CHECKIN_CYCLE_LENGTH
      ? { status: "claimable", cycleDay: 1, reason: "cycle_complete" }
      : { status: "claimable", cycleDay: lastCycleDay + 1, reason: "consecutive" };
  }
  return { status: "claimable", cycleDay: 1, reason: "gap" };
}
