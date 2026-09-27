/**
 * Daily Rewards (7-day check-in) client model for the v2 Home card: strict
 * wire parsers and the pure view decisions.
 *
 * Plan: docs/superpowers/plans/2026-09-27-v2-engagement.md (A1, D1–D8).
 *
 * ## Authority
 *
 * The server owns the day, the cycle day and every point value. This module
 * renders what `GET /rewards/daily-checkin` returns and never derives a number
 * of its own: a parser that meets a missing or malformed field THROWS rather
 * than defaulting it, so the card shows its error state instead of a point
 * value nobody promised.
 *
 * ## Coupon codes
 *
 * `coupon.code` is a bearer secret bound to the member. It is only kept for an
 * `active` coupon, only ever handed to the withdraw screen through the
 * one-shot in-memory handoff (`@mobile/withdraw/withdrawCouponHandoff`), and
 * never placed in a URL, analytics, logs or error messages. Parse errors name
 * the failing field path, never a value.
 */
import {
  DAILY_CHECKIN_COUPON_INELIGIBLE_REASONS,
  DAILY_CHECKIN_COUPON_STATUSES,
  DAILY_CHECKIN_CYCLE_LENGTH,
  DAILY_CHECKIN_DAILY_POINT_CAP,
  DAILY_CHECKIN_DAY_STATES,
  DAILY_CHECKIN_REWARDS,
  DAILY_CHECKIN_TIMEZONE,
  isDailyCheckinDayKey,
  parseIsoInstantMs,
  type DailyCheckinBoost,
  type DailyCheckinClaimResponse,
  type DailyCheckinCoupon,
  type DailyCheckinCouponIneligibleReason,
  type DailyCheckinCycle,
  type DailyCheckinDay,
  type DailyCheckinGrant,
  type DailyCheckinScheduleDay,
  type DailyCheckinScheduleResponse,
  type DailyCheckinStatusResponse,
} from "@gogocash/contracts";
import type { DailyRewardViewedProps } from "@gogocash/analytics-schema";

import { DAILY_REWARDS_COPY } from "./dailyCheckinCopy";

/** Thrown for any payload that does not match the contract exactly. */
export class DailyCheckinPayloadError extends Error {
  constructor(path: string) {
    // The path only: a value could be a coupon code.
    super(`Daily Rewards payload is invalid at ${path}.`);
    this.name = "DailyCheckinPayloadError";
  }
}

type Json = Record<string, unknown>;

function record(value: unknown, path: string): Json {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new DailyCheckinPayloadError(path);
  }
  return value as Json;
}

function integer(value: unknown, min: number, max: number, path: string): number {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < min ||
    value > max
  ) {
    throw new DailyCheckinPayloadError(path);
  }
  return value;
}

function boolean(value: unknown, path: string): boolean {
  if (typeof value !== "boolean") throw new DailyCheckinPayloadError(path);
  return value;
}

function oneOf<T extends string>(
  value: unknown,
  allowed: readonly T[],
  path: string,
): T {
  if (typeof value !== "string" || !(allowed as readonly string[]).includes(value)) {
    throw new DailyCheckinPayloadError(path);
  }
  return value as T;
}

function instant(value: unknown, path: string): string {
  if (parseIsoInstantMs(value) === null) throw new DailyCheckinPayloadError(path);
  return value as string;
}

function nonEmptyString(value: unknown, max: number, path: string): string {
  if (typeof value !== "string" || !value.trim() || value.length > max) {
    throw new DailyCheckinPayloadError(path);
  }
  return value;
}

/** Codes are `FREEWD-` + Crockford base32 today; admin codes are similar. */
const COUPON_CODE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{2,63}$/;
const CURRENCY_PATTERN = /^[A-Z]{3}$/;
const WAIVER_REWARD = "points_and_withdraw_fee_waiver";

function parseScheduleDays<T extends DailyCheckinScheduleDay>(
  value: unknown,
  cap: number,
  path: string,
  extra: (row: Json, rowPath: string) => Omit<T, keyof DailyCheckinScheduleDay>,
): T[] {
  if (!Array.isArray(value) || value.length !== DAILY_CHECKIN_CYCLE_LENGTH) {
    throw new DailyCheckinPayloadError(path);
  }
  return value.map((raw, index) => {
    const rowPath = `${path}[${index}]`;
    const row = record(raw, rowPath);
    const day = integer(row.day, index + 1, index + 1, `${rowPath}.day`);
    const points = integer(row.points, 1, cap, `${rowPath}.points`);
    const reward = oneOf(row.reward, DAILY_CHECKIN_REWARDS, `${rowPath}.reward`);
    // The fee waiver only ever rides on the last day of the cycle.
    if (reward === WAIVER_REWARD && day !== DAILY_CHECKIN_CYCLE_LENGTH) {
      throw new DailyCheckinPayloadError(`${rowPath}.reward`);
    }
    return { day, points, reward, ...extra(row, rowPath) } as T;
  });
}

