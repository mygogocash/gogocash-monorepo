import { describe, expect, it } from "vitest";

import {
  addExact,
  compareExact,
  EXACT_ZERO,
  exactEquals,
  exactFromDouble,
  exactFromInteger,
  exactToText,
  isExactZero,
  parseExactDecimal,
  subtractExact,
  sumExact,
  toShortestDecimal,
} from "../src/index";

const text = (value: string) => exactToText(parseExactDecimal(value));

describe("parseExactDecimal", () => {
  it("reads the canonical text toShortestDecimal writes and gives it back", () => {
    for (const value of [0.1, 0.1 + 0.2, -12.5, 1e-7, 1e21, 2 ** 60, 5e-324]) {
      const shortest = toShortestDecimal(value).text!;
      expect(text(shortest)).toBe(shortest);
    }
  });

  it("reads the numeric_out text Postgres prints, trailing fraction zeros included", () => {
    expect(text("12.340")).toBe("12.34");
    expect(text("-0.50")).toBe("-0.5");
    expect(text("100")).toBe("100");
    expect(text("0.000")).toBe("0");
    expect(text("-0")).toBe("0");
  });

  it("is exact past 2^53 and past 17 significant digits", () => {
    expect(text("9007199254740993")).toBe("9007199254740993");
    expect(text("123456789012345678901234567890.12345678901234567")).toBe(
      "123456789012345678901234567890.12345678901234567",
    );
    // Both texts parse to the same double, so a float comparison calls them equal.
    expect(Number("0.30000000000000004")).toBe(Number("0.300000000000000044"));
    expect(exactEquals(parseExactDecimal("0.30000000000000004"), parseExactDecimal("0.300000000000000044"))).toBe(false);
  });

  it("refuses an exponent, the specials, an empty string and loose spellings, without echoing them", () => {
    for (const bad of ["1e5", "1E-7", "NaN", "Infinity", "-Infinity", "", " 1", "1 ", "+1", ".5", "5.", "1.2.3", "0x10", "--1"]) {
      expect(() => parseExactDecimal(bad), bad).toThrow(RangeError);
      try {
        parseExactDecimal(`${bad}canary-9`);
      } catch (error) {
        expect((error as Error).message).not.toContain("canary-9");
      }
    }
  });
});

describe("exact arithmetic", () => {
  it("equates 1.10 and 1.1, and orders values exactly", () => {
    expect(exactEquals(parseExactDecimal("1.10"), parseExactDecimal("1.1"))).toBe(true);
    expect(compareExact(parseExactDecimal("0.30000000000000004"), parseExactDecimal("0.3"))).toBe(1);
    expect(compareExact(parseExactDecimal("-2"), parseExactDecimal("-1.999999999999999999"))).toBe(-1);
    expect(compareExact(parseExactDecimal("7"), parseExactDecimal("7.000"))).toBe(0);
  });

  it("sums 0.1 and 0.2 to exactly 0.3, where binary floats drift", () => {
    expect(0.1 + 0.2).not.toBe(0.3);
    expect(exactToText(addExact(parseExactDecimal("0.1"), parseExactDecimal("0.2")))).toBe("0.3");
    let float = 0;
    for (let i = 0; i < 10; i += 1) float += 0.1;
    expect(float).not.toBe(1);
    expect(exactToText(sumExact(Array.from({ length: 10 }, () => parseExactDecimal("0.1"))))).toBe("1");
  });

  it("handles negatives and zero, and never prints -0", () => {
    expect(exactToText(subtractExact(parseExactDecimal("0.1"), parseExactDecimal("0.1")))).toBe("0");
    expect(exactToText(subtractExact(parseExactDecimal("1"), parseExactDecimal("1.25")))).toBe("-0.25");
    expect(exactToText(addExact(parseExactDecimal("-3.5"), parseExactDecimal("3.5")))).toBe("0");
    expect(isExactZero(sumExact([]))).toBe(true);
    expect(isExactZero(parseExactDecimal("0.0001"))).toBe(false);
    expect(exactToText(EXACT_ZERO)).toBe("0");
  });

  it("sums past 2^53 without losing a unit", () => {
    const big = exactFromInteger(2n ** 60n);
    expect(exactToText(addExact(big, exactFromInteger(1)))).toBe("1152921504606846977");
    expect(exactToText(sumExact([parseExactDecimal("9007199254740992"), exactFromInteger(1)]))).toBe("9007199254740993");
  });
});

describe("exactFromInteger and exactFromDouble", () => {
  it("takes a safe integer or a bigint, and refuses anything else", () => {
    expect(exactToText(exactFromInteger(-42))).toBe("-42");
    expect(exactToText(exactFromInteger(-0))).toBe("0");
    expect(exactToText(exactFromInteger(-(2n ** 63n)))).toBe("-9223372036854775808");
    expect(() => exactFromInteger(1.5)).toThrow(RangeError);
    expect(() => exactFromInteger(2 ** 53)).toThrow(RangeError);
    expect(() => exactFromInteger(Number.NaN)).toThrow(RangeError);
  });

  it("is the shortest round-trip decimal of a double, 0 for -0, null for NaN and the infinities", () => {
    expect(exactToText(exactFromDouble(0.1 + 0.2)!)).toBe("0.30000000000000004");
    expect(exactToText(exactFromDouble(1e21)!)).toBe("1000000000000000000000");
    expect(exactToText(exactFromDouble(-0)!)).toBe("0");
    expect(exactToText(exactFromDouble(0x3ff8000000000000n)!)).toBe("1.5");
    expect(exactFromDouble(Number.NaN)).toBeNull();
    expect(exactFromDouble(0x7ff8000000000001n)).toBeNull();
    expect(exactFromDouble(Number.POSITIVE_INFINITY)).toBeNull();
    expect(exactFromDouble(Number.NEGATIVE_INFINITY)).toBeNull();
  });
});
