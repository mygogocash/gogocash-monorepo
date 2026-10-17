/**
 * Asia/Bangkok calendar-day helpers shared by the customer app and the admin.
 *
 * Asia/Bangkok is a fixed UTC+07:00 with no DST (Thailand has never observed
 * daylight saving), so a constant offset is exact. Every helper shifts the
 * instant by that offset and then reads UTC fields, so the host timezone never
 * enters the calculation: the result is the same in Node, browsers, and Hermes.
 *
 * A Bangkok day runs from 17:00:00.000Z on the previous UTC date up to, but
 * not including, 17:00:00.000Z on the UTC date it is named after.
 *
 * Invalid input (an invalid `Date`, `NaN`, `±Infinity`, or an instant whose
 * shifted value falls outside the `Date` range) returns `null` rather than a
 * `"NaN-NaN-NaN"` string, so each caller decides its own fallback.
 *
 * These are calendar helpers only. Money formatting is out of scope.
 */

/** Asia/Bangkok, the reporting timezone these helpers pin. */
export const BANGKOK_TIMEZONE = "Asia/Bangkok";

/** Asia/Bangkok is a fixed UTC+07:00. No DST, ever. */
export const BANGKOK_UTC_OFFSET_MINUTES = 420;

/** `BANGKOK_UTC_OFFSET_MINUTES` in milliseconds. */
export const BANGKOK_UTC_OFFSET_MS = BANGKOK_UTC_OFFSET_MINUTES * 60_000;

const DAY_MS = 86_400_000;

/**
 * Output formats callers use today. The default `"YYYY-MM-DD"` is the day key
 * the app stores and compares; `"DD/MM/YYYY"` is the admin display format.
 * The year is written as `getUTCFullYear()` returns it (not zero-padded).
 */
export type BangkokDayKeyFormat = "YYYY-MM-DD" | "DD/MM/YYYY";

export type BangkokDayKeyOptions = {
  format?: BangkokDayKeyFormat;
};

function toEpochMs(date: Date | number): number {
  return typeof date === "number" ? date : date.getTime();
}

/** The instant shifted into Bangkok wall-clock time, or null when invalid. */
function shiftedToBangkok(date: Date | number): Date | null {
  const ms = toEpochMs(date);
  if (!Number.isFinite(ms)) return null;
  const shifted = new Date(ms + BANGKOK_UTC_OFFSET_MS);
  return Number.isNaN(shifted.getTime()) ? null : shifted;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/**
 * The Bangkok calendar day `date` falls on, as `YYYY-MM-DD` by default or
 * `DD/MM/YYYY` with `{ format: "DD/MM/YYYY" }`. Null when `date` is invalid.
 */
export function bangkokDayKey(
  date: Date | number,
  options: BangkokDayKeyOptions = {},
): string | null {
  const shifted = shiftedToBangkok(date);
  if (!shifted) return null;
  const year = shifted.getUTCFullYear();
  const month = pad2(shifted.getUTCMonth() + 1);
  const day = pad2(shifted.getUTCDate());
  return options.format === "DD/MM/YYYY"
    ? `${day}/${month}/${year}`
    : `${year}-${month}-${day}`;
}

/**
 * The Bangkok calendar day `date` falls on, as the epoch ms of UTC midnight on
 * that same calendar date (a date label, not the instant the day starts).
 * Useful for whole-day arithmetic against other UTC-midnight date stamps.
 * Null when `date` is invalid.
 */
export function bangkokDayStartUtcMs(date: Date | number): number | null {
  const shifted = shiftedToBangkok(date);
  if (!shifted) return null;
  return Date.UTC(
    shifted.getUTCFullYear(),
    shifted.getUTCMonth(),
    shifted.getUTCDate(),
  );
}

/**
 * The instant (epoch ms) of Bangkok 00:00 that starts the day `date` falls on,
 * i.e. 17:00:00.000Z on the previous UTC date. Null when `date` is invalid.
 */
export function bangkokMidnight(date: Date | number): number | null {
  const label = bangkokDayStartUtcMs(date);
  return label === null ? null : label - BANGKOK_UTC_OFFSET_MS;
}

/**
 * The instant (epoch ms) the Bangkok calendar day next turns over, strictly
 * after `date`. Null when `date` is invalid.
 */
export function nextBangkokMidnight(date: Date | number): number | null {
  const start = bangkokMidnight(date);
  return start === null ? null : start + DAY_MS;
}
