/**
 * The chosen week lives in the address (#5707 S13): a copied link reproduces
 * it, and Back steps through weeks. The default week (this week so far, else
 * the newest) is never written. An unknown week is ignored, never guessed
 * (no case fold, no trim). This report has no page and no Show.
 *
 * A week change patches the current address, so a key this page does not own
 * stays. `open` is an offer id on the chosen week. A bad `open` is stripped
 * by `useAddressView`; this correction never names it.
 */
import type { UntaggedWeek } from "@/lib/api/untaggedOrdersApi";

import { defaultWeekId, findWeek } from "./untaggedModel";

/** The address key for the chosen week. */
export const WEEK_KEY = "week";

/**
 * The address after choosing `week`. `null` is the default, so the key is
 * omitted. Every other key on the current address stays, including `open`.
 */
export function untaggedWeekHref(week: string | null): string {
  const params = new URLSearchParams(window.location.search);
  if (week === null || week === "") params.delete(WEEK_KEY);
  else params.set(WEEK_KEY, week);
  const query = params.toString();
  const { pathname, hash } = window.location;
  return `${pathname}${query ? `?${query}` : ""}${hash}`;
}

/**
 * `{ week: null }` when `week` is present and is the default or not a week
 * in this report, so the page can drop it. Otherwise nothing to write.
 * Never names `open`.
 */
export function untaggedViewCorrection(
  params: URLSearchParams,
  weeks: readonly UntaggedWeek[],
): { week: null } | undefined {
  if (!params.has(WEEK_KEY)) return undefined;
  const raw = params.get(WEEK_KEY);
  const keep =
    raw !== null &&
    raw !== defaultWeekId(weeks) &&
    findWeek(weeks, raw) !== null;
  return keep ? undefined : { week: null };
}
