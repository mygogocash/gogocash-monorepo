/**
 * The colour parser under the whole gate.
 *
 * Every contrast assertion in `theme-contract.test.ts` runs through `parseColor`.
 * An unhandled format would not fail as "wrong ratio" — it would throw mid-suite,
 * which is a confusing way to learn that a palette used a notation nobody tested.
 */

import { describe, expect, it } from "vitest";

import {
  composite,
  contrastRatio,
  contrastRatioRounded,
  flatten,
  parseColor,
  relativeLuminance,
  UnparseableColorError,
} from "@admin/theme";

describe("parseColor", () => {
  it("reads 6-digit hex", () => {
    expect(parseColor("#00CC99")).toEqual({ r: 0, g: 204, b: 153, a: 1 });
  });

  it("reads 3-digit hex by doubling each nibble", () => {
    // #fff is why the gate regex is 3-digit-aware; WebFallbackScreen uses it.
    expect(parseColor("#fff")).toEqual({ r: 255, g: 255, b: 255, a: 1 });
    expect(parseColor("#111")).toEqual({ r: 17, g: 17, b: 17, a: 1 });
  });

  it("reads 8-digit hex as colour plus alpha", () => {
    // Checked before the 6-digit branch, since an 8-digit value contains one.
    const parsed = parseColor("#00CC9980");
    expect(parsed.r).toBe(0);
    expect(parsed.g).toBe(204);
    expect(parsed.b).toBe(153);
    expect(parsed.a).toBeCloseTo(0.502, 2);
  });

  it("reads rgb() and rgba()", () => {
    expect(parseColor("rgb(9, 13, 22)")).toEqual({ r: 9, g: 13, b: 22, a: 1 });
    expect(parseColor("rgba(0, 204, 153, 0.16)")).toEqual({
      r: 0,
      g: 204,
      b: 153,
      a: 0.16,
    });
  });

  it("reads the transparent keyword as zero alpha", () => {
    // dayColors.rimHighlight is "transparent" — night carries the rim, day does
    // not, and the gate still has to be able to measure it.
    expect(parseColor("transparent").a).toBe(0);
  });

  it("is whitespace and case tolerant", () => {
    expect(parseColor("  #00cc99  ")).toEqual(parseColor("#00CC99"));
  });

  it("THROWS on an unreadable value rather than defaulting to black", () => {
    // A silent black fallback would make the gate report a passing ratio for a
    // colour it never actually read.
    expect(() => parseColor("chartreuse")).toThrow(UnparseableColorError);
    expect(() => parseColor("")).toThrow(UnparseableColorError);
  });
});

describe("composite and flatten", () => {
  it("returns an opaque colour unchanged", () => {
    const opaque = parseColor("#00CC99");
    expect(composite(opaque, parseColor("#111827"))).toEqual({
      r: 0,
      g: 204,
      b: 153,
      a: 1,
    });
  });

  it("blends a translucent colour onto its surface", () => {
    // 50% white over black is mid grey.
    const blended = composite(parseColor("#FFFFFF80"), parseColor("#000000"));
    expect(blended.r).toBeCloseTo(128, 0);
    expect(blended.a).toBe(1);
  });

  it("flatten returns the opaque colour a tint actually renders as", () => {
    expect(flatten("rgba(255, 255, 255, 0.5)", "#000000")).toBe(
      "rgb(128, 128, 128)",
    );
  });
});

describe("contrastRatio", () => {
  it("is symmetric and bounded by 1 and 21", () => {
    expect(contrastRatioRounded("#FFFFFF", "#000000")).toBe(21);
    expect(contrastRatioRounded("#000000", "#FFFFFF")).toBe(21);
    expect(contrastRatioRounded("#00CC99", "#00CC99")).toBe(1);
  });

  it("composites a translucent FOREGROUND before measuring", () => {
    // A 16% mint fill over a dark card is nearly the card, so the ratio is low.
    // Measuring the raw mint instead would report 8.53 and hide the problem.
    const asRendered = contrastRatio("rgba(0, 204, 153, 0.16)", "#111827");
    const raw = contrastRatio("#00CC99", "#111827");
    expect(asRendered).toBeLessThan(raw);
    expect(asRendered).toBeLessThan(2);
  });

  it("matches the WCAG reference luminance for pure channels", () => {
    expect(relativeLuminance(parseColor("#FFFFFF"))).toBeCloseTo(1, 5);
    expect(relativeLuminance(parseColor("#000000"))).toBeCloseTo(0, 5);
    // Green carries 0.7152 of the coefficient weight.
    expect(relativeLuminance(parseColor("#00FF00"))).toBeCloseTo(0.7152, 4);
  });
});
