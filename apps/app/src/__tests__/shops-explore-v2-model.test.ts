import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";
import {
  availableMinRates,
  buildExploreItemLayouts,
  CATEGORY_RAIL_MIN_ITEMS,
  exploreRouteTitle,
  MIN_RATE_OPTIONS,
  narrowExploreStores,
  pruneMinRate,
  resolveShopCount,
  SHELF_MIN_ITEMS,
  shelfItems,
  SHOPS_EXPLORE_ROUTES,
  shopsExploreBottomSpacer,
  shopsWithCoupons,
  topBrandShelfStores,
  webMcpCategoryFilter,
  webMcpSortToShopSort,
  resolveOwnSiteBannerPath,
} from "@mobile/screens/v2/shops/shopsExploreV2Model";
import { getToastBottomClearance } from "@mobile/design/webDesignParity";

const store = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  brand: `Brand ${id}`,
  cashback: "5%",
  category: "Fashion",
  label: "Grab Coupon",
  tint: "#1D4ED8",
  ...overrides,
});

describe("shops explore v2 routes", () => {
  it("gives /shops no title, /discover the Explore layout with a Discover title, /brand the brand browse", () => {
    const identity = (english: string) => english;
    expect(exploreRouteTitle("shops", identity)).toBeNull();
    expect(exploreRouteTitle("discover", identity)).toBe("Discover");
    expect(exploreRouteTitle("brand", identity)).toBe("Explore Brands");
    expect(SHOPS_EXPLORE_ROUTES.shops).toMatchObject({
      bannerTarget: "shops",
      listSource: "catalog",
      xtra: true,
      minRateFilters: false,
      termsFootnote: false,
    });
    expect(SHOPS_EXPLORE_ROUTES.discover).toMatchObject({
      bannerTarget: "discover",
      listSource: "catalog",
      minRateFilters: true,
      termsFootnote: true,
    });
    expect(SHOPS_EXPLORE_ROUTES.brand).toMatchObject({
      bannerTarget: "brand",
      listSource: "browse",
      xtra: false,
    });
  });

  it("uses copy that already speaks Thai and Vietnamese for the reused legacy lines", () => {
    for (const config of Object.values(SHOPS_EXPLORE_ROUTES)) {
      for (const line of [config.searchPlaceholder, config.searchLabel, config.subtitle]) {
        if (!line) continue;
        expect(translateCopy(line, "th"), line).not.toBe(line);
        expect(translateCopy(line, "vi"), line).not.toBe(line);
      }
    }
  });

  it("never names a product, price or discount on /discover", () => {
    const discover = JSON.stringify(SHOPS_EXPLORE_ROUTES.discover);
    expect(discover).not.toMatch(/Product Discovery|price|discount|THB/i);
  });
});

describe("narrowExploreStores", () => {
  const stores = [
    store("a", { brand: "Alpha", category: "Fashion" }),
    store("xtra-1", { brand: "Beta", category: "", isXtra: true }),
    store("c", { brand: "Gamma", category: "Travel" }),
  ];

  it("keeps the API order (no re-sort that would interleave Xtra and catalog rows)", () => {
    expect(narrowExploreStores(stores, {}).map((s) => s.id)).toEqual(["a", "xtra-1", "c"]);
  });

  it("filters by the WebMCP category, case-insensitively, and ignores All", () => {
    expect(narrowExploreStores(stores, { category: "travel" }).map((s) => s.id)).toEqual(["c"]);
    expect(narrowExploreStores(stores, { category: "All" })).toHaveLength(3);
  });

  it("matches the text query against brand, rate, category and label", () => {
    expect(narrowExploreStores(stores, { query: " bet " }).map((s) => s.id)).toEqual(["xtra-1"]);
    expect(narrowExploreStores(stores, { query: "travel" }).map((s) => s.id)).toEqual(["c"]);
  });
});

