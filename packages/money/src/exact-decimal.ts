/**
 * Exact decimal arithmetic for the I3 money check (plan I3: money values are
 * compared and summed "with one exact-decimal library", never with $sum,
 * $toDecimal, float8 SUM or float8::numeric).
 *
 * A value is a BigInt coefficient and a scale: units * 10^-scale. Every value
 * this module returns is normalized (no trailing zero in `units` while scale
 * is above 0, and zero is { units: 0n, scale: 0 }), so two values are equal
 * exactly when their fields are. No operation rounds and none goes through a
 * binary float: '0.1' + '0.2' is '0.3', and '0.30000000000000004' differs from
 * '0.300000000000000044' although both texts parse to the same double.
 *
 * Input is plain decimal text only: the canonical text toShortestDecimal
 * writes and the numeric_out text Postgres prints (which keeps trailing
 * fraction zeros, so '1.10' reads as 1.1). An exponent, NaN, the infinities
 * and anything looser are refused. Error messages never include the value.
 */
import { toShortestDecimal } from "./shortest-decimal.ts";

export interface ExactDecimal {
  readonly units: bigint;
  /** Fraction digits: the value is units * 10^-scale. */
  readonly scale: number;
}

export const EXACT_ZERO: ExactDecimal = Object.freeze({ units: 0n, scale: 0 });

const PLAIN_DECIMAL = /^(-?)(\d+)(?:\.(\d+))?$/;
const TEN = 10n;

function normalized(units: bigint, scale: number): ExactDecimal {
  if (units === 0n) return EXACT_ZERO;
  let u = units;
  let s = scale;
  while (s > 0 && u % TEN === 0n) {
    u /= TEN;
    s -= 1;
  }
  return { units: u, scale: s };
}

/** Plain decimal text as an exact value. Throws a RangeError for anything else. */
export function parseExactDecimal(text: string): ExactDecimal {
  const match = typeof text === "string" ? PLAIN_DECIMAL.exec(text) : null;
  if (match === null) {
    throw new RangeError("parseExactDecimal: not a plain decimal");
  }
  const [, sign, whole, fraction = ""] = match;
  const magnitude = BigInt(whole! + fraction);
  return normalized(sign === "-" ? -magnitude : magnitude, fraction.length);
}

/** A safe integer or a bigint as an exact value; -0 is 0. */
export function exactFromInteger(value: number | bigint): ExactDecimal {
  if (typeof value === "bigint") return normalized(value, 0);
  if (!Number.isSafeInteger(value)) {
    throw new RangeError("exactFromInteger: not a safe integer");
  }
  return normalized(BigInt(value), 0);
}

/**
 * A double's shortest round-trip decimal as an exact value: 0 for -0 (the
 * sign has no numeric form), null for NaN and the infinities, which have no
 * decimal. A bigint is the raw bit pattern.
 */
export function exactFromDouble(value: number | bigint): ExactDecimal | null {
  const { text } = toShortestDecimal(value);
  return text === null ? null : parseExactDecimal(text);
}

/** `a` and `b` on the larger of their two scales. */
function aligned(a: ExactDecimal, b: ExactDecimal): [bigint, bigint, number] {
  if (a.scale === b.scale) return [a.units, b.units, a.scale];
  if (a.scale > b.scale) {
    return [a.units, b.units * TEN ** BigInt(a.scale - b.scale), a.scale];
  }
  return [a.units * TEN ** BigInt(b.scale - a.scale), b.units, b.scale];
}

export function addExact(a: ExactDecimal, b: ExactDecimal): ExactDecimal {
  const [x, y, scale] = aligned(a, b);
  return normalized(x + y, scale);
}

export function subtractExact(a: ExactDecimal, b: ExactDecimal): ExactDecimal {
  const [x, y, scale] = aligned(a, b);
  return normalized(x - y, scale);
}

export function sumExact(values: Iterable<ExactDecimal>): ExactDecimal {
  let total = EXACT_ZERO;
  for (const value of values) total = addExact(total, value);
  return total;
}

export function compareExact(a: ExactDecimal, b: ExactDecimal): -1 | 0 | 1 {
  const [x, y] = aligned(a, b);
  return x < y ? -1 : x > y ? 1 : 0;
}

export function exactEquals(a: ExactDecimal, b: ExactDecimal): boolean {
  return compareExact(a, b) === 0;
}

export function isExactZero(value: ExactDecimal): boolean {
  return value.units === 0n;
}

/** Canonical plain text: no exponent, no trailing fraction zeros, never '-0'. */
export function exactToText(value: ExactDecimal): string {
  const { units, scale } = normalized(value.units, value.scale);
  if (scale === 0) return units.toString();
  const negative = units < 0n;
  const digits = (negative ? -units : units).toString().padStart(scale + 1, "0");
  const point = digits.length - scale;
  return `${negative ? "-" : ""}${digits.slice(0, point)}.${digits.slice(point)}`;
}