function parseCap(value: unknown, path: string): number {
  return integer(value, 1, DAILY_CHECKIN_DAILY_POINT_CAP, path);
}

function parseCycle(value: unknown, cap: number): DailyCheckinCycle {
  const cycle = record(value, "cycle");
  return {
    current_day: integer(cycle.current_day, 1, DAILY_CHECKIN_CYCLE_LENGTH, "cycle.current_day"),
    claimed_today: boolean(cycle.claimed_today, "cycle.claimed_today"),
    streak_length: integer(cycle.streak_length, 0, Number.MAX_SAFE_INTEGER, "cycle.streak_length"),
    days: parseScheduleDays<DailyCheckinDay>(cycle.days, cap, "cycle.days", (row, rowPath) => ({
      state: oneOf(row.state, DAILY_CHECKIN_DAY_STATES, `${rowPath}.state`),
    })),
  };
}

function parseBoost(root: Json, cap: number): DailyCheckinBoost | null {
  if (!("boost" in root)) throw new DailyCheckinPayloadError("boost");
  if (root.boost === null) return null;
  const boost = record(root.boost, "boost");
  return {
    available: boolean(boost.available, "boost.available"),
    points: integer(boost.points, 0, cap, "boost.points"),
    claimed: boolean(boost.claimed, "boost.claimed"),
  };
}

function parseCoupon(value: unknown): DailyCheckinCoupon {
  const coupon = record(value, "coupon");
  const status = oneOf(coupon.status, DAILY_CHECKIN_COUPON_STATUSES, "coupon.status");
  const parsed: DailyCheckinCoupon = {
    status,
    eligible: boolean(coupon.eligible, "coupon.eligible"),
  };
  if (status === "active") {
    // A live coupon the member cannot use is not a coupon: both are required.
    if (typeof coupon.code !== "string" || !COUPON_CODE_PATTERN.test(coupon.code)) {
      throw new DailyCheckinPayloadError("coupon.code");
    }
    parsed.code = coupon.code;
    parsed.expires_at = instant(coupon.expires_at, "coupon.expires_at");
  } else if (coupon.expires_at !== undefined) {
    // A closed coupon's code is dropped on purpose: it opens nothing.
    parsed.expires_at = instant(coupon.expires_at, "coupon.expires_at");
  }
  if (coupon.currency !== undefined) {
    if (typeof coupon.currency !== "string" || !CURRENCY_PATTERN.test(coupon.currency)) {
      throw new DailyCheckinPayloadError("coupon.currency");
    }
    parsed.currency = coupon.currency;
  }
  if (coupon.ineligible_reason !== undefined) {
    parsed.ineligible_reason = oneOf(
      coupon.ineligible_reason,
      DAILY_CHECKIN_COUPON_INELIGIBLE_REASONS,
      "coupon.ineligible_reason",
    );
  }
  return parsed;
}

function parseStatusRoot(root: Json): DailyCheckinStatusResponse {
  if (!isDailyCheckinDayKey(root.day_key)) throw new DailyCheckinPayloadError("day_key");
  if (root.timezone !== DAILY_CHECKIN_TIMEZONE) throw new DailyCheckinPayloadError("timezone");
  const cap = parseCap(root.daily_point_cap, "daily_point_cap");
  return {
    day_key: root.day_key,
    timezone: DAILY_CHECKIN_TIMEZONE,
    next_reset_at: instant(root.next_reset_at, "next_reset_at"),
    daily_point_cap: cap,
    schedule_version: nonEmptyString(root.schedule_version, 128, "schedule_version"),
    cycle: parseCycle(root.cycle, cap),
    boost: parseBoost(root, cap),
    coupon: parseCoupon(root.coupon),
  };
}

/** `GET /rewards/daily-checkin`. Throws `DailyCheckinPayloadError`. */
export function parseDailyCheckinStatus(payload: unknown): DailyCheckinStatusResponse {
  return parseStatusRoot(record(payload, "$"));
}

