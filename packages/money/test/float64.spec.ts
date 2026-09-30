import { describe, expect, it } from "vitest";

import { bitsToF64, classifyF64, f64ToBits } from "../src/index";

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
