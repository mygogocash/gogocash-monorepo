import { describe, expect, it, vi } from "vitest";

import { mapMerchantOfferToShopDetail } from "@mobile/api/merchantMapper";
import { goLinkCashbackLabel } from "@mobile/features/goLinkCashbackLabel";
import { mapXtraShopToGoLinkOffer, type GoLinkOfferLike } from "@mobile/features/golinkResolve";
import { resolveShopV2HeadlineRate } from "@mobile/screens/v2/shop/shopDetailV2Model";

vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({ apiUrl: "https://api-staging.gogocash.co" }),
}));

/*
 * #3129 — the GoGoLink result's rate is the member rate the shop page shows
 * for the same offer: the shop page's own headline rule (commission_store,
 * then product-type rows, % first, then fixed amounts, cut to 2 decimals),
 * and the v2 shop page's "a real rate, or nothing". Never the partner's terms.
 */

const SHOP_PAGE_FIXTURE = {
  id: "fixture-shop",
  brand: "Fixture brand",
  category: "Others",
  cashback: "26.5%",
  trackingPeriod: [],
};

/** The v2 shop page's headline for an offer with the same member fields. */
function shopPageRate(offer: GoLinkOfferLike): string | null {
  const shop = mapMerchantOfferToShopDetail(
    {
      _id: "offer",
      offer_name: "Brand",
      commission_store: offer.commission_store,
      product_type: offer.product_type ? [...offer.product_type] : undefined,
    },
    SHOP_PAGE_FIXTURE,
  );
  return resolveShopV2HeadlineRate(shop.cashback);
}

const CASES: ReadonlyArray<[string, GoLinkOfferLike, string | null]> = [
  ["a percent headline, cut to 2 decimals", { commission_store: 2.947 }, "2.94%"],
  ["a percent headline saved as text", { commission_store: "8" }, "8%"],
  [
    "percent rows under a 0 headline",
    {
      commission_store: 0,
      product_type: [
        { name: "Hotels & home", commission_info: "2.94" },
        { name: "Flights", commission_info: "0.73" },
      ],
    },
    "2.94%",
  ],
  [
    "a percent row over a fixed amount",
    {
      commission_store: 0,
      product_type: [
        { name: "Team plans", commission_info: "14.7" },
        { name: "12-month plan", pay_in: "cash", amount: 17.64, currency: "USD" },
      ],
    },
    "14.7%",
  ],
  [
    "fixed-amount rows",
    {
      commission_store: 0,
      product_type: [
        { name: "1-month plan", pay_in: "cash", amount: 6.37, currency: "USD" },
        { name: "12-month plan", pay_in: "cash", amount: 17.64, currency: "USD" },
      ],
    },
    "USD 17.64",
  ],
  [
    "a fixed amount in a currency the app does not show",
    {
      commission_store: 0,
      product_type: [{ name: "Plan", pay_in: "cash", amount: 9.1, currency: "EUR" }],
    },
    null,
  ],
  ["partner text in the headline", { commission_store: "USD 9.10" }, null],
  ["no headline at all", {}, null],
  ["a 0 headline", { commission_store: 0 }, null],
  ["a blank headline", { commission_store: "  " }, null],
];

describe("goLinkCashbackLabel (#3129)", () => {
  it.each(CASES)("shows the shop page's member rate for %s", (_name, offer, rate) => {
    expect(goLinkCashbackLabel(offer)).toBe(rate);
    expect(goLinkCashbackLabel(offer)).toBe(shopPageRate(offer));
  });

  it("never shows the partner's terms as the member rate", () => {
    const offer = {
      commission_store: 0,
      commissions: [{ Commission: "4.2%" }],
    } as GoLinkOfferLike;

    expect(goLinkCashbackLabel(offer)).toBeNull();
  });

  it("shows an Xtra shop's own rate, never its parent's product-type rows", () => {
    const parent: GoLinkOfferLike = {
      _id: "offer-shopee",
      offer_name: "Shopee",
      commission_store: 0,
      product_type: [{ name: "Fashion", commission_info: "9" }],
    };
    const xtra = mapXtraShopToGoLinkOffer(
      { shopId: 12700335, shopName: "OPA Official", cashbackRate: 0.7147 },
      parent,
    );

    expect(xtra).not.toBeNull();
    expect(goLinkCashbackLabel(xtra as GoLinkOfferLike)).toBe("71.47%");
  });
});