/** `POST /rewards/daily-checkin/claim` 200 body. Throws `DailyCheckinPayloadError`. */
export function parseDailyCheckinClaim(payload: unknown): DailyCheckinClaimResponse {
  const root = record(payload, "$");
  const status = parseStatusRoot(root);
  const grant = record(root.granted, "granted");
  const granted: DailyCheckinGrant = {
    points: integer(grant.points, 1, status.daily_point_cap, "granted.points"),
    cycle_day: integer(grant.cycle_day, 1, DAILY_CHECKIN_CYCLE_LENGTH, "granted.cycle_day"),
    streak_length: integer(grant.streak_length, 1, Number.MAX_SAFE_INTEGER, "granted.streak_length"),
    coupon_issued: boolean(grant.coupon_issued, "granted.coupon_issued"),
  };
  return { ...status, granted, replayed: boolean(root.replayed, "replayed") };
}

/** `GET /rewards/daily-checkin/schedule` (guest preview). Throws `DailyCheckinPayloadError`. */
export function parseDailyCheckinSchedulePreview(
  payload: unknown,
): DailyCheckinScheduleResponse {
  const root = record(payload, "$");
  const cap = parseCap(root.daily_point_cap, "daily_point_cap");
  return {
    daily_point_cap: cap,
    days: parseScheduleDays<DailyCheckinScheduleDay>(root.days, cap, "days", () => ({})),
  };
}

/** The status part of a claim response, for the status query cache. */
export function statusFromClaim(claim: DailyCheckinClaimResponse): DailyCheckinStatusResponse {
  const { granted: _granted, replayed: _replayed, ...status } = claim;
  return status;
}

/* ------------------------------------------------------------------ */
/* View decisions                                                      */
/* ------------------------------------------------------------------ */

export type DailyRewardsToken = {
  readonly day: number;
  readonly points: number;
  readonly claimed: boolean;
  /** The column the member is on today (claimed or not). */
  readonly today: boolean;
  /** Day 7 while the coupon brake is on: a voucher glyph, never a coin. */
  readonly voucher: boolean;
};

/**
 * One token per cycle day. `today` follows `cycle.current_day`, which is the
 * day being claimed before the claim and the day just claimed after it.
 */
export function resolveDailyRewardsTokens(
  status: DailyCheckinStatusResponse,
): DailyRewardsToken[] {
  return status.cycle.days.map((day) => ({
    day: day.day,
    points: day.points,
    claimed: day.state === "claimed",
    today: day.day === status.cycle.current_day,
    voucher: day.reward === WAIVER_REWARD,
  }));
}

/** The guest preview track: the public schedule, nothing claimed, no today. */
export function resolveDailyRewardsPreviewTokens(
  schedule: DailyCheckinScheduleResponse,
): DailyRewardsToken[] {
  return schedule.days.map((day) => ({
    day: day.day,
    points: day.points,
    claimed: false,
    today: false,
    voucher: day.reward === WAIVER_REWARD,
  }));
}

export type CopyLine = {
  readonly template: string;
  readonly values: Readonly<Record<string, number>>;
};

/** Screen-reader label for one token, e.g. "Day 3, 15 points, claimed". */
export function dailyRewardsTokenLabel(token: DailyRewardsToken): CopyLine {
  const values = { day: token.day, points: token.points };
  const copy = DAILY_REWARDS_COPY;
  if (token.claimed) {
    return { template: token.voucher ? copy.tokenClaimedVoucher : copy.tokenClaimed, values };
  }
  if (token.today) {
    return { template: token.voucher ? copy.tokenTodayVoucher : copy.tokenToday, values };
  }
  return { template: token.voucher ? copy.tokenUpcomingVoucher : copy.tokenUpcoming, values };
}

/** Base points for today's column. */
export function dailyRewardsTodayPoints(status: DailyCheckinStatusResponse): number {
  const today = status.cycle.days[status.cycle.current_day - 1];
  if (!today) throw new DailyCheckinPayloadError("cycle.current_day");
  return today.points;
}

/**
 * Points for tomorrow's claim if the member keeps the streak, or null once
 * Day 7 is done. Tomorrow then starts a new cycle whose Day 1 is paid from the
 * live schedule, but `cycle.days[0]` holds Day 1's GRANTED points by then
 * (the server shows what was paid, and an operator may have changed the
 * schedule since), so no number is promised.
 */
export function dailyRewardsNextPoints(status: DailyCheckinStatusResponse): number | null {
  const { current_day: currentDay } = status.cycle;
  if (currentDay >= DAILY_CHECKIN_CYCLE_LENGTH) return null;
  const next = status.cycle.days[currentDay];
  if (!next) throw new DailyCheckinPayloadError("cycle.days");
  return next.points;
}

