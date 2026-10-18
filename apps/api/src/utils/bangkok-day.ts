/**
 * The Asia/Bangkok calendar day, which is the day authority for every
 * once-a-day rule (rewarded-ad caps, referral visit days, Daily Rewards).
 *
 * Thailand has no DST, so Bangkok is always UTC+7 and a Bangkok day runs from
 * 17:00:00.000Z on the previous UTC date to 16:59:59.999Z. Only the server
 * clock is used; a device clock or a client-sent date is never an input.
 */
export const BANGKOK_UTC_OFFSET_MS = 7 * 60 * 60 * 1000;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Calendar day in Asia/Bangkok. Thailand has no DST, so this is UTC+7. */
export function bangkokDayKey(now: Date): string {
  const shifted = new Date(now.getTime() + BANGKOK_UTC_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const month = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const day = String(shifted.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * The instant the next Bangkok day starts (always a 17:00:00.000Z), strictly
 * after `now`. At exactly 17:00Z the current day has just begun, so the result
 * is a full day later. This is the `next_reset_at` a client refetches at.
 *
 * Throws `RangeError` on an invalid date rather than returning `Invalid Date`,
 * which would serialise to `null` and silently disable a client's refetch.
 */
export function nextBangkokDayStart(now: Date): Date {
  const time = now.getTime();
  if (!Number.isFinite(time)) {
    throw new RangeError('nextBangkokDayStart requires a valid date');
  }
  const bangkokDayIndex = Math.floor((time + BANGKOK_UTC_OFFSET_MS) / DAY_MS);
  return new Date((bangkokDayIndex + 1) * DAY_MS - BANGKOK_UTC_OFFSET_MS);
}
