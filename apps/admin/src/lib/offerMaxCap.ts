/**
 * #2849: the Create brand form's Max cap is a switch. On = an amount above 0;
 * Off = no shop cap, and the platform-wide safety cap applies (main's rule
 * since #4110: a cap of 0 or none is Off). The form never sends 0.
 */

export type MaxCapCurrency = "THB" | "USD";

/**
 * The cap is checked against the purchase in the money the shop pays in. THB
 * purchases stay THB; every other currency is converted to USD when the
 * purchase comes in, so a non-THB shop's cap is in USD.
 */
export function maxCapCurrency(
  offerCurrency: string | null | undefined,
): MaxCapCurrency {
  const code = String(offerCurrency ?? "")
    .trim()
    .toUpperCase();
  return !code || code === "THB" ? "THB" : "USD";
}

function isMaxCapOn(cap: number): boolean {
  return Number.isFinite(cap) && cap > 0;
}

/** What Off means: no cap of the shop's own; the platform-wide one applies. */
export const MAX_CAP_OFF_COPY =
  "Off: no shop cap, so the platform-wide safety cap applies.";

/** The refusal when the switch is On without an amount above 0. */
export const MAX_CAP_REQUIRED_MESSAGE =
  "Enter a Max cap above 0, or switch Max cap Off.";

/** Shown when the amount has a comma, the decimal mark on a comma keyboard. */
export const MAX_CAP_USE_DOT_MESSAGE = "Use a dot for decimals.";

/**
 * Whether the amount box may take `text` as typed: up to 7 digits and 2
 * decimals. "7." and "" pass so typing and clearing work; "5abc", "1.234",
 * "1e3" and "12345678" do not.
 */
export function isMaxCapDraft(text: string): boolean {
  return /^(?:\d{0,7}|\d{0,7}\.\d{0,2})$/.test(text);
}

/**
 * The cap an On switch saves, or null when the text is not an amount above 0.
 * Strict, unlike parseFloat: "5abc" is null, never 5.
 */
export function parseMaxCapAmount(text: string): number | null {
  const trimmed = text.trim();
  if (!trimmed || trimmed === "." || !isMaxCapDraft(trimmed)) return null;
  const cap = Number(trimmed);
  return isMaxCapOn(cap) ? cap : null;
}

/**
 * A comma is never taken: not dropped, so "7,5" cannot read as 75, and not
 * turned into a dot, so "1,000" cannot read as 1.
 */
export function maxCapHasComma(text: string): boolean {
  return text.includes(",");
}

/**
 * One typed change to the amount box, shared by both forms. `previous` is the
 * text the box holds and `showing` says whether the dot message is up. A comma
 * keeps `previous` and raises the message. While the message is up, an edit
 * that adds digits without a dot is refused too, so "7" then "5" stays "7" and
 * never reads as 75. A dot, a clear or a shorter valid edit is taken and lowers
 * the message.
 */
export function takeMaxCapTyped(
  previous: string,
  typed: string,
  showing: boolean,
): { text: string; showing: boolean } {
  if (maxCapHasComma(typed)) return { text: previous, showing: true };
  if (showing && typed.length > previous.length && !typed.includes(".")) {
    return { text: previous, showing: true };
  }
  if (!isMaxCapDraft(typed)) return { text: previous, showing };
  return { text: typed, showing: false };
}
