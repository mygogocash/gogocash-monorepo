/**
 * Date and time display, ported from `apps/admin/src/lib/dateFormat.ts`.
 *
 * This is a DELIBERATE PORT, not a reimplementation. Money-path screens are
 * reconciled against the web admin by comparing rendered output character by
 * character, so "close enough" is a defect: any difference in padding, separator
 * or hour format shows up as a false positive in a parallel run and stops the
 * reconciliation catching real ones. If the web helper changes, change this with
 * it. Both test files assert the same cases for that reason.
 *
 * WHY IT IS NOT LOCALE-AWARE. Everything here is string building; there is no
 * `toLocaleDateString` anywhere. A device set to th-TH must render the same
 * characters as one set to en-US, which `toLocale*` does not guarantee — output
 * varies by platform ICU data as well as by locale.
 *
 * TWO PARSING RULES, AND THE DIFFERENCE MATTERS:
 *
 * - A date-only string (`yyyy-mm-dd`) is read by regex, verbatim. `new
 *   Date("2026-06-04")` is UTC midnight, which rolls back a calendar day in any
 *   negative-offset zone — so the 4th would display as the 3rd. Parsing the digits
 *   directly means the calendar date cannot shift.
 * - Anything else goes through `Date` and is read in LOCAL time. So a UTC
 *   timestamp renders in the operator's own timezone, which is what both the web
 *   admin and anyone reading an audit trail expects.
 *
 * `formatMonthYear` and `toDateInputValue` are deliberately not ported: nothing
 * here needs month granularity, and `toDateInputValue` exists for
 * `<input type="date">`, which has no React Native equivalent. Port them from the
 * web helper if a screen ever needs them, rather than hand-rolling.
 *
 * Lives in `src/format/` because half its callers are outside the money-path band.
 * `formatMoney.ts` sits under `src/money-path/` for historical reasons and is
 * already imported from `src/charts/`; consolidating the two is worth doing, but
 * not as a side effect of this change.
 */

export type DateInput = string | number | Date | null | undefined;

const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

type CalendarParts = {
  year: number;
  month: number; // 1-12
  day: number;
  /** The backing Date when a time-of-day is available; null for date-only input. */
  date: Date | null;
};

function toCalendarParts(input: DateInput): CalendarParts | null {
  if (input === null || input === undefined || input === "") return null;
  if (typeof input === "string") {
    const match = DATE_ONLY_RE.exec(input);
    if (match) {
      return {
        year: Number(match[1]),
        month: Number(match[2]),
        day: Number(match[3]),
        date: null,
      };
    }
  }
  const parsed = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(parsed.getTime())) return null;
  return {
    year: parsed.getFullYear(),
    month: parsed.getMonth() + 1,
    day: parsed.getDate(),
    date: parsed,
  };
}

const pad = (value: number): string => String(value).padStart(2, "0");

/** Format a date as `dd/mm/yyyy`. Invalid or empty input yields `fallback`. */
export function formatDate(input: DateInput, fallback = "—"): string {
  const parts = toCalendarParts(input);
  if (!parts) return fallback;
  return `${pad(parts.day)}/${pad(parts.month)}/${parts.year}`;
}

/** Format the time of day as 24-hour `HH:mm[:ss]`. Date-only input yields `fallback`. */
export function formatTime(
  input: DateInput,
  { seconds = true, fallback = "" }: { seconds?: boolean; fallback?: string } = {},
): string {
  const parts = toCalendarParts(input);
  if (!parts || !parts.date) return fallback;
  const date = parts.date;
  const base = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  return seconds ? `${base}:${pad(date.getSeconds())}` : base;
}

/**
 * Format as `dd/mm/yyyy HH:mm[:ss]` (24-hour). Date-only input returns just the
 * date, with no time appended. Invalid or empty input yields `fallback`.
 */
export function formatDateTime(
  input: DateInput,
  {
    seconds = true,
    fallback = "—",
  }: { seconds?: boolean; fallback?: string } = {},
): string {
  const parts = toCalendarParts(input);
  if (!parts) return fallback;
  const datePart = formatDate(input, fallback);
  if (!parts.date) return datePart;
  return `${datePart} ${formatTime(input, { seconds })}`;
}
