/**
 * #3097 (founder decision D7): exact decimal arithmetic for Bank of Thailand
 * rate text.
 *
 * BOT publishes every rate as decimal text ("35.0000000"). Reading it with
 * `Number` would add binary error before the USD cross is even taken, so each
 * rate stays a BigInt coefficient and a scale through every step, and a
 * division CUTS its quotient at FX_CROSS_SCALE fraction digits: it never
 * rounds. The only IEEE step is the last one, `exactRateToNumber`, because the
 * rate tables the FX helpers cache and store are `Record<string, number>`.
 * Every rate here is zero or positive.
 */

/** `units / 10^scale`: 35.5 is `{ units: 355n, scale: 1 }`. */
export type ExactRate = {
  readonly units: bigint;
  readonly scale: number;
};

/** Unsigned plain decimal: digits, optionally a point and more digits. */
const PLAIN_DECIMAL = /^(\d+)(?:\.(\d+))?$/;
/** Fraction digits a division keeps: far past ingest's 1e-6 money step. */
const FX_CROSS_SCALE = 18;
/** The quote count in a BOT English currency name: "(100 YEN)", "(1,000 RUPIAH)". */
const QUOTE_UNIT_IN_NAME =
  /\(\s*([0-9]{1,3}(?:,[0-9]{3})+|[1-9][0-9]*)\s+[A-Za-z]/;

function normalized(units: bigint, scale: number): ExactRate {
  let u = units;
  let s = scale;
  while (s > 0 && u % 10n === 0n) {
    u /= 10n;
    s -= 1;
  }
  return { units: u, scale: s };
}

/**
 * Unsigned plain decimal text only ("35.0000000", " 7 "). Signs, exponents,
 * blanks, non-strings and anything else throw RangeError, so junk can never
 * become a rate.
 */
export function parsePlainDecimal(text: string): ExactRate {
  const match =
    typeof text === 'string' ? PLAIN_DECIMAL.exec(text.trim()) : null;
  if (match === null) {
    throw new RangeError('parsePlainDecimal: not a plain decimal');
  }
  const [, whole, fraction = ''] = match;
  return normalized(BigInt(whole + fraction), fraction.length);
}

/** Canonical text: no exponent and no trailing fraction zeros. */
export function exactRateToText(value: ExactRate): string {
  const { units, scale } = normalized(value.units, value.scale);
  if (scale === 0) return units.toString();
  const digits = units.toString().padStart(scale + 1, '0');
  const point = digits.length - scale;
  return `${digits.slice(0, point)}.${digits.slice(point)}`;
}

/** The last step: the double nearest to the exact decimal. */
export function exactRateToNumber(value: ExactRate): number {
  return Number(exactRateToText(value));
}

/**
 * BOT quotes some currencies per 100 or 1,000 units. The count is in the
 * English name ("JAPAN : YEN (100 YEN) (JPY)"), never in `currency_id`; a name
 * with no count, like "USA : DOLLAR (USD)", is per 1 unit.
 */
export function quoteUnitFromCurrencyName(name: string): number {
  const match = QUOTE_UNIT_IN_NAME.exec(name);
  return match ? Number(match[1].replace(/,/g, '')) : 1;
}

/**
 * `a / b`, CUT to FX_CROSS_SCALE fraction digits (never rounded). `a` must not
 * be negative and `b` must be positive; anything else throws RangeError.
 */
export function divideRates(a: ExactRate, b: ExactRate): ExactRate {
  if (b.units <= 0n || a.units < 0n) {
    throw new RangeError('divideRates: needs a >= 0 and b > 0');
  }
  const exponent = FX_CROSS_SCALE + b.scale - a.scale;
  const dividend = exponent >= 0 ? a.units * 10n ** BigInt(exponent) : a.units;
  const divisor = exponent >= 0 ? b.units : b.units * 10n ** BigInt(-exponent);
  // BigInt division truncates; for a >= 0 and b > 0 that is the cut.
  return normalized(dividend / divisor, FX_CROSS_SCALE);
}

/** `1 / rate`, cut like every division. */
export function invertRate(rate: ExactRate): ExactRate {
  return divideRates({ units: 1n, scale: 0 }, rate);
}

/** A rate quoted per `quoteUnit` units, as the rate for one unit (cut). */
export function perUnitRate(rate: ExactRate, quoteUnit: number): ExactRate {
  return divideRates(rate, { units: BigInt(quoteUnit), scale: 0 });
}