describe("shelves", () => {
  it("lists shops with coupons by count, then Grab Coupon, then API order", () => {
    const counts = new Map([
      ["a", 1],
      ["b", 3],
      ["c", 1],
      ["d", 0],
    ]);
    const stores = [
      store("a"),
      store("b"),
      store("c", { showGrabCoupon: true }),
      store("d", { showGrabCoupon: true }),
      store("e"),
    ];
    expect(shopsWithCoupons(stores, counts).map((s) => s.id)).toEqual(["b", "c", "a"]);
  });

  it("counts each shop once even when the list repeats it", () => {
    const counts = new Map([["a", 2]]);
    expect(shopsWithCoupons([store("a"), store("a")], counts)).toHaveLength(1);
  });

  it("renders a shelf only with three or more real shops", () => {
    expect(SHELF_MIN_ITEMS).toBe(3);
    expect(shelfItems([1, 2])).toEqual([]);
    expect(shelfItems([1, 2, 3])).toEqual([1, 2, 3]);
    expect(CATEGORY_RAIL_MIN_ITEMS).toBe(2);
  });
});

describe("topBrandShelfStores", () => {
  it("keeps the admin fields the shelf card reads and invents none", () => {
    expect(
      topBrandShelfStores([
        {
          brand: "Journey Shop",
          cashback: "5%",
          href: "/shop/o1",
          id: "o1",
          label: "Grab Coupon",
          logoUri: "https://cdn.test/o1.png",
          showGrabCoupon: false,
          tint: "#6366F1",
        },
      ]),
    ).toEqual([
      {
        id: "o1",
        brand: "Journey Shop",
        cashback: "5%",
        href: "/shop/o1",
        logoUri: "https://cdn.test/o1.png",
        tint: "#6366F1",
        showGrabCoupon: false,
      },
    ]);
  });
});

describe("resolveShopCount", () => {
  it("never passes the server total off as the list: one page of 312 reads 'loaded of total'", () => {
    // 20 catalogue rows of 312, plus 3 Xtra shops (outside the catalogue total).
    expect(
      resolveShopCount({
        extraRows: 3,
        narrowed: false,
        resultCount: 23,
        serverPageRows: 20,
        serverTotal: 312,
      }),
    ).toEqual({ kind: "partial", loaded: 23, total: 315 });
  });

  it("counts the loaded rows when the page is the whole catalogue", () => {
    expect(
      resolveShopCount({ narrowed: false, resultCount: 7, serverPageRows: 4, serverTotal: 4 }),
    ).toEqual({ kind: "all", count: 7 });
  });

  it("uses the matching rows once a search, category or chip narrows the list", () => {
    expect(
      resolveShopCount({ narrowed: true, resultCount: 4, serverPageRows: 20, serverTotal: 312 }),
    ).toEqual({ kind: "all", count: 4 });
  });

  it("never claims a missing or broken total", () => {
    expect(
      resolveShopCount({ narrowed: false, resultCount: 7, serverPageRows: 0, serverTotal: null }),
    ).toEqual({ kind: "all", count: 7 });
    expect(
      resolveShopCount({
        narrowed: false,
        resultCount: 7,
        serverPageRows: 4,
        serverTotal: Number.NaN,
      }),
    ).toEqual({ kind: "all", count: 7 });
    expect(
      resolveShopCount({ narrowed: false, resultCount: 3, serverPageRows: 3, serverTotal: 1 }),
    ).toEqual({ kind: "all", count: 3 });
  });
});

describe("min-rate chips (/discover)", () => {
  it("are the legacy Any/5/10/15 pills", () => {
    expect(MIN_RATE_OPTIONS.map((option) => option.value)).toEqual([0, 5, 10, 15]);
  });

  it("offer only thresholds some shop really reaches, parsed from the rate", () => {
    const stores = [store("a", { cashback: "Up to 8%" }), store("b", { cashback: "0%" })];
    expect(availableMinRates(stores).map((option) => option.value)).toEqual([0, 5]);
  });

  it("hide entirely when no real rate reaches the first threshold", () => {
    expect(availableMinRates([store("a", { cashback: "2%" }), store("b", { cashback: "" })])).toEqual(
      [],
    );
  });

  it("fall back to Any when the chosen chip disappears", () => {
    const available = availableMinRates([store("a", { cashback: "6%" })]);
    expect(pruneMinRate(10, available)).toBe(0);
    expect(pruneMinRate(5, available)).toBe(5);
  });
});

