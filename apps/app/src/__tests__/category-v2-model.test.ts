import { describe, expect, it } from "vitest";

import { webCategoryDirectory } from "@mobile/design/webDesignParity";
import {
  categoryDetailHref,
  categoryRailTop,
  decodeCategoryParam,
  filterCategoryCards,
  filterStoresByQuery,
  findCategoryCard,
  getCategoryHeaderMetrics,
  getCategoryIndexGridMetrics,
  resolveCategoryDetailEmptyKind,
  resolveCategoryListView,
  resolveCategoryShopCount,
  resolveCategoryStoresView,
} from "@mobile/screens/v2/category/categoryV2Model";

const backendCategories = {
  data: [
    { name: "Travel", icon_key: "travel" },
    { name: "Health & Beauty" },
    { name: "Electronics" },
  ],
};

const offerPayload = {
  data: [
    {
      _id: "offer-oppo",
      commission_store: 5,
      offer_name: "Oppo",
      offer_name_display: "Oppo",
      categories: "Electronics",
      status: "approved",
    },
    {
      _id: "offer-sony",
      commission_store: 8,
      offer_name: "Sony",
      offer_name_display: "Sony",
      categories: "Electronics",
      status: "approved",
    },
  ],
  limit: 80,
  page: 1,
  total: 2,
  totalPages: 1,
};

describe("category v2 model — index grid", () => {
  it("phones get 3 square columns from (W−32−24)/3", () => {
    const metrics = getCategoryIndexGridMetrics(393);
    expect(metrics.columns).toBe(3);
    expect(metrics.tileSize).toBe(112.3);
    expect(metrics.sideInset).toBe(16);
    expect(metrics.columnGap).toBe(12);
    expect(metrics.rowGap).toBe(20);
  });

  it("tablets get 4 columns with the content capped at 640 and centred", () => {
    const metrics = getCategoryIndexGridMetrics(820);
    expect(metrics.columns).toBe(4);
    expect(metrics.contentWidth).toBe(640);
    expect(metrics.sideInset).toBe((820 - 640) / 2 + 16);
    expect(metrics.tileSize * 4 + 12 * 3).toBeLessThanOrEqual(640 - 32);
  });

  it("never returns a negative tile on a zero-width first frame", () => {
    expect(getCategoryIndexGridMetrics(0).tileSize).toBe(0);
  });
});

describe("category v2 model — category list truth", () => {
  it("backend loading draws nothing (no fixture cards behind the skeleton)", () => {
    const view = resolveCategoryListView({
      source: "backend",
      status: "loading",
      data: null,
      fallback: webCategoryDirectory.cards,
    });
    expect(view).toEqual({ kind: "loading", cards: [] });
  });

  it("backend failure draws nothing and reports the error", () => {
    expect(
      resolveCategoryListView({
        source: "backend",
        status: "error",
        data: null,
        fallback: webCategoryDirectory.cards,
      }).kind,
    ).toBe("error");
  });

  it("backend ready maps the live cards with encoded hrefs and art keys", () => {
    const view = resolveCategoryListView({
      source: "backend",
      status: "ready",
      data: backendCategories,
      fallback: webCategoryDirectory.cards,
    });
    expect(view.kind).toBe("ready");
    expect(view.cards.map((card) => card.title)).toEqual([
      "Travel",
      "Health & Beauty",
      "Electronics",
    ]);
    expect(view.cards[1]?.href).toBe("/category/Health%20%26%20Beauty");
    expect(view.cards[0]?.iconKey).toBe("travel");
    // Founder rule: category uploads are off, so no card carries an image.
    expect(view.cards.every((card) => card.imageUri === undefined)).toBe(true);
  });

  it("the fixture data source keeps the fixture cards (dev mode, as legacy)", () => {
    const view = resolveCategoryListView({
      source: "fixtures",
      status: "ready",
      data: webCategoryDirectory.cards,
      fallback: webCategoryDirectory.cards,
    });
    expect(view.kind).toBe("ready");
    expect(view.cards.length).toBe(webCategoryDirectory.cards.length);
  });

  it("filters by English title or translated label, case-insensitive", () => {
    const cards = [{ title: "Travel" }, { title: "Health & Beauty" }];
    const thai = (english: string) => (english === "Travel" ? "ท่องเที่ยว" : english);
    expect(filterCategoryCards(cards, "  heal ").map((card) => card.title)).toEqual([
      "Health & Beauty",
    ]);
    expect(filterCategoryCards(cards, "ท่อง", thai).map((card) => card.title)).toEqual([
      "Travel",
    ]);
    expect(filterCategoryCards(cards, "")).toHaveLength(2);
  });

  it("finds the route category case-insensitively and encodes hrefs like the cards", () => {
    const cards = [{ title: "Health & Beauty" }];
    expect(findCategoryCard(cards, "health & beauty")?.title).toBe("Health & Beauty");
    expect(findCategoryCard(cards, "Nope")).toBeUndefined();
    expect(categoryDetailHref("Health & Beauty")).toBe("/category/Health%20%26%20Beauty");
  });

  it("decodes the route param safely", () => {
    expect(decodeCategoryParam("Health%20%26%20Beauty")).toBe("Health & Beauty");
    expect(decodeCategoryParam("100%")).toBe("100%");
    expect(decodeCategoryParam(undefined)).toBe("");
  });
});

