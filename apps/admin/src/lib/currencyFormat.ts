import { cutMoney2, cutMoneyToMinor } from "@gogocash/contracts";

export type MoneyInput = number | string | null | undefined;

/**
 * #3106 (owner decision, 2 October 2026): money is cut, never rounded. An
 * amount is cut to `decimals` places (2 when unset) through the shared satang
 * cut, so 24.958 shows 24.95 and 1,234.567 at 0 places shows 1,234. A currency
 * with more than 2 minor digits (3 for KWD) is shown as it is: those amounts
 * come from whole minor units and there is nothing to cut.
 */
function cutToDecimals(amount: number, decimals: number | undefined): number {
  if (decimals == null || decimals === 2) return cutMoney2(amount);
  if (decimals > 2) return amount;
  const step = 10 ** (2 - Math.max(0, decimals));
  const cut = Math.trunc(cutMoneyToMinor(amount) / step) * step;
  // Never hand back -0: it would print as "-0".
  return cut === 0 ? 0 : cut / 100;
}

/**
 * Format a monetary amount as `"<number> <CODE>"` (currency code as a suffix),
 * e.g. `149 THB`, `1,234.50 USD`. The house style across the admin is the ISO
 * code after the amount — never a symbol (฿/$).
 *
 * The amount is cut, never rounded (#3106): 24.958 shows `24.95 THB`.
 *
 * @param amount   number, numeric string, or nullish
 * @param currency ISO code (uppercased); defaults to THB
 * @param decimals when set, fixes min & max fraction digits; otherwise uses
 *                 locale defaults (integers show no decimals) after a cut to 2
 * @param fallback returned for null/undefined/unparseable amounts
 */
export function formatMoney(
  amount: MoneyInput,
  currency = "THB",
  { decimals, fallback = "N/A" }: { decimals?: number; fallback?: string } = {},
): string {
  const n = typeof amount === "string" ? Number(amount) : amount;
  if (n == null || !Number.isFinite(n)) return fallback;
  const code = (currency || "THB").trim().toUpperCase() || "THB";
  const num = cutToDecimals(n, decimals).toLocaleString(
    "en-US",
    decimals != null
      ? { minimumFractionDigits: decimals, maximumFractionDigits: decimals }
      : {},
  );
  return `${num} ${code}`;
}

/**
 * A bare amount with exactly 2 decimals, cut and never rounded (#3106):
 * 24.958 is `24.95`, 0.1 + 0.2 is `0.30`. For figures printed next to their own
 * currency code. Unreadable input returns `fallback`.
 */
export function formatCutAmount(amount: MoneyInput, fallback = ""): string {
  const n = typeof amount === "string" ? Number(amount) : amount;
  if (n == null || !Number.isFinite(n)) return fallback;
  return cutMoney2(n).toFixed(2);
}
