/**
 * Exact decimal helpers for BOT mid_rate strings.
 *
 * BOT publishes rates as decimal text. Parsing them with `Number` / `parseFloat`
 * introduces binary float error before any USD cross is derived. Values stay
 * BigInt coefficient + scale until the last mile, when the existing
 * `Record<string, number>` snapshot (and `convertToUSD`) still need a double.
 */

export type ExactRate = {
  readonly units: bigint;
  readonly scale: number;
};

export const EXACT_ZERO: ExactRate = Object.freeze({ units: 0n, scale: 0 });

const PLAIN_DECIMAL = /^(-?)(\d+)(?:\.(\d+))?$/;
const TEN = 10n;
/** Half-up quotient scale for FX crosses — well past ingest's 1e-6 money step. */
export const FX_CROSS_SCALE = 18;

const QUOTE_UNIT_IN_NAME =
  /\(\s*([0-9]{1,3}(?:,[0-9]{3})+|[1-9][0-9]*)\s+[A-Za-z\u0E00-\u0E7F]/;

function normalized(units: bigint, scale: number): ExactRate {
  if (units === 0n) return EXACT_ZERO;
  let u = units;
  let s = scale;
  while (s > 0 && u % TEN === 0n) {
    u /= TEN;
    s -= 1;
  }
  return { units: u, scale: s };
}

/** Plain decimal text only. Exponents, NaN, empty and junk throw RangeError. */
export function parsePlainDecimal(text: string): ExactRate {
  const match = typeof text === 'string' ? PLAIN_DECIMAL.exec(text.trim()) : null;
  if (match === null) {
    throw new RangeError('parsePlainDecimal: not a plain decimal');
  }
  const [, sign, whole, fraction = ''] = match;
  const magnitude = BigInt(whole + fraction);
  return normalized(sign === '-' ? -magnitude : magnitude, fraction.length);
}

export function exactFromInteger(value: number): ExactRate {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError('exactFromInteger: not a safe integer');
  }
  return normalized(BigInt(value), 0);
}

export function isExactZero(value: ExactRate): boolean {
  return value.units === 0n;
}

export function isPositiveRate(value: ExactRate): boolean {
  return value.units > 0n;
}

/** Canonical plain text: no exponent, no trailing fraction zeros, never '-0'. */
export function exactRateToText(value: ExactRate): string {
  const { units, scale } = normalized(value.units, value.scale);
  if (scale === 0) return units.toString();
  const negative = units < 0n;
  const digits = (negative ? -units : units).toString().padStart(scale + 1, '0');
  const point = digits.length - scale;
  return `${negative ? '-' : ''}${digits.slice(0, point)}.${digits.slice(point)}`;
}

/**
 * Last-mile double for the existing snapshot map. The decimal work has already
 * happened; this is the IEEE store `convertToUSD` already multiplies with.
 */
export function exactRateToNumber(value: ExactRate): number {
  const n = Number(exactRateToText(value));
  if (!Number.isFinite(n)) {
    throw new RangeError('exactRateToNumber: not finite');
  }
  return n;
}

/**
 * BOT quotes some currencies per 100 or 1,000 units. The count lives in
 * `currency_name_eng` (e.g. `(100 YEN)`, `(1,000 RUPIAH)`), not in `currency_id`.
 * `(USD)` / `(KHR)` are ISO labels, not quote units.
 */
export function quoteUnitFromCurrencyName(name: string): number {
  const match = QUOTE_UNIT_IN_NAME.exec(String(name ?? ''));
  if (!match) return 1;
  const n = Number(match[1].replace(/,/g, ''));
  if (!Number.isSafeInteger(n) || n <= 0) return 1;
  return n;
}

export function scaleToPerUnit(rate: ExactRate, quoteUnit: number): ExactRate {
  if (quoteUnit === 1) return rate;
  return divideRates(rate, exactFromInteger(quoteUnit));
}

/**
 * `a / b` at `resultScale` fraction digits, half-up. No binary float.
 */
export function divideRates(
  a: ExactRate,
  b: ExactRate,
  resultScale: number = FX_CROSS_SCALE,
): ExactRate {
  if (b.units === 0n) {
    throw new RangeError('divideRates: division by zero');
  }
  if (!Number.isSafeInteger(resultScale) || resultScale < 0) {
    throw new RangeError('divideRates: bad scale');
  }
  const exp = resultScale + b.scale - a.scale;
  let dividend = a.units;
  let divisor = b.units;
  if (exp >= 0) {
    dividend *= TEN ** BigInt(exp);
  } else {
    divisor *= TEN ** BigInt(-exp);
  }
  const negative = dividend < 0n !== divisor < 0n;
  const absDividend = dividend < 0n ? -dividend : dividend;
  const absDivisor = divisor < 0n ? -divisor : divisor;
  const quotient = absDividend / absDivisor;
  const remainder = absDividend % absDivisor;
  const rounded = remainder * 2n >= absDivisor ? quotient + 1n : quotient;
  return normalized(negative ? -rounded : rounded, resultScale);
}

export function invertRate(
  rate: ExactRate,
  resultScale: number = FX_CROSS_SCALE,
): ExactRate {
  return divideRates(exactFromInteger(1), rate, resultScale);
}
