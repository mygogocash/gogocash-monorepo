import { describe, expect, it, vi } from "vitest";

import { mapOffersToCatalogBrands } from "@mobile/api/catalogMapper";
import type { OfferListResponse } from "@mobile/api/catalogTypes";
import { mapMerchantOfferToShopDetail } from "@mobile/api/merchantMapper";
import { translateCopy } from "@mobile/i18n/messages";
import { resolveShopV2Chips } from "@mobile/screens/v2/shop/shopDetailV2Model";

vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({
    apiUrl: "https://api-staging.gogocash.co",
  }),
}));

const fixtureShop = {
  id: "brand-grocery-galaxy-1001",
  brand: "Grocery Galaxy",
  bannerAsset: "home-side-watch",
  category: "others",
  cashback: "26.5%",
  extraCashback: "14%",
  logoText: "GO",
  productRates: [{ name: "Groceries", rate: "0%" }],
  note: "fixture merchant campaign note",
  shopNowLabel: "Shop Now",
  disclaimer: "static legal copy",
  maxPerTransaction: "Cashback maximum up to 50 THB per transaction.",
  trackingPeriod: [
    { label: "Purchase", detail: "with GoGoCash", icon: "shopping" },
    { label: "Tracking", detail: "within 30 day", icon: "check" },
    { label: "Confirm", detail: "within 30 day", icon: "bank" },
  ],
  rateSummary: { from: "0%", upTo: "0%" },
} as const;

const sampleList: OfferListResponse = {
  page: 1,
  limit: 1,
  total: 1,
  totalPages: 1,
  data: [
    {
      _id: "offer-brand-info",
      offer_name_display: "Shopee",
      categories: "Shopping",
      commission_store: 2.5,
      extra_store: true,
      is_platform: true,
      disabled: false,
      status: "approved",
    },
  ],
};

describe("Brand info tag mapping (#3885)", () => {
  it("catalog mapper > given is_platform and extra_store > then maps both flags", () => {
    const [brand] = mapOffersToCatalogBrands(sampleList);
    expect(brand.isPlatform).toBe(true);
    expect(brand.isTopBrand).toBe(true);
  });

  it("catalog mapper > given both fields off or missing > then both flags are false", () => {
    const [brand] = mapOffersToCatalogBrands({
      ...sampleList,
      data: [
        {
          _id: "offer-plain",
          offer_name_display: "Plain Shop",
          commission_store: 1,
          disabled: false,
          status: "approved",
        },
      ],
    });
    expect(brand.isPlatform).toBe(false);
    expect(brand.isTopBrand).toBe(false);
  });

  it("merchant mapper > given is_platform and extra_store > then maps shop tags", () => {
    const shop = mapMerchantOfferToShopDetail(
      {
        _id: "offer-detail",
        offer_name: "Lazada",
        commission_store: 3,
        is_platform: true,
        extra_store: true,
      },
      fixtureShop,
    );
    expect(shop.isPlatform).toBe(true);
    expect(shop.isTopBrand).toBe(true);
  });

  it("merchant mapper > given both fields off > then shop tags are false", () => {
    const shop = mapMerchantOfferToShopDetail(
      {
        _id: "offer-detail-off",
        offer_name: "Plain",
        commission_store: 3,
        is_platform: false,
        extra_store: false,
      },
      fixtureShop,
    );
    expect(shop.isPlatform).toBe(false);
    expect(shop.isTopBrand).toBe(false);
  });

  it("resolveShopV2Chips > given platform and top on > then includes those chips only when true", () => {
    expect(
      resolveShopV2Chips({
        bestRate: false,
        expireInDays: null,
        isPlatform: true,
        isTopBrand: true,
        showExtraCashbackTag: false,
        upsizeCount: 0,
      }),
    ).toEqual(["platformBrand", "topBrand"]);

    expect(
      resolveShopV2Chips({
        bestRate: false,
        expireInDays: null,
        isPlatform: false,
        isTopBrand: false,
        showExtraCashbackTag: false,
        upsizeCount: 0,
      }),
    ).toEqual([]);
  });

  it("i18n > Platform brand and Top brand resolve in en, th, and vi", () => {
    expect(translateCopy("Platform brand", "en")).toBe("Platform brand");
    expect(translateCopy("Top brand", "en")).toBe("Top brand");
    expect(translateCopy("Platform brand", "th")).toBe("แบรนด์แพลตฟอร์ม");
    expect(translateCopy("Top brand", "th")).toBe("แบรนด์ยอดนิยม");
    expect(translateCopy("Platform brand", "vi")).toBe("Thương hiệu nền tảng");
    expect(translateCopy("Top brand", "vi")).toBe("Thương hiệu nổi bật");
  });
});
