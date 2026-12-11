/**
 * Integer minor-unit money for GoGoPass (satang for THB).
 *
 * Providers hand us IEEE doubles. The conversion
 * reads the double's shortest round-trip decimal (what the provider wrote in
 * JSON, or what the 2dp rounding produced) and never rounds: a value the
 * currency cannot represent returns null, so a bad input is recorded as
 * missing rather than silently turned into a different amount.
 */

const ZERO_DECIMAL_CURRENCIES = new Set([
  'BIF',
  'CLP',
  'DJF',
  'GNF',
  'ISK',
  'JPY',
  'KMF',
  'KRW',
  'PYG',
  'RWF',
  'UGX',
  'UYI',
  'VND',
  'VUV',
  'XAF',
  'XOF',
  'XPF',
]);

const THREE_DECIMAL_CURRENCIES = new Set([
  'BHD',
  'IQD',
  'JOD',
  'KWD',
  'LYD',
  'OMR',
  'TND',
]);

function currencyExponent(code: string): number {
  if (ZERO_DECIMAL_CURRENCIES.has(code)) return 0;
  if (THREE_DECIMAL_CURRENCIES.has(code)) return 3;
  return 2;
}

/** Normalized ISO 4217 code, or null when the value is not one. */
export function normalizeCurrencyCode(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const code = value.trim().toUpperCase();
  return /^[A-Z]{3}$/.test(code) ? code : null;
}

/**
 * Major units (for example 49 THB) to signed integer minor units (4900
 * satang). Refunds keep their negative sign. Returns null for non-finite
 * input, a malformed currency, more precision than the currency has, or a
 * result outside the safe-integer range.
 */
export function toMinorUnits(amount: number, currency: string): number | null {
  if (typeof amount !== 'number' || !Number.isFinite(amount)) return null;
  const code = normalizeCurrencyCode(currency);
  if (!code) return null;
  const exponent = currencyExponent(code);
  const text = Math.abs(amount).toString();
  // Exponent notation only appears for magnitudes no price has.
  if (/e/i.test(text)) return null;
  const [whole, fraction = ''] = text.split('.');
  if (fraction.length > exponent) return null;
  const minor = Number(`${whole}${fraction.padEnd(exponent, '0')}`);
  if (!Number.isSafeInteger(minor)) return null;
  return amount < 0 && minor !== 0 ? -minor : minor;
}

/**
 * #4069 S1d (founder Option A, 11 Dec 2026): integer minor units to normal
 * major units with ISO currency code, cut (truncated toward zero, never
 * rounded) to 2 decimals. Refunds keep their negative sign.
 *
 * - 0-decimal currencies (JPY, VND, KRW): integer major units as-is.
 * - 2-decimal currencies (THB, USD, SGD): exact `priceMinor / 100`.
 * - 3-decimal currencies (KWD, BHD, OMR): third digit is cut toward zero
 *   (`Math.trunc(priceMinor / 10) / 100`), never rounded.
 * Returns null for non-integer input or an invalid/missing currency code.
 */
export function minorToMajorCut2(
  priceMinor: unknown,
  currency: unknown,
): { amount: number; currency: string } | null {
  if (typeof priceMinor !== 'number' || !Number.isSafeInteger(priceMinor)) {
    return null;
  }
  const code = normalizeCurrencyCode(currency);
  if (!code) return null;
  const exponent = currencyExponent(code);
  let amount: number;
  if (exponent === 0) {
    amount = priceMinor;
  } else if (exponent === 2) {
    amount = priceMinor / 100;
  } else {
    amount = Math.trunc(priceMinor / 10) / 100;
  }
  return { amount: Object.is(amount, -0) ? 0 : amount, currency: code };
}
