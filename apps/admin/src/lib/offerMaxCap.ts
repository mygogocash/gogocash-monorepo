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

/** Read-only text for the Cashback card: "None" or "50 THB". */
export function formatMaxCap(
  cap: number | null | undefined,
  currency: MaxCapCurrency,
): string {
  return isMaxCapOn(cap)
    ? `${(cap as number).toLocaleString("en-US")} ${currency}`
    : "None";
}
