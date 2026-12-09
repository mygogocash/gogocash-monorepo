"use client";

import { useState } from "react";
import type {
  DashboardInsightRange,
  DashboardInsightRangeValue,
} from "@/types/api";
import {
  calendarMonthRangeToken,
  customRangeToken,
  dashboardPresetDates,
  matchCalendarMonthRange,
  parseCustomRange,
  parseIsoDateLocal,
} from "@/lib/insightRange";
import type {
  CalendarMonthRangeId,
  CustomRangeParts,
} from "@/lib/insightRange";
import { formatDate } from "@/lib/dateFormat";
import DatePicker from "@/components/form/date-picker";

const OPTIONS: { value: DashboardInsightRange; label: string }[] = [
  { value: "7d", label: "7d" },
  { value: "30d", label: "30d" },
  { value: "90d", label: "90d" },
  { value: "all", label: "All" },
];

/**
 * Calendar-month windows sit beside the 7d, 30d and 90d presets: "this month"
 * is month-to-date (1st → today), which is a different question from the last
 * 30 days. They ride on the existing `custom:<from>:<to>` token, so the API
 * needs no new range vocabulary.
 */
const MONTH_OPTIONS: { id: CalendarMonthRangeId; label: string }[] = [
  { id: "this-month", label: "This month" },
  { id: "last-month", label: "Last month" },
];

function formatCustomLabel(from: string, to: string): string {
  const f = parseIsoDateLocal(from);
  const t = parseIsoDateLocal(to);
  if (!f || !t) return "Custom range";
  return `${formatDate(f)} – ${formatDate(t)}`;
}

/** Full, human-readable label for a range (used for the KPI window line). */
export function insightRangeLabel(
  range: DashboardInsightRangeValue,
  now: Date = new Date(),
): string {
  const month = matchCalendarMonthRange(range, now);
  if (month) return month === "this-month" ? "This month" : "Last month";
  const custom = parseCustomRange(range);
  if (custom) return formatCustomLabel(custom.from, custom.to);
  switch (range) {
    case "7d":
      return "Last 7 days";
    case "30d":
      return "Last 30 days";
    case "90d":
      return "Last 90 days";
    case "all":
      return "All time";
    default:
      return "Last 30 days";
  }
}

/** Compact label for inline chips (e.g. "Conversions (30d)"). */
export function insightRangeShortLabel(
  range: DashboardInsightRangeValue,
  now: Date = new Date(),
): string {
  const month = matchCalendarMonthRange(range, now);
  if (month) return month === "this-month" ? "This month" : "Last month";
  if (parseCustomRange(range)) return "Custom";
  switch (range) {
    case "7d":
      return "7d";
    case "30d":
      return "30d";
    case "90d":
      return "90d";
    case "all":
      return "All";
    default:
      return "30d";
  }
}

const buttonClass = (active: boolean): string =>
  `min-h-10 rounded-md px-2 py-2 text-center text-xs font-medium transition-all duration-200 ease-out active:scale-[0.97] sm:min-h-0 sm:px-3 sm:text-left sm:text-theme-sm ${
    active
      ? "bg-white text-gray-900 shadow-theme-xs dark:bg-gray-800 dark:text-white"
      : "text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white"
  }`;

const dateInputClass =
  "h-11 w-full rounded-lg border border-gray-300 bg-white px-3 py-2 pr-10 text-sm text-gray-900 focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500 dark:border-gray-700 dark:bg-gray-800 dark:text-white sm:w-40";

type Props = {
  value: DashboardInsightRangeValue;
  onChange: (value: DashboardInsightRangeValue) => void;
  /**
   * The From/To dates a preset fills in. By default the dashboard API's own
   * window, whole Bangkok days (#5540). Missing orders passes
   * `presetRangeDates`, the dates its list filter sends.
   */
  presetDates?: (
    range: DashboardInsightRangeValue,
    now: Date,
  ) => CustomRangeParts;
};

