import { describe, expect, it } from "vitest";

import {
  getBrandCardLargeHeight,
  getScaledLargeBrandCardMetrics,
} from "@mobile/components/brandCardMetrics";

/**
 * Historical browser measurement used a 98.4px L card with *fixed* chrome.
 * #1052 scales chrome with width (clamp ≥0.85), so the reserve is derived from
 * getScaledLargeBrandCardMetrics rather than that fixed snapshot.
 */
const MEASURED_CARD_WIDTH = 98.4;

describe("brand card metrics", () => {
  it("getBrandCardLargeHeight > given a narrow card > matches the scaled chrome formula", () => {
    expect(getBrandCardLargeHeight(MEASURED_CARD_WIDTH)).toBe(
      getScaledLargeBrandCardMetrics(MEASURED_CARD_WIDTH).cardHeight,
    );
  });

  it("getBrandCardLargeHeight > given the unified card > reserves less than the retired bespoke formula", () => {
    // The retired getDirectoryStoreCardHeight was `cardWidth + spacing.sm * 2 + 72`.
    const retiredFormula = MEASURED_CARD_WIDTH + 10 * 2 + 72;

    expect(getBrandCardLargeHeight(MEASURED_CARD_WIDTH)).toBeLessThan(retiredFormula);
  });

  it("getBrandCardLargeHeight > given cards at-or-above canonical > grows ~1:1 from the square logo tile", () => {
    // Scale clamps to 1 at/above 176, so padding/meta stay fixed and width delta ≈ height delta.
    expect(getBrandCardLargeHeight(186) - getBrandCardLargeHeight(176)).toBeCloseTo(10);
  });
});
