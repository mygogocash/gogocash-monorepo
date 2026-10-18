/**
 * When a PROMOTIONAL campaign push may reach a member's lock screen.
 *
 * Two rules, kept together so there is one place that says what "too late" and
 * "too often" mean:
 *
 *  1. QUIET HOURS. No promotional push between 21:00 and 09:00 Asia/Bangkok
 *     (`PROMO_QUIET_HOURS`, default "21-9"). A push that falls inside the window
 *     is DEFERRED to the window's end, never dropped.
 *  2. DAILY CAP. At most `PROMO_PUSH_DAILY_CAP` (default 1) promotional pushes
 *     per member per Bangkok calendar day. Extra ones are skipped, and the
 *     caller records the skip.
 *
 * A deferral never outlives the promotion: one that ends before the window
 * does is not pushed at all (`promoPushTiming`).
 *
 * Transactional and security notifications never come through here: they are
 * sent by `NotificationService`, not by the campaign drain, and are never held.
 *
 * Pure and dependency-light on purpose, so the boundaries (20:59, 21:00, 08:59,
 * 09:00, midnight) are unit-tested without Nest or Mongo. Every calculation
 * shifts the instant by Bangkok's fixed UTC+07:00 offset and reads UTC fields,
 * so the host timezone never enters it. Thailand has no daylight saving.
 */

import {
  BANGKOK_UTC_OFFSET_MS,
  bangkokDayKey,
  bangkokMidnight,
} from '@gogocash/contracts';

const PROMO_QUIET_HOURS_ENV = 'PROMO_QUIET_HOURS';
const PROMO_PUSH_DAILY_CAP_ENV = 'PROMO_PUSH_DAILY_CAP';

/**
 * Whole Bangkok hours. `startHour` is the first quiet hour, `endHour` the first
 * hour pushes may send again. When `startHour > endHour` the window crosses
 * midnight, which is the normal case.
 */
export interface PromoQuietHours {
  readonly startHour: number;
  readonly endHour: number;
}

export interface PromoPushPolicy {
  readonly quietHours: PromoQuietHours;
  readonly dailyCap: number;
}

export const DEFAULT_PROMO_QUIET_HOURS: PromoQuietHours = Object.freeze({
  startHour: 21,
  endHour: 9,
});

export const DEFAULT_PROMO_PUSH_DAILY_CAP = 1;

/**
 * Upper bound for the cap. A value above it is far more likely a typo (an extra
 * zero) than a real wish to push a member that often, so it falls back to the
 * default instead of opening the floodgates.
 */
const MAX_PROMO_PUSH_DAILY_CAP = 24;

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

/**
 * Parse `PROMO_QUIET_HOURS` ("21-9").
 *
 * Strict, like the other notification switches: exact digits, no padding, hours
 * 0-23, start and end different. Anything else falls back to the 21-9 default,
 * never to "no quiet hours": a typo must not start waking members at 3am.
 */
export function parsePromoQuietHours(raw: string | undefined): PromoQuietHours {
  const match = /^(\d{1,2})-(\d{1,2})$/.exec(raw ?? '');
  if (!match) return DEFAULT_PROMO_QUIET_HOURS;
  const startHour = Number(match[1]);
  const endHour = Number(match[2]);
  if (startHour > 23 || endHour > 23 || startHour === endHour) {
    return DEFAULT_PROMO_QUIET_HOURS;
  }
  return { startHour, endHour };
}

/**
 * Parse `PROMO_PUSH_DAILY_CAP`. A non-negative integer up to 24; `0` means no
 * promotional push at all. Anything else falls back to the default of one.
 */
export function parsePromoPushDailyCap(raw: string | undefined): number {
  if (!/^\d{1,3}$/.test(raw ?? '')) return DEFAULT_PROMO_PUSH_DAILY_CAP;
  const cap = Number(raw);
  return cap <= MAX_PROMO_PUSH_DAILY_CAP ? cap : DEFAULT_PROMO_PUSH_DAILY_CAP;
}

/** Read on every drain tick, never at module load, so a Railway change applies live. */
export function readPromoPushPolicy(
  env: NodeJS.Dict<string> = process.env,
): PromoPushPolicy {
  return {
    quietHours: parsePromoQuietHours(env[PROMO_QUIET_HOURS_ENV]),
    dailyCap: parsePromoPushDailyCap(env[PROMO_PUSH_DAILY_CAP_ENV]),
  };
}

/** The Bangkok wall-clock hour (0-23) of an instant. */
function bangkokHour(now: Date): number {
  return new Date(now.getTime() + BANGKOK_UTC_OFFSET_MS).getUTCHours();
}

/** True while a promotional push must wait. */
export function isPromoQuietTime(
  now: Date,
  hours: PromoQuietHours = DEFAULT_PROMO_QUIET_HOURS,
): boolean {
  const hour = bangkokHour(now);
  return hours.startHour < hours.endHour
    ? hour >= hours.startHour && hour < hours.endHour
    : hour >= hours.startHour || hour < hours.endHour;
}

/**
 * When a promotional push held by quiet hours may go out: the next
 * `endHour:00` Bangkok strictly after `now`. Null when `now` is not quiet, so
 * the caller can read the result as "defer until" or "send now".
 */
export function promoQuietHoursEnd(
  now: Date,
  hours: PromoQuietHours = DEFAULT_PROMO_QUIET_HOURS,
): Date | null {
  if (!isPromoQuietTime(now, hours)) return null;
  const dayStart = bangkokMidnight(now);
  if (dayStart === null) return null;
  let resume = dayStart + hours.endHour * HOUR_MS;
  // 21:00-23:59 is before today's end hour has come round again, so the window
  // ends tomorrow; 00:00-08:59 ends later today.
  if (resume <= now.getTime()) resume += DAY_MS;
  return new Date(resume);
}

/** What a promotional push batch should do right now. */
export type PromoPushTiming =
  | { readonly kind: 'send_now' }
  | { readonly kind: 'defer'; readonly until: Date }
  | { readonly kind: 'expired' };

/**
 * Quiet hours, made safe for promotions that end.
 *
 * A deferred push goes out at the end of the window, so a promotion that is
 * over by then ("tonight only") must not be pushed at all: arriving the next
 * morning would advertise something the member can no longer get. The same
 * holds for a promotion that has already ended when its batch is leased. An
 * absent or unreadable expiry means the promotion does not end.
 */
export function promoPushTiming(
  now: Date,
  hours: PromoQuietHours = DEFAULT_PROMO_QUIET_HOURS,
  expiresAt?: Date | null,
): PromoPushTiming {
  const resumeAt = promoQuietHoursEnd(now, hours);
  const sendAt = (resumeAt ?? now).getTime();
  const endsAt = expiresAt instanceof Date ? expiresAt.getTime() : Number.NaN;
  if (Number.isFinite(endsAt) && endsAt <= sendAt) return { kind: 'expired' };
  return resumeAt ? { kind: 'defer', until: resumeAt } : { kind: 'send_now' };
}

/**
 * The cap slots a member has for the Bangkok day `now` falls on.
 *
 * The caller claims the first free slot with an insert against a unique key; a
 * member whose every slot is taken has reached the cap. One key per slot, rather
 * than a counter, is what keeps two concurrent drains from both taking the last
 * slot.
 */
export function promoPushCapKeys(
  userId: string,
  now: Date,
  dailyCap: number,
): string[] {
  const day = bangkokDayKey(now);
  if (!day) return [];
  const keys: string[] = [];
  for (let slot = 1; slot <= dailyCap; slot += 1) {
    keys.push(`promo_push_cap:${day}:${userId}:${slot}`);
  }
  return keys;
}
