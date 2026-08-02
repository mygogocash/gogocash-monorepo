import { describe, expect, it } from "vitest";

import {
  BRAND_CARD_CANONICAL_WIDTH,
  BRAND_CARD_MIN_WIDTH,
} from "@mobile/components/brandCardMetrics";
import {
  getResponsiveHomeLayoutMetrics,
  getShopDirectoryGridMetrics,
} from "@mobile/design/webDesignParity";
import { getCategoryGridMetrics } from "@mobile/screens/categoryDetailGrid";

/**
 * There are two brand cards, and each has a width below which its cashback row
 * clips. Measured with canvas `measureText` in the shipped font (DM Sans):
 *
 *   size "L": "Cashback up to" @11px (80) + row gap (10) + widest value
 *             "2.45%" @18px bold (54) + chrome (18) = 162  → canonical card 158.4
 *   size "S": "Cashback up to" @10px (73) + row gap (4)  + widest value
 *             "2.45%" @16px bold (48) + chrome (18) = 143  → canonical card 144
 *
 * Those sums use CANONICAL type and are therefore conservative — at the floor the
 * card is scaled and the caption scales with it. #1090 widened the caption to
 * "Cashback up to" (+1 space) and the floors did NOT move: at the 140pt S floor
 * the scaled row needs 121.6 of its 122, so it still fits. Raising S to 143 was
 * tried and reverted — `getCategoryGridMetrics` derives its 320px two-column
 * threshold from this constant, so +3 collapsed that breakpoint to one
 * full-bleed card per row.
 *
 * Floors must also stay BELOW their canonical widths, or a card could never scale
 * down at all and every grid would drop a column.
 *
 * A grid may scale a card, but never below its own floor — that is what turned
 * the category pages into a third, illegible design ("Cash…", "C…").
 */
const DESKTOP_VIEWPORT = 1440;

describe("brand card minimum width", () => {
  it("BRAND_CARD_MIN_WIDTH > given the two sizes > matches the measured floors", () => {
    expect(BRAND_CARD_MIN_WIDTH).toEqual({ L: 158, S: 140 });
  });

  it("BRAND_CARD_MIN_WIDTH > given each size > stays under its canonical width", () => {
    // A floor at or above canonical would pin scale to 1 and force every grid to
    // drop a column instead of shrinking the card.
    expect(BRAND_CARD_MIN_WIDTH.L).toBeLessThan(BRAND_CARD_CANONICAL_WIDTH.L);
    expect(BRAND_CARD_MIN_WIDTH.S).toBeLessThan(BRAND_CARD_CANONICAL_WIDTH.S);
  });

  it("category detail > given a desktop grid narrowed by its 280px sidebar > keeps small cards legible", () => {
    // 1100px viewport: the exact case that rendered "Cash… 2.45%".
    const metrics = getCategoryGridMetrics({
      contentWidth: 900,
      isDesktop: true,
      viewportWidth: 1100,
    });

    expect(metrics.cardWidth).toBeGreaterThanOrEqual(BRAND_CARD_MIN_WIDTH.S);
  });

  it("category detail > across desktop content widths > never renders below the small floor", () => {
    for (let contentWidth = 600; contentWidth <= 1440; contentWidth += 20) {
      const { cardWidth, columns } = getCategoryGridMetrics({
        contentWidth,
        isDesktop: true,
        viewportWidth: DESKTOP_VIEWPORT,
      });
      if (columns > 2) {
        expect(cardWidth).toBeGreaterThanOrEqual(BRAND_CARD_MIN_WIDTH.S);
      }
    }
  });

  it("category detail > given a phone grid > uses two compact cards above the S floor", () => {
    const metrics = getCategoryGridMetrics({
      contentWidth: 358,
      isDesktop: false,
      viewportWidth: 390,
    });

    expect(metrics).toMatchObject({ cardSize: "S", columns: 2 });
    expect(metrics.cardWidth).toBeGreaterThanOrEqual(BRAND_CARD_MIN_WIDTH.S);
  });

  it("category detail > given the 320px reflow boundary > keeps two compact cards at the S floor", () => {
    const phoneLayout = getResponsiveHomeLayoutMetrics(320);
    const metrics = getCategoryGridMetrics({
      contentWidth: phoneLayout.contentWidth,
      isDesktop: false,
      viewportWidth: 320,
    });

    expect(metrics).toMatchObject({ cardSize: "S", columns: 2, gap: 8 });
    expect(metrics.cardWidth).toBe(BRAND_CARD_MIN_WIDTH.S);
  });

  it("category detail > given a viewport too narrow for two legible cards > falls back to one compact card", () => {
    const phoneLayout = getResponsiveHomeLayoutMetrics(280);
    const metrics = getCategoryGridMetrics({
      contentWidth: phoneLayout.contentWidth,
      isDesktop: false,
      viewportWidth: 280,
    });

    expect(metrics).toMatchObject({ cardSize: "S", columns: 1 });
    expect(metrics.cardWidth).toBeGreaterThanOrEqual(BRAND_CARD_MIN_WIDTH.S);
  });

  it("category detail > given a tablet grid > keeps large cards above the L floor", () => {
    const metrics = getCategoryGridMetrics({
      contentWidth: 720,
      isDesktop: false,
      viewportWidth: 768,
    });

    expect(metrics).toMatchObject({ cardSize: "L", columns: 4 });
    expect(metrics.cardWidth).toBeGreaterThanOrEqual(BRAND_CARD_MIN_WIDTH.L);
  });

  it("shop directory > given size L > uses the taller L floor, not the S one", () => {
    const { cardWidth } = getShopDirectoryGridMetrics({
      contentWidth: 588,
      viewportWidth: DESKTOP_VIEWPORT,
    });

    expect(cardWidth).toBeGreaterThanOrEqual(BRAND_CARD_MIN_WIDTH.L);
  });

  it("explore-other-shops rail > given size S > may pack tighter than an L grid", () => {
    // Same helper, smaller card: an S grid must not be forced to the L floor.
    const asSmall = getShopDirectoryGridMetrics({
      contentWidth: 588,
      viewportWidth: DESKTOP_VIEWPORT,
      cardSize: "S",
    });

    expect(asSmall.cardWidth).toBeGreaterThanOrEqual(BRAND_CARD_MIN_WIDTH.S);
    expect(asSmall.columns).toBeGreaterThanOrEqual(
      getShopDirectoryGridMetrics({ contentWidth: 588, viewportWidth: DESKTOP_VIEWPORT }).columns,
    );
  });
});
