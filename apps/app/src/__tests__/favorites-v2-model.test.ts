import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  buildBandGlyphGrid,
  FAVORITES_V2_BAND_BODY,
  FAVORITES_V2_PATTERN,
  favoriteOfferIdFor,
  favoritesV2BandHeight,
  filterSavedBrands,
  isSavedListLoading,
  resolveSavedBrands,
  resolveSavedListState,
  toFavoriteShopStore,
  type FavoriteBrandRow,
} from "@mobile/screens/v2/favorite/favoritesV2Model";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const read = (relative: string) => fs.readFileSync(path.resolve(testDir, "..", relative), "utf8");

function row(overrides: Partial<FavoriteBrandRow> & { id: string; name: string }): FavoriteBrandRow {
  return {
    category: "Fashion",
    cashback: "5%",
    href: `/shop/${overrides.id}`,
    ...overrides,
  };
}

const shopee = row({ id: "offer-shopee", name: "Shopee", category: "Marketplace", cashback: "3.5%" });
const lazada = row({ id: "offer-lazada", name: "Lazada", category: "Marketplace" });
const agoda = row({ id: "offer-agoda", name: "Agoda", category: "Travel" });

describe("/favorite v2 — saved brands source (#1414 rule)", () => {
  it("given the server favorites list > then it is the list, even for brands outside the catalog page", () => {
    const saved = resolveSavedBrands({
      favoriteBrands: [shopee, lazada],
      catalogBrands: [agoda],
      favoriteIds: ["offer-shopee", "offer-lazada"],
    });
    expect(saved.map((brand) => brand.name)).toEqual(["Shopee", "Lazada"]);
  });

  it("given no server list (fixtures) > then it is the catalog intersected with the saved ids", () => {
    const saved = resolveSavedBrands({
      favoriteBrands: null,
      catalogBrands: [shopee, lazada, agoda],
      favoriteIds: ["offer-agoda", "offer-shopee"],
    });
    expect(saved.map((brand) => brand.name)).toEqual(["Shopee", "Agoda"]);
  });

  it("given a heart un-tapped after the server fetch > then that row leaves the list live", () => {
    const saved = resolveSavedBrands({
      favoriteBrands: [shopee, lazada],
      catalogBrands: [],
      favoriteIds: ["offer-lazada"],
    });
    expect(saved.map((brand) => brand.name)).toEqual(["Lazada"]);
  });

  it("given a duplicated server row > then it renders once (stable React keys)", () => {
    const saved = resolveSavedBrands({
      favoriteBrands: [shopee, shopee],
      catalogBrands: [],
      favoriteIds: ["offer-shopee"],
    });
    expect(saved).toHaveLength(1);
  });

  it("resolves the toggled id exactly like the row heart does", () => {
    expect(favoriteOfferIdFor(shopee)).toBe("offer-shopee");
    expect(favoriteOfferIdFor({ id: "", href: "/shop/abc", name: "X" })).toBe("abc");
  });
});

describe("/favorite v2 — search and list state", () => {
  it("filters by name and category, case-insensitive, and by the translated category", () => {
    const brands = [shopee, lazada, agoda];
    expect(filterSavedBrands(brands, "  SHOP ").map((b) => b.name)).toEqual(["Shopee"]);
    expect(filterSavedBrands(brands, "travel").map((b) => b.name)).toEqual(["Agoda"]);
    expect(filterSavedBrands(brands, "").map((b) => b.name)).toEqual(["Shopee", "Lazada", "Agoda"]);
    const thai = (english: string) => (english === "Travel" ? "ท่องเที่ยว" : english);
    expect(filterSavedBrands(brands, "ท่องเที่ยว", thai).map((b) => b.name)).toEqual(["Agoda"]);
  });

  it("answers 'no match' only for a search that narrowed a non-empty list (#1864)", () => {
    expect(resolveSavedListState({ loading: true, savedCount: 3, visibleCount: 3 })).toBe("loading");
    expect(resolveSavedListState({ loading: false, savedCount: 0, visibleCount: 0 })).toBe("empty");
    expect(resolveSavedListState({ loading: false, savedCount: 2, visibleCount: 0 })).toBe("noMatch");
    expect(resolveSavedListState({ loading: false, savedCount: 2, visibleCount: 1 })).toBe("list");
  });

  it("waits for the server list only when a backend is actually asked", () => {
    expect(
      isSavedListLoading({ favoriteBrands: null, accountDataSource: "backend", apiUrl: "https://api" }),
    ).toBe(true);
    expect(
      isSavedListLoading({ favoriteBrands: [], accountDataSource: "backend", apiUrl: "https://api" }),
    ).toBe(false);
    expect(
      isSavedListLoading({ favoriteBrands: null, accountDataSource: "fixtures", apiUrl: "https://api" }),
    ).toBe(false);
    expect(isSavedListLoading({ favoriteBrands: null, accountDataSource: "backend", apiUrl: "" })).toBe(
      false,
    );
  });
});

