// BSON Date <-> timestamptz cells (#3025, plan sections 4 and 5).
//
// A BSON Date is an int64 of Unix milliseconds; a timestamptz cell is held
// here as a bigint of Unix microseconds, which is what PG stores (offset from
// 2000-01-01). A Mongo-sourced cell is therefore always a whole millisecond. A
// PG-native writer keeps microseconds, so its value is truncated to the
// millisecond (date_trunc semantics) before it can be written back as a Date;
// the law is truncate first, then an exact round trip.
//
// Errors carry a code only, never the time.

/**
 * PG17's timestamptz range in Unix milliseconds: MIN_TIMESTAMP
 * -211813488000000000 and END_TIMESTAMP 9223371331200000000 (exclusive) in
 * datatype/timestamp.h count microseconds from 2000-01-01.
 */
const PG_MIN_MILLIS = -210_866_803_200_000n;
const PG_END_MILLIS = 9_224_318_016_000_000n;

const MICROS_PER_MILLI = 1000n;

export type TransformTimeErrorCode = "sub-millisecond";

export class TransformTimeError extends Error {
  // A plain field, not a parameter property, so Node's type stripping can run
  // this file directly.
  readonly code: TransformTimeErrorCode;

  constructor(code: TransformTimeErrorCode) {
    super(code);
    this.name = "TransformTimeError";
    this.code = code;
  }
}

/**
 * The timestamptz cell for a BSON Date, in epoch microseconds, or null when
 * the date lies outside PG17's range; the caller keeps such a value in a
 * fidelity column instead.
 */
export function dateCell(ms: bigint): bigint | null {
  if (ms < PG_MIN_MILLIS || ms >= PG_END_MILLIS) return null;
  return ms * MICROS_PER_MILLI;
}

/** `micros` floored to a whole millisecond, toward -infinity. */
export function truncateToMillis(micros: bigint): bigint {
  // bigint division truncates toward zero; step down for a negative remainder.
  const remainder = micros % MICROS_PER_MILLI;
  return remainder < 0n
    ? micros - remainder - MICROS_PER_MILLI
    : micros - remainder;
}

/**
 * The BSON Date milliseconds for a cell. A cell with sub-millisecond digits is
 * refused, never rounded: truncateToMillis is the caller's explicit choice.
 */
export function cellToDateMillis(micros: bigint): bigint {
  if (micros % MICROS_PER_MILLI !== 0n) {
    throw new TransformTimeError("sub-millisecond");
  }
  return micros / MICROS_PER_MILLI;
}
