import { describe, expect, it } from "vitest";

import {
  decimalToDouble,
  f64ToBits,
  numericTextToFloat8Model,
  toShortestDecimal,
} from "../src/index";

const SMALLEST_SUBNORMAL_TEXT = `0.${"0".repeat(323)}5`;

describe("toShortestDecimal", () => {
  it("writes the shortest round-trip digits in plain notation", () => {
    expect(toShortestDecimal(0.1 + 0.2)).toEqual({
      kind: "finite",
      text: "0.30000000000000004",
      bits: 0x3fd3333333333334n,
    });
    expect(toShortestDecimal(-12.34).text).toBe("-12.34");
    expect(toShortestDecimal(0).text).toBe("0");
    expect(toShortestDecimal(1e-7).text).toBe("0.0000001");
    expect(toShortestDecimal(-1.5e-10).text).toBe("-0.00000000015");
    expect(toShortestDecimal(1e21).text).toBe("1000000000000000000000");
    expect(toShortestDecimal(1.2345e25).text).toBe(
      "12345000000000000000000000",
    );
    expect(toShortestDecimal(Number.MIN_VALUE).text).toBe(
      SMALLEST_SUBNORMAL_TEXT,
    );
    expect(toShortestDecimal(Number.MAX_VALUE).text).toBe(
      `17976931348623157${"0".repeat(292)}`,
    );
  });

  it("reads bits as authoritative", () => {
    expect(toShortestDecimal(0x3ff0000000000000n)).toEqual({
      kind: "finite",
      text: "1",
      bits: 0x3ff0000000000000n,
    });
  });

  it("reports -0 as neg_zero with the text PG numeric can hold", () => {
    expect(toShortestDecimal(-0)).toEqual({
      kind: "neg_zero",
      text: "0",
      bits: 0x8000000000000000n,
    });
  });

  it("gives NaN and the infinities no decimal text, keeping their bits", () => {
    expect(toShortestDecimal(0x7ff8000000000001n)).toEqual({
      kind: "nan",
      text: null,
      bits: 0x7ff8000000000001n,
    });
    expect(toShortestDecimal(Number.POSITIVE_INFINITY)).toEqual({
      kind: "pos_inf",
      text: null,
      bits: 0x7ff0000000000000n,
    });
    expect(toShortestDecimal(Number.NEGATIVE_INFINITY)).toEqual({
      kind: "neg_inf",
      text: null,
      bits: 0xfff0000000000000n,
    });
  });
});

describe("decimalToDouble", () => {
  it("returns the identical bits for canonical text", () => {
    expect(f64ToBits(decimalToDouble("0.30000000000000004"))).toBe(
      0x3fd3333333333334n,
    );
    expect(f64ToBits(decimalToDouble(SMALLEST_SUBNORMAL_TEXT))).toBe(1n);
    expect(f64ToBits(decimalToDouble("-12.34"))).toBe(f64ToBits(-12.34));
  });

  it.each([
    ["exponent", "1e5"],
    ["plus sign", "+1"],
    ["leading zero", "01"],
    ["bare point", "1."],
    ["missing integer part", ".5"],
    ["trailing fraction zero", "1.50"],
    ["zero with a fraction", "0.0"],
    ["negative zero", "-0"],
    ["empty", ""],
    ["whitespace", " 1"],
    ["NaN", "NaN"],
    ["Infinity", "Infinity"],
    [
      "not the shortest text of its double",
      "0.1000000000000000055511151231257827",
    ],
    ["overflow", `1${"0".repeat(400)}`],
    ["underflow", `0.${"0".repeat(400)}1`],
  ])("refuses %s", (_label, text) => {
    expect(() => decimalToDouble(text)).toThrow(RangeError);
  });
});

// A JS model of PG's numeric::float8 (numeric_out text parsed by float8in),
// not evidence of PG behaviour. Real-PG conformance is SKIPPED until a
// synthetic postgres:17 check runs.
describe("numericTextToFloat8Model (JS model; real-PG conformance SKIPPED)", () => {
  it("parses numeric_out text, including typmod trailing zeros", () => {
    expect(numericTextToFloat8Model("12.340")).toBe(12.34);
    expect(numericTextToFloat8Model("-0.50")).toBe(-0.5);
    expect(f64ToBits(numericTextToFloat8Model(SMALLEST_SUBNORMAL_TEXT))).toBe(
      1n,
    );
  });

  it("maps the PG 14+ numeric specials", () => {
    expect(numericTextToFloat8Model("NaN")).toBeNaN();
    expect(numericTextToFloat8Model("Infinity")).toBe(Number.POSITIVE_INFINITY);
    expect(numericTextToFloat8Model("-Infinity")).toBe(
      Number.NEGATIVE_INFINITY,
    );
  });

  it.each([
    ["exponent (numeric_out never prints one)", "1e5"],
    ["overflow (float8in: out of range)", `1${"0".repeat(400)}`],
    ["underflow (float8in: out of range)", `0.${"0".repeat(400)}1`],
    ["negative underflow", `-0.${"0".repeat(400)}1`],
  ])("refuses %s", (_label, text) => {
    expect(() => numericTextToFloat8Model(text)).toThrow(RangeError);
  });
});
