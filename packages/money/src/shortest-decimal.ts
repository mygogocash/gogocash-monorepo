/**
 * Lossless conversion between a stored double and its shortest round-trip
 * decimal text (plan I3: each double is stored as its shortest round-trip
 * decimal in an untyped PG numeric).
 *
 * The digits come from Number.prototype.toString, which ECMA-262 requires to
 * be the fewest digits that parse back to the same double. That text is then
 * rewritten into plain notation, because PG numeric_out never prints an
 * exponent: '1e-7' becomes '0.0000001' and '1e+21' becomes
 * '1000000000000000000000'. The canonical text has no exponent, no '+', no
 * leading zeros, no trailing fraction zeros and never '-0'.
 *
 * -0 has no numeric form: it is reported as 'neg_zero' with text '0', and the
 * caller keeps the sign in a `<field>_neg_zero` column or registers a waiver.
 * NaN and the infinities have no decimal text at all.
 */
import { bitsToF64, classifyF64, type F64Kind } from "./float64.ts";

export interface ShortestDecimal {
  kind: F64Kind;
  /** Canonical plain decimal; '0' for neg_zero; null for NaN and the infinities. */
  text: string | null;
  bits: bigint;
}

const EXPONENT_FORM = /^(-?)(\d)(?:\.(\d+))?e([+-]\d+)$/;
const CANONICAL = /^-?(?:0|[1-9]\d*)(?:\.\d*[1-9])?$/;
const NUMERIC_OUT = /^-?\d+(?:\.\d+)?$/;
const NONZERO_DIGIT = /[1-9]/;

function plainText(value: number): string {
  const shortest = String(value);
  const match = EXPONENT_FORM.exec(shortest);
  if (match === null) return shortest;
  const [, sign, lead, fraction = "", exponent] = match;
  const digits = lead + fraction;
  const point = 1 + Number(exponent);
  if (point <= 0) return `${sign}0.${"0".repeat(-point)}${digits}`;
  if (point >= digits.length) {
    return `${sign}${digits}${"0".repeat(point - digits.length)}`;
  }
  return `${sign}${digits.slice(0, point)}.${digits.slice(point)}`;
}

export function toShortestDecimal(input: number | bigint): ShortestDecimal {
  const { kind, bits } = classifyF64(input);
  if (kind === "finite") {
    const value = typeof input === "number" ? input : bitsToF64(bits);
    return { kind, text: plainText(value), bits };
  }
  return { kind, text: kind === "neg_zero" ? "0" : null, bits };
}

/**
 * The inverse of toShortestDecimal for finite values: accepts only canonical
 * text that is the shortest decimal of the double it parses to, so the bits are
 * identical by construction and any other spelling is refused. Error messages
 * never include the value.
 */
export function decimalToDouble(text: string): number {
  if (!CANONICAL.test(text) || text === "-0") {
    throw new RangeError("decimalToDouble: not a canonical plain decimal");
  }
  const value = Number(text);
  if (
    !Number.isFinite(value) ||
    Object.is(value, -0) ||
    plainText(value) !== text
  ) {
    throw new RangeError(
      "decimalToDouble: not the shortest round-trip decimal of a finite double",
    );
  }
  return value;
}

/**
 * A JS MODEL of PG's numeric::float8, which prints the numeric with numeric_out
 * and parses the text with float8in (strtod). It assumes strtod is correctly
 * rounded, as JS Number() is, and that float8in keeps subnormals but refuses a
 * result that overflows to infinity or underflows to zero. This is not evidence
 * of PG behaviour: real-PG conformance stays unproven until a synthetic
 * postgres:17 check runs.
 */
export function numericTextToFloat8Model(text: string): number {
  if (text === "NaN") return Number.NaN;
  if (text === "Infinity") return Number.POSITIVE_INFINITY;
  if (text === "-Infinity") return Number.NEGATIVE_INFINITY;
  if (!NUMERIC_OUT.test(text)) {
    throw new RangeError("numericTextToFloat8Model: not numeric_out text");
  }
  const value = Number(text);
  if (!Number.isFinite(value) || (value === 0 && NONZERO_DIGIT.test(text))) {
    throw new RangeError(
      "numericTextToFloat8Model: out of range for type double precision",
    );
  }
  return value;
}
