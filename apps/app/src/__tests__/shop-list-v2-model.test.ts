import { describe, expect, it } from "vitest";

import { deriveCatalogTint } from "@mobile/api/catalogMapper";
import { translateCopy } from "@mobile/i18n/messages";
import {
  availableShopFilters,
  buildShelfCornerTag,
  buildShopRowTags,
  categoryCountLabel,
  countCouponsByBrand,
  couponCountFor,
  couponCountLabel,
  filterShops,
  matchesCouponFilter,
  matchesExpiringFilter,
  matchesMinRate,
  matchesXtraFilter,
  parseRatePercent,
  promoTagLabel,
  pruneShopFilters,
  resolveListRate,
  SHOP_FILTER_LABELS,
  SHOP_ROW_TAG_LIMIT,
  SHOP_SORT_OPTIONS,
  shopCountLabel,
  shopCountSummaryLabel,
  shopFeatureHeroStops,
  shopRowAccessibilityLabel,
  shopShelfAccessibilityLabel,
  shopSortLabel,
  shouldShowBackToTop,
  sortShops,
  type ShopListStore,
} from "@mobile/components/v2/shops/shopListV2Model";

const en = (english: string, values?: Readonly<Record<string, string | number>>) =>
  translateCopy(english, "en", values);
const th = (english: string, values?: Readonly<Record<string, string | number>>) =>
  translateCopy(english, "th", values);

function store(overrides: Partial<ShopListStore> & { brand: string }): ShopListStore {
  return {
    cashback: "5%",
    tint: "#1D4ED8",
    ...overrides,
  };
}

describe("resolveListRate (product truth: no invented or zero rates)", () => {
  it.each([
    ["5%", "5%"],
    ["0.29%", "0.29%"],
    [" 12% ", "12%"],
    ["0% - 5%", "0% - 5%"],
  ])("keeps the catalog's own figure %s", (input, expected) => {
    expect(resolveListRate(input)).toBe(expected);
  });

  it.each([["0%"], ["0.00%"], ["0"], [""], ["—"], ["Up to"], ["Special offer"]])(
    "returns null for %s, so the row shows no rate line",
    (input) => {
      expect(resolveListRate(input)).toBeNull();
    },
  );

  // #3129 — fixed-amount shops headline with a plain amount.
  it("keeps a fixed amount (#3129) and still hides a zero one", () => {
    expect(resolveListRate("USD 17.64")).toBe("USD 17.64");
    expect(resolveListRate("USD 0")).toBeNull();
  });

  it("returns null for non-strings", () => {
    expect(resolveListRate(undefined)).toBeNull();
    expect(resolveListRate(null)).toBeNull();
    expect(resolveListRate(5)).toBeNull();
  });
});

describe("parseRatePercent", () => {
  it("reads the highest percent figure in the string", () => {
    expect(parseRatePercent("5%")).toBe(5);
    expect(parseRatePercent("0.29%")).toBe(0.29);
    expect(parseRatePercent("Up to 8.5%")).toBe(8.5);
    expect(parseRatePercent("2% - 7%")).toBe(7);
  });

  it("falls back to plain numbers and ignores thousands separators", () => {
    expect(parseRatePercent("1,250")).toBe(1250);
    expect(parseRatePercent("12")).toBe(12);
  });

  it("returns null when there is no number", () => {
    expect(parseRatePercent("—")).toBeNull();
    expect(parseRatePercent(undefined)).toBeNull();
  });
});

