/**
 * IEEE 754 binary64 bit access for stored money doubles.
 *
 * Every entry point in this package takes `number | bigint`. A bigint is the
 * raw 64-bit pattern (for example read straight from the BSON bytes) and is
 * authoritative: ECMA-262 lets an engine canonicalise NaN whenever a NaN passes
 * through a JS number, so only the bigint form is guaranteed to keep a payload.
 *
 * -0, NaN and the two infinities are never folded into a finite value. Each has
 * its own kind so a caller has to decide what to do with it (plan I3: -0 is
 * counted and either kept or waived per field).
 */

export type F64Kind = "finite" | "neg_zero" | "nan" | "pos_inf" | "neg_inf";

export interface F64Class {
  kind: F64Kind;
  bits: bigint;
}

const view = new DataView(new ArrayBuffer(8));

const U64_LIMIT = 1n << 64n;
const NEG_ZERO_BITS = 0x8000000000000000n;
const EXPONENT_MASK = 0x7ff0000000000000n;
const MANTISSA_MASK = 0x000fffffffffffffn;

// TypeScript types stop nothing at runtime: callers read loosely typed Mongo
// docs, and DataView coerces null, '', true and numeric strings to a double or
// a bigint. Refuse them, without echoing the value, so a missing or string
// money field reaches the caller's own counter instead of passing as exact.
function assertNumber(value: unknown): asserts value is number {
  if (typeof value !== "number") {
    throw new TypeError("float64 input must be a number or a bigint");
  }
}

export function f64ToBits(value: number): bigint {
  assertNumber(value);
  view.setFloat64(0, value);
  return view.getBigUint64(0);
}

function assertBits(bits: bigint): void {
  if (typeof bits !== "bigint") {
    throw new TypeError("float64 bits must be a bigint");
  }
  // DataView would silently wrap anything outside [0, 2^64).
  if (bits < 0n || bits >= U64_LIMIT) {
    throw new RangeError("float64 bits must be an unsigned 64-bit integer");
  }
}

export function bitsToF64(bits: bigint): number {
  assertBits(bits);
  view.setBigUint64(0, bits);
  return view.getFloat64(0);
}

export function classifyF64(input: number | bigint): F64Class {
  let bits: bigint;
  if (typeof input === "bigint") {
    assertBits(input);
    bits = input;
  } else {
    bits = f64ToBits(input);
  }
  return { kind: kindOfBits(bits), bits };
}

function kindOfBits(bits: bigint): F64Kind {
  if ((bits & EXPONENT_MASK) === EXPONENT_MASK) {
    if ((bits & MANTISSA_MASK) !== 0n) return "nan";
    return bits >= NEG_ZERO_BITS ? "neg_inf" : "pos_inf";
  }
  return bits === NEG_ZERO_BITS ? "neg_zero" : "finite";
}
