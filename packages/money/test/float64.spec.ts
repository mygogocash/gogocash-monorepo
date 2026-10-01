import { describe, expect, it } from "vitest";

import {
  ASSET_SCALES,
  bitsToF64,
  classifyAtScale,
  classifyF64,
  f64ToBits,
  toShortestDecimal,
} from "../src/index";

describe("float64 bit access", () => {
  it("reads and writes the IEEE 754 binary64 pattern", () => {
    expect(f64ToBits(1)).toBe(0x3ff0000000000000n);
    expect(f64ToBits(-2)).toBe(0xc000000000000000n);
    expect(f64ToBits(Number.MIN_VALUE)).toBe(1n);
    expect(f64ToBits(-0)).toBe(0x8000000000000000n);
    expect(bitsToF64(0x4000000000000000n)).toBe(2);
    expect(Object.is(bitsToF64(0x8000000000000000n), -0)).toBe(true);
  });

  it("refuses a bigint that is not a 64-bit pattern instead of wrapping it", () => {
    expect(() => bitsToF64(-1n)).toThrow(RangeError);
    expect(() => bitsToF64(1n << 64n)).toThrow(RangeError);
    expect(() => classifyF64(1n << 64n)).toThrow(RangeError);
  });
});

describe("classifyF64", () => {
  it("reports -0 as its own kind, from a number or from bits", () => {
    expect(classifyF64(-0)).toEqual({
      kind: "neg_zero",
      bits: 0x8000000000000000n,
    });
    expect(classifyF64(0x8000000000000000n)).toEqual({
      kind: "neg_zero",
      bits: 0x8000000000000000n,
    });
    expect(classifyF64(0)).toEqual({ kind: "finite", bits: 0n });
  });

  it("keeps the NaN payload when the caller holds the raw bits", () => {
    // A JS number cannot carry a NaN payload, so bits read from the BSON bytes
    // are authoritative and come back unchanged.
    expect(classifyF64(0x7ff8000000000001n)).toEqual({
      kind: "nan",
      bits: 0x7ff8000000000001n,
    });
    expect(classifyF64(0xfff0000000000001n)).toEqual({
      kind: "nan",
      bits: 0xfff0000000000001n,
    });
    expect(classifyF64(Number.NaN).kind).toBe("nan");
  });

  it("reports both infinities by sign", () => {
    expect(classifyF64(Number.POSITIVE_INFINITY)).toEqual({
      kind: "pos_inf",
      bits: 0x7ff0000000000000n,
    });
    expect(classifyF64(0xfff0000000000000n)).toEqual({
      kind: "neg_inf",
      bits: 0xfff0000000000000n,
    });
  });

  it("treats subnormals and the largest finite value as finite", () => {
    expect(classifyF64(1n)).toEqual({ kind: "finite", bits: 1n });
    expect(classifyF64(0x800fffffffffffffn)).toEqual({
      kind: "finite",
      bits: 0x800fffffffffffffn,
    });
    expect(classifyF64(Number.MAX_VALUE)).toEqual({
      kind: "finite",
      bits: 0x7fefffffffffffffn,
    });
  });
});

describe("boundary input type", () => {
  // Census callers read loosely typed Mongo docs. A missing, null or string
  // money field must reach their own counters, never coerce to a double.
  const notNumbers: [string, unknown][] = [
    ["null", null],
    ["undefined", undefined],
    ["empty string", ""],
    ["numeric string", "12.345"],
    ["boolean", true],
    ["valueOf object", { valueOf: () => 1 }],
    ["Number object", Object(1)],
  ];

  it.each(notNumbers)(
    "refuses %s with a TypeError that does not echo it",
    (_label, value) => {
      const input = value as number;
      for (const call of [
        () => classifyF64(input),
        () => f64ToBits(input),
        () => toShortestDecimal(input),
        () => classifyAtScale(input, ASSET_SCALES.THB),
      ]) {
        expect(call).toThrow(TypeError);
        expect(call).not.toThrow(/12\.345/);
      }
    },
  );

  it("refuses bits that are not a bigint instead of converting them", () => {
    for (const value of [1, "1", true, null]) {
      const call = () => bitsToF64(value as unknown as bigint);
      expect(call).toThrow(TypeError);
      expect(call).toThrow(/must be a bigint/);
    }
  });
});
