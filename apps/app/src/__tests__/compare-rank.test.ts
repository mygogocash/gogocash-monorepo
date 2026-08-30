import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";
import {
  buildCompareRankItems,
  firstMintableCompareItem,
  formatMinorBaht,
  parseCompareRankResponse,
} from "@mobile/api/compareRank";
import { compareCopy } from "@mobile/screens/compareCopy";

describe("buildCompareRankItems", () => {
  it("drops empty slots and converts baht to minor units", () => {
    expect(
      buildCompareRankItems([
        { url: "", priceBaht: "" },
        { url: "https://shopee.co.th/item/1", priceBaht: "1,000" },
        { url: "", priceBaht: "250" },
      ]),
    ).toEqual([
      { slot: 1, url: "https://shopee.co.th/item/1", sticker_minor: 100_000 },
      { slot: 2, sticker_minor: 25_000 },
    ]);
  });

  it("upgrades http pasted URLs to https before rank", () => {
    expect(
      buildCompareRankItems([
        { url: "http://shopee.co.th/item/1", priceBaht: "10" },
      ]),
    ).toEqual([
      { slot: 0, url: "https://shopee.co.th/item/1", sticker_minor: 1000 },
    ]);
  });

  it("strips userinfo and hash but keeps search so packing mint URLs still work", () => {
    expect(
      buildCompareRankItems([
        {
          url: "https://user:pass@shopee.co.th/search?keyword=esim#frag",
          priceBaht: "10",
        },
      ]),
    ).toEqual([
      {
        slot: 0,
        url: "https://shopee.co.th/search?keyword=esim",
        sticker_minor: 1000,
      },
    ]);
  });
});

describe("parseCompareRankResponse", () => {
  it("narrows a valid rank payload used for Shop Now mint", () => {
    expect(
      parseCompareRankResponse({
        kit_id: "paste",
        estimates_visible: true,
        items: [
          {
            slot: 0,
            status: "matched",
            brand_token: "shopee",
            shop_id: "abc",
            catalog_offer_id: 11,
            merchant_id: 22,
            source: "involve",
            brand_name: "Shopee",
            mintable: true,
            expected_cb_minor: 7000,
            sticker_minor: 100000,
            net_pay_minor: 93000,
            max_cap_minor: 20000,
            is_winner: true,
          },
        ],
      }),
    ).toMatchObject({
      kit_id: "paste",
      estimates_visible: true,
      items: [
        { slot: 0, catalog_offer_id: 11, merchant_id: 22, is_winner: true },
      ],
    });
  });

  it("rejects a mintable payload with no affiliate source", () => {
    expect(() =>
      parseCompareRankResponse({
        kit_id: "paste",
        estimates_visible: true,
        items: [
          {
            slot: 0,
            status: "matched",
            brand_token: "shopee",
            shop_id: "abc",
            catalog_offer_id: 11,
            merchant_id: 22,
            source: null,
            brand_name: "Shopee",
            mintable: true,
            expected_cb_minor: 7000,
            sticker_minor: 100000,
            net_pay_minor: 93000,
            max_cap_minor: 20000,
            is_winner: true,
          },
        ],
      }),
    ).toThrow(/compare rank/i);
  });

  it("rejects a payload that could mint with junk ids", () => {
    expect(() =>
      parseCompareRankResponse({
        kit_id: "paste",
        estimates_visible: true,
        items: [
          { slot: 0, status: "matched", mintable: true, is_winner: true },
        ],
      }),
    ).toThrow(/compare rank/i);
  });
});

describe("firstMintableCompareItem", () => {
  it("skips zero-commission mintable rows", () => {
    expect(
      firstMintableCompareItem([
        {
          slot: 0,
          status: "zero_commission",
          brand_token: "lazada",
          shop_id: "shop-0",
          catalog_offer_id: 1,
          merchant_id: 2,
          source: "involve",
          brand_name: "Lazada",
          mintable: true,
          expected_cb_minor: 0,
          sticker_minor: 100000,
          net_pay_minor: 100000,
          max_cap_minor: null,
          is_winner: false,
        },
        {
          slot: 1,
          status: "matched",
          brand_token: "shopee",
          shop_id: "shop-1",
          catalog_offer_id: 11,
          merchant_id: 22,
          source: "involve",
          brand_name: "Shopee",
          mintable: true,
          expected_cb_minor: null,
          sticker_minor: 100000,
          net_pay_minor: null,
          max_cap_minor: null,
          is_winner: false,
        },
      ])?.shop_id,
    ).toBe("shop-1");
  });

  it("picks a mintable row when no คุ้มสุด winner exists", () => {
    expect(
      firstMintableCompareItem([
        {
          slot: 0,
          status: "unmatched",
          brand_token: null,
          shop_id: null,
          catalog_offer_id: null,
          merchant_id: null,
          source: null,
          brand_name: null,
          mintable: false,
          expected_cb_minor: null,
          sticker_minor: null,
          net_pay_minor: null,
          max_cap_minor: null,
          is_winner: false,
        },
        {
          slot: 1,
          status: "matched",
          brand_token: "shopee",
          shop_id: "shop-1",
          catalog_offer_id: 11,
          merchant_id: 22,
          source: "involve",
          brand_name: "Shopee",
          mintable: true,
          expected_cb_minor: null,
          net_pay_minor: null,
          sticker_minor: 100000,
          max_cap_minor: null,
          is_winner: false,
        },
      ])?.shop_id,
    ).toBe("shop-1");
  });
});

describe("formatMinorBaht", () => {
  it("formats satang as baht", () => {
    expect(formatMinorBaht(7000)).toBe("฿70");
  });
});

describe("Compare overlay copy", () => {
  // `title` is the product name and must read "GoGoCompare" in every language so the
  // page header matches its Profile menu row. Brand data is excluded from the
  // must-differ rule, same as in i18n-screen-copy-coverage.
  it("translates P0 Compare prose to Thai and Vietnamese", () => {
    for (const [key, english] of Object.entries(compareCopy)) {
      if (key === "title") continue;
      expect(translateCopy(english, "th")).not.toBe(english);
      expect(translateCopy(english, "vi")).not.toBe(english);
    }
  });

  it("keeps the Compare title identical to its Profile menu label", () => {
    for (const locale of ["th", "vi"] as const) {
      expect(translateCopy(compareCopy.title, locale)).toBe("GoGoCompare");
    }
  });
});
