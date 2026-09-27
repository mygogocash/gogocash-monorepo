/**
 * Max cap is a switch (#2837). On = a positive amount; Off = no shop cap,
 * the global safety limit applies. 0 is never a cap.
 */

export type MaxCapCurrency = "THB" | "USD";

/**
 * The cap is checked against the purchase in the money the shop pays us in.
 * THB purchases stay THB; every other currency is converted to USD when the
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

export function isMaxCapOn(cap: number | null | undefined): boolean {
  return typeof cap === "number" && Number.isFinite(cap) && cap > 0;
}

/**
 * What the Off state means, in the edit card and the Create brand form alike:
 * the shop has no cap of its own. The API then falls back to the legacy
 * platform-wide `FeeRate.max_cap` (not the Fee Structure page's Max cap
 * controls, which the cap maths never reads), so the copy names no control.
 */
export const MAX_CAP_OFF_COPY =
  "Off — no shop cap. A platform-wide safety cap still applies.";

/** The refusal when the switch is On without an amount above 0. */
export const MAX_CAP_REQUIRED_MESSAGE =
  "Enter a Max cap above 0, or switch Max cap Off.";

/**
 * Whether the amount box may take `text` as typed: digits and one dot, up to
 * 2 decimals. "7." and "" pass so typing and clearing work; "5abc", "1.234"
 * and "1e3" do not.
 */
export function isMaxCapDraft(text: string): boolean {
  return /^\d*\.?\d{0,2}$/.test(text);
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

/** Read-only text for the Cashback card: "None" or "50 THB". */
export function formatMaxCap(
  cap: number | null | undefined,
  currency: MaxCapCurrency,
): string {
  return isMaxCapOn(cap)
    ? `${(cap as number).toLocaleString("en-US")} ${currency}`
    : "None";
}
