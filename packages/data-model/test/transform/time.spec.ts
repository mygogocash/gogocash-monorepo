import { describe, expect, it } from "vitest";

import {
  cellToDateMillis,
  dateCell,
  TransformTimeError,
  truncateToMillis,
} from "../../src/transform/time.ts";

// PG17's timestamptz range: MIN_TIMESTAMP -211813488000000000 and
// END_TIMESTAMP 9223371331200000000 (exclusive) count microseconds from
// 2000-01-01; 2000-01-01 is 946684800000 Unix milliseconds.
const PG_EPOCH_MS = 946_684_800_000n;
const PG_MIN_MS = -211_813_488_000_000_000n / 1000n + PG_EPOCH_MS;
const PG_END_MS = 9_223_371_331_200_000_000n / 1000n + PG_EPOCH_MS;

describe("dateCell", () => {
  it("states the range in Unix milliseconds", () => {
    expect(PG_MIN_MS).toBe(-210_866_803_200_000n);
    expect(PG_END_MS).toBe(9_224_318_016_000_000n);
  });

  it("converts milliseconds to epoch microseconds", () => {
    expect(dateCell(0n)).toBe(0n);
    expect(dateCell(1_700_000_000_123n)).toBe(1_700_000_000_123_000n);
    expect(dateCell(-1n)).toBe(-1000n);
  });

  it("keeps both range edges and refuses one step past them", () => {
    expect(dateCell(PG_MIN_MS)).toBe(PG_MIN_MS * 1000n);
    expect(dateCell(PG_MIN_MS - 1n)).toBeNull();
    expect(dateCell(PG_END_MS - 1n)).toBe((PG_END_MS - 1n) * 1000n);
    expect(dateCell(PG_END_MS)).toBeNull();
  });

  it("returns NULL for every int64 date outside timestamptz", () => {
    expect(dateCell(-9_223_372_036_854_775_808n)).toBeNull();
    expect(dateCell(9_223_372_036_854_775_807n)).toBeNull();
  });
});

describe("truncateToMillis", () => {
  it.each([
    [0n, 0n],
    [999n, 0n],
    [1000n, 1000n],
    [1_234_567n, 1_234_000n],
    [-1n, -1000n],
    [-999n, -1000n],
    [-1000n, -1000n],
    [-1001n, -2000n],
    [-1_234_567n, -1_235_000n],
  ])("floors %s us to %s (date_trunc semantics)", (micros, expected) => {
    expect(truncateToMillis(micros)).toBe(expected);
  });
});

describe("cellToDateMillis", () => {
  it("returns whole milliseconds", () => {
    expect(cellToDateMillis(1_234_000n)).toBe(1234n);
    expect(cellToDateMillis(-2000n)).toBe(-2n);
    expect(cellToDateMillis(0n)).toBe(0n);
  });

  it("refuses a sub-millisecond cell without echoing it", () => {
    for (const micros of [1_234_567n, -1n, 1n]) {
      let caught: unknown;
      try {
        cellToDateMillis(micros);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(TransformTimeError);
      expect((caught as TransformTimeError).code).toBe("sub-millisecond");
      expect((caught as Error).message).not.toContain(String(micros));
    }
  });

  it("round-trips a truncated PG-native microsecond time exactly", () => {
    // A small LCG over the whole PG range: PG-native writers keep
    // microseconds, so the law is truncate first, then an exact round trip.
    let state = 0x74696d65n; // "time"
    const span = PG_END_MS * 1000n - PG_MIN_MS * 1000n;
    for (let i = 0; i < 5000; i += 1) {
      state =
        (state * 6364136223846793005n + 1442695040888963407n) &
        ((1n << 64n) - 1n);
      const micros = PG_MIN_MS * 1000n + (state % span);
      const truncated = truncateToMillis(micros);
      expect(truncated <= micros && micros - truncated < 1000n).toBe(true);
      const millis = cellToDateMillis(truncated);
      expect(dateCell(millis), `case ${i}`).toBe(truncated);
      expect(truncateToMillis(truncated)).toBe(truncated);
    }
  });
});
