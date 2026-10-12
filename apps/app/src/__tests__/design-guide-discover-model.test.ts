import { describe, expect, it } from "vitest";

import {
  DISCOVER_SAMPLES,
  discountPercent,
  discoverResults,
  formatSatang,
  withLiveShops,
} from "@mobile/screens/guide/discover/discoverGuideModel";

/*
 * Discover, layout 1 (owner picked 2026-10-11, no cashback % chips). No product
 * data exists yet, so the page shows the drawing's sample products, each on a
 * real shop: the shop's live rate and page come from today's shop list.
 */
function shop(brand: string, cashback: string) {
  return { brand, cashback, href: `/shop/${brand.toLowerCase()}-id`, id: `${brand.toLowerCase()}-id`, logoUri: "", tint: "#E7F6F0" };
}

const LIVE = [
  shop("AliExpress", "4.4%"),
  shop("Supersports", "4.1%"),
  shop("Power Buy", "2.2%"),
  shop("Shein", "12.2%"),
  shop("Shopee", "0.29%"),
  shop("Lotus's", "2.45%"),
  shop("Sephora", "3.9%"),
  shop("Kinokuniya", "2.8%"),
];

const ALL = withLiveShops(DISCOVER_SAMPLES, LIVE);

describe("withLiveShops", () => {
  it("given a live shop list > then each sample takes its shop's live rate and page", () => {
    const earbuds = ALL.find((product) => product.id === "earbuds");

    expect(earbuds).toMatchObject({ cashback: "4.4%", href: "/shop/aliexpress-id", shop: "AliExpress", shopId: "aliexpress-id" });
  });

  it("given a shop missing from the list > then its samples are left out", () => {
    const products = withLiveShops(DISCOVER_SAMPLES, LIVE.filter((store) => store.brand !== "Power Buy"));

    expect(products.some((product) => product.shop === "Power Buy")).toBe(false);
    expect(products.length).toBeGreaterThan(0);
  });

  it("given the shop name in another case > then it still matches", () => {
    const products = withLiveShops(DISCOVER_SAMPLES, [shop("ALIEXPRESS", "5%")]);

    expect(products.map((product) => product.id)).toContain("earbuds");
  });
});

describe("discoverResults", () => {
  it("given All and Popular > then the drawn order, earbuds first", () => {
    const ids = discoverResults({ category: "All", products: ALL, query: "", sort: "popular" }).map((p) => p.id);

    expect(ids.slice(0, 4)).toEqual(["earbuds", "runner", "watch", "pack"]);
    expect(ids).toHaveLength(DISCOVER_SAMPLES.length);
  });

  it("given a category > then only that category", () => {
    const results = discoverResults({ category: "Electronics", products: ALL, query: "", sort: "popular" });

    expect(results.length).toBeGreaterThan(0);
    expect(results.every((product) => product.category === "Electronics")).toBe(true);
  });

  it("given a category with no samples > then nothing", () => {
    expect(discoverResults({ category: "Finance", products: ALL, query: "", sort: "popular" })).toEqual([]);
  });

  it("given Highest Cashback > then the highest live rate first", () => {
    const rates = discoverResults({ category: "All", products: ALL, query: "", sort: "highCashback" }).map((p) =>
      Number.parseFloat(p.cashback),
    );

    expect(rates).toEqual([...rates].sort((a, b) => b - a));
  });

  it("given Latest > then the newest sample first", () => {
    const added = discoverResults({ category: "All", products: ALL, query: "", sort: "newest" }).map((p) => p.addedAt);

    expect(added).toEqual([...added].sort().reverse());
  });

  it("given a search > then it matches the Thai name, the English name or the shop", () => {
    const ids = (query: string) => discoverResults({ category: "All", products: ALL, query, sort: "popular" }).map((p) => p.id);

    expect(ids("หูฟัง")).toEqual(["earbuds"]);
    expect(ids("earbuds")).toEqual(["earbuds"]);
    expect(ids("sephora")).toEqual(["serum"]);
  });
});

describe("discountPercent", () => {
  it("given an old price > then the saving, cut down to a whole percent", () => {
    expect(discountPercent(129000, 159000)).toBe(18);
  });

  it("given no old price, or one not above the price > then none", () => {
    expect(discountPercent(99000, null)).toBeNull();
    expect(discountPercent(99000, 99000)).toBeNull();
  });
});

describe("formatSatang", () => {
  it("given whole baht > then baht with thousands, no decimals", () => {
    expect(formatSatang(129000)).toBe("฿1,290");
  });

  it("given satang > then two decimals, exactly as stored", () => {
    expect(formatSatang(1234505)).toBe("฿12,345.05");
  });
});
