import { describe, expect, it } from "vitest";

import {
  BRAND_CARD_CANONICAL_WIDTH,
  getBrandCardLargeHeight,
  getBrandCardScale,
  getScaledCompactBrandCardMetrics,
  getScaledLargeBrandCardMetrics,
} from "@mobile/components/brandCardMetrics";

describe("brand card chrome scale (#1052)", () => {
  it("getBrandCardScale > given canonical L width > then scale is 1", () => {
    expect(getBrandCardScale("L", BRAND_CARD_CANONICAL_WIDTH.L)).toBe(1);
  });

  it("getBrandCardScale > given canonical S width > then scale is 1", () => {
    expect(getBrandCardScale("S", BRAND_CARD_CANONICAL_WIDTH.S)).toBe(1);
  });

  it("getBrandCardScale > given a wider-than-canonical card > then scale clamps to 1", () => {
    expect(getBrandCardScale("L", 220)).toBe(1);
    expect(getBrandCardScale("S", 180)).toBe(1);
  });

  it("getBrandCardScale > given a very narrow card > then scale clamps to 0.85", () => {
    expect(getBrandCardScale("L", 100)).toBe(0.85);
    expect(getBrandCardScale("S", 100)).toBe(0.85);
  });

  it("getScaledLargeBrandCardMetrics > given canonical width > then matches shipped L chrome", () => {
    const metrics = getScaledLargeBrandCardMetrics(176);

    expect(metrics.scale).toBe(1);
    expect(metrics.padding).toBe(8);
    expect(metrics.heartSize).toBe(28);
    expect(metrics.heartIconSize).toBe(21);
    expect(metrics.titleFontSize).toBe(16);
    expect(metrics.titleLineHeight).toBe(20);
    expect(metrics.cashbackCaptionFontSize).toBe(11);
    expect(metrics.cashbackValueFontSize).toBe(18);
    expect(metrics.couponChipHeight).toBe(20);
    expect(metrics.cardHeight).toBe(getBrandCardLargeHeight(176));
  });

  it("getScaledLargeBrandCardMetrics > given a narrower iPhone-12-ish width > then chrome shrinks vs canonical", () => {
    const atCanonical = getScaledLargeBrandCardMetrics(176);
    const atNarrow = getScaledLargeBrandCardMetrics(158);

    expect(atNarrow.scale).toBeLessThan(1);
    expect(atNarrow.scale).toBeCloseTo(158 / 176, 5);
    expect(atNarrow.padding).toBeLessThan(atCanonical.padding);
    expect(atNarrow.heartSize).toBeLessThan(atCanonical.heartSize);
    expect(atNarrow.heartIconSize).toBeLessThan(atCanonical.heartIconSize);
    expect(atNarrow.titleFontSize).toBeLessThan(atCanonical.titleFontSize);
    expect(atNarrow.cashbackValueFontSize).toBeLessThan(
      atCanonical.cashbackValueFontSize,
    );
    expect(atNarrow.couponChipHeight).toBeLessThan(atCanonical.couponChipHeight);
    expect(atNarrow.cardHeight).toBe(getBrandCardLargeHeight(158));
    expect(atNarrow.cardHeight).toBeLessThan(atCanonical.cardHeight);
    expect(atNarrow.heartHitSlop * 2 + atNarrow.heartSize).toBeGreaterThanOrEqual(
      44,
    );
  });

  it("getBrandCardLargeHeight > given a narrower card > then meta reserve scales with width (not fixed 16/20 type)", () => {
    const at176 = getBrandCardLargeHeight(176);
    const at158 = getBrandCardLargeHeight(158);
    const logoOnlyDelta = 176 - 158;
    expect(at176 - at158).toBeGreaterThan(logoOnlyDelta);
  });

  it("getScaledCompactBrandCardMetrics > given canonical width > then matches shipped S card box", () => {
    expect(getScaledCompactBrandCardMetrics(144)).toEqual(
      expect.objectContaining({
        scale: 1,
        // #1091 — square logo stage: 144 - 2*(padding 8 + border 1).
        logoSquare: 126,
        cardHeight: 185.5,
        titleFontSize: 14,
        cashbackValueFontSize: 16,
        padding: 8,
      }),
    );
  });

  it("getScaledCompactBrandCardMetrics > given a narrower column > then title/cashback/padding scale (not fixed 14/16 meta)", () => {
    const atCanonical = getScaledCompactBrandCardMetrics(144);
    const atNarrow = getScaledCompactBrandCardMetrics(130);

    expect(atNarrow.scale).toBeLessThan(1);
    expect(atNarrow.logoSquare).toBeLessThan(atCanonical.logoSquare);
    expect(atNarrow.titleFontSize).toBeLessThan(atCanonical.titleFontSize);
    expect(atNarrow.cashbackValueFontSize).toBeLessThan(
      atCanonical.cashbackValueFontSize,
    );
    expect(atNarrow.padding).toBeLessThanOrEqual(atCanonical.padding);
    expect(atNarrow.cardHeight).toBeLessThan(atCanonical.cardHeight);
  });
});
