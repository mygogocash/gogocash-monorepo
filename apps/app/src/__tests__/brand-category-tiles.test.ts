import { describe, expect, it } from "vitest";

import type { LiveCompactBrandCard } from "@mobile/account/brandCatalogResource";
import {
  BRAND_CATEGORY_TILE_LOGO_COUNT,
  resolveBrandCategoryTiles,
} from "@mobile/screens/home/brandCategoryTiles";

const card = (
  brand: string,
  category: string,
  cashback: string,
  logoUri?: string,
): LiveCompactBrandCard => ({
  brand,
  cashback,
  category,
  href: `/shop/${brand}`,
  logoUri,
  tint: "#123456",
});

const CATALOG: LiveCompactBrandCard[] = [
  card("Traveloka", "Travel", "9.8%", "https://cdn/traveloka.png"),
  card("Agoda", "Travel", "4.9%", "https://cdn/agoda.png"),
  card("Expedia", "Travel", "2.69%", "https://cdn/expedia.png"),
  card("Hotels.com", "Travel", "2.2%", "https://cdn/hotels.png"),
  card("Sephora", "Health & Beauty", "3.9%", "https://cdn/sephora.png"),
  card("Gowabi", "Health & Beauty", "4.9%", "https://cdn/gowabi.png"),
  card("iHerb", "Health & Beauty", "2.45%", "https://cdn/iherb.png"),
  card("Adidas", "Fashion", "2.94%", "https://cdn/adidas.png"),
  card("PUMA", "Fashion", "4.2%", "https://cdn/puma.png"),
  card("LG", "Electronics", "8.4%", "https://cdn/lg.png"),
  card("Xiaomi", "Electronics", "1.96%", "https://cdn/xiaomi.png"),
  card("Klook", "Digital Services", "14%", "https://cdn/klook.png"),
];

describe("brand category tiles", () => {
  it("resolveBrandCategoryTiles > given a catalogue > returns the four curated categories in order", () => {
    expect(resolveBrandCategoryTiles(CATALOG).map((tile) => tile.label)).toEqual([
      "Fashion",
      "Travel",
      "Electronics",
      "Health & Beauty",
    ]);
  });

  it("resolveBrandCategoryTiles > given more brands than fit > caps the logo cluster", () => {
    const travel = resolveBrandCategoryTiles(CATALOG)[1];

    // Travel has four brands; the cluster shows three.
    expect(travel.brandCount).toBe(4);
    expect(travel.logos).toHaveLength(BRAND_CATEGORY_TILE_LOGO_COUNT);
  });

  it("resolveBrandCategoryTiles > given a category > surfaces its highest cashback", () => {
    const tiles = resolveBrandCategoryTiles(CATALOG);

    // Order is Fashion, Travel, Electronics, Health & Beauty (#501).
    expect(tiles[0].topCashback).toBe("4.2%");
    expect(tiles[1].topCashback).toBe("9.8%");
    expect(tiles[2].topCashback).toBe("8.4%");
    expect(tiles[3].topCashback).toBe("4.9%");
  });

  it("resolveBrandCategoryTiles > given a category > links to its category stage", () => {
    const tiles = resolveBrandCategoryTiles(CATALOG);

    expect(tiles[0].href).toBe("/category/Fashion");
    expect(tiles[1].href).toBe("/category/Travel");
  });

  it("resolveBrandCategoryTiles > given fewer brands than slots > pads with blanks instead of stretching", () => {
    // Fashion has two brands in this catalogue. The card must still be a
    // three-cell grid, with the third left blank — one logo stretched across the
    // whole row is not the approved design.
    const fashion = resolveBrandCategoryTiles(CATALOG)[0];

    expect(fashion.logos).toHaveLength(BRAND_CATEGORY_TILE_LOGO_COUNT);
    expect(fashion.logos.filter(Boolean)).toHaveLength(2);
    expect(fashion.logos[2]).toBeNull();
  });

  it("resolveBrandCategoryTiles > given every category > always renders the same slot count", () => {
    for (const tile of resolveBrandCategoryTiles(CATALOG)) {
      expect(tile.logos).toHaveLength(BRAND_CATEGORY_TILE_LOGO_COUNT);
    }
  });

  // Regression: production had 3 Electronics offers out of 115, at catalogue
  // positions 30/39/44 — outside the home grid's 20-offer first page — so the
  // Electronics card silently disappeared with no code change. The four curated
  // tiles are navigation and must not depend on which brands land on page 1.
  it("resolveBrandCategoryTiles > given a category with no brands on the page > still renders its tile", () => {
    const travelOnly = CATALOG.filter((entry) => entry.category === "Travel");
    const tiles = resolveBrandCategoryTiles(travelOnly);

    expect(tiles.map((tile) => tile.label)).toEqual([
      "Fashion",
      "Travel",
      "Electronics",
      "Health & Beauty",
    ]);
    // The empty ones carry no brands, but they are still links to their category.
    const electronics = tiles.find((tile) => tile.id === "electronics")!;
    expect(electronics.brandCount).toBe(0);
    expect(electronics.topCashback).toBe("");
    expect(electronics.href).toBe("/category/Electronics");
    expect(electronics.logos.filter(Boolean)).toHaveLength(0);
  });

  // #3129 — a fixed-amount headline ("USD 17.64") is not a percent, so it must
  // never surface as "17.64%" or outrank a real percent.
  it("resolveBrandCategoryTiles > given a fixed-amount brand card > never reads its amount as a percent", () => {
    const tiles = resolveBrandCategoryTiles([
      card("Express VPN", "Electronics", "USD 17.64"),
      card("Xiaomi", "Electronics", "1.96%"),
      card("Hotel Pass", "Travel", "THB 1,500"),
    ]);

    const electronics = tiles.find((tile) => tile.id === "electronics")!;
    const travel = tiles.find((tile) => tile.id === "travel")!;
    expect(electronics.topCashback).toBe("1.96%");
    expect(travel.topCashback).toBe("");
  });

  // Distinct from the above: no catalogue at all means still loading or a failed
  // fetch, so the section stays hidden instead of flashing four cards.
  it("resolveBrandCategoryTiles > given an empty catalogue > renders nothing", () => {
    expect(resolveBrandCategoryTiles([])).toEqual([]);
  });
});

