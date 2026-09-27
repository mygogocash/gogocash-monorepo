/**
 * Integer minor-unit money for GoGoPass (satang for THB).
 *
 * Providers and the legacy waiver math hand us IEEE doubles. The conversion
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

export type GoGoPassWaiverMinorUnits = {
  base_fee_minor: number;
  discount_minor: number;
  final_fee_minor: number;
};

/**
 * Expand-phase dual write for a withdrawal-fee waiver redemption: the float
 * fields stay authoritative, and these satang fields are written beside them.
 * Returns null (so the caller writes no satang fields and the backfill audit
 * reports the row) when any amount is negative, unrepresentable in satang, or
 * the three do not satisfy base = discount + final exactly.
 */
export function gogopassWaiverMinorUnits(input: {
  baseFee: number;
  discount: number;
  finalFee: number;
}): GoGoPassWaiverMinorUnits | null {
  const base = toMinorUnits(input.baseFee, 'THB');
  const discount = toMinorUnits(input.discount, 'THB');
  const final = toMinorUnits(input.finalFee, 'THB');
  if (base === null || discount === null || final === null) return null;
  if (base < 0 || discount < 0 || final < 0) return null;
  if (discount + final !== base) return null;
  return {
    base_fee_minor: base,
    discount_minor: discount,
    final_fee_minor: final,
  };
}
