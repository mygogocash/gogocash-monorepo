/**
 * Upsize date-picker rules: schedule the future, not the past.
 *
 * Dates are `YYYY-MM-DD` strings, so plain string comparison orders them.
 */

/** The admin's local calendar day as `YYYY-MM-DD`. */
export function localTodayIso(now: Date): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export interface UpsizePeriodDates {
  startDate: string | null | undefined;
  /** The start date as last saved — kept valid while that upsize is running, so it still shows. */
  savedStartDate: string | null | undefined;
  /** The end date as last saved — tells a running upsize from an ended one. */
  savedEndDate?: string | null | undefined;
}

export interface UpsizeDateBounds {
  startMinDate: string;
  endMinDate: string;
}

/**
 * Which days the two upsize pickers offer.
 *
 * - Start: today onwards. The saved start of an upsize that is running now
 *   (started in the past, not ended) stays valid, or the picker would blank
 *   it. An ended upsize gets no such pass: its old days are not offered again.
 * - Start is never capped by the end date — that cap is what locked an ended
 *   1–14 Nov upsize to 1–14 Nov. A start moved past the end clears the end
 *   instead (see `withUpsizeStartDate`).
 * - End: no earlier than today, and no earlier than the start.
 */
export function upsizeDateBounds(
  period: UpsizePeriodDates,
  todayIso: string,
): UpsizeDateBounds {
  const savedStart = period.savedStartDate || null;
  const savedEnd = period.savedEndDate || null;
  const savedIsRunning = savedEnd === null || savedEnd >= todayIso;
  const startMinDate =
    savedStart && savedStart < todayIso && savedIsRunning
      ? savedStart
      : todayIso;
  const start = period.startDate || null;
  const endMinDate = start && start > todayIso ? start : todayIso;
  return { startMinDate, endMinDate };
}

/** Set a new start date; an end that now falls before it is cleared. */
export function withUpsizeStartDate<
  T extends {
    upsize_start_date?: string | null;
    upsize_end_date?: string | null;
  },
>(period: T, nextStart: string): T {
  const start = nextStart || null;
  const end = period.upsize_end_date ?? null;
  return {
    ...period,
    upsize_start_date: start,
    upsize_end_date: start && end && end < start ? null : end,
  };
}
