/**
 * Pure helpers for dashboard insight ranges.
 *
 * A range is either a preset (`7d` | `30d` | `90d` | `all`) or a custom window
 * encoded as the string token `custom:<YYYY-MM-DD>:<YYYY-MM-DD>`. Keeping the
 * encode/parse logic here (with no React or mock-data imports) lets both the
 * client range control and the server-side mock builder share one source of
 * truth — and lets it be unit tested in isolation.
 */

import { bangkokDayKey, nextBangkokMidnight } from "@gogocash/contracts";

import type { DashboardInsightRangeValue } from "@/types/api";

export const CUSTOM_RANGE_PREFIX = "custom";

export type CustomRangeParts = { from: string; to: string };

/**
 * Parses a `YYYY-MM-DD` string into a Date anchored at local noon (avoids the
 * UTC-midnight off-by-one when the runtime is west of UTC). Returns null for
 * malformed or calendar-overflow dates (e.g. `2026-02-31`).
 */
export function parseIsoDateLocal(value: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const d = new Date(year, month - 1, day, 12, 0, 0, 0);
  if (Number.isNaN(d.getTime())) return null;
  // Reject overflow (JS rolls 2026-02-31 forward to March).
  if (
    d.getFullYear() !== year ||
    d.getMonth() !== month - 1 ||
    d.getDate() !== day
  ) {
    return null;
  }
  return d;
}

export function isIsoDate(value: string): boolean {
  return parseIsoDateLocal(value) != null;
}

export function customRangeToken(from: string, to: string): string {
  return `${CUSTOM_RANGE_PREFIX}:${from}:${to}`;
}

export function parseCustomRange(
  value: string | null | undefined,
): CustomRangeParts | null {
  if (!value) return null;
  const parts = value.split(":");
  if (parts.length !== 3 || parts[0] !== CUSTOM_RANGE_PREFIX) return null;
  const [, from, to] = parts;
  if (!isIsoDate(from) || !isIsoDate(to)) return null;
  return { from, to };
}

export function isCustomRange(value: string | null | undefined): boolean {
  return parseCustomRange(value) != null;
}

function toIsoLocal(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function daysBefore(now: Date, n: number): Date {
  const d = new Date(now);
  d.setDate(d.getDate() - n);
  return d;
}

const PRESET_DAYS: Record<"7d" | "30d" | "90d", number> = {
  "7d": 7,
  "30d": 30,
  "90d": 90,
};

const DAY_MS = 86_400_000;

/**
 * Missing orders' From/To dates, which it also sends to its own API as the
 * list filter. For a preset, To is today and From is N days back, on the
 * viewer's calendar ("all" has no lower bound, so From is blank). For a custom
 * token, its own dates are returned (now is ignored). The dashboard's range
 * control shows `dashboardPresetDates` instead (#5540).
 */
export function presetRangeDates(
  range: DashboardInsightRangeValue,
  now: Date,
): CustomRangeParts {
  const custom = parseCustomRange(range);
  if (custom) return custom;
  const to = toIsoLocal(now);
  if (range === "all") return { from: "", to };
  const days = PRESET_DAYS[range as "7d" | "30d" | "90d"] ?? 30;
  return { from: toIsoLocal(daysBefore(now, days)), to };
}

/**
 * The From/To dates the dashboard's range control shows: the API's own window
 * (#5540). 7d, 30d and 90d are that many whole Bangkok days, today included,
 * so From is Bangkok today minus N - 1 days and To is Bangkok today, on every
 * viewer's clock. "all" leaves From blank, with To Bangkok today. A custom
 * token returns its own dates (now is ignored).
 */
export function dashboardPresetDates(
  range: DashboardInsightRangeValue,
  now: Date,
): CustomRangeParts {
  const custom = parseCustomRange(range);
  if (custom) return custom;
  const to = bangkokDayKey(now) ?? "";
  if (range === "all") return { from: "", to };
  const days = PRESET_DAYS[range as "7d" | "30d" | "90d"] ?? 30;
  // The first day starts N days before the next Bangkok midnight.
  const next = nextBangkokMidnight(now);
  const from = next === null ? null : bangkokDayKey(next - days * DAY_MS);
  return { from: from ?? "", to };
}

/**
 * Calendar-month windows, encoded as ordinary custom tokens so the API needs no
 * new range vocabulary (it already understands `custom:<from>:<to>`).
 *
 * These answer a different question from the `7d`/`30d` presets: "this
 * month" is month-to-date (1st → today), not the last 30 days, so month-boundary
 * reporting lines up with how finance reads the numbers.
 *
 * `now` is injected rather than read from the clock so both the caller and the
 * tests are deterministic. All dates are built via local-noon anchoring, matching
 * parseIsoDateLocal, to avoid the UTC-midnight off-by-one west of UTC.
 */
export function thisMonthRange(now: Date): CustomRangeParts {
  const first = new Date(now.getFullYear(), now.getMonth(), 1, 12, 0, 0, 0);
  return { from: toIsoLocal(first), to: toIsoLocal(now) };
}

/** Full previous calendar month: its 1st through its last day. */
export function lastMonthRange(now: Date): CustomRangeParts {
  const first = new Date(now.getFullYear(), now.getMonth() - 1, 1, 12, 0, 0, 0);
  // Day 0 of the current month is the last day of the previous one — this also
  // gives the correct 28/29/30/31 without any month-length table.
  const last = new Date(now.getFullYear(), now.getMonth(), 0, 12, 0, 0, 0);
  return { from: toIsoLocal(first), to: toIsoLocal(last) };
}

export type CalendarMonthRangeId = "this-month" | "last-month";

/** Token for a calendar-month window, for the range control's buttons. */
export function calendarMonthRangeToken(
  id: CalendarMonthRangeId,
  now: Date,
): string {
  const parts = id === "this-month" ? thisMonthRange(now) : lastMonthRange(now);
  return customRangeToken(parts.from, parts.to);
}

/**
 * Which calendar-month window (if any) a range token represents, so the control
 * can show the button as active and the label can read "This month" instead of a
 * raw date span. Returns null for presets and for unrelated custom ranges.
 */
export function matchCalendarMonthRange(
  range: DashboardInsightRangeValue,
  now: Date,
): CalendarMonthRangeId | null {
  const custom = parseCustomRange(range);
  if (!custom) return null;
  const candidates: [CalendarMonthRangeId, CustomRangeParts][] = [
    ["this-month", thisMonthRange(now)],
    ["last-month", lastMonthRange(now)],
  ];
  for (const [id, parts] of candidates) {
    if (parts.from === custom.from && parts.to === custom.to) return id;
  }
  return null;
}
