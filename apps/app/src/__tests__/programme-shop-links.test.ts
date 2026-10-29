import { describe, expect, it } from "vitest";

import {
  parseProgrammeShopLinks,
  programmeShopLinksPath,
} from "@mobile/api/programmeShopLinksModel";
import { translateCopy } from "@mobile/i18n/messages";

const SHOP_A = {
  id: "66a000000000000000000001",
  shop_name: "Mint Home Store",
  marketplace: "shopee",
  country: "TH",
  shop_url: "https://shopee.co.th/minthomestore",
  logo_url: "https://cf.shopee.co.th/file/mint-logo",
};
const SHOP_B = {
  id: "66a000000000000000000002",
  shop_name: "Bangkok Gadgets",
  marketplace: "shopee",
  country: "TH",
  shop_url: "https://shopee.co.th/bkkgadgets",
  logo_url: null,
};

describe("#2835 > programme shop links (GET /shop-links answer)", () => {
  it("the path > carries the member mint's own identity", () => {
    expect(
      programmeShopLinksPath({
        source: "involve",
        offerId: 5031,
        merchantId: 98765,
      }),
    ).toBe("/shop-links?source=involve&offer_id=5031&merchant_id=98765");
  });

  it("given two live shops > then both come back in order, with the shop page as the deeplink", () => {
    expect(parseProgrammeShopLinks({ shops: [SHOP_A, SHOP_B] })).toEqual([
      {
        id: SHOP_A.id,
        logoUrl: SHOP_A.logo_url,
        shopName: "Mint Home Store",
        shopUrl: "https://shopee.co.th/minthomestore",
      },
      {
        id: SHOP_B.id,
        logoUrl: null,
        shopName: "Bangkok Gadgets",
        shopUrl: "https://shopee.co.th/bkkgadgets",
      },
    ]);
  });

  it("given the switch-off answer { shops: [] } > then no shops", () => {
    expect(parseProgrammeShopLinks({ shops: [] })).toEqual([]);
  });

  it.each([
    ["null", null],
    ["a string", "shops"],
    ["an empty object", {}],
    ["shops that is not a list", { shops: { 0: SHOP_A } }],
  ])("given %s > then no shops", (_name, payload) => {
    expect(parseProgrammeShopLinks(payload)).toEqual([]);
  });

  it("given rows whose shop page is http, host-less, relative, spaced or not text > then only the https row is kept", () => {
    const payload = {
      shops: [
        { ...SHOP_A, id: "x1", shop_url: "http://shopee.co.th/a" },
        { ...SHOP_A, id: "x2", shop_url: "/minthomestore" },
        { ...SHOP_A, id: "x3", shop_url: "https://shopee.co.th/a b" },
        { ...SHOP_A, id: "x4", shop_url: 42 },
        { ...SHOP_A, id: "x5", shop_url: "https:///minthomestore" },
        SHOP_B,
      ],
    };
    expect(parseProgrammeShopLinks(payload).map((shop) => shop.id)).toEqual([
      SHOP_B.id,
    ]);
  });

  it("given rows without an id or a shop name > then those rows are dropped", () => {
    const payload = {
      shops: [
        null,
        "not a row",
        { ...SHOP_A, id: "" },
        { ...SHOP_A, id: "y2", shop_name: "   " },
        { ...SHOP_A, id: undefined },
        SHOP_B,
      ],
    };
    expect(parseProgrammeShopLinks(payload).map((shop) => shop.id)).toEqual([
      SHOP_B.id,
    ]);
  });

  it("given the same id twice > then the first row is kept once", () => {
    const payload = {
      shops: [SHOP_A, { ...SHOP_A, shop_name: "Copy" }, SHOP_B],
    };
    expect(parseProgrammeShopLinks(payload).map((shop) => shop.shopName)).toEqual(
      ["Mint Home Store", "Bangkok Gadgets"],
    );
  });

  it("given 60 shops > then 50 are kept", () => {
    const payload = {
      shops: Array.from({ length: 60 }, (_, index) => ({
        ...SHOP_B,
        id: `z${index}`,
      })),
    };
    const kept = parseProgrammeShopLinks(payload);
    expect(kept).toHaveLength(50);
    expect(kept[kept.length - 1]?.id).toBe("z49");
  });

  it("given a logo that is not an https URL > then logoUrl is null", () => {
    const payload = {
      shops: [
        { ...SHOP_A, logo_url: "http://cf.shopee.co.th/x" },
        { ...SHOP_B, logo_url: "javascript:alert(1)" },
      ],
    };
    expect(parseProgrammeShopLinks(payload).map((shop) => shop.logoUrl)).toEqual(
      [null, null],
    );
  });

  it("the rail's copy reads in Thai and Vietnamese", () => {
    expect(translateCopy("Shops inside {brand}", "th", { brand: "Shopee" })).toBe(
      "ร้านค้าใน Shopee",
    );
    expect(translateCopy("Shops inside {brand}", "vi", { brand: "Shopee" })).toBe(
      "Cửa hàng trong Shopee",
    );
    expect(
      translateCopy("Shop at {shop}", "th", { shop: "Mint Home Store" }),
    ).toBe("ช้อปที่ร้าน Mint Home Store");
    expect(
      translateCopy("Shop at {shop}", "vi", { shop: "Mint Home Store" }),
    ).toBe("Mua sắm tại Mint Home Store");
  });
});
