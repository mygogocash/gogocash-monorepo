import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { mapOfferCatalogToCompactBrandCards } from "@mobile/account/brandCatalogResource";
import {
  orderPopularSearchTerms,
  rankPopularLiveBrandTerms,
  resolveSearchSuggestionItem,
} from "@mobile/account/searchSuggestionResource";
import type { OfferListResponse } from "@mobile/api/catalogTypes";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

function readMobileFile(relativePath: string) {
  return fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

const groceryCatalogPayload: OfferListResponse = {
  page: 1,
  limit: 80,
  total: 1,
  totalPages: 1,
  data: [
    {
      _id: "offer-grocery",
      offer_name_display: "Grocery Galaxy",
      commission_store: "12.5",
      logo: "https://cdn.example/grocery-galaxy.png",
      disabled: false,
      status: "approved",
    },
  ],
};

describe("resolveSearchSuggestionItem", () => {
  it("given backend catalog with logo > returns logoUri for matching term", () => {
    const liveCards = mapOfferCatalogToCompactBrandCards(groceryCatalogPayload);

    expect(
      resolveSearchSuggestionItem("Grocery Galaxy", liveCards, "#EAF3FB"),
    ).toEqual(
      expect.objectContaining({
        brand: "Grocery Galaxy",
        cashback: "12.5%",
        href: "/shop/offer-grocery",
        logoUri: "https://cdn.example/grocery-galaxy.png",
      }),
    );
  });

  it("given fixture popular panel without logo > enriches from promo section cards", () => {
    expect(
      resolveSearchSuggestionItem("Grocery Galaxy", [], "#EAF3FB"),
    ).toEqual(
      expect.objectContaining({
        brand: "Grocery Galaxy",
        cashback: "12.5%",
        logoBackground: "#EAF3FB",
        logoUri: "https://cdn.simpleicons.org/instacart",
      }),
    );
  });

  it("given unknown term > returns initials fallback without logoUri", () => {
    expect(resolveSearchSuggestionItem("Mystery Mart", [], "#CCCCCC")).toEqual({
      brand: "Mystery Mart",
      // Non-live terms have no category; the shared "Others" fallback keeps every
      // trending row two lines (owner call 2026-08-06).
      category: "Others",
      cashback: "",
      href: undefined,
      logoBackground: "#CCCCCC",
      logoText: "MM",
      logoTextColor: "#00CC99",
      logoUri: undefined,
    });
  });
});

describe("search suggestion UI wiring", () => {
  it("SearchSuggestionsGrid > given live catalog cards > then resolves logoUri via helper", () => {
    const gridSource = readMobileFile("src/screens/search/SearchSuggestionsGrid.tsx");

    expect(gridSource).toContain("resolveSearchSuggestionItem");
    expect(gridSource).toContain("liveCards");
    expect(gridSource).toContain("logoUri={item.logoUri}");
    expect(gridSource).not.toContain("function resolveSuggestionItem");
  });

  it("CustomerSearchScreen > given an empty featured endpoint > then live brands feed trending + suggestions (issue #248)", () => {
    // Staging's /offer/search/featured returns {"data":[]}; without the live
    // fallback the screen rendered fixture demo brands (Grocery Galaxy, ...).
    const searchScreen = readMobileFile("src/screens/CustomerSearchScreen.tsx");

    expect(searchScreen).toMatch(/useFeaturedSearchTerms\(\s*liveFallbackTerms\s*\)/);
    expect(searchScreen).toContain("rankPopularLiveBrandTerms(");
    expect(searchScreen).toContain("orderPopularSearchTerms(");
    expect(searchScreen).toContain("home-search-popular-order-v1");
  });

  it("SearchSuggestionsGrid > given a live logo > then the real logo wins over the fallback initials (issue #248)", () => {
    // BrandCard's compact branch suppresses the image whenever logoFallbackText
    // is provided; the grid passed one unconditionally, so live brands rendered
    // as tinted initials even with a valid logo URL.
    const gridSource = readMobileFile("src/screens/search/SearchSuggestionsGrid.tsx");

    expect(gridSource).toContain("logoFallbackText={item.logoUri ? undefined : logoFallbackText}");
  });

  it("SearchSuggestionsGrid > given its own subtitle > then it no longer duplicates the popular-banner sentence (issue #248)", () => {
    const gridSource = readMobileFile("src/screens/search/SearchSuggestionsGrid.tsx");

    expect(gridSource).not.toContain("webHomeSearchPopularPanel.subtitle");
    expect(gridSource).toContain('tc("Explore standout cashback offers.")');
  });

  it("SearchSuggestionsGrid > given wide mobile columns > then it keeps no local logo cap (#1091)", () => {
    const gridSource = readMobileFile("src/screens/search/SearchSuggestionsGrid.tsx");

    // The 132pt cap is what made "Popular brands" logos read smaller than home's
    // "Top Brands" at the same card width. Geometry now comes from card width only.
    expect(gridSource).not.toContain("SEARCH_SUGGESTION_LOGO_MAX_HEIGHT");
    expect(gridSource).not.toContain("logoVisualHeight");
    expect(gridSource).toContain(
      "getScaledCompactBrandCardMetrics(cardWidth).cardHeight",
    );
    expect(gridSource).toContain('cashbackCaption="Cashback up to"');
  });

  // #1126 — Popular brand cards must Link to /shop/[id] on first tap, not
  // commitSearch → intermediate HomeSearchResultRow.
  it("SearchSuggestionsGrid > given a brand card tap (#1126) > then navigates via href, not onSelectTerm", () => {
    const gridSource = readMobileFile("src/screens/search/SearchSuggestionsGrid.tsx");
    const searchScreen = readMobileFile("src/screens/CustomerSearchScreen.tsx");

    expect(gridSource).toContain("href={item.href}");
    expect(gridSource).not.toContain("onPress={() => onSelectTerm");
    expect(gridSource).not.toContain("onSelectTerm");
    expect(searchScreen).not.toMatch(/SearchSuggestionsGrid[\s\S]*?onSelectTerm/);
  });

  it("CustomerSearchScreen > given brand catalog resource > then passes live cards to the grid", () => {
    const searchScreen = readMobileFile("src/screens/CustomerSearchScreen.tsx");

    expect(searchScreen).toContain('resourceId: "brandCatalog"');
    expect(searchScreen).toContain("resolveLiveBrandCards");
    expect(searchScreen).toContain("liveCards=");
  });

  it("HomeSearchPopularPopover > given brand catalog > then resolves popular rows with live logos", () => {
    const popover = readMobileFile("src/screens/home/HomeSearchPopularPopover.tsx");

    expect(popover).toContain("resolveSearchSuggestionItem");
    expect(popover).toContain("liveCards");
  });
});

describe("rankPopularLiveBrandTerms", () => {
  // Staging 2026-07-13: the popular panel's live fallback took the first
  // catalog brands verbatim, which all displayed 0% cashback — a weak
  // "Popular right now" list. Brands with real rates must rank first.
  const card = (brand: string, cashback: string) =>
    ({ brand, cashback, category: "Marketplace", href: "/shop/x", tint: "#EAF3FB" }) as const;

  it("given mixed cashback rates > then higher rates rank first", () => {
    const terms = rankPopularLiveBrandTerms([
      card("King Power", "0%"),
      card("Shopee", "0.29%"),
      card("Lazada", "2.02%"),
      card("KTC Credit Card (TH)", "0%"),
    ]);

    expect(terms).toEqual(["Lazada", "Shopee", "King Power", "KTC Credit Card (TH)"]);
  });

  it("given equal rates > then the catalog order is preserved (stable)", () => {
    const terms = rankPopularLiveBrandTerms([
      card("Alpha", "1.0%"),
      card("Beta", "1.0%"),
      card("Gamma", "1.0%"),
    ]);

    expect(terms).toEqual(["Alpha", "Beta", "Gamma"]);
  });

  it("given unparseable cashback copy > then it ranks as zero instead of crashing", () => {
    const terms = rankPopularLiveBrandTerms([
      card("Mystery", "up to —"),
      card("Shopee", "0.29%"),
    ]);

    expect(terms).toEqual(["Shopee", "Mystery"]);
  });

  // #3129 — a fixed amount is not a percent: "USD 17.64" must not rank as
  // 17.64% (nor "THB 1,500" as 1500%) in "Popular right now" / "Highest cashback".
  it("given fixed-amount cashback (#3129) > then it ranks with the rateless brands, below any real percent", () => {
    const terms = rankPopularLiveBrandTerms([
      card("Express VPN", "USD 17.64"),
      card("Hotel Pass", "THB 1,500"),
      card("Lazada", "1.96%"),
      card("King Power", "0%"),
    ]);

    expect(terms).toEqual([
      "Lazada",
      "Express VPN",
      "Hotel Pass",
      "King Power",
    ]);
  });

  it("the popover ranks its live fallback terms by cashback", () => {
    const popover = readMobileFile("src/screens/home/HomeSearchPopularPopover.tsx");

    expect(popover).toContain("rankPopularLiveBrandTerms(");
    expect(popover).toContain("orderPopularSearchTerms(");
    expect(popover).toContain("home-search-popular-order-v1");
  });
});

describe("orderPopularSearchTerms", () => {
  it("given control > then keeps input order", () => {
    expect(orderPopularSearchTerms(["A", "B", "C"], "control")).toEqual([
      "A",
      "B",
      "C",
    ]);
  });

  it("given test > then reverses popular suggestions without dropping membership", () => {
    expect(orderPopularSearchTerms(["A", "B", "C"], "test")).toEqual([
      "C",
      "B",
      "A",
    ]);
  });

  it("given a single term > then does not reverse", () => {
    expect(orderPopularSearchTerms(["Only"], "test")).toEqual(["Only"]);
  });
});
