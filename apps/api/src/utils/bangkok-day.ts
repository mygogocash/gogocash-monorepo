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

/** One ISO-8601 week (Monday to Sunday) on the Asia/Bangkok calendar. */
export interface BangkokIsoWeek {
  /** `2026-W40`. The ISO year can differ from the calendar year in January. */
  readonly key: string;
  /** Monday, `yyyy-mm-dd`. */
  readonly startsOn: string;
  /** Sunday, `yyyy-mm-dd`. */
  readonly endsOn: string;
  /** Monday 00:00 Bangkok, which is 17:00:00.000Z on the Sunday before. */
  readonly start: Date;
}

/**
 * The Bangkok ISO week containing `at` (#3130 untagged-order counts).
 *
 * A Sunday-night purchase in Bangkok is still Sunday afternoon UTC, so the
 * week is cut on the Bangkok calendar, never the container's. The ISO year
 * comes from the week's Thursday, which is what puts 1 Jan 2027 in 2026-W53.
 *
 * Throws `RangeError` on an invalid date rather than returning a week built
 * from `NaN`.
 */
export function bangkokIsoWeek(at: Date): BangkokIsoWeek {
  const time = at.getTime();
  if (!Number.isFinite(time)) {
    throw new RangeError('bangkokIsoWeek requires a valid date');
  }
  const bangkokDayIndex = Math.floor((time + BANGKOK_UTC_OFFSET_MS) / DAY_MS);
  // Day 0 (1970-01-01) was a Thursday; ISO weekdays run Monday 0 to Sunday 6.
  const weekday = (((bangkokDayIndex + 3) % 7) + 7) % 7;
  const mondayIndex = bangkokDayIndex - weekday;
  const thursday = new Date((mondayIndex + 3) * DAY_MS);
  const isoYear = thursday.getUTCFullYear();
  const week =
    Math.floor((thursday.getTime() - Date.UTC(isoYear, 0, 1)) / DAY_MS / 7) + 1;
  const start = new Date(mondayIndex * DAY_MS - BANGKOK_UTC_OFFSET_MS);
  return {
    key: `${isoYear}-W${String(week).padStart(2, '0')}`,
    startsOn: bangkokDayKey(start),
    endsOn: bangkokDayKey(new Date(start.getTime() + 6 * DAY_MS)),
    start,
  };
}
