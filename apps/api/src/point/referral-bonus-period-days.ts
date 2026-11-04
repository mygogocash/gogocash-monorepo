import { bangkokDayRange, isCalendarDay } from 'src/common/bangkok-calendar';
import { BANGKOK_UTC_OFFSET_MS } from 'src/utils/bangkok-day';

import { readStoredDate } from './referral-bonus-launch';

/**
 * #5239: what a special bonus period's dates mean (founder, 2 Nov 2026).
 *
 * A period covers whole Bangkok days, end day included: "1 to 30 Nov" runs
 * from 00:00 on 1 Nov to 23:59:59.999 on 30 Nov, Asia/Bangkok (UTC+7, no
 * daylight saving). `isInsideBonusPeriod` compares both ends inclusively, so
 * a date-only start is stored as 00:00:00.000 Bangkok time on that day and a
 * date-only end as the last millisecond of that Bangkok day. The engine is
 * unchanged. A date-time with its zone names an instant and is kept exactly
 * as given.
 *
 * Before this, a date-only value was parsed as UTC midnight, so a period ran
 * 07:00 to 07:00 Bangkok time and ended 17 hours early on its last day.
 */

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** The instant a period's start is stored as, or null when unreadable. */
export function bonusPeriodStartsAt(value: unknown): Date | null {
  if (typeof value === 'string' && DATE_ONLY.test(value)) {
    return isCalendarDay(value) ? bangkokDayRange(value, value).start : null;
  }
  return readStoredDate(value);
}

/** The instant a period's end is stored as, or null when unreadable. */
export function bonusPeriodEndsAt(value: unknown): Date | null {
  if (typeof value === 'string' && DATE_ONLY.test(value)) {
    return isCalendarDay(value)
      ? new Date(bangkokDayRange(value, value).endExclusive.getTime() - 1)
      : null;
  }
  return readStoredDate(value);
}

/**
 * A stored period boundary as the admin reads it: an ISO instant written in
 * Bangkok time (2026-11-01T00:00:00.000+07:00), so its date part is the
 * Bangkok day an operator typed. The UTC form of the same start
 * (2026-10-31T17:00:00.000Z) names the day before.
 */
export function bonusPeriodDateForAdmin(value: unknown): string | null {
  const at = readStoredDate(value);
  if (!at) return null;
  const wallClock = new Date(
    at.getTime() + BANGKOK_UTC_OFFSET_MS,
  ).toISOString();
  return `${wallClock.slice(0, -1)}+07:00`;
}
