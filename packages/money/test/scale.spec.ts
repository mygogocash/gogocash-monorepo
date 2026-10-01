import { describe, expect, it } from "vitest";

import { ASSET_SCALES, classifyAtScale, POINTS_SCALE } from "../src/index";

const inexact = (
  valueScale: number,
  residueMinor: string,
  residueClass: string,
) => ({
  kind: "finite",
  exact: false,
  valueScale,
  residueMinor,
  residueClass,
});
const exact = (valueScale: number) => ({
  kind: "finite",
  exact: true,
  valueScale,
  residueMinor: "0",
  residueClass: null,
});

describe("asset scales", () => {
  it("reuses the audit's THB, USD and stablecoin scales, and points at 0", () => {
    expect(ASSET_SCALES).toEqual({ THB: 2, USD: 6, USDT: 6, USDC: 6, cUSD: 6 });
    expect(POINTS_SCALE).toBe(0);
  });
});

describe("classifyAtScale", () => {
  it("is exact only when the shortest decimal has no more digits than the scale", () => {
    expect(classifyAtScale(12.34, ASSET_SCALES.THB)).toEqual(exact(2));
    expect(classifyAtScale(-12.3, ASSET_SCALES.THB)).toEqual(exact(1));
    expect(classifyAtScale(0.000001, ASSET_SCALES.USD)).toEqual(exact(6));
    expect(classifyAtScale(1500, POINTS_SCALE)).toEqual(exact(0));
    expect(classifyAtScale(0, POINTS_SCALE)).toEqual(exact(0));
  });

  it("registers float drift the audit's tolerance calls in scale", () => {
    // audit-money-precision treats 0.1 + 0.2 as in scale at 2dp (3.6e-15 satang
    // is under its 1e-7 noise floor). I3 does not: its shortest decimal has 17
    // fraction digits, 4e-15 satang past the nearest satang.
    expect(classifyAtScale(0.1 + 0.2, ASSET_SCALES.THB)).toEqual(
      inexact(17, "0.000000000000004", "le_1e_7"),
    );
    expect(classifyAtScale(0x3fd3333333333334n, ASSET_SCALES.THB)).toEqual(
      inexact(17, "0.000000000000004", "le_1e_7"),
    );
  });

  it("measures the residue in minor units, to the nearer integer", () => {
    expect(classifyAtScale(1.2345675, ASSET_SCALES.USD)).toEqual(
      inexact(7, "0.5", "gt_1e_6"),
    );
    expect(classifyAtScale(1.5, POINTS_SCALE)).toEqual(
      inexact(1, "0.5", "gt_1e_6"),
    );
    expect(classifyAtScale(0.0000001, ASSET_SCALES.USD)).toEqual(
      inexact(7, "0.1", "gt_1e_6"),
    );
    expect(classifyAtScale(12.349, ASSET_SCALES.THB)).toEqual(
      inexact(3, "0.1", "gt_1e_6"),
    );
  });

  it("keeps both class boundaries inclusive", () => {
    // 1999.9999999 satang: exactly 1e-7 below 2000 (the audit's double math
    // puts this at 1.00000008e-7, just outside its noise floor).
    expect(classifyAtScale(19.999999999, ASSET_SCALES.THB)).toEqual(
      inexact(9, "0.0000001", "le_1e_7"),
    );
    expect(classifyAtScale(12.3400000011, ASSET_SCALES.THB)).toEqual(
      inexact(10, "0.00000011", "le_1e_6"),
    );
    expect(classifyAtScale(12.340000005, ASSET_SCALES.THB)).toEqual(
      inexact(9, "0.0000005", "le_1e_6"),
    );
    expect(classifyAtScale(1.99999999, ASSET_SCALES.THB)).toEqual(
      inexact(8, "0.000001", "le_1e_6"),
    );
    expect(classifyAtScale(1.999999989, ASSET_SCALES.THB)).toEqual(
      inexact(9, "0.0000011", "gt_1e_6"),
    );
  });

  it("gives a negative value the same residue as its magnitude", () => {
    expect(classifyAtScale(-19.999999999, ASSET_SCALES.THB)).toEqual(
      inexact(9, "0.0000001", "le_1e_7"),
    );
    expect(classifyAtScale(-1.2345675, ASSET_SCALES.USD)).toEqual(
      inexact(7, "0.5", "gt_1e_6"),
    );
  });

  it("handles subnormals and values past 1e21 exactly", () => {
    expect(classifyAtScale(Number.MIN_VALUE, ASSET_SCALES.THB)).toEqual(
      inexact(324, `0.${"0".repeat(321)}5`, "le_1e_7"),
    );
    expect(classifyAtScale(1e21, ASSET_SCALES.THB)).toEqual(exact(0));
    expect(classifyAtScale(Number.MAX_VALUE, POINTS_SCALE)).toEqual(exact(0));
  });

  it("reports -0 as exact but keeps its kind, and gives NaN and infinities no residue", () => {
    expect(classifyAtScale(-0, ASSET_SCALES.THB)).toEqual({
      kind: "neg_zero",
      exact: true,
      valueScale: 0,
      residueMinor: "0",
      residueClass: null,
    });
    for (const [input, kind] of [
      [0x7ff8000000000001n, "nan"],
      [Number.POSITIVE_INFINITY, "pos_inf"],
      [Number.NEGATIVE_INFINITY, "neg_inf"],
    ] as const) {
      expect(classifyAtScale(input, ASSET_SCALES.THB)).toEqual({
        kind,
        exact: false,
        valueScale: null,
        residueMinor: null,
        residueClass: null,
      });
    }
  });

  it("refuses a scale that is not a non-negative integer", () => {
    expect(() => classifyAtScale(1, -1)).toThrow(RangeError);
    expect(() => classifyAtScale(1, 1.5)).toThrow(RangeError);
    expect(() => classifyAtScale(1, Number.NaN)).toThrow(RangeError);
  });
});
