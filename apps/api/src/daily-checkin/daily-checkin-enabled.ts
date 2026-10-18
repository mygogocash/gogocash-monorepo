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
 * - `DAILY_CHECKIN_SCHEDULE`: exactly 7 integers in 1..50. There is no compiled
 *   fallback: unset or invalid answers 503 `DAILY_CHECKIN_MISCONFIGURED`.
 *
 * Production port (design mix): v2's Day-7 free-withdrawal coupon
 * (`DAILY_CHECKIN_COUPON_ENABLED`, `_COUPON_TTL_DAYS`, `_COUPON_DAILY_ALERT`)
 * is not ported, because it issues withdraw-fee coupons. Day 7 pays points
 * only, exactly as v2 does with its coupon brake off.
 */
export const DAILY_CHECKIN_ENABLED_ENV = 'DAILY_CHECKIN_ENABLED';
export const DAILY_CHECKIN_SCHEDULE_ENV = 'DAILY_CHECKIN_SCHEDULE';

export type DailyCheckinConfig = {
  /** Base points for cycle days 1..7, frozen. */
  schedule: readonly number[];
  /** Deterministic label of the schedule, stored on every check-in row. */
  scheduleVersion: string;
};

export type DailyCheckinConfigResult =
  { ok: true; config: DailyCheckinConfig } | { ok: false; reason: 'schedule' };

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

export function resolveDailyCheckinConfig(
  env: NodeJS.Dict<string> = process.env,
): DailyCheckinConfigResult {
  const schedule = parseDailyCheckinSchedule(env[DAILY_CHECKIN_SCHEDULE_ENV]);
  if (!schedule) return { ok: false, reason: 'schedule' };
  return {
    ok: true,
    config: {
      schedule,
      scheduleVersion: schedule.join('-'),
    },
  };
}
