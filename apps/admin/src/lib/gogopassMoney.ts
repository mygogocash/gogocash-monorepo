/**
 * GoGoPass money on the admin console: signed integer minor units (satang for
 * THB) from the API, formatted with integer arithmetic only. A float never
 * becomes money here — anything that is not a safe integer shows the fallback
 * rather than a rounded guess. House style: ISO code as a suffix, no symbol.
 */

const ZERO_DECIMAL = new Set([
  "BIF",
  "CLP",
  "DJF",
  "GNF",
  "ISK",
  "JPY",
  "KMF",
  "KRW",
  "PYG",
  "RWF",
  "UGX",
  "UYI",
  "VND",
  "VUV",
  "XAF",
  "XOF",
  "XPF",
]);

const THREE_DECIMAL = new Set([
  "BHD",
  "IQD",
  "JOD",
  "KWD",
  "LYD",
  "OMR",
  "TND",
]);

function exponentOf(code: string): number {
  if (ZERO_DECIMAL.has(code)) return 0;
  if (THREE_DECIMAL.has(code)) return 3;
  return 2;
}

export function formatMinorUnits(
  minor: number | null | undefined,
  currency: string | null | undefined,
  fallback = "—",
): string {
  if (typeof minor !== "number" || !Number.isSafeInteger(minor)) {
    return fallback;
  }
  const code =
    typeof currency === "string" ? currency.trim().toUpperCase() : "";
  if (!/^[A-Z]{3}$/.test(code)) return fallback;
  const exponent = exponentOf(code);
  const divisor = 10 ** exponent;
  const sign = minor < 0 ? "-" : "";
  const magnitude = Math.abs(minor);
  const fraction = magnitude % divisor;
  // Exact: magnitude - fraction is a multiple of divisor, so this divides clean.
  const whole = (magnitude - fraction) / divisor;
  const wholeText = whole.toLocaleString("en-US");
  const fractionText =
    exponent > 0 ? `.${String(fraction).padStart(exponent, "0")}` : "";
  return `${sign}${wholeText}${fractionText} ${code}`;
}

const STORE_LABELS: Record<string, string> = {
  app_store: "App Store",
  mac_app_store: "Mac App Store",
  play_store: "Google Play",
  stripe: "Web (Stripe)",
  rc_billing: "Web (RevenueCat Billing)",
  promotional: "Promotional",
};

/** The store name an operator recognises; unknown keys stay as sent. */
export function gogopassStoreLabel(store: string | null | undefined): string {
  if (!store) return "—";
  return STORE_LABELS[store] ?? store;
}