describe("sortShops", () => {
  const stores = [
    store({ brand: "A", cashback: "3%" }),
    store({ brand: "B", cashback: "0%" }),
    store({ brand: "C", cashback: "8%" }),
    store({ brand: "D", cashback: "3%" }),
    store({ brand: "E", cashback: "1%" }),
  ];

  it("'all' (Recommended) keeps the API order", () => {
    expect(sortShops(stores, "all").map((s) => s.brand)).toEqual(["A", "B", "C", "D", "E"]);
  });

  it("sorts by highest cashback, stable on ties, rateless rows last", () => {
    expect(sortShops(stores, "cashback_desc").map((s) => s.brand)).toEqual([
      "C",
      "A",
      "D",
      "E",
      "B",
    ]);
  });

  it("sorts by lowest cashback, stable on ties, rateless rows still last", () => {
    expect(sortShops(stores, "cashback_asc").map((s) => s.brand)).toEqual([
      "E",
      "A",
      "D",
      "C",
      "B",
    ]);
  });

  // #3129 — an amount is not a percent: it never sorts between percent rows.
  it("sorts a fixed-amount row with the rateless rows, in both directions", () => {
    const mixed = [
      store({ brand: "VPN", cashback: "USD 17.64" }),
      store({ brand: "A", cashback: "3%" }),
      store({ brand: "C", cashback: "18%" }),
    ];
    expect(sortShops(mixed, "cashback_desc").map((s) => s.brand)).toEqual([
      "C",
      "A",
      "VPN",
    ]);
    expect(sortShops(mixed, "cashback_asc").map((s) => s.brand)).toEqual([
      "A",
      "C",
      "VPN",
    ]);
  });

  it("never mutates its input", () => {
    const before = stores.map((s) => s.brand);
    sortShops(stores, "cashback_desc");
    expect(stores.map((s) => s.brand)).toEqual(before);
  });

  it("offers exactly Recommended / Highest / Lowest (no fake Popular or Newest)", () => {
    expect(SHOP_SORT_OPTIONS.map((option) => option.value)).toEqual([
      "all",
      "cashback_desc",
      "cashback_asc",
    ]);
    expect(shopSortLabel("all", en)).toBe("Recommended");
  });
});

describe("filter predicates", () => {
  it("coupons: a real coupon count or the Grab Coupon flag", () => {
    expect(matchesCouponFilter(store({ brand: "A" }), 2)).toBe(true);
    expect(matchesCouponFilter(store({ brand: "A", showGrabCoupon: true }), 0)).toBe(true);
    expect(matchesCouponFilter(store({ brand: "A", showGrabCoupon: false }), 0)).toBe(false);
  });

  it("expiring: only a positive expireInDays", () => {
    expect(matchesExpiringFilter(store({ brand: "A", expireInDays: 3 }))).toBe(true);
    expect(matchesExpiringFilter(store({ brand: "A", expireInDays: 0 }))).toBe(false);
    expect(matchesExpiringFilter(store({ brand: "A", expireInDays: null }))).toBe(false);
    expect(matchesExpiringFilter(store({ brand: "A" }))).toBe(false);
  });

  it("xtra: only isXtra === true", () => {
    expect(matchesXtraFilter(store({ brand: "A", isXtra: true }))).toBe(true);
    expect(matchesXtraFilter(store({ brand: "A" }))).toBe(false);
  });

  it("minRate: needs a real rate at or above the floor", () => {
    expect(matchesMinRate(store({ brand: "A", cashback: "5%" }), 5)).toBe(true);
    expect(matchesMinRate(store({ brand: "A", cashback: "4.9%" }), 5)).toBe(false);
    expect(matchesMinRate(store({ brand: "A", cashback: "0%" }), 0)).toBe(false);
    // #3129 — a fixed amount is not a percent floor match.
    expect(matchesMinRate(store({ brand: "A", cashback: "USD 17.64" }), 5)).toBe(false);
  });

  it("filterShops ANDs every active filter and keeps order", () => {
    const counts = new Map([["b", 2]]);
    const stores = [
      store({ brand: "A", id: "a", expireInDays: 2 }),
      store({ brand: "B", id: "b", expireInDays: 4 }),
      store({ brand: "C", id: "c", showGrabCoupon: true }),
    ];
    expect(filterShops(stores, { filters: ["coupons"], counts }).map((s) => s.brand)).toEqual([
      "B",
      "C",
    ]);
    expect(
      filterShops(stores, { filters: ["coupons", "expiring"], counts }).map((s) => s.brand),
    ).toEqual(["B"]);
    expect(filterShops(stores, { filters: [], counts })).toHaveLength(3);
  });

  it("hides a chip when no loaded shop matches it, and Xtra needs the flag", () => {
    const stores = [
      store({ brand: "A", id: "a", isXtra: true }),
      store({ brand: "B", id: "b" }),
    ];
    const counts = new Map([["b", 1]]);
    expect(availableShopFilters(stores, counts, { xtraEnabled: true })).toEqual([
      "coupons",
      "xtra",
    ]);
    expect(availableShopFilters(stores, counts, { xtraEnabled: false })).toEqual(["coupons"]);
    expect(pruneShopFilters(["expiring", "coupons"], ["coupons"])).toEqual(["coupons"]);
  });
});

