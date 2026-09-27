import { describe, expect, it } from "vitest";

import { resolveOfferSearchResult } from "@mobile/account/resolveOfferSearchResult";
import type { ResolvedSearchSuggestionItem } from "@mobile/account/searchSuggestionResource";
import type { OfferListResponse } from "@mobile/api/catalogTypes";
import { webHomeSearchPopularPanel } from "@mobile/design/webDesignParity";
import {
  buildSearchCategoryItems,
  featuredTermsFromResponse,
  mapOfferSearchMatchToStore,
  mapSuggestionItemToStore,
  removeRecentSearchLabel,
  resolveSearchPhase,
  resolveSearchSuggestionTerms,
  searchResultCountLabel,
  selectSuggestionRows,
  SEARCH_SUGGESTION_ROW_LIMIT,
  suggestionHeading,
} from "@mobile/screens/v2/search/searchV2Model";

/** English passthrough with {placeholder} filling, like the render-harness useCopy. */
const tc = (english: string, values?: Readonly<Record<string, string | number>>) =>
  values
    ? english.replace(/\{(\w+)\}/g, (token, key: string) =>
        values[key] === undefined ? token : String(values[key]),
      )
    : english;

function offerPayload(overrides: Partial<OfferListResponse> = {}): OfferListResponse {
  return {
    page: 1,
    limit: 20,
    total: 1,
    totalPages: 1,
    data: [
      {
        _id: "offer-klook",
        offer_name_display: "Klook Travel",
        commission_store: "3.5",
        logo: "https://cdn.example/klook.png",
        disabled: false,
        status: "approved",
        categories: "Travel",
        offer_display_tags: { grab_coupon_tag: true },
      } as OfferListResponse["data"][number],
    ],
    ...overrides,
  };
}

describe("resolveOfferSearchResult > v2 row fields (client-only mapper extension)", () => {
  it("given a live search hit > carries category, Grab Coupon, expiry and logo from CatalogBrand", () => {
    const result = resolveOfferSearchResult("klook", "backend", {
      data: offerPayload(),
      isError: false,
      isPending: false,
    });

    expect(result.status).toBe("ready");
    expect(result.matches).toHaveLength(1);
    const [match] = result.matches;
    // Existing fields are unchanged.
    expect(match).toEqual(
      expect.objectContaining({
        brand: "Klook Travel",
        cashback: "3.5%",
        href: "/shop/offer-klook",
        id: "offer-klook",
        logoText: "KL",
        logoTextColor: "#EAF3FB",
      }),
    );
    expect(match.logoUri).toContain("klook");
    // New, optional fields.
    expect(match.category).toBe("Travel");
    expect(match.showGrabCoupon).toBe(true);
    expect(match.expireInDays).toBeNull();
  });

  it("given the server holds more matches than the page > flags hasMore so no count is claimed", () => {
    const truncated = resolveOfferSearchResult("a", "backend", {
      data: offerPayload({ total: 57, totalPages: 3 }),
      isError: false,
      isPending: false,
    });
    const complete = resolveOfferSearchResult("klook", "backend", {
      data: offerPayload(),
      isError: false,
      isPending: false,
    });

    expect(truncated.hasMore).toBe(true);
    expect(complete.hasMore).toBe(false);
  });

  it("given loading or error > keeps the exact legacy shapes", () => {
    expect(
      resolveOfferSearchResult("shopee", "backend", {
        data: undefined,
        isError: false,
        isPending: true,
      }),
    ).toEqual({ matches: [], status: "loading" });
    expect(
      resolveOfferSearchResult("shopee", "backend", {
        data: undefined,
        isError: true,
        isPending: false,
      }),
    ).toEqual({ matches: [], status: "error" });
  });
});

describe("resolveSearchSuggestionTerms > heading source (Decision D5)", () => {
  it("given admin featured terms > source is featured and the terms are the curated list", () => {
    const result = resolveSearchSuggestionTerms({
      allowFixtureFallback: false,
      backendTerms: ["Shopee", "Lazada", "shopee"],
      fallbackTerms: ["Klook", "Agoda"],
    });
    expect(result).toEqual({ source: "featured", terms: ["Shopee", "Lazada"] });
  });

  it("given an empty admin list > falls back to the cashback ranking and says so", () => {
    const result = resolveSearchSuggestionTerms({
      allowFixtureFallback: false,
      backendTerms: [],
      fallbackTerms: ["A", "B", "C", "D", "E", "F", "G"],
    });
    expect(result.source).toBe("cashbackRank");
    expect(result.terms).toEqual(
      ["A", "B", "C", "D", "E", "F", "G"].slice(0, webHomeSearchPopularPanel.items.length),
    );
  });

  it("given a failed admin request (null) and a live catalog > is the cashback ranking", () => {
    expect(
      resolveSearchSuggestionTerms({
        allowFixtureFallback: false,
        backendTerms: null,
        fallbackTerms: ["Klook"],
      }).source,
    ).toBe("cashbackRank");
  });

  it("given fixtures mode with no live catalog > is the fixture stand-in for the curated list", () => {
    const result = resolveSearchSuggestionTerms({
      allowFixtureFallback: true,
      backendTerms: null,
      fallbackTerms: [],
    });
    expect(result.source).toBe("fixture");
    expect(result.terms.length).toBeGreaterThan(0);
  });

  it("given backend mode with nothing anywhere > is none with no terms", () => {
    expect(
      resolveSearchSuggestionTerms({
        allowFixtureFallback: false,
        backendTerms: null,
        fallbackTerms: [],
      }),
    ).toEqual({ source: "none", terms: [] });
  });

  it("names the heading after the source: trending only for curated terms", () => {
    expect(suggestionHeading("featured", tc)).toBe("Trending searches");
    expect(suggestionHeading("fixture", tc)).toBe("Trending searches");
    expect(suggestionHeading("cashbackRank", tc)).toBe("Highest cashback");
    expect(suggestionHeading("none", tc)).toBeNull();
  });

  it("reads admin terms from the featured payload, trimmed, blanks dropped", () => {
    expect(
      featuredTermsFromResponse({ data: [{ term: " Shopee " }, { term: "" }, {}, { term: 3 }] }),
    ).toEqual(["Shopee"]);
    expect(featuredTermsFromResponse({ nope: true })).toBeNull();
    expect(featuredTermsFromResponse(undefined)).toBeNull();
  });
});

