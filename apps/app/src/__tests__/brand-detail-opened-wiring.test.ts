import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const sourceRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path: string) => readFileSync(resolve(sourceRoot, path), "utf8");

describe("brand_detail_opened five-source wiring (#1500)", () => {
  it("wires Home rails and banners through source_section=home", () => {
    expect(read("screens/home/TopBrandSection.tsx")).toContain(
      'brandDetailSourceSection="home"',
    );
    expect(read("screens/home/PromoSection.tsx")).toContain(
      'brandDetailSourceSection="home"',
    );
    expect(read("screens/home/HeroBannerLink.tsx")).toContain(
      'sourceSection="home"',
    );
  });

  it("wires Explore directories, category results, promos, and related cards", () => {
    for (const path of [
      "screens/CustomerCategoryDetailScreen.tsx",
      "screens/ExploreOtherShopsSection.tsx",
      "screens/customerShopDetail/ShopExploreRelated.tsx",
      "screens/discovery/CustomerBrandDirectoryScreen.tsx",
    ]) {
      expect(read(path), path).toContain('brandDetailSourceSection="explore"');
    }
    expect(read("screens/discovery/SpecificPageBannerCarousel.tsx")).toContain(
      'sourceSection="explore"',
    );
    expect(read("screens/discovery/ProductDiscoveryCard.tsx")).toContain(
      '<BrandDetailLink href={product.href} sourceSection="explore">',
    );
  });

  it("wires both mobile and desktop search entry points", () => {
    expect(read("screens/search/SearchSuggestionsGrid.tsx")).toContain(
      'brandDetailSourceSection="search"',
    );
    expect(read("screens/home/HomeSearchResultRow.tsx")).toContain(
      'sourceSection="search"',
    );
  });

  it("wires saved-brand cards through source_section=favorites", () => {
    expect(read("screens/CustomerFavoriteBrandsScreen.tsx")).toContain(
      'brandDetailSourceSection="favorites"',
    );
  });

  it("restores Xtra Link navigation and derives source without shop_click", () => {
    const source = read("screens/discovery/CustomerShopDirectoryScreen.tsx");

    expect(source).toContain(
      'brandDetailSourceSection={store.isXtra ? "xtra" : "explore"}',
    );
    expect(source).not.toContain("trackXtraShopClick");
    expect(source).not.toContain("xtraShopClick");
  });
});
