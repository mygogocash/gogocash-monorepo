import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it, vi } from "vitest";

// homeHelpers statically pulls in homeAssets (real .png + phosphor icons), which
// the node suite cannot parse. Same stub as promo-trending-two-rows.test.ts.
vi.mock("../screens/home/homeAssets", () => ({
  brandLogoAssets: {},
  heroBannerAssets: {},
}));

import {
  BRAND_CARD_MIN_WIDTH,
  getBrandCardLargeHeight,
  getBrandCardScale,
  getScaledLargeBrandCardMetrics,
} from "@mobile/components/brandCardMetrics";
import { getResponsiveHomeLayoutMetrics } from "@mobile/design/webDesignParity";
import { getTopBrandGridMetrics } from "@mobile/screens/home/homeHelpers";

/**
 * Owner call 2026-08-06. Two separate complaints about brand cards "changing on
 * different devices":
 *
 * 1. Phones between 320 and 389pt collapsed the Top Brands grid to ONE card per
 *    row (iPhone SE / 13 mini / most Android), while 390pt and up showed two.
 *    The jump landed in the middle of the common phone range.
 * 2. Past the canonical 176pt card the logo kept growing (it is derived from card
 *    width) while every text size froze, because the scale clamped at 1. A 224pt
 *    card rendered a 202pt logo under 16px type.
 *
 * Fix: the growth ceiling becomes opt-in, and only phones opt in — tablet and
 * desktop keep today's numbers exactly. The 0.85 floor is unchanged in both
 * modes; it is what stops the smallest phones inventing a third illegible design.
 */
const GROW = { growPastCanonical: true } as const;

describe("brand card growth past canonical (phones only)", () => {
  it("scale > given growth off > then a wide card still clamps to 1", () => {
    expect(getBrandCardScale("L", 220)).toBe(1);
    expect(getBrandCardScale("S", 180)).toBe(1);
  });

  it("scale > given growth on > then a wide card scales past 1 by exact ratio", () => {
    expect(getBrandCardScale("L", 220, GROW)).toBeCloseTo(220 / 176, 5);
    // S grows from the SHARED 176 reference, not its own 144 canonical — see
    // BRAND_CARD_GROWTH_REFERENCE. Growing from 144 made the compact card
    // overtake the large card at the same width.
    expect(getBrandCardScale("S", 180, GROW)).toBeCloseTo(180 / 176, 5);
  });

  it("scale > given growth on > then S never shrinks below what it renders today", () => {
    for (const width of [138, 140, 158, 173]) {
      expect(getBrandCardScale("S", width, GROW), `S @${width}`).toBe(
        getBrandCardScale("S", width),
      );
    }
  });

  /**
   * Scoped to widths at or above the L width floor, because that is the narrowest
   * an L card is ever rendered — `fitBrandCardColumns` drops a column rather than
   * go under it. Below the floor the L card is already pinned at scale 0.85 while
   * the S card is still on its own 144 curve, so the two cross by ~0.01px at 140pt.
   * That crossing exists today, is invisible, and describes a card no grid renders.
   */
  it("scale > given any width an L card can render at > then the compact card never overtakes it", () => {
    for (const width of [158, 165, 173, 176, 193, 208, 224, 234, 300]) {
      expect(width).toBeGreaterThanOrEqual(BRAND_CARD_MIN_WIDTH.L);
      const compactType = 14 * getBrandCardScale("S", width, GROW);
      const largeType = 16 * getBrandCardScale("L", width, GROW);
      expect(compactType, `@${width}pt`).toBeLessThanOrEqual(largeType);
    }
  });

  it("scale > given growth on > then the 0.85 floor still holds", () => {
    expect(getBrandCardScale("L", 100, GROW)).toBe(0.85);
    expect(getBrandCardScale("S", 100, GROW)).toBe(0.85);
  });

  it("scale > given growth on at canonical > then it is exactly 1", () => {
    expect(getBrandCardScale("L", 176, GROW)).toBe(1);
  });

  it("L metrics > given a 224pt foldable card with growth > then type and heart grow with it", () => {
    const grown = getScaledLargeBrandCardMetrics(224, GROW);

    expect(grown.scale).toBeCloseTo(224 / 176, 5);
    expect(grown.padding).toBe(10);
    expect(grown.logoSquare).toBe(202);
    expect(grown.titleFontSize).toBe(20.4);
    expect(grown.cashbackCaptionFontSize).toBe(14);
    expect(grown.cashbackValueFontSize).toBe(22.9);
    expect(grown.heartSize).toBe(36);
    expect(grown.cardHeight).toBe(290);
  });

  it("L metrics > given the same width without growth > then today's numbers are untouched", () => {
    const capped = getScaledLargeBrandCardMetrics(224);

    expect(capped.scale).toBe(1);
    expect(capped.padding).toBe(8);
    expect(capped.titleFontSize).toBe(16);
    expect(capped.cashbackValueFontSize).toBe(18);
    expect(capped.heartSize).toBe(28);
  });

  /**
   * The row-height helper and the rendered card must agree. Four surfaces reserve
   * a virtualized row with getBrandCardLargeHeight and then render a BrandCard
   * inside it; if the two disagree the card clips.
   */
  it("row height > given growth on > then it matches the metrics the card renders with", () => {
    for (const width of [158, 176, 193, 208, 224, 234]) {
      expect(getBrandCardLargeHeight(width, GROW), `grown @${width}`).toBe(
        getScaledLargeBrandCardMetrics(width, GROW).cardHeight,
      );
      expect(getBrandCardLargeHeight(width), `capped @${width}`).toBe(
        getScaledLargeBrandCardMetrics(width).cardHeight,
      );
    }
  });

  it("row height > given a wide card > then growth reserves more height than the capped path", () => {
    expect(getBrandCardLargeHeight(224, GROW)).toBeGreaterThan(
      getBrandCardLargeHeight(224),
    );
  });
});

/**
 * Caught in the browser, not by the unit suite: at 224pt every other value had
 * grown but the cashback figure stayed 18px. `brandCashbackLarge` is a static
 * 18px style applied AFTER the scaled fontSize for any L card >= 200pt wide — a
 * floor from when scale could not exceed 1, so 18 was also the ceiling. Left
 * ungated it silently pins the one number that matters most on the card.
 */
describe("wide-card cashback override does not cancel growth", () => {
  const source = readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), "../components/BrandCard.tsx"),
    "utf8",
  );

  it("BrandCard > given a grown card > then the static 18px cashback floor is skipped", () => {
    expect(source).toMatch(/wide\s*&&\s*!props\.scaleWithWidth/);
  });

  it("BrandCard > given the style > then it is applied nowhere else unguarded", () => {
    const uses = source.match(/styles\.brandCashbackLarge/g) ?? [];
    expect(uses).toHaveLength(1);
  });
});

describe("Top Brands grid never collapses to one card on a phone", () => {
  // 320 iPhone SE 1st gen · 360 common Android · 375 SE 2/3 + 13 mini · 390 iPhone 14+
  for (const viewportWidth of [320, 360, 375, 390, 414, 430]) {
    it(`grid > given a ${viewportWidth}pt phone > then two cards per row`, () => {
      const layout = getResponsiveHomeLayoutMetrics(viewportWidth);
      const metrics = getTopBrandGridMetrics(layout);

      expect(metrics.columns).toBe(2);
      expect(metrics.cardWidth).toBeGreaterThan(0);
    });
  }
});
