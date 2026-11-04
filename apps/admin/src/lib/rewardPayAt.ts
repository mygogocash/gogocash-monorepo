/**
 * Page 4's paid date and time (#4373 slice 2b, #3504 S2): the date and the
 * 24-hour time an admin types, read in the viewer's time zone, written as the
 * `pay_at` text the contract reads (`adminV2RewardPayAtMs`):
 * `YYYY-MM-DDTHH:MM:00+HH:MM`, with the offset that instant has in that zone.
 * The server keeps the instant, so the same moment typed in another zone is
 * the same `pay_at`.
 *
 * The zone is an argument, so one test run proves the text in any zone; the
 * page passes `viewerTimeZone()`, the zone `redesign/format.ts` shows times
 * in. `rewardListCommand.ts` saves the text with the row's key, so a retry
 * sends exactly the same text.
 */

const DATE_TEXT = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_TEXT = /^([01]\d|2[0-3]):([0-5]\d)$/;
const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

type WallTime = Readonly<{
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}>;

/** The calendar date and the time an instant shows in a zone. */
function wallTime(instantMs: number, timeZone: string): WallTime {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(new Date(instantMs));
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((item) => item.type === type)?.value);
  return {
    year: part("year"),
    month: part("month"),
    day: part("day"),
    hour: part("hour"),
    minute: part("minute"),
  };
}

/** The zone's offset from UTC at a whole-minute instant, in minutes, east positive. */
function offsetMinutes(instantMs: number, timeZone: string): number {
  const wall = wallTime(instantMs, timeZone);
  const asUtc = Date.UTC(
    wall.year,
    wall.month - 1,
    wall.day,
    wall.hour,
    wall.minute,
  );
  return (asUtc - instantMs) / MINUTE_MS;
}

function sameWallTime(a: WallTime, b: WallTime): boolean {
  return (
    a.year === b.year &&
    a.month === b.month &&
    a.day === b.day &&
    a.hour === b.hour &&
    a.minute === b.minute
  );
}

/**
 * The earliest instant whose wall time in the zone is the one typed. The
 * offsets a day before and a day after give at most two candidates: a time
 * the clocks repeat keeps the earlier, in every zone east or west of UTC, and
 * a time the clocks skip has none. Null for a skipped time or a zone this
 * browser does not know.
 */
function settledInstant(
  asUtc: number,
  typed: WallTime,
  timeZone: string,
): number | null {
  try {
    const candidates = [
      asUtc - offsetMinutes(asUtc - DAY_MS, timeZone) * MINUTE_MS,
      asUtc - offsetMinutes(asUtc + DAY_MS, timeZone) * MINUTE_MS,
    ].filter((ms) => sameWallTime(wallTime(ms, timeZone), typed));
    return candidates.length > 0 ? Math.min(...candidates) : null;
  } catch {
    return null;
  }
}

function twoDigits(value: number): string {
  return String(value).padStart(2, "0");
}

/**
 * The `pay_at` text for a date (`YYYY-MM-DD`) and a time (`HH:MM`, 24-hour)
 * read in `timeZone`, or null when the date is not on the calendar, the time
 * is not a time, the zone is unknown, or that time never happens there (the
 * hour the clocks skip). A time the clocks repeat is the earlier one, as a
 * browser's `Date` reads it, and the offset in the text names it exactly.
 */
export function payAtText(
  date: string,
  time: string,
  timeZone: string,
): string | null {
  const day = DATE_TEXT.exec(date);
  const clock = TIME_TEXT.exec(time);
  if (!day || !clock) return null;
  const typed: WallTime = {
    year: Number(day[1]),
    month: Number(day[2]),
    day: Number(day[3]),
    hour: Number(clock[1]),
    minute: Number(clock[2]),
  };
  const asUtc = Date.UTC(
    typed.year,
    typed.month - 1,
    typed.day,
    typed.hour,
    typed.minute,
  );
  const calendar = new Date(asUtc);
  if (
    calendar.getUTCFullYear() !== typed.year ||
    calendar.getUTCMonth() !== typed.month - 1 ||
    calendar.getUTCDate() !== typed.day
  ) {
    return null;
  }
  const instant = settledInstant(asUtc, typed, timeZone);
  if (instant === null) return null;
  // The hour the clocks skip has no instant: the time read back differs.
  if (!sameWallTime(wallTime(instant, timeZone), typed)) return null;
  const offset = offsetMinutes(instant, timeZone);
  const sign = offset < 0 ? "-" : "+";
  const size = Math.abs(offset);
  const hours = (size - (size % 60)) / 60;
  return `${date}T${time}:00${sign}${twoDigits(hours)}:${twoDigits(size % 60)}`;
}

/** The zone this browser shows times in: the viewer's own (`redesign/format.ts`). */
export function viewerTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}
