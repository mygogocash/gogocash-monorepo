import {
  adminV2MaxCapCurrency,
  type AdminV2MaxCapCurrency,
} from "@gogocash/contracts";
import { formatMoney } from "@/lib/currencyFormat";

/**
 * #2849: the Create brand form's Max cap is a switch. On = an amount above 0;
 * Off = no shop cap, and the platform-wide safety cap applies (main's rule
 * since #4110: a cap of 0 or none is Off). The form never sends 0.
 */

export type MaxCapCurrency = AdminV2MaxCapCurrency;

/**
 * The cap is checked against the purchase in the money the shop pays in. THB
 * purchases stay THB; every other currency is converted to USD when the
 * purchase comes in, so a non-THB shop's cap is in USD. The one rule the API
 * applies to the upsize Max cap too (#4365, `adminV2MaxCapCurrency`).
 */
export function maxCapCurrency(
  offerCurrency: string | null | undefined,
): MaxCapCurrency {
  return adminV2MaxCapCurrency(offerCurrency);
}

function isMaxCapOn(cap: number): boolean {
  return Number.isFinite(cap) && cap > 0;
}

/**
 * #2849: how every classic screen prints a brand's Max cap. Above 0 is On and
 * prints cut to 2 decimals with the currency it is checked in; 0, below 0,
 * none or unreadable is Off (main's rule since #4110).
 */
export function formatMaxCap(
  value: number | null | undefined,
  capCurrency: MaxCapCurrency | string,
): string {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? formatMoney(value, capCurrency, { decimals: 2 })
    : "Off";
}

/** What Off means: no cap of the shop's own; the platform-wide one applies. */
export const MAX_CAP_OFF_COPY =
  "Off: no shop cap, so the platform-wide safety cap applies.";

/**
 * #4365, review round 5: an upsize Max cap of 0, below 0 or none. The payout
 * then has no upsize cap and the base Max cap applies, so no currency is
 * shown with it.
 */
const UPSIZE_MAX_CAP_NONE_COPY = "No upsize cap, so the Max cap above applies";

/**
 * #4365: how the classic program form prints a saved upsize Max cap. Above 0
 * it is cut to 2 decimals, never rounded (#3106), with the currency it is
 * checked in, as `formatMaxCap` prints the base cap; anything else is
 * UPSIZE_MAX_CAP_NONE_COPY, as the payout reads it.
 */
export function formatUpsizeMaxCap(
  value: number | null | undefined,
  capCurrency: MaxCapCurrency | string,
): string {
  return typeof value === "number" && isMaxCapOn(value)
    ? formatMoney(value, capCurrency, { decimals: 2 })
    : UPSIZE_MAX_CAP_NONE_COPY;
}

/** The refusal when the switch is On without an amount above 0. */
export const MAX_CAP_REQUIRED_MESSAGE =
  "Enter a Max cap above 0, or switch Max cap Off.";

/** Shown when the amount has a comma, the decimal mark on a comma keyboard. */
export const MAX_CAP_USE_DOT_MESSAGE =
  "Use a dot for decimals and no thousands separator, for example 7.5 or 1000.";

/**
 * Whether the amount box may take `text` as typed: up to 7 digits and 2
 * decimals, with commas counted as no digit, so "7,5" and "1,000" are shown
 * as typed. "7." and "" pass so typing and clearing work; "5abc", "1.234",
 * "1e3", "12345678" and "12,345,678" do not.
 */
export function isMaxCapDraft(text: string): boolean {
  return /^(?:\d{0,7}|\d{0,7}\.\d{0,2})$/.test(text.replace(/,/g, ""));
}

/**
 * The cap an On switch saves, or null when the text is not an amount above 0.
 * Strict, unlike parseFloat: "5abc" is null, never 5. Any comma is null too,
 * so a comma is never read as a digit or as a dot.
 */
export function parseMaxCapAmount(text: string): number | null {
  const trimmed = text.trim();
  if (!trimmed || trimmed === "." || maxCapHasComma(trimmed)) return null;
  if (!isMaxCapDraft(trimmed)) return null;
  const cap = Number(trimmed);
  return isMaxCapOn(cap) ? cap : null;
}

/**
 * A comma is shown as typed and never taken as a digit or a dot: not dropped,
 * so "7,5" cannot read as 75, and not turned into a dot, so "1,000" cannot
 * read as 1. While the text has one, the box shows the dot message and Save
 * and Create are refused.
 */
export function maxCapHasComma(text: string): boolean {
  return text.includes(",");
}

/**
 * One typed change to the amount box, shared by both forms: a text that is a
 * valid draft (see isMaxCapDraft) is taken as typed, comma included; anything
 * else keeps `previous`. The dot message follows the text (maxCapHasComma), so
 * a dot, a shorter edit or a clear removes it.
 */
export function takeMaxCapTyped(previous: string, typed: string): string {
  return isMaxCapDraft(typed) ? typed : previous;
}
