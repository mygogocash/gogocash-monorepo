import { describe, expect, it } from "vitest";

import { mapExploreShopsToDirectoryStores, platformFromShopLink } from "@mobile/account/exploreShopsResource";
import { buildXtraShopsPagePath } from "@mobile/account/xtraShopsPagePath";
import { pageWindow } from "@mobile/screens/discovery/shopDirectoryPageWindow";

/*
 * All shops = shops only (owner, 2026-10-11: "brand > brand page, shop > shop
 * page, product > product page"). The page reads every Xtra shop from the
 * server a page at a time, searches shops by name there, and offers today's
 * four sorts. Each card names its marketplace ("Shopee") from the shop's own
 * link (owner picked reading it from the link).
 */
describe("platformFromShopLink", () => {
  it("given a Shopee shop link > then Shopee", () => {
    expect(platformFromShopLink("https://shopee.co.th/shop/770724167")).toBe("Shopee");
  });

  it("given another marketplace with www > then its name", () => {
    expect(platformFromShopLink("https://www.lazada.co.th/shop/abc")).toBe("Lazada");
  });

  it("given no link or a broken one > then none", () => {
    expect(platformFromShopLink(undefined)).toBeUndefined();
    expect(platformFromShopLink("not a link")).toBeUndefined();
  });
});

describe("mapExploreShopsToDirectoryStores", () => {
  it("given a feed row > then the card carries its marketplace", () => {
    const [store] = mapExploreShopsToDirectoryStores({
      data: [{ cashbackRate: 0.7147, offerId: "offer-1", shopId: 1, shopLink: "https://shopee.co.th/shop/1", shopName: "B&W.th" }],
    });

    expect(store).toMatchObject({ brand: "B&W.th", isXtra: true, platform: "Shopee" });
  });

  it("given a feed row > then the card carries the shop's own number, which its heart saves (รายการโปรด)", () => {
    const [store] = mapExploreShopsToDirectoryStores({
      data: [{ cashbackRate: 0.7147, offerId: "offer-1", shopId: 770724167, shopLink: "https://shopee.co.th/shop/1", shopName: "B&W.th" }],
    });

    expect(store?.xtraShopId).toBe(770724167);
  });
});

describe("buildXtraShopsPagePath", () => {
  const base = { page: 1, query: "", regionCode: "TH", sort: "highest_cashback" };

  it("given page 2 > then 24 shops from the 25th, Thailand, no 0% shops", () => {
    const url = new URL(buildXtraShopsPagePath({ ...base, page: 2 }), "http://api");

    expect(url.pathname).toBe("/explore/shops");
    expect(url.searchParams.get("page")).toBe("2");
    expect(url.searchParams.get("limit")).toBe("24");
    expect(url.searchParams.get("country")).toBe("TH");
    expect(Number(url.searchParams.get("cashbackMin"))).toBeGreaterThan(0);
  });

  it("given a search > then the server searches shop names", () => {
    const url = new URL(buildXtraShopsPagePath({ ...base, query: "  box hero " }), "http://api");

    expect(url.searchParams.get("search")).toBe("box hero");
  });

  it("given a search longer than the server takes (120) > then it is cut to 120, not refused", () => {
    const url = new URL(buildXtraShopsPagePath({ ...base, query: "x".repeat(200) }), "http://api");

    expect(url.searchParams.get("search")).toHaveLength(120);
  });

  it("given no search > then no search word is sent", () => {
    expect(new URL(buildXtraShopsPagePath(base), "http://api").searchParams.has("search")).toBe(false);
  });

  it.each([
    ["popular", null],
    ["newest", "latest"],
    ["highest_cashback", "highest_cashback"],
    ["lowest_cashback", "lowest_cashback"],
  ])("given today's sort %s > then the server sort %s", (sort, server) => {
    const url = new URL(buildXtraShopsPagePath({ ...base, sort }), "http://api");

    expect(url.searchParams.get("sort")).toBe(server);
  });
});

describe("pageWindow", () => {
  it("given 7 pages or fewer > then every page, as today", () => {
    expect(pageWindow(2, 3)).toEqual([1, 2, 3]);
    expect(pageWindow(1, 7)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it("given many pages and one in the middle > then first, that page and last, so it fits a phone", () => {
    expect(pageWindow(50, 182)).toEqual([1, "gap", 50, "gap", 182]);
  });

  it("given many pages at either end > then no gap where pages touch", () => {
    expect(pageWindow(1, 182)).toEqual([1, "gap", 182]);
    expect(pageWindow(2, 182)).toEqual([1, 2, "gap", 182]);
    expect(pageWindow(182, 182)).toEqual([1, "gap", 182]);
    expect(pageWindow(181, 182)).toEqual([1, "gap", 181, 182]);
  });
});