export type DailyRewardsBoostOffer = { readonly points: number };

/**
 * The optional post-claim ad boost (D4) shows only when the client ads flag is
 * on, this platform can play a rewarded ad, today is claimed, and the server
 * says the boost is available, unclaimed and worth something.
 */
export function resolveDailyRewardsBoostOffer(input: {
  readonly status: DailyCheckinStatusResponse;
  readonly adsEnabled: boolean;
  readonly supportsRewardedAd: boolean;
}): DailyRewardsBoostOffer | null {
  const { status } = input;
  if (input.adsEnabled !== true || input.supportsRewardedAd !== true) return null;
  if (!status.cycle.claimed_today) return null;
  const boost = status.boost;
  if (!boost || !boost.available || boost.claimed || boost.points <= 0) return null;
  return { points: boost.points };
}

export type DailyRewardsBoostPhase = "idle" | "playing" | "pending";

export type DailyRewardsCta =
  | { readonly kind: "claim"; readonly points: number; readonly busy: boolean }
  | { readonly kind: "offline" }
  | { readonly kind: "terms" }
  | {
      readonly kind: "claimed";
      /** Null after Day 7: the new cycle's Day 1 value is not in the status. */
      readonly nextPoints: number | null;
      readonly boost: { readonly points: number; readonly busy: boolean } | null;
    }
  | { readonly kind: "boost_pending" };

/** The bottom bar for a signed-in member (the UX spec's "CTA by state"). */
export function resolveDailyRewardsCta(input: {
  readonly status: DailyCheckinStatusResponse;
  readonly claiming: boolean;
  readonly offline: boolean;
  readonly termsRequired: boolean;
  readonly boostPhase: DailyRewardsBoostPhase;
  readonly boostOffer: DailyRewardsBoostOffer | null;
}): DailyRewardsCta {
  const { status } = input;
  if (input.termsRequired) return { kind: "terms" };
  if (status.cycle.claimed_today) {
    if (input.boostPhase === "pending" && status.boost?.claimed !== true) {
      return { kind: "boost_pending" };
    }
    return {
      kind: "claimed",
      nextPoints: dailyRewardsNextPoints(status),
      boost: input.boostOffer
        ? { points: input.boostOffer.points, busy: input.boostPhase === "playing" }
        : null,
    };
  }
  if (input.offline) return { kind: "offline" };
  return { kind: "claim", points: dailyRewardsTodayPoints(status), busy: input.claiming };
}

function offersCoupon(status: DailyCheckinStatusResponse): boolean {
  return status.cycle.days.some((day) => day.reward === WAIVER_REWARD);
}

/** Day 7's "Free withdrawal" chip: the brake is on and this member qualifies. */
export function showsFreeWithdrawalChip(status: DailyCheckinStatusResponse): boolean {
  return offersCoupon(status) && status.coupon.eligible;
}

export type DailyRewardsCouponRow =
  | {
      readonly kind: "active";
      readonly code: string;
      readonly expiresAt: string;
      /** Day 7 will pay points only while this coupon is held (D6). */
      readonly holdNote: boolean;
    }
  | { readonly kind: "ineligible"; readonly reason: DailyCheckinCouponIneligibleReason }
  | { readonly kind: "closed"; readonly status: "redeemed" | "expired" };

/**
 * The coupon line under the bottom bar. An active coupon always shows (even
 * with the brake off: it is still the member's). Ineligibility and closed
 * captions only show while Day 7 actually offers a coupon, so a points-only
 * cycle never talks about one.
 */
export function resolveDailyRewardsCouponRow(
  status: DailyCheckinStatusResponse,
): DailyRewardsCouponRow | null {
  const { coupon } = status;
  const offered = offersCoupon(status);
  if (coupon.status === "active" && coupon.code && coupon.expires_at) {
    return {
      kind: "active",
      code: coupon.code,
      expiresAt: coupon.expires_at,
      holdNote: offered && coupon.ineligible_reason === "already_holding",
    };
  }
  if (!offered) return null;
  if (!coupon.eligible && coupon.ineligible_reason) {
    return { kind: "ineligible", reason: coupon.ineligible_reason };
  }
  if (coupon.status === "redeemed" || coupon.status === "expired") {
    return { kind: "closed", status: coupon.status };
  }
  return null;
}

