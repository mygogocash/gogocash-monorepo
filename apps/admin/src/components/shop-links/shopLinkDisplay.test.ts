import { describe, expect, it } from "vitest";

import type { ShopLink } from "@/types/shopLinks";

import {
  changedFields,
  draftFrom,
  draftProblem,
  emptyDraft,
  formatShopRate,
  inputFromDraft,
  marketplaceForBrand,
  shopCountries,
  shopOrdersLabel,
  shopsHref,
  xtraWindowLabel,
} from "./shopLinkDisplay";

const SHOP: ShopLink = {
  id: "s1",
  shop_name: "Xiaomi Thailand",
  marketplace: "shopee",
  country: "TH",
  shop_url: "https://shopee.co.th/xiaomi.thailand",
  cashback_rate: 2.5,
  logo_url: null,
  programme: { offer_id: "o1", name: "Shopee TH - CPS", partner: "Involve" },
  source: "admin",
  xtra_valid_from: "2026-10-01T00:00:00.000Z",
  xtra_valid_until: null,
  enabled: false,
  created_at: null,
  updated_at: null,
};

describe("shopLinkDisplay", () => {
  it("sends only the fields the admin changed", () => {
    const original = draftFrom(SHOP);
    const draft = { ...original, cashback_rate: "3", enabled: true };
    expect(changedFields(draft, original)).toEqual({
      cashback_rate: 3,
      enabled: true,
    });
  });

  it("sends nothing when nothing changed", () => {
    const original = draftFrom(SHOP);
    expect(changedFields({ ...original }, original)).toEqual({});
  });

  it("clears a date or logo with null", () => {
    const original = draftFrom(SHOP);
    expect(
      changedFields({ ...original, xtra_valid_from: "" }, original),
    ).toEqual({ xtra_valid_from: null });
  });

  it("builds a create body with trimmed text and a numeric rate", () => {
    const draft = {
      ...emptyDraft("lazada", "TH"),
      shop_name: " Nike ",
      shop_url: " https://www.lazada.co.th/shop/nike ",
      cashback_rate: "1.25",
      offer_id: "o2",
    };
    expect(inputFromDraft(draft)).toEqual({
      shop_name: "Nike",
      marketplace: "lazada",
      country: "TH",
      shop_url: "https://www.lazada.co.th/shop/nike",
      cashback_rate: 1.25,
      offer_id: "o2",
      logo_url: null,
      xtra_valid_from: null,
      xtra_valid_until: null,
      enabled: false,
    });
  });

  it("names the first missing field before a save", () => {
    const draft = emptyDraft("shopee", "TH");
    expect(draftProblem(draft)).toBe("Enter the shop name.");
    expect(
      draftProblem({
        ...draft,
        shop_name: "A",
        shop_url: "https://shopee.co.th/a",
        offer_id: "o1",
      }),
    ).toBe("Enter the cashback rate.");
    expect(draftProblem(draftFrom(SHOP))).toBeNull();
  });

  it("limits countries to the admin's markets", () => {
    expect(shopCountries("all")).toContain("VN");
    expect(shopCountries(["TH"])).toEqual(["TH"]);
  });

  it("recognises marketplace brands and links to the filtered Shops page", () => {
    expect(marketplaceForBrand("Shopee")).toBe("shopee");
    expect(marketplaceForBrand("Lazada TH")).toBe("lazada");
    expect(marketplaceForBrand("Agoda")).toBeNull();
    expect(shopsHref("shopee", "TH")).toBe(
      "/shops?marketplace=shopee&country=TH",
    );
    expect(shopsHref()).toBe("/shops");
  });

  it("labels the Xtra window", () => {
    expect(xtraWindowLabel(SHOP)).toBe("From 2026-10-01");
    expect(xtraWindowLabel({ ...SHOP, xtra_valid_from: null })).toBe("—");
  });
});

describe("formatShopRate", () => {
  it.each([
    [7, "7.00%"],
    [24.958, "24.95%"],
    [0.1 + 0.2, "0.30%"],
    [97.87000000000012, "97.87%"],
    [Number.NaN, "—"],
  ])("given %s > then %s, cut and never rounded (#3106)", (rate, label) => {
    expect(formatShopRate(rate)).toBe(label);
  });
});

describe("shopOrdersLabel (#2835)", () => {
  it("names the orders of the last 30 days and how many were same-shop", () => {
    expect(
      shopOrdersLabel({ ...SHOP, orders_30d: 1234, same_shop_orders_30d: 3 }),
    ).toBe("1,234 orders, 3 same shop");
  });

  it("says order for exactly one", () => {
    expect(
      shopOrdersLabel({ ...SHOP, orders_30d: 1, same_shop_orders_30d: 0 }),
    ).toBe("1 order, 0 same shop");
  });

  it.each<[string, number | null | undefined, number | null | undefined]>([
    ["a username link", null, null],
    ["an API without counts", undefined, undefined],
    ["half an answer", 4, null],
  ])("shows a dash for %s", (_label, orders, sameShop) => {
    expect(
      shopOrdersLabel({
        ...SHOP,
        orders_30d: orders,
        same_shop_orders_30d: sameShop,
      }),
    ).toBe("—");
  });
});
