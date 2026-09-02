import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";
import {
  buildCompareRankItems,
  compareMintUrl,
  compareShopNowItem,
  firstMintableCompareItem,
  formatCompareAsOf,
  formatMinorBaht,
  listedRateOutcome,
  parseCompareRankResponse,
} from "@mobile/api/compareRank";
import type { CompareRankedItem } from "@mobile/api/compareRank";

function ranked(
  overrides: Partial<CompareRankedItem> & Pick<CompareRankedItem, "slot">,
): CompareRankedItem {
  return {
    status: "matched",
    brand_token: "shopee",
    shop_id: "shop-1",
    catalog_offer_id: 11,
    merchant_id: 22,
    source: "involve",
    brand_name: "Shopee",
    mintable: true,
    expected_cb_minor: 7000,
    sticker_minor: 100000,
    net_pay_minor: 93000,
    max_cap_minor: null,
    is_winner: false,
    rate_source: "gogocash",
    competitor_estimates: [],
    canonical_merchant_url: null,
    ...overrides,
  };
}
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

  it("keeps a catalog shop_id so Rank this shop can match without a merchant URL", () => {
    expect(
      buildCompareRankItems([
        {
          url: "",
          priceBaht: "",
          shopId: "6a49f3e6ce2e0da81d6dc375",
        },
      ]),
    ).toEqual([
      {
        slot: 0,
        shop_id: "6a49f3e6ce2e0da81d6dc375",
      },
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
            rate_source: "gogocash",
            competitor_estimates: [
              {
                platform: "shopback",
                rate_percent: 10,
                expected_cb_minor: 10000,
                net_pay_minor: 90000,
                as_of: "2026-08-31",
                caveat: "in_app_only",
              },
            ],
            canonical_merchant_url: null,
          },
        ],
      }),
    ).toMatchObject({
      kit_id: "paste",
      estimates_visible: true,
      items: [
        {
          slot: 0,
          catalog_offer_id: 11,
          merchant_id: 22,
          is_winner: true,
          competitor_estimates: [{ platform: "shopback", as_of: "2026-08-31" }],
        },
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
        ranked({
          slot: 0,
          status: "zero_commission",
          brand_token: "lazada",
          shop_id: "shop-0",
          catalog_offer_id: 1,
          merchant_id: 2,
          brand_name: "Lazada",
          expected_cb_minor: 0,
          net_pay_minor: 100000,
        }),
        ranked({
          slot: 1,
          expected_cb_minor: null,
          net_pay_minor: null,
        }),
      ])?.shop_id,
    ).toBe("shop-1");
  });

  it("picks a mintable row when no คุ้มสุด winner exists", () => {
    expect(
      firstMintableCompareItem([
        ranked({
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
        }),
        ranked({
          slot: 1,
          expected_cb_minor: null,
          net_pay_minor: null,
        }),
      ])?.shop_id,
    ).toBe("shop-1");
  });
});

describe("parseCompareRankResponse Shopback mint identity", () => {
  it("rejects a Shopback row whose canonical origin is a Shopback host", () => {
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
            source: "involve",
            brand_name: "Shopee",
            mintable: false,
            expected_cb_minor: 7000,
            sticker_minor: 100000,
            net_pay_minor: 93000,
            max_cap_minor: null,
            is_winner: false,
            rate_source: "shopback",
            competitor_estimates: [],
            canonical_merchant_url: "https://shopback.co.th/shopee",
          },
        ],
      }),
    ).toThrow(/compare rank/i);
  });

  it("rejects an unknown rate_source instead of treating it as GoGoCash", () => {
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
            source: "involve",
            brand_name: "Shopee",
            mintable: true,
            expected_cb_minor: 7000,
            sticker_minor: 100000,
            net_pay_minor: 93000,
            max_cap_minor: null,
            is_winner: true,
            rate_source: "magpie",
            competitor_estimates: [],
            canonical_merchant_url: null,
          },
        ],
      }),
    ).toThrow(/compare rank/i);
  });
});

describe("compareShopNowItem", () => {
  it("mints a Shopback paste against the canonical merchant origin", () => {
    const shopback = ranked({
      slot: 0,
      rate_source: "shopback",
      mintable: false,
      is_winner: false,
      canonical_merchant_url: "https://shopee.co.th",
    });
    expect(compareShopNowItem([shopback])?.canonical_merchant_url).toBe(
      "https://shopee.co.th",
    );
    expect(
      compareMintUrl(shopback, [
        { slot: 0, url: "https://shopback.co.th/shopee" },
      ]),
    ).toBe("https://shopee.co.th");
  });

  it("keeps GoGoCash winner mint on the pasted shop URL", () => {
    const winner = ranked({ slot: 0, is_winner: true });
    expect(compareShopNowItem([winner])?.is_winner).toBe(true);
    expect(
      compareMintUrl(winner, [{ slot: 0, url: "https://shopee.co.th/item/1" }]),
    ).toBe("https://shopee.co.th/item/1");
  });

  it("falls back to canonical merchant origin when the paste slot has no URL", () => {
    const winner = ranked({
      slot: 0,
      is_winner: true,
      canonical_merchant_url: "https://shopee.co.th",
    });
    expect(compareMintUrl(winner, [{ slot: 0 }])).toBe("https://shopee.co.th");
  });
});

describe("formatCompareAsOf", () => {
  it("renders YYYY-MM-DD as D/M", () => {
    expect(formatCompareAsOf("2026-08-31")).toBe("31/8");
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
      if (key === "title" || key === "gogoCashLabel") continue;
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

// Shop page: listed catalog rate vs Shopback's saved listed rate. This is a
// different question from gogocashNetBeatsShopback, which compares net baht on
// a specific sticker price on /compare.
describe("listedRateOutcome", () => {
  const shopback = { net_rate_percent: 10 };

  it("wins when our listed rate is higher", () => {
    expect(listedRateOutcome({ cashback: "12%", shopback })).toBe("win");
  });

  it("treats an equal listed rate as a win", () => {
    expect(listedRateOutcome({ cashback: "10%", shopback })).toBe("win");
  });

  it("loses when Shopback lists more", () => {
    expect(listedRateOutcome({ cashback: "0.29%", shopback })).toBe("lose");
  });

  it("is unknown when the headline is the mapper's em-dash sentinel", () => {
    expect(listedRateOutcome({ cashback: "—", shopback })).toBe("unknown");
  });

  it("is unknown for a 0% headline", () => {
    expect(listedRateOutcome({ cashback: "0%", shopback })).toBe("unknown");
  });

  it("is unknown when the headline does not parse", () => {
    expect(listedRateOutcome({ cashback: "abc", shopback })).toBe("unknown");
  });

  // The card and the quiet row both print shop.cashback, so a higher
  // product-rate ceiling must NOT win the comparison behind its back —
  // that would claim "Best rate now" beside a headline that loses.
  it("judges the headline even when a product rate would beat Shopback", () => {
    expect(listedRateOutcome({ cashback: "5%", shopback })).toBe("lose");
  });

  it("reports no competitor when Shopback has no saved rate", () => {
    expect(listedRateOutcome({ cashback: "12%", shopback: null })).toBe(
      "no_competitor",
    );
  });

  it("prefers no competitor over unknown when both sides are missing", () => {
    expect(listedRateOutcome({ cashback: "—", shopback: null })).toBe(
      "no_competitor",
    );
  });
});