describe("/favorite v2 — rows carry only real data", () => {
  it("maps a saved brand onto the kit row without inventing a field", () => {
    const store = toFavoriteShopStore(
      row({ id: "offer-1", name: "Glow", cashback: "0%", logo: "https://cdn/x.png", tint: "#123456" }),
    );
    expect(store).toEqual({
      id: "offer-1",
      brand: "Glow",
      cashback: "0%",
      category: "Fashion",
      href: "/shop/offer-1",
      logoUri: "https://cdn/x.png",
      tint: "#123456",
      showGrabCoupon: undefined,
      expireInDays: null,
    });
  });

  it("gives a fixture row without a tint the catalog's derived monogram ground", () => {
    expect(toFavoriteShopStore(row({ id: "a", name: "Orbit Airways" })).tint).toMatch(/^#[0-9A-F]{6}$/i);
  });
});

describe("/favorite v2 — band geometry", () => {
  it("is safeTop + 136 tall", () => {
    expect(favoritesV2BandHeight(59)).toBe(59 + FAVORITES_V2_BAND_BODY);
    expect(favoritesV2BandHeight(Number.NaN)).toBe(FAVORITES_V2_BAND_BODY);
  });

  it("lays glyphs on a 44dp brick grid tilted ±12°, cycling all four", () => {
    const glyphs = buildBandGlyphGrid({ width: 393, height: 195 });
    expect(glyphs.length).toBeGreaterThan(20);
    expect(new Set(glyphs.map((glyph) => glyph.kind))).toEqual(
      new Set(["heart", "tag", "bag", "ticket"]),
    );
    expect(new Set(glyphs.map((glyph) => Math.abs(glyph.rotate)))).toEqual(
      new Set([FAVORITES_V2_PATTERN.rotate]),
    );
    const firstRow = glyphs.filter((glyph) => glyph.key.startsWith("0-"));
    expect(firstRow[1].x - firstRow[0].x).toBe(FAVORITES_V2_PATTERN.pitch);
    // Covers the whole width, edge to edge.
    expect(Math.min(...glyphs.map((g) => g.x))).toBeLessThanOrEqual(0);
    expect(Math.max(...glyphs.map((g) => g.x + FAVORITES_V2_PATTERN.glyph))).toBeGreaterThanOrEqual(393);
    expect(buildBandGlyphGrid({ width: 0, height: 195 })).toEqual([]);
  });
});

describe("/favorite v2 — source contract", () => {
  const screen = read("screens/v2/favorite/FavoritesV2Screen.tsx");
  const route = read("../app/favorite.tsx");

  it("branches once inside the auth guard and keeps the legacy markers", () => {
    for (const marker of [
      "Redirect",
      "buildProtectedLoginRedirect",
      "if (!ready)",
      'variant="loading"',
      "CustomerFavoriteBrandsScreen",
      "FavoritesV2Screen",
      "useCustomerShellVariant",
    ]) {
      expect(route, marker).toContain(marker);
    }
    // The guard returns before the variant branch renders anything.
    expect(route.indexOf("if (!isAuthed)")).toBeLessThan(route.indexOf("<FavoritesV2Screen"));
  });

  it("keeps the favorites tab-lighting rule and tracks brand opens as 'favorites'", () => {
    expect(screen).toContain("isFavoritesBottomNav(chrome, densityOverride)");
    expect(screen).toContain('activeRouteId={favoritesOwnsBottomNavTab ? "favorite" : "profile"}');
    expect(screen).toContain('sourceSection="favorites"');
    expect(screen).toContain('favoriteSourceSection="favorites"');
  });

  it("never claims visit history (D4: Brands to explore)", () => {
    expect(screen).not.toContain("Recently Visited");
    expect(screen).not.toContain("recentTitle");
    expect(screen).toContain('tc("Brands to explore")');
  });
});
