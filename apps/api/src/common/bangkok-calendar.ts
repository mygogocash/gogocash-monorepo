/** Thailand has no daylight saving time, so Bangkok is always UTC+7. */
const BANGKOK_UTC_OFFSET_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

const CALENDAR_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * True when `value` is a real `YYYY-MM-DD` date. `2026-02-30` has the right
 * shape but no such day, so it is refused here rather than rolling over to
 * 2 March the way `Date.UTC` would.
 */
export function isCalendarDay(value: string): boolean {
  const match = CALENDAR_DAY.exec(value);
  if (!match) return false;
  const [year, month, day] = match.slice(1).map(Number);
  const asUtc = new Date(Date.UTC(year, month - 1, day));
  return (
    asUtc.getUTCFullYear() === year &&
    asUtc.getUTCMonth() === month - 1 &&
    asUtc.getUTCDate() === day
  );
}

/**
 * The UTC instants a Bangkok calendar-day range covers: from 00:00 on `from`
 * up to (not including) 00:00 on the day after `to`. Both days must already
 * have passed `isCalendarDay`.
 */
export function bangkokDayRange(
  from: string,
  to: string,
): { start: Date; endExclusive: Date } {
  return {
    start: new Date(bangkokMidnightUtcMs(from)),
    endExclusive: new Date(bangkokMidnightUtcMs(to) + DAY_MS),
  };
}

function bangkokMidnightUtcMs(day: string): number {
  const [year, month, date] = day.split('-').map(Number);
  return Date.UTC(year, month - 1, date) - BANGKOK_UTC_OFFSET_MS;
}