/** Copy for an ineligible reason (D6, D7). */
export function dailyRewardsIneligibleCopy(reason: DailyCheckinCouponIneligibleReason): string {
  switch (reason) {
    case "phone_unverified":
      return DAILY_REWARDS_COPY.ineligiblePhone;
    case "lane_unsupported":
      return DAILY_REWARDS_COPY.ineligibleLane;
    case "deletion_scheduled":
      return DAILY_REWARDS_COPY.ineligibleDeletion;
    case "already_holding":
      return DAILY_REWARDS_COPY.ineligibleHolding;
    default: {
      const exhaustive: never = reason;
      return exhaustive;
    }
  }
}

const BANGKOK_OFFSET_MS = 7 * 60 * 60 * 1000;

/**
 * The Bangkok calendar day (`YYYY-MM-DD`) a coupon's `expires_at` falls on.
 * Coupons end at 23:59:59.999 Bangkok; one millisecond is taken off first so
 * an exclusive midnight end (00:00:00.000) still reads as the day before.
 */
export function dailyRewardsExpiryDayKey(expiresAt: string): string | null {
  const ms = parseIsoInstantMs(expiresAt);
  if (ms === null) return null;
  const bangkok = new Date(ms - 1 + BANGKOK_OFFSET_MS);
  const year = bangkok.getUTCFullYear();
  const month = String(bangkok.getUTCMonth() + 1).padStart(2, "0");
  const day = String(bangkok.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** The screen-reader line after a successful claim. */
export function dailyRewardsClaimAnnouncement(grant: DailyCheckinGrant): CopyLine {
  return {
    template: DAILY_REWARDS_COPY.claimAnnouncement,
    values: {
      points: grant.points,
      day: grant.cycle_day,
      total: DAILY_CHECKIN_CYCLE_LENGTH,
    },
  };
}

/** `daily_reward_viewed` props. `null` status means a guest. */
export function dailyRewardViewedProps(
  status: DailyCheckinStatusResponse | null,
): DailyRewardViewedProps {
  if (!status) return { state: "guest" };
  const cycleDay = status.cycle.current_day;
  if (!status.cycle.claimed_today) return { state: "unclaimed", cycle_day: cycleDay };
  return {
    state: cycleDay === DAILY_CHECKIN_CYCLE_LENGTH ? "cycle_complete" : "claimed",
    cycle_day: cycleDay,
  };
}

/* ------------------------------------------------------------------ */
/* Timers and idempotency                                              */
/* ------------------------------------------------------------------ */

/** Wait this long past `next_reset_at` so the server has rolled the day. */
export const DAILY_REWARDS_RESET_GRACE_MS = 1_500;
/**
 * A device clock that runs ahead fires the reset refetch before the server
 * has rolled the day, and the refetch returns the same `next_reset_at`. The
 * caller then retries this often, at most `DAILY_REWARDS_RESET_RETRY_LIMIT`
 * times (5 minutes of skew), and stops as soon as the value changes.
 */
export const DAILY_REWARDS_RESET_RETRY_MS = 60_000;
export const DAILY_REWARDS_RESET_RETRY_LIMIT = 5;
const MAX_TIMEOUT_MS = 2_147_483_647;

/**
 * Milliseconds until the refetch at the next Bangkok midnight, or null for a
 * value that is not an instant. A reset already in the past returns 0: the
 * caller refetches, then retries a bounded number of times while
 * `next_reset_at` stays the same, so a device clock that runs ahead can never
 * spin.
 */
export function msUntilDailyRewardsReset(nextResetAt: string, nowMs: number): number | null {
  const resetMs = parseIsoInstantMs(nextResetAt);
  if (resetMs === null || !Number.isFinite(nowMs)) return null;
  return Math.min(Math.max(0, resetMs - nowMs + DAILY_REWARDS_RESET_GRACE_MS), MAX_TIMEOUT_MS);
}

/**
 * One `Idempotency-Key` per member per Bangkok `day_key`: a double tap, a
 * retry after a dropped response and a second card instance all send the same
 * key, so the server replays the first grant instead of minting another. Only
 * the latest day is kept per member.
 */
export function createDailyCheckinIdempotencyKeys(generate: () => string) {
  const keys = new Map<string, { dayKey: string; key: string }>();
  return {
    keyFor(accountScope: string, dayKey: string): string {
      const existing = keys.get(accountScope);
      if (existing && existing.dayKey === dayKey) return existing.key;
      const key = generate();
      keys.set(accountScope, { dayKey, key });
      return key;
    },
  };
}