function resolvedItem(
  brand: string,
  overrides: Partial<ResolvedSearchSuggestionItem> = {},
): ResolvedSearchSuggestionItem {
  return {
    brand,
    category: "Travel",
    cashback: "4%",
    href: `/shop/${brand.toLowerCase()}`,
    logoBackground: "#1D4ED8",
    logoText: brand.slice(0, 2).toUpperCase(),
    logoTextColor: "#00CC99",
    ...overrides,
  };
}

describe("selectSuggestionRows > top rows and chips (SearchTrendingBrands exclusion kept)", () => {
  it("given more terms than rows > the first five resolvable brands become rows, the rest chips", () => {
    const terms = ["A", "B", "C", "D", "E", "F", "G"];
    const { rows, chipTerms } = selectSuggestionRows(terms, (term) => resolvedItem(term));

    expect(SEARCH_SUGGESTION_ROW_LIMIT).toBe(5);
    expect(rows.map((row) => row.term)).toEqual(["A", "B", "C", "D", "E"]);
    expect(chipTerms).toEqual(["F", "G"]);
  });

  it("given a term that resolves to no shop > it runs as a search chip, never a dead shop link", () => {
    const { rows, chipTerms } = selectSuggestionRows(["flights", "Klook"], (term) =>
      term === "flights"
        ? resolvedItem(term, { href: undefined, cashback: "" })
        : resolvedItem(term),
    );
    expect(rows.map((row) => row.term)).toEqual(["Klook"]);
    expect(chipTerms).toEqual(["flights"]);
  });

  it("dedupes case-insensitively before splitting, so a brand never shows twice", () => {
    const { rows, chipTerms } = selectSuggestionRows(
      ["Klook", "klook", "Agoda"],
      (term) => resolvedItem(term),
      1,
    );
    expect(rows.map((row) => row.term)).toEqual(["Klook"]);
    expect(chipTerms).toEqual(["Agoda"]);
  });
});

describe("row mapping > ShopListStore", () => {
  it("maps a search match with its promo facts and keeps the offer id for coupon counts", () => {
    expect(
      mapOfferSearchMatchToStore({
        brand: "Klook Travel",
        cashback: "3.5%",
        category: "Travel",
        expireInDays: 2,
        href: "/shop/offer-klook",
        id: "offer-klook",
        logoBackground: "#1D4ED8",
        logoText: "KL",
        logoTextColor: "#EAF3FB",
        logoUri: "https://cdn.example/klook.png",
        showGrabCoupon: true,
      }),
    ).toEqual({
      brand: "Klook Travel",
      cashback: "3.5%",
      category: "Travel",
      expireInDays: 2,
      href: "/shop/offer-klook",
      id: "offer-klook",
      logoUri: "https://cdn.example/klook.png",
      showGrabCoupon: true,
      tint: "#1D4ED8",
    });
  });

  it("maps a suggestion item without inventing an id, rate or category", () => {
    const store = mapSuggestionItemToStore(resolvedItem("Agoda", { cashback: "" }));
    expect(store).toEqual({
      brand: "Agoda",
      cashback: "",
      category: "Travel",
      href: "/shop/agoda",
      logoUri: undefined,
      tint: "#1D4ED8",
    });
  });
});

describe("results chrome", () => {
  it("resolves one phase per status", () => {
    expect(resolveSearchPhase("loading", 0)).toBe("loading");
    expect(resolveSearchPhase("error", 0)).toBe("error");
    expect(resolveSearchPhase("ready", 0)).toBe("empty");
    expect(resolveSearchPhase("ready", 3)).toBe("results");
  });

  it("claims a shop count only when the whole match set is on screen", () => {
    expect(searchResultCountLabel(1, false, tc)).toBe("1 shop");
    expect(searchResultCountLabel(12, false, tc)).toBe("12 shops");
    expect(searchResultCountLabel(20, true, tc)).toBeNull();
    expect(searchResultCountLabel(0, false, tc)).toBeNull();
  });

  it("keeps the legacy remove-recent label as a translatable template", () => {
    expect(removeRecentSearchLabel("Traveloka", tc)).toBe(
      "Remove Traveloka from recent searches",
    );
  });

  it("builds category circles that push /category/{encoded name}, All excluded (Decision D2)", () => {
    const items = buildSearchCategoryItems(
      [
        { href: "/category/All", iconKey: "default", title: "All" },
        { href: "/category/Health%20&%20Beauty", iconKey: "beauty", title: "Health & Beauty" },
        { href: "/category/Travel", iconKey: "travel", title: "Travel" },
      ],
      tc,
    );
    expect(items.map((item) => item.href)).toEqual([
      "/category/Health%20%26%20Beauty",
      "/category/Travel",
    ]);
    expect(items[0]).toEqual(
      expect.objectContaining({ id: "Health & Beauty", iconKey: "beauty", label: "Health & Beauty" }),
    );
  });
});