describe("webMcpCategoryFilter", () => {
  it("keeps a real category and treats all / blank / non-strings as no category", () => {
    expect(webMcpCategoryFilter("Travel")).toBe("Travel");
    expect(webMcpCategoryFilter("  Fashion ")).toBe("Fashion");
    expect(webMcpCategoryFilter("all")).toBeNull();
    expect(webMcpCategoryFilter("ALL")).toBeNull();
    expect(webMcpCategoryFilter("")).toBeNull();
    expect(webMcpCategoryFilter("   ")).toBeNull();
    expect(webMcpCategoryFilter(undefined)).toBeNull();
    expect(webMcpCategoryFilter(3)).toBeNull();
  });
});

describe("webMcpSortToShopSort", () => {
  it("maps the cashback sorts and drops the ones with no data behind them", () => {
    expect(webMcpSortToShopSort("highest_cashback")).toBe("cashback_desc");
    expect(webMcpSortToShopSort("lowest_cashback")).toBe("cashback_asc");
    expect(webMcpSortToShopSort("popular")).toBeNull();
    expect(webMcpSortToShopSort(undefined)).toBeNull();
  });
});

describe("layout", () => {
  it("offsets FlatList cells below the measured list header", () => {
    expect(buildExploreItemLayouts([64, 117, 149], 500)).toEqual([
      { length: 64, offset: 500 },
      { length: 117, offset: 564 },
      { length: 149, offset: 681 },
    ]);
  });

  it("reserves the floating dock plus 24dp under the list", () => {
    expect(shopsExploreBottomSpacer(34, true)).toBe(getToastBottomClearance(34) + 24);
    expect(shopsExploreBottomSpacer(34, false)).toBe(24);
  });
});

describe("own-site banner links", () => {
  it("given a GoGoCash web URL for an app page > then it opens in place without the locale prefix", () => {
    expect(resolveOwnSiteBannerPath("https://app.gogocash.co/en/shop/68e360b8d1a55e0e7f455ba4")).toBe(
      "/shop/68e360b8d1a55e0e7f455ba4",
    );
    // The query is dropped (only /search keeps its q).
    expect(resolveOwnSiteBannerPath("https://app.gogocash.co/th/category/Travel?x=1")).toBe(
      "/category/Travel",
    );
    expect(resolveOwnSiteBannerPath("https://app.gogocash.co/en/search?q=shoes&utm=x")).toBe(
      "/search?q=shoes",
    );
    expect(resolveOwnSiteBannerPath("https://app.gogocash.co/shops/")).toBe("/shops");
    expect(resolveOwnSiteBannerPath("https://gogocash.co/quest")).toBe("/quest");
  });

  it("given a partner, unknown-route, insecure or credentialed URL > then it stays external", () => {
    expect(resolveOwnSiteBannerPath("https://www.lazada.co.th/shop/x")).toBeNull();
    expect(resolveOwnSiteBannerPath("https://app.gogocash.co/en/admin")).toBeNull();
    expect(resolveOwnSiteBannerPath("https://app.gogocash.co/")).toBeNull();
    expect(resolveOwnSiteBannerPath("http://app.gogocash.co/en/shop/1")).toBeNull();
    expect(resolveOwnSiteBannerPath("https://user:pw@app.gogocash.co/shop/1")).toBeNull();
    expect(resolveOwnSiteBannerPath("https://app.gogocash.co.evil.test/shop/1")).toBeNull();
    expect(resolveOwnSiteBannerPath("/shop/1")).toBeNull();
  });

  it("given an action or account route > then it never opens in place (no auto-activation from a banner)", () => {
    for (const href of [
      "https://app.gogocash.co/en/gototrack/activate?merchantId=1&offerId=2&networkMerchantId=3",
      "https://app.gogocash.co/gototrack",
      "https://app.gogocash.co/golink",
      "https://app.gogocash.co/favorite",
      "https://app.gogocash.co/wallet",
      "https://app.gogocash.co/shop/abc/extra",
      "https://app.gogocash.co/shop/../wallet",
      "https://app.gogocash.co/category/Travel/deep",
    ]) {
      expect(resolveOwnSiteBannerPath(href), href).toBeNull();
    }
  });
});
