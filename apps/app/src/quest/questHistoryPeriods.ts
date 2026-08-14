// Period options for the /quest/history "Which period do you want to see?" picker.
//
// WHY this module exists: the picker used to be decorative — it relabelled the section while the
// ranking rows came from a static constant, so "March 2026" and "This round" showed identical
// data. Every option now carries the CONCRETE window the /point endpoints are queried with, so
// the selected period is the single source of truth for what is fetched and what is displayed.
//
// Pure functions, no I/O and no ambient clock read (the caller passes `now`) — mirrors
// questRankMapper so the derivation is unit-testable and deterministic.
import type { QuestWindow } from "./questRankMapper";

export const QUEST_HISTORY_ROUND_PERIOD_ID = "round";

// How many completed calendar months the picker offers behind the live round. Matches the three
// month chips the screen has always shown.
export const QUEST_HISTORY_MONTH_COUNT = 3;

export type QuestHistoryPeriod = {
  id: string;
  label: string;
  // Human range for the "You are viewing: …" line. Empty when the live round window is not known
  // yet — we show no dates rather than inventing them.
  rangeLabel: string;
  // null only for the round option before /point/get-quest-open has resolved.
  window: QuestWindow | null;
};

// Month names are rendered in en-US: `tc()` translates from a static English catalog and cannot
// key on a value computed at runtime, so a localized month name here would silently fall through
// untranslated anyway. Tracked as a follow-up, not a regression (the old chips were hardcoded
// English literals too).
const MONTH_NAME = new Intl.DateTimeFormat("en-US", {
  month: "long",
  timeZone: "UTC",
});

/** Start/end of a UTC calendar month. `monthIndex` may be out of 0-11 range and rolls over. */
export function questMonthWindow(
  year: number,
  monthIndex: number,
): QuestWindow {
  const start = new Date(Date.UTC(year, monthIndex, 1));
  // Day 0 of the next month === last day of this one, so February/leap years are computed,
  // never assumed.
  const end = new Date(Date.UTC(year, monthIndex + 1, 0));
  return { startPath: toDatePath(start), endPath: toDatePath(end) };
}

/**
 * "March 1 – March 31, 2026" for a single month, "March 28 – April 4, 2026" across months, and
 * "December 28, 2025 – January 3, 2026" across years. Empty string when either side is
 * unparseable — the caller must not print a half-formed range.
 */
export function formatQuestPeriodRange(window: QuestWindow): string {
  const start = parseDatePath(window.startPath);
  const end = parseDatePath(window.endPath);
  if (!start || !end) return "";

  const startYear = start.getUTCFullYear();
  const endYear = end.getUTCFullYear();
  const startText = `${MONTH_NAME.format(start)} ${start.getUTCDate()}`;
  const endText = `${MONTH_NAME.format(end)} ${end.getUTCDate()}`;

  if (startYear !== endYear) {
    return `${startText}, ${startYear} – ${endText}, ${endYear}`;
  }
  return `${startText} – ${endText}, ${endYear}`;
}

/**
 * `[year][month]` for the "Your points by month" bar axis (founder call 2026-08-14).
 *
 * Separate from `formatQuestPeriodRange` on purpose. That one draws "You are viewing:
 * August 14 – September 13, 2026" in the period picker, where the exact days ARE the
 * answer; bending one formatter to serve both would mean the next change to either has to
 * be argued against the other.
 *
 * A round can straddle two months — the live one runs August 14 to September 13 — and a
 * single label cannot say both. It takes the month the round OPENED in, which is how the
 * round is named everywhere else on the page. The start year for the same reason: a round
 * opened in December 2026 filed under 2027 would put the bars out of the order the member
 * earned them in.
 *
 * Month names stay en-US, like the picker's chips: `tc()` translates from a static English
 * catalog and cannot key on a value computed at runtime, so a localized name here would
 * fall through untranslated anyway. Tracked with the chips, not introduced by this.
 */
export function formatQuestPeriodYearMonth(window: QuestWindow): string {
  const start = parseDatePath(window.startPath);
  // The end is parsed only to reject a window the caller could not read at all — the label
  // itself never uses it. Returning "" lets the caller drop the row rather than render a
  // bar with an invented month under it.
  const end = parseDatePath(window.endPath);
  if (!start || !end) return "";

  return `${start.getUTCFullYear()} ${MONTH_NAME.format(start)}`;
}

/**
 * Inclusive calendar-day countdown to the quest end date. Returns null when the
 * end path is unparseable — callers must not invent a "days left" string.
 */
export function formatQuestDaysLeft(
  endPath: string,
  now: Date,
): string | null {
  const end = parseDatePath(endPath);
  if (!end) return null;
  const todayUtc = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
  );
  const days = Math.round((end.getTime() - todayUtc) / 86_400_000);
  if (days < 0) return "This round has ended";
  if (days === 0) return "Last day of this round";
  if (days === 1) return "1 day left in this round";
  return `${days} days left in this round`;
}

/**
 * The picker options: the live quest round first, then the calendar months immediately before it.
 * The reference month is taken from the round window (so the list is stable for a given round)
 * and falls back to `now` only while that window is still unknown.
 */
export function questHistoryPeriodOptions(
  round: QuestWindow | null,
  now: Date,
): QuestHistoryPeriod[] {
  const reference = round ? parseDatePath(round.startPath) : null;
  const base = reference ?? now;
  // A caller-supplied Invalid Date would poison every month id; degrade to the real clock rather
  // than emitting "NaN-NaN" chips.
  const safeBase = Number.isNaN(base.getTime()) ? new Date() : base;
  const year = safeBase.getUTCFullYear();
  const monthIndex = safeBase.getUTCMonth();

  const roundPeriod: QuestHistoryPeriod = {
    id: QUEST_HISTORY_ROUND_PERIOD_ID,
    label: "This round",
    rangeLabel: round ? formatQuestPeriodRange(round) : "",
    window: round,
  };

  const months = Array.from(
    { length: QUEST_HISTORY_MONTH_COUNT },
    (_unused, offset) => {
      const window = questMonthWindow(year, monthIndex - (offset + 1));
      const start = parseDatePath(window.startPath);
      const label = start
        ? `${MONTH_NAME.format(start)} ${start.getUTCFullYear()}`
        : "";
      return {
        id: window.startPath.slice(0, 7),
        label,
        rangeLabel: formatQuestPeriodRange(window),
        window,
      };
    },
  );

  return [roundPeriod, ...months];
}

function toDatePath(date: Date): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function parseDatePath(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isNaN(date.getTime()) ? null : date;
}