describe("countCouponsByBrand", () => {
  it("groups the public coupon feed by brandId, once per coupon", () => {
    const counts = countCouponsByBrand([
      { id: "c1", brandId: "brand-a" },
      { id: "c2", brandId: "brand-a" },
      { id: "c2", brandId: "brand-a" },
      { id: "c3", brandId: "brand-b" },
      { id: "c4", brandId: null },
      { id: "c5", brandId: "  " },
    ]);
    expect(counts.get("brand-a")).toBe(2);
    expect(counts.get("brand-b")).toBe(1);
    expect(counts.size).toBe(2);
    expect(couponCountFor({ id: "brand-a" }, counts)).toBe(2);
    expect(couponCountFor({ id: "missing" }, counts)).toBe(0);
    expect(couponCountFor({}, counts)).toBe(0);
  });
});

describe("buildShopRowTags", () => {
  it("caps at two, in priority coupons > expiry > xtra", () => {
    const tags = buildShopRowTags(
      store({ brand: "A", expireInDays: 3, isXtra: true, showGrabCoupon: true }),
      4,
    );
    expect(SHOP_ROW_TAG_LIMIT).toBe(2);
    expect(tags).toEqual([
      { kind: "coupons", count: 4 },
      { kind: "expiry", days: 3 },
    ]);
  });

  it("falls back to Grab Coupon when there is no counted coupon", () => {
    expect(buildShopRowTags(store({ brand: "A", showGrabCoupon: true, isXtra: true }), 0)).toEqual([
      { kind: "grabCoupon" },
      { kind: "xtra" },
    ]);
  });

  it("invents nothing for a plain shop", () => {
    expect(buildShopRowTags(store({ brand: "A" }), 0)).toEqual([]);
  });

  it("rounds a partial expiry day up rather than showing 0", () => {
    expect(buildShopRowTags(store({ brand: "A", expireInDays: 0.4 }), 0)).toEqual([
      { kind: "expiry", days: 1 },
    ]);
  });

  it("shelf corner tag: coupons first, else Xtra, never expiry", () => {
    expect(buildShelfCornerTag(store({ brand: "A", isXtra: true }), 2)).toEqual({
      kind: "coupons",
      count: 2,
    });
    expect(buildShelfCornerTag(store({ brand: "A", isXtra: true, expireInDays: 2 }), 0)).toEqual({
      kind: "xtra",
    });
    expect(buildShelfCornerTag(store({ brand: "A", expireInDays: 2 }), 0)).toBeNull();
  });

  it("labels each tag with translatable copy", () => {
    expect(promoTagLabel({ kind: "coupons", count: 1 }, en)).toBe("1 coupon");
    expect(promoTagLabel({ kind: "coupons", count: 3 }, en)).toBe("3 coupons");
    expect(promoTagLabel({ kind: "grabCoupon" }, en)).toBe("Grab Coupon");
    expect(promoTagLabel({ kind: "expiry", days: 1 }, en)).toBe("Expire in 1 day");
    expect(promoTagLabel({ kind: "expiry", days: 5 }, en)).toBe("Expire in 5 days");
    expect(promoTagLabel({ kind: "xtra" }, en)).toBe("Xtra");
  });
});

describe("accessibility labels (Playwright journey lock)", () => {
  it("row label is '{brand} – {tags}, Up to {rate} cashback'", () => {
    expect(shopRowAccessibilityLabel({ brand: "Journey Shop", rate: "5%" }, en)).toBe(
      "Journey Shop – Up to 5% cashback",
    );
    expect(
      shopRowAccessibilityLabel(
        { brand: "Journey Shop", rate: "5%", tagLabels: ["2 coupons", "Xtra"] },
        en,
      ),
    ).toBe("Journey Shop – 2 coupons, Xtra, Up to 5% cashback");
    expect(shopRowAccessibilityLabel({ brand: "Journey Shop", rate: "5%" }, en)).toMatch(
      /^Journey Shop .* cashback$/,
    );
  });

  it("row label omits the rate when there is none", () => {
    expect(shopRowAccessibilityLabel({ brand: "Plain", rate: null }, en)).toBe("Plain");
    expect(
      shopRowAccessibilityLabel({ brand: "Plain", rate: null, tagLabels: ["Grab Coupon"] }, en),
    ).toBe("Plain – Grab Coupon");
  });

  it("shelf label never ends with 'cashback', so it cannot double the row match", () => {
    const labels = [
      shopShelfAccessibilityLabel({ brand: "Journey Shop", rate: "5%" }, en),
      shopShelfAccessibilityLabel({ brand: "Journey Shop", rate: "5%", tagLabel: "Xtra" }, en),
      shopShelfAccessibilityLabel({ brand: "Journey Shop", rate: null, tagLabel: "Xtra" }, en),
      shopShelfAccessibilityLabel({ brand: "Journey Shop", rate: null }, en),
    ];
    expect(labels[0]).toBe("Journey Shop, Up to 5%");
    for (const label of labels) {
      expect(label).not.toMatch(/cashback$/);
    }
  });
});

