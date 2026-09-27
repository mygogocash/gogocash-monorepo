import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * THE BRAND CARD CONTRACT
 *
 * There are exactly two brand card designs, both served by the shared
 * `BrandCard` component:
 *
 *   size "L" (big)   — the default. Square logo tile, optional Grab Coupon chip
 *                      and favourite heart inside the tile, single-line name,
 *                      cashback caption + value row.
 *   size "S" (small) — the same structure at a smaller logo/text scale.
 *
 * No screen may ship its own brand card. Bespoke copies drifted from the shared
 * component before (the shop directory carried an extra "category · shop type"
 * meta line and different padding), which is what this test exists to prevent.
 */
const MOBILE_ROOT = join(process.cwd(), "src");

const read = (relative: string) => readFileSync(join(MOBILE_ROOT, relative), "utf8");

/** Screens that render brand/shop cards must use the shared component. */
const CARD_RENDERING_SCREENS = [
  "screens/discovery/CustomerBrandDirectoryScreen.tsx",
  "screens/discovery/CustomerShopDirectoryScreen.tsx",
];

/**
 * v2 (Gojek-pattern) shop lists and Home's Top Brands: their brand rows, shelf
 * cards and feature cards come only from `components/v2/shops/BrandCardV2.tsx`
 * (ShopRowV2, ShopShelfCard, ShopShelfRail, ShopFeatureCard, ShopFeatureGrid,
 * PromoTag). Legacy screens keep BrandCard; v2 never forks a third design.
 */
const BRAND_CARD_V2 = "components/v2/shops/BrandCardV2.tsx";
const BRAND_CARD_V2_EXPORTS = [
  "ShopRowV2",
  "ShopShelfCard",
  "ShopShelfRail",
  "ShopFeatureCard",
  "ShopFeatureGrid",
  "PromoTag",
];
const V2_SHOP_LIST_DIRS = [
  "screens/v2/shops",
  "screens/v2/category",
  "screens/v2/search",
  "screens/v2/favorite",
];

function v2ShopListFiles(): string[] {
  const found: string[] = [];
  const walk = (relative: string) => {
    const absolute = join(MOBILE_ROOT, relative);
    if (!existsSync(absolute)) return;
    for (const entry of readdirSync(absolute, { withFileTypes: true })) {
      const child = `${relative}/${entry.name}`;
      if (entry.isDirectory()) walk(child);
      else if (/\.tsx?$/.test(entry.name)) found.push(child);
    }
  };
  for (const dir of V2_SHOP_LIST_DIRS) walk(dir);
  return found;
}

/** Home's v2 files (the legacy Home sections keep BrandCard). */
function homeV2Files(): string[] {
  const dir = join(MOBILE_ROOT, "screens/home");
  return readdirSync(dir)
    .filter((name) => /^HomeV2\w*\.tsx?$/.test(name))
    .map((name) => `screens/home/${name}`);
}

/** A local component whose name says it is a brand/shop row, card or tile. */
const LOCAL_BRAND_CARD = /(?:function\s+|const\s+)[A-Z]\w*(?:Shop|Brand)(?:Row|Card|Tile)\w*\s*[(=]/;

/** Bespoke cards that were replaced by the shared BrandCard. */
const RETIRED_CARD_COMPONENTS = [
  "screens/discovery/BrandDirectoryStoreCard.tsx",
  "screens/discovery/ShopDirectoryStoreCard.tsx",
];

describe("brand card single source", () => {
  it("BrandCard > given the design system > offers exactly the big and small sizes", () => {
    const source = read("components/BrandCard.tsx");

    expect(source).toMatch(/size:\s*"L"/);
    expect(source).toMatch(/size:\s*"S"/);
    expect(source).not.toMatch(/size:\s*"(M|XL|XS)"/);
  });

  for (const relative of RETIRED_CARD_COMPONENTS) {
    it(`${relative} > given the shared BrandCard > no longer exists`, () => {
      expect(existsSync(join(MOBILE_ROOT, relative))).toBe(false);
    });
  }

  it("BrandCardV2 > given the v2 shop kit > is the one v2 row/shelf source and links through BrandDetailLink", () => {
    const source = read(BRAND_CARD_V2);

    for (const name of BRAND_CARD_V2_EXPORTS) {
      expect(source, name).toMatch(new RegExp(`export function ${name}\\b`));
    }
    // brand_detail_opened is tracked on every v2 card press.
    expect(source).toContain("<BrandDetailLink");
    expect(source).not.toMatch(/<Link\b/);
  });

  it("v2 shop-list screens > given a brand row or shelf card > render it only through BrandCardV2", () => {
    const offenders: string[] = [];

    for (const relative of v2ShopListFiles()) {
      const source = read(relative);
      if (/<BrandCard\b/.test(source)) offenders.push(`${relative}: legacy <BrandCard>`);
      if (/\bBrandLogoTile\b/.test(source)) offenders.push(`${relative}: bespoke logo tile`);
      if (/<BrandDetailLink\b/.test(source)) offenders.push(`${relative}: bespoke brand link`);
      if (LOCAL_BRAND_CARD.test(source)) {
        offenders.push(`${relative}: local brand card component`);
      }
    }

    expect(offenders).toEqual([]);
  });

  it("Home v2 > given Top Brands > renders the shared BrandCard size L (owner 2026-09-27) and no bespoke brand card", () => {
    // Members asked to keep the previous brand card, so Home's Top Brands uses
    // the shared BrandCard "L" — still the single brand-card source.
    const rail = read("screens/home/HomeV2TopBrandsRail.tsx");
    expect(rail).toContain('import { BrandCard } from "@mobile/components/BrandCard";');
    expect(rail).toMatch(/<BrandCard[\s\S]*?size="L"/);
    expect(rail).not.toMatch(/\bBrandLogoTile\b|<BrandDetailLink\b/);

    // Every other Home v2 file: no legacy BrandCard and no locally defined brand card.
    // (HomeV2PromotionsGrid draws COUPON cards — a logo on a promo creative —
    // not brand cards, so its BrandLogoTile/BrandDetailLink use is not a fork.)
    const offenders: string[] = [];
    for (const relative of homeV2Files()) {
      const source = read(relative);
      if (relative !== "screens/home/HomeV2TopBrandsRail.tsx" && /<BrandCard\b/.test(source)) {
        offenders.push(`${relative}: legacy <BrandCard>`);
      }
      if (LOCAL_BRAND_CARD.test(source)) offenders.push(`${relative}: local brand card component`);
    }
    expect(offenders).toEqual([]);
  });

  for (const relative of CARD_RENDERING_SCREENS) {
    it(`${relative} > given a brand grid > renders the shared BrandCard`, () => {
      const source = read(relative);

      expect(source).toContain("<BrandCard");
      expect(source).not.toMatch(/<(ShopDirectoryStoreCard|BrandDirectoryStoreCard)\b/);
    });
  }
});