export function DashboardInsightRangeControl({
  value,
  onChange,
  presetDates = dashboardPresetDates,
}: Props) {
  const custom = parseCustomRange(value);
  // eslint-disable-next-line react-hooks/purity -- whether the range is a calendar month depends on today
  const monthSelection = matchCalendarMonthRange(value, new Date());
  const [prevValue, setPrevValue] = useState(value);
  const [from, setFrom] = useState<string>(
    () => presetDates(value, new Date()).from,
  );
  const [to, setTo] = useState<string>(() => presetDates(value, new Date()).to);

  // Sync the From/To inputs when the selection changes. Adjusting state during
  // render is React's recommended alternative to a setState-in-effect: clicking
  // a preset fills the inputs with that window; a custom range shows its own.
  if (value !== prevValue) {
    setPrevValue(value);
    // eslint-disable-next-line react-hooks/purity -- a preset fills the inputs with the window ending today
    const next = presetDates(value, new Date());
    setFrom(next.from);
    setTo(next.to);
  }

  // Editing a date switches to a custom range — but only once both ends are
  // valid and in order, so half-typed input doesn't refetch on every keystroke.
  function emitIfValid(nextFrom: string, nextTo: string) {
    const f = parseIsoDateLocal(nextFrom);
    const t = parseIsoDateLocal(nextTo);
    if (f && t && f.getTime() <= t.getTime()) {
      onChange(customRangeToken(nextFrom, nextTo));
    }
  }

  return (
    <div
      className="flex w-full min-w-0 flex-col gap-3 sm:w-auto sm:flex-row sm:flex-wrap sm:items-end sm:justify-end sm:gap-4"
      role="group"
      aria-label="Insight time range"
    >
      <div className="flex w-full min-w-0 flex-col gap-2 sm:w-auto sm:flex-row sm:flex-wrap sm:items-center sm:gap-3">
        <span className="shrink-0 text-sm font-semibold tracking-wide text-gray-700 uppercase sm:text-base dark:text-gray-200">
          Range
        </span>
        <div
          className="grid w-full min-w-0 grid-cols-4 gap-0.5 rounded-lg bg-gray-100 p-0.5 sm:flex sm:w-auto sm:flex-wrap sm:justify-start dark:bg-gray-900"
          role="presentation"
        >
          {OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              aria-pressed={!custom && value === opt.value}
              onClick={() => onChange(opt.value)}
              className={buttonClass(!custom && value === opt.value)}
            >
              {opt.label}
            </button>
          ))}
        </div>
        <div
          className="grid w-full min-w-0 grid-cols-2 gap-0.5 rounded-lg bg-gray-100 p-0.5 sm:flex sm:w-auto sm:flex-wrap sm:justify-start dark:bg-gray-900"
          role="presentation"
        >
          {MONTH_OPTIONS.map((opt) => {
            const active = monthSelection === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                aria-pressed={active}
                onClick={() =>
                  onChange(calendarMonthRangeToken(opt.id, new Date()))
                }
                className={buttonClass(active)}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="grid w-full min-w-0 grid-cols-2 gap-2 sm:flex sm:w-auto sm:items-end sm:gap-3">
        <div className="block min-w-0">
          <label
            className="mb-1 block text-xs font-medium text-gray-500 dark:text-gray-400"
            htmlFor="dashboard-insight-from-date"
          >
            From
          </label>
          <DatePicker
            id="dashboard-insight-from-date"
            value={from}
            maxDate={to || undefined}
            ariaLabel="From date"
            className={dateInputClass}
            onValueChange={(nextFrom) => {
              setFrom(nextFrom);
              emitIfValid(nextFrom, to);
            }}
          />
        </div>
        <div className="block min-w-0">
          <label
            className="mb-1 block text-xs font-medium text-gray-500 dark:text-gray-400"
            htmlFor="dashboard-insight-to-date"
          >
            To
          </label>
          <DatePicker
            id="dashboard-insight-to-date"
            value={to}
            minDate={from || undefined}
            ariaLabel="To date"
            className={dateInputClass}
            onValueChange={(nextTo) => {
              setTo(nextTo);
              emitIfValid(from, nextTo);
            }}
          />
        </div>
      </div>
    </div>
  );
}