describe("counts and back-to-top", () => {
  it("uses singular copy for one", () => {
    expect(shopCountLabel(1, en)).toBe("1 shop");
    expect(shopCountLabel(20, en)).toBe("20 shops");
    expect(categoryCountLabel(1, en)).toBe("1 category");
    expect(categoryCountLabel(15, en)).toBe("15 categories");
    expect(couponCountLabel(1, en)).toBe("1 coupon");
    expect(couponCountLabel(7, en)).toBe("7 coupons");
  });

  it("a partial list says how many of the real total it shows; a whole list counts itself", () => {
    expect(shopCountSummaryLabel({ kind: "all", count: 1 }, en)).toBe("1 shop");
    expect(shopCountSummaryLabel({ kind: "all", count: 23 }, en)).toBe("23 shops");
    expect(shopCountSummaryLabel({ kind: "partial", loaded: 23, total: 315 }, en)).toBe(
      "Showing 23 of 315 shops",
    );
    expect(shopCountSummaryLabel({ kind: "partial", loaded: 23, total: 315 }, th)).toBe(
      "แสดง 23 จาก 315 ร้านค้า",
    );
  });

  it("shows the pill only past three viewports", () => {
    expect(shouldShowBackToTop(0, 800)).toBe(false);
    expect(shouldShowBackToTop(2400, 800)).toBe(false);
    expect(shouldShowBackToTop(2401, 800)).toBe(true);
    expect(shouldShowBackToTop(5000, 0)).toBe(false);
  });
});

describe("shopFeatureHeroStops", () => {
  it("draws the store's own tint, lifted toward white → the tint, whatever the position", () => {
    const [light, tint] = shopFeatureHeroStops({ brand: "Shopee", tint: "#1d4ed8" });
    expect(tint).toBe("#1D4ED8");
    expect(light).not.toBe(tint);
    // Lighter: every channel moves toward 255.
    const channels = (hex: string) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
    channels(light).forEach((value, index) => {
      expect(value).toBeGreaterThanOrEqual(channels(tint)[index]);
    });
    // Same tint, same hero: no position-cycled or service hue.
    expect(shopFeatureHeroStops({ brand: "Lazada", tint: "#1D4ED8" })).toEqual([light, tint]);
  });

  it("falls back to the brand's stable catalog tint when the tint is not #RRGGBB", () => {
    expect(shopFeatureHeroStops({ brand: "Klook", tint: "" })[1]).toBe(deriveCatalogTint("Klook"));
    expect(shopFeatureHeroStops({ brand: "Klook", tint: "teal" })[1]).toBe(
      deriveCatalogTint("Klook"),
    );
  });
});

describe("Thai copy pins (D8)", () => {
  it.each([
    ["Up to {rate} cashback", "เงินคืนสูงสุด {rate}"],
    ["Brands to explore", "แบรนด์ที่น่าสำรวจ"],
    ["Highest cashback", "เงินคืนมากที่สุด"],
    ["No shops match", "ไม่พบร้านค้าที่ตรงกัน"],
  ])("pins %s", (english, thai) => {
    expect(th(english)).toBe(thai);
  });

  it("formats the row label in Thai too", () => {
    expect(shopRowAccessibilityLabel({ brand: "Journey Shop", rate: "5%" }, th)).toBe(
      "Journey Shop – เงินคืนสูงสุด 5%",
    );
  });

  it("every filter chip label resolves in Thai", () => {
    for (const label of Object.values(SHOP_FILTER_LABELS)) {
      expect(th(label), label).not.toBe(label);
    }
  });
});
