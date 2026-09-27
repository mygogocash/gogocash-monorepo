import { NotFoundException } from '@nestjs/common';
import {
  parseDailyCheckinSchedule,
  type DailyCheckinErrorCode,
} from '@gogocash/contracts';

/**
 * Daily Rewards server switches (plan 2026-09-27-v2-engagement, D1/D6).
 *
 * Every value is read per request so an operator can flip a switch without a
 * deploy. Only the literal `"1"` turns a switch on; anything else is off.
 *
 * - `DAILY_CHECKIN_ENABLED`: the whole feature. Off → every route answers 404
 *   `DAILY_CHECKIN_DISABLED` and the card unmounts.
 * - `DAILY_CHECKIN_COUPON_ENABLED`: the separate brake on the money-cost part,
 *   the Day-7 free-withdrawal coupon. Off → Day 7 pays points only.
 * - `DAILY_CHECKIN_SCHEDULE`: exactly 7 integers in 1..50. There is no compiled
 *   fallback: unset or invalid answers 503 `DAILY_CHECKIN_MISCONFIGURED`.
 * - `DAILY_CHECKIN_COUPON_TTL_DAYS`: coupon validity in Bangkok days, default
 *   30. Validated even while the coupon brake is off, so a bad value surfaces
 *   before the coupon is switched on rather than on the first Day 7.
 * - `DAILY_CHECKIN_COUPON_DAILY_ALERT`: the D8 budget alert. More than this
 *   many coupons issued in one Bangkok day raises one ops alert (owner
 *   decision 2026-09-27: 50). An alert, not a brake: an invalid value falls
 *   back to 50 and never fails a claim.
 */
export const DAILY_CHECKIN_ENABLED_ENV = 'DAILY_CHECKIN_ENABLED';
export const DAILY_CHECKIN_COUPON_ENABLED_ENV = 'DAILY_CHECKIN_COUPON_ENABLED';
export const DAILY_CHECKIN_SCHEDULE_ENV = 'DAILY_CHECKIN_SCHEDULE';
export const DAILY_CHECKIN_COUPON_TTL_DAYS_ENV =
  'DAILY_CHECKIN_COUPON_TTL_DAYS';
export const DAILY_CHECKIN_COUPON_DAILY_ALERT_ENV =
  'DAILY_CHECKIN_COUPON_DAILY_ALERT';

const DEFAULT_COUPON_TTL_DAYS = 30;
/** D8, owner decision 2026-09-27: 50 coupons per Bangkok day. */
const DEFAULT_COUPON_DAILY_ALERT = 50;
/** Same ceiling the S10 issuer enforces (`dailyCheckinCouponEndAt`). */
const MAX_COUPON_TTL_DAYS = 365;
const POSITIVE_INTEGER = /^[1-9]\d*$/;

export type DailyCheckinConfig = {
  /** Base points for cycle days 1..7, frozen. */
  schedule: readonly number[];
  /** Deterministic label of the schedule, stored on every check-in row. */
  scheduleVersion: string;
  couponEnabled: boolean;
  couponTtlDays: number;
};

export type DailyCheckinConfigResult =
  | { ok: true; config: DailyCheckinConfig }
  | { ok: false; reason: 'schedule' | 'coupon_ttl' };

export function isDailyCheckinEnabled(
  env: NodeJS.Dict<string> = process.env,
): boolean {
  return env[DAILY_CHECKIN_ENABLED_ENV] === '1';
}

const DISABLED_CODE: DailyCheckinErrorCode = 'DAILY_CHECKIN_DISABLED';

/**
 * 404 `DAILY_CHECKIN_DISABLED` unless the switch is on. Same body shape as
 * `REWARDED_ADS_DISABLED`, so a switched-off feature is indistinguishable
 * from a route that does not exist.
 */
export function assertDailyCheckinEnabled(
  env: NodeJS.Dict<string> = process.env,
): void {
  if (!isDailyCheckinEnabled(env)) {
    throw new NotFoundException({ code: DISABLED_CODE, message: 'Not found' });
  }
}

export function isDailyCheckinCouponEnabled(
  env: NodeJS.Dict<string> = process.env,
): boolean {
  return env[DAILY_CHECKIN_COUPON_ENABLED_ENV] === '1';
}

function parseCouponTtlDays(raw: string | undefined): number | null {
  if (raw === undefined || raw.trim() === '') return DEFAULT_COUPON_TTL_DAYS;
  const trimmed = raw.trim();
  if (!POSITIVE_INTEGER.test(trimmed)) return null;
  const days = Number(trimmed);
  return days <= MAX_COUPON_TTL_DAYS ? days : null;
}

export function resolveDailyCheckinConfig(
  env: NodeJS.Dict<string> = process.env,
): DailyCheckinConfigResult {
  const schedule = parseDailyCheckinSchedule(env[DAILY_CHECKIN_SCHEDULE_ENV]);
  if (!schedule) return { ok: false, reason: 'schedule' };
  const couponTtlDays = parseCouponTtlDays(
    env[DAILY_CHECKIN_COUPON_TTL_DAYS_ENV],
  );
  if (couponTtlDays === null) return { ok: false, reason: 'coupon_ttl' };
  return {
    ok: true,
    config: {
      schedule,
      scheduleVersion: schedule.join('-'),
      couponEnabled: isDailyCheckinCouponEnabled(env),
      couponTtlDays,
    },
  };
}

export type DailyCheckinCouponDailyAlert = {
  /** Alert when more than this many coupons are issued in one Bangkok day. */
  threshold: number;
  /** True when a set value was unusable and the default was used instead. */
  fallback: boolean;
};

/**
 * The D8 budget alert threshold. Unset or blank is the default without a
 * warning; anything but a positive integer is the default with `fallback`, so
 * the caller can log that the setting is wrong (never its value).
 */
export function resolveDailyCheckinCouponDailyAlert(
  env: NodeJS.Dict<string> = process.env,
): DailyCheckinCouponDailyAlert {
  const raw = env[DAILY_CHECKIN_COUPON_DAILY_ALERT_ENV];
  if (raw === undefined || raw.trim() === '') {
    return { threshold: DEFAULT_COUPON_DAILY_ALERT, fallback: false };
  }
  const trimmed = raw.trim();
  const threshold = Number(trimmed);
  if (!POSITIVE_INTEGER.test(trimmed) || !Number.isSafeInteger(threshold)) {
    return { threshold: DEFAULT_COUPON_DAILY_ALERT, fallback: true };
  }
  return { threshold, fallback: false };
}