describe("category v2 model — detail stores truth", () => {
  it("live backend loading lists no store (the legacy demo-row flash)", () => {
    const view = resolveCategoryStoresView({
      liveBackend: true,
      browseStatus: "loading",
      browseData: null,
      category: "Electronics",
      regionCode: "TH",
    });
    expect(view).toEqual({ kind: "loading", stores: [] });
  });

  it("an idle browse with a category is still loading (session not hydrated)", () => {
    expect(
      resolveCategoryStoresView({
        liveBackend: true,
        browseStatus: "idle",
        browseData: null,
        category: "Electronics",
        regionCode: "TH",
      }).kind,
    ).toBe("loading");
  });

  it("live backend failure lists no store", () => {
    expect(
      resolveCategoryStoresView({
        liveBackend: true,
        browseStatus: "error",
        browseData: { data: [], limit: 80, page: 1, total: 0, totalPages: 0 },
        category: "Electronics",
        regionCode: "TH",
      }),
    ).toEqual({ kind: "error", stores: [] });
  });

  it("live backend ready keeps API order and carries id / category / promo facts", () => {
    const view = resolveCategoryStoresView({
      liveBackend: true,
      browseStatus: "ready",
      browseData: offerPayload,
      category: "Electronics",
      regionCode: "TH",
    });
    expect(view.kind).toBe("ready");
    expect(view.stores.map((store) => store.brand)).toEqual(["Oppo", "Sony"]);
    expect(view.stores[0]?.id).toBe("offer-oppo");
    expect(view.stores[0]).toHaveProperty("showGrabCoupon");
    expect(view.stores[0]).toHaveProperty("expireInDays");
  });

  it("no category means nothing to list", () => {
    expect(
      resolveCategoryStoresView({
        liveBackend: true,
        browseStatus: "idle",
        browseData: null,
        category: "",
        regionCode: "TH",
      }),
    ).toEqual({ kind: "ready", stores: [] });
  });

  it("searches within the category by brand name only", () => {
    const stores = [{ brand: "Oppo" }, { brand: "Sony" }];
    expect(filterStoresByQuery(stores, "so").map((store) => store.brand)).toEqual(["Sony"]);
    expect(filterStoresByQuery(stores, "  ")).toHaveLength(2);
  });

  it("picks the empty state from what emptied the list", () => {
    expect(
      resolveCategoryDetailEmptyKind({ baseCount: 0, visibleCount: 0, query: "", filters: [] }),
    ).toBe("category");
    expect(
      resolveCategoryDetailEmptyKind({ baseCount: 3, visibleCount: 0, query: "zz", filters: [] }),
    ).toBe("search");
    expect(
      resolveCategoryDetailEmptyKind({
        baseCount: 3,
        visibleCount: 0,
        query: "",
        filters: ["coupons"],
      }),
    ).toBe("filters");
    expect(
      resolveCategoryDetailEmptyKind({ baseCount: 3, visibleCount: 3, query: "", filters: [] }),
    ).toBeNull();
  });
});

describe("category v2 model — shop count", () => {
  const page = (rows: number, total?: unknown) => ({
    data: Array.from({ length: rows }, (_, index) => ({ _id: `o${index}` })),
    limit: 80,
    page: 1,
    ...(total === undefined ? {} : { total }),
    totalPages: 1,
  });

  it("a page under the 80-row cap is the whole category: its rows are the count", () => {
    expect(
      resolveCategoryShopCount({ browseData: page(3, 3), liveBackend: true, loadedCount: 3 }),
    ).toEqual({ kind: "all", count: 3 });
  });

  it("a capped page shows 'loaded of total' only with a real server total, else no count", () => {
    expect(
      resolveCategoryShopCount({ browseData: page(80, 146), liveBackend: true, loadedCount: 78 }),
    ).toEqual({ kind: "partial", loaded: 78, total: 146 });
    expect(
      resolveCategoryShopCount({ browseData: page(80), liveBackend: true, loadedCount: 80 }),
    ).toBeNull();
    expect(
      resolveCategoryShopCount({
        browseData: page(80, Number.NaN),
        liveBackend: true,
        loadedCount: 80,
      }),
    ).toBeNull();
    // A total below the rows it sent is not a real total.
    expect(
      resolveCategoryShopCount({ browseData: page(80, 12), liveBackend: true, loadedCount: 80 }),
    ).toBeNull();
    // Exactly 80 in total: the page is complete.
    expect(
      resolveCategoryShopCount({ browseData: page(80, 80), liveBackend: true, loadedCount: 80 }),
    ).toEqual({ kind: "all", count: 80 });
  });

  it("fixture data counts its own rows", () => {
    expect(
      resolveCategoryShopCount({ browseData: null, liveBackend: false, loadedCount: 5 }),
    ).toEqual({ kind: "all", count: 5 });
  });
});

describe("category v2 model — collapsing header", () => {
  it("band 191 / bar 115 at safeTop 59, filling over the last 48dp", () => {
    expect(getCategoryHeaderMetrics(59)).toEqual({
      bandHeight: 191,
      barHeight: 115,
      collapseStart: 28,
      collapseEnd: 76,
    });
  });

  it("the chip rail flows with the page, then pins under the bar", () => {
    expect(categoryRailTop(300, 0, 115)).toBe(300);
    expect(categoryRailTop(300, 150, 115)).toBe(150);
    expect(categoryRailTop(300, 400, 115)).toBe(115);
    // Overscroll pulls it down with the content.
    expect(categoryRailTop(300, -40, 115)).toBe(340);
  });
});
