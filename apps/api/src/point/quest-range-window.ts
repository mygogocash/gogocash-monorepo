import { HttpException } from '@nestjs/common';

/**
 * The window a customer dated quest read may name.
 *
 * `/point/check-points/:startDate/:endDate` needs no sign-in, and on a
 * covering-quest miss (or a legacy_v1 quest) it aggregates every member's
 * purchase, referral and social points over exactly the window in the URL.
 * Left open, that let anyone sweep hour-wide windows or all of history in one
 * call and rebuild when each member earned their points.
 */

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Longest window, in days counting both ends.
 *
 * The app sends two kinds (apps/app/src/quest/questHistoryPeriods.ts): the
 * live round, a monthly campaign that can straddle two months (14 Aug to
 * 13 Sep is 31 days, and the UTC rendering of a Bangkok-midnight round adds
 * one), and whole calendar months, at most 31 days. Two full months covers
 * both with room to spare and still refuses a year in one call.
 */
export const QUEST_RANGE_MAX_DAYS = 62;

function parseDateOnly(value: unknown): number | null {
  if (typeof value !== 'string' || !DATE_ONLY.test(value)) return null;
  const ms = Date.parse(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(ms)) return null;
  // A day that rolls over (2026-02-30) is not the day the caller named.
  return new Date(ms).toISOString().slice(0, 10) === value ? ms : null;
}

/** Throws 400 unless both ends are `YYYY-MM-DD` days within the bound. */
export function assertQuestRangeWindow(
  startDate: unknown,
  endDate: unknown,
): void {
  const start = parseDateOnly(startDate);
  const end = parseDateOnly(endDate);
  if (start === null || end === null) {
    throw new HttpException('Dates must be calendar days as YYYY-MM-DD', 400);
  }
  if (end < start) {
    throw new HttpException('The end date is before the start date', 400);
  }
  if ((end - start) / DAY_MS + 1 > QUEST_RANGE_MAX_DAYS) {
    throw new HttpException(
      `The date range is longer than ${QUEST_RANGE_MAX_DAYS} days`,
      400,
    );
  }
}
