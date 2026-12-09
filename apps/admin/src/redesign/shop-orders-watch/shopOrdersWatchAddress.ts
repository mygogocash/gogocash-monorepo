/**
 * The shown run and the list's view live in the address (#5707 S13), so a
 * copied link reproduces them and Back steps through days. `day` is a Bangkok
 * day (yyyy-mm-dd); without it the newest run shows. `show=all` lists every
 * judged shop; without it only the flagged shops and near misses show.
 */
import type { ShopsShown } from "./shopOrdersWatchModel";

const DAY_KEY = "day";
export const SHOW_KEY = "show";

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** True for a real calendar day: 2026-02-30 and 2026-13-01 are not. */
function isCalendarDay(day: string): boolean {
  const [year, month, date] = day.split("-").map(Number);
  const utc = new Date(Date.UTC(year, month - 1, date));
  return (
    utc.getUTCFullYear() === year &&
    utc.getUTCMonth() === month - 1 &&
    utc.getUTCDate() === date
  );
}

/** The day the address asks for, or null for the newest run (or a malformed or impossible day). */
export function readDay(params: URLSearchParams): string | null {
  const raw = params.get(DAY_KEY);
  return raw !== null && DAY.test(raw) && isCalendarDay(raw) ? raw : null;
}

export function readShown(params: URLSearchParams): ShopsShown {
  return params.get(SHOW_KEY) === "all" ? "all" : "attention";
}

/**
 * What to drop from the address: a malformed `day`, a `day` that is the
 * newest run (the default is never written), or a `show` other than `all`.
 * Undefined when nothing needs to change.
 */
export function watchViewCorrection(
  params: URLSearchParams,
  newestDay: string | null,
): { day?: null; show?: null } | undefined {
  const patch: { day?: null; show?: null } = {};
  if (params.has(DAY_KEY)) {
    const day = readDay(params);
    if (day === null || (newestDay !== null && day === newestDay)) {
      patch.day = null;
    }
  }
  if (params.has(SHOW_KEY) && params.get(SHOW_KEY) !== "all") {
    patch.show = null;
  }
  return Object.keys(patch).length > 0 ? patch : undefined;
}

/**
 * The address after opening `day`'s run: the newest is the default, so its
 * key is dropped. The list's view goes back to its default with the new run.
 */
export function watchDayHref(day: string, newestDay: string | null): string {
  const params = new URLSearchParams(window.location.search);
  if (day === newestDay) params.delete(DAY_KEY);
  else params.set(DAY_KEY, day);
  params.delete(SHOW_KEY);
  const query = params.toString();
  const { pathname, hash } = window.location;
  return `${pathname}${query ? `?${query}` : ""}${hash}`;
}
