import { describe, expect, it } from "vitest";

import {
  fitBrandCardColumns,
  getScaledCompactBrandCardMetrics,
  getScaledLargeBrandCardMetrics,
} from "@mobile/components/brandCardMetrics";
import { getCategoryGridMetrics } from "@mobile/screens/categoryDetailGrid";

/**
 * #1091 — brand cards rendered at inconsistent logo sizes across pages on the
 * same display: "Popular brands" (search, size S) showed a 117pt logo where
 * "Top Brands" (home, size L) showed 158pt at the same card width, because the S
 * logo stage came from a fixed canonical height supplied by each caller.
 *
 * The invariant these tests pin: card geometry is a pure function of card width,
 * and the logo stage is that card's inner content box, square.
 */

/** Phone widths the founder tests on, plus the tablet edge. */
const DISPLAY_WIDTHS = [360, 375, 390, 393, 402, 430, 768];

/** Screen padding both the search grid and the home grid subtract. */
const CONTENT_INSET = 32;

/**
 * L and S keep the distinct canonical widths #1052 calibrated their typography
 * against (176 / 144), so between those widths L is still scaling its padding
 * down (7pt) while S sits at full padding (8pt) — a 2pt logo delta at the same
 * card width. That is padding rounding, not the per-surface divergence #1091
 * reported (117pt vs 158pt at the same width).
 */
const CHROME_ROUNDING_TOLERANCE = 2;

/** The logo must actually fill its card — the visible property in the report. */
const MIN_LOGO_SHARE_OF_CARD = 0.87;

describe("brand card logo parity across surfaces (#1091)", () => {
  it("given the same card width > then S and L stage the same square logo", () => {
    for (const cardWidth of [140, 144, 158, 176, 185, 200]) {
      const large = getScaledLargeBrandCardMetrics(cardWidth);
      const compact = getScaledCompactBrandCardMetrics(cardWidth);

      expect(
        Math.abs(compact.logoSquare - large.logoSquare),
      ).toBeLessThanOrEqual(CHROME_ROUNDING_TOLERANCE);
      expect(compact.logoSquare / cardWidth).toBeGreaterThanOrEqual(
        MIN_LOGO_SHARE_OF_CARD,
      );
      expect(large.logoSquare / cardWidth).toBeGreaterThanOrEqual(
        MIN_LOGO_SHARE_OF_CARD,
      );
    }
  });

  it("given any card width > then the logo stage is the inner content box (1:1)", () => {
    for (const cardWidth of [130, 144, 176, 210, 260]) {
      const large = getScaledLargeBrandCardMetrics(cardWidth);
      const compact = getScaledCompactBrandCardMetrics(cardWidth);

      expect(large.logoSquare).toBe(
        cardWidth - (large.padding + large.border) * 2,
      );
      expect(compact.logoSquare).toBe(
        cardWidth - (compact.padding + compact.border) * 2,
      );
    }
  });

  it("given a wider card > then the logo grows with it (no local cap)", () => {
    const at144 = getScaledCompactBrandCardMetrics(144);
    const at176 = getScaledCompactBrandCardMetrics(176);
    const at210 = getScaledCompactBrandCardMetrics(210);

    expect(at176.logoSquare).toBeGreaterThan(at144.logoSquare);
    expect(at210.logoSquare).toBeGreaterThan(at176.logoSquare);
    // The old search cap froze the stage at 132pt from ~150pt of card width up.
    expect(at176.logoSquare).toBeGreaterThan(132);
  });

  it("given each display width > then the search and home two-up grids agree on logo size", () => {
    for (const displayWidth of DISPLAY_WIDTHS) {
      const contentWidth = displayWidth - CONTENT_INSET;
      const { cardWidth } = fitBrandCardColumns({
        contentWidth,
        gap: 8,
        maxColumns: 2,
        size: "S",
      });

      const searchLogo = getScaledCompactBrandCardMetrics(cardWidth).logoSquare;
      const homeLogo = getScaledLargeBrandCardMetrics(cardWidth).logoSquare;

      expect(Math.abs(searchLogo - homeLogo)).toBeLessThanOrEqual(
        CHROME_ROUNDING_TOLERANCE,
      );
      expect(searchLogo / cardWidth).toBeGreaterThanOrEqual(
        MIN_LOGO_SHARE_OF_CARD,
      );
      expect(searchLogo).toBeLessThan(cardWidth);
    }
  });

  it("given a phone category grid > then its compact card height covers its own box", () => {
    const phone = getCategoryGridMetrics({
      contentWidth: 358,
      isDesktop: false,
      viewportWidth: 390,
    });
    const metrics = getScaledCompactBrandCardMetrics(phone.cardWidth);

    // Chrome + square logo + both container gaps + both text line boxes: the S
    // card box is now accounted exactly rather than via a slack constant.
    expect(phone.cardHeight).toBe(
      (metrics.padding + metrics.border) * 2 +
        metrics.logoSquare +
        metrics.metaGap * 2 +
        metrics.titleLineHeight +
        metrics.cashbackValueLineHeight,
    );
  });

  it("given the card height > then it always exceeds the logo stage plus chrome", () => {
    for (const cardWidth of [130, 144, 176, 210]) {
      const compact = getScaledCompactBrandCardMetrics(cardWidth);
      const large = getScaledLargeBrandCardMetrics(cardWidth);

      expect(compact.cardHeight).toBeGreaterThan(
        compact.logoSquare + (compact.padding + compact.border) * 2,
      );
      expect(large.cardHeight).toBeGreaterThan(
        large.logoSquare + (large.padding + large.border) * 2,
      );
    }
  });
});
