/**
 * # Why quest days do not roll over at local midnight
 *
 * Quest day boundaries are enum-locked to `Asia/Bangkok` across the API schemas,
 * the provisional-scoring window, the range-containment rules, the client rank
 * mirror and the parity-fenced app-open-popup contract. Asia/Bangkok is a fixed
 * UTC+07:00 with no DST (and none since 1976), so the rollover is a single fixed
 * instant: 17:00 UTC.
 *
 * On a UTC+7 device (TH, VN) that instant reads as midnight, so nobody notices.
 * Off UTC+7 it does not — the Philippines (UTC+8) rolls over at 01:00 local.
 * #1898 accepted that offset for the PH launch rather than refactoring six
 * layers of enum, on the condition that the UI states the real local time. This
 * module derives that time so the copy can never disagree with the behaviour.
 *
 * Deliberately offset arithmetic, not `Intl.DateTimeFormat({ timeZone })`:
 * Hermes ships without full ICU on some builds, and the codebase already shifts
 * instants and reads UTC parts for exactly this reason (see `questRankMapper`).
 */

/** The timezone every quest day boundary is enum-locked to. */
export const QUEST_DAY_TIMEZONE = "Asia/Bangkok";

/** Asia/Bangkok midnight expressed as minutes past midnight UTC (UTC+7, fixed). */
export const QUEST_DAY_ROLLOVER_UTC_MINUTES = 17 * 60;

const MINUTES_PER_DAY = 24 * 60;
const MINUTES_PER_HOUR = 60;
const NOON_HOUR = 12;

/**
 * Shared English copy for the reset line. Lives here so the screen, the catalogs
 * and the tests all reference one string — `tc()` resolves it by English value,
 * so a drifting duplicate would silently fall back to untranslated English.
 */
export const QUEST_DAILY_RESET_TEMPLATE = "Tasks reset daily at {time}";

/**
 * The device's offset from UTC in minutes, positive east of UTC (PH = +480).
 *
 * `Date.prototype.getTimezoneOffset()` returns the inverse (PH = -480); un-invert
 * it once, here, so no caller has to remember the trap.
 */
export function deviceUtcOffsetMinutes(now: Date = new Date()): number {
  return -now.getTimezoneOffset();
}

/**
 * Local minutes-past-midnight at which the quest day rolls over, wrapped into
 * `[0, 1440)` so offsets either side of the date line stay on the clock face.
 */
export function questDailyResetLocalMinutes(utcOffsetMinutes: number): number {
  const raw = QUEST_DAY_ROLLOVER_UTC_MINUTES + utcOffsetMinutes;
  return ((raw % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
}

/**
 * The rollover as a 12-hour wall-clock string for the given UTC offset —
 * `"1:00 AM"` in PH, `"12:00 AM"` in TH and VN.
 *
 * Returns `null` when the offset is unusable, matching `formatQuestDaysLeft`:
 * callers render nothing rather than invent a reset time.
 */
export function formatQuestDailyResetTime(
  utcOffsetMinutes: number,
): string | null {
  if (!Number.isFinite(utcOffsetMinutes)) {
    return null;
  }
  const minutes = questDailyResetLocalMinutes(utcOffsetMinutes);
  const hour24 = Math.floor(minutes / MINUTES_PER_HOUR);
  const minute = minutes % MINUTES_PER_HOUR;
  const meridiem = hour24 < NOON_HOUR ? "AM" : "PM";
  const hour12 = hour24 % NOON_HOUR === 0 ? NOON_HOUR : hour24 % NOON_HOUR;
  return `${hour12}:${String(minute).padStart(2, "0")} ${meridiem}`;
}
