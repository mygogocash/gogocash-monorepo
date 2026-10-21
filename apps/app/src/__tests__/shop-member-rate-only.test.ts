import { describe, expect, it, vi } from "vitest";

import { mapMerchantOfferToShopDetail } from "@mobile/api/merchantMapper";
import type { MerchantOfferResponse } from "@mobile/api/merchantTypes";
import { formatMerchantCashback } from "@mobile/api/offerCashbackFormat";
import { goLinkCashbackLabel } from "@mobile/features/goLinkCashbackLabel";
import type { GoLinkOfferLike } from "@mobile/features/golinkResolve";
import { translateCopy } from "@mobile/i18n/messages";
import { resolveShopV2HeadlineRate } from "@mobile/screens/v2/shop/shopDetailV2Model";

vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({ apiUrl: "https://api-staging.gogocash.co" }),
}));

/*
 * #3129 — founder decision (2026-10-21): the partner's raw rate
 * (`commissions[0].Commission`) is never shown as the member rate. The shop
 * page used to fall back to it whenever `commission_store` was missing or 0,
 * and that check ran before the member's product-type rows, so a live offer
 * could show the partner's rate, which is above what members are paid.
 *
 * A member rate (commission_store above 0, or product-type rows with a member
 * rate or a THB/USD fixed amount) is shown exactly as before. Without one the
 * page shows no figure, like the GoGoLink result after #3843.
 */

/** A distinctive partner rate, so any leak of it is easy to spot. */
const PARTNER_RATE = "13.37%";

const SHOP_PAGE_FIXTURE = {
  id: "fixture-shop",
  brand: "Fixture brand",
  category: "Others",
  cashback: "26.5%",
  trackingPeriod: [],
};

function liveOffer(
  fields: Partial<MerchantOfferResponse>,
): MerchantOfferResponse {
  return {
    _id: "68345f00aa11bb22cc33dd44",
    offer_name: "Partner Shop",
    commissions: [{ Commission: PARTNER_RATE }],
    ...fields,
  };
}

const PERCENT_ROWS = [
  { name: "Electronics", pay_in: "cashback", commission_info: "4.44" },
  { name: "Fashion", pay_in: "cashback", commission_info: "6.66" },
];

const FIXED_AMOUNT_ROWS = [
  { name: "1-month plan", pay_in: "cash", amount: 6.37, currency: "USD" },
  { name: "12-month plan", pay_in: "cash", amount: 17.64, currency: "USD" },
];

const CASES: ReadonlyArray<[string, MerchantOfferResponse, string | null]> = [
  [
    "commission_store set (rows and the partner rate beside it)",
    liveOffer({ commission_store: 9.367, product_type: PERCENT_ROWS }),
    "9.36%",
  ],
  [
    "product-type rows only under a 0 headline",
    liveOffer({ commission_store: 0, product_type: PERCENT_ROWS }),
    "6.66%",
  ],
  [
    "product-type rows only with no headline at all",
    liveOffer({ product_type: PERCENT_ROWS }),
    "6.66%",
  ],
  [
    "fixed-amount rows only",
    liveOffer({ commission_store: 0, product_type: FIXED_AMOUNT_ROWS }),
    "USD 17.64",
  ],
  ["no member rate (the partner rate alone)", liveOffer({}), null],
  [
    "no member rate (a 0 headline and the partner rate)",
    liveOffer({ commission_store: 0 }),
    null,
  ],
];

describe("shop page member rate, never the partner's raw rate (#3129)", () => {
  it.each(CASES)(
    "given %s > then the shop page shows the member rate or no figure",
    (_name, offer, rate) => {
      const shop = mapMerchantOfferToShopDetail(offer, SHOP_PAGE_FIXTURE);

      // v2 badge / bar and the legacy hero all read this one mapped headline.
      expect(resolveShopV2HeadlineRate(shop.cashback)).toBe(rate);
      if (rate === null) {
        // No figure at all: never "0%" and never the partner's rate.
        expect(shop.cashback).toBe("—");
      } else {
        expect(shop.cashback).toBe(rate);
      }
      const shown = JSON.stringify([
        shop.cashback,
        shop.productRates,
        shop.rateSummary,
      ]);
      expect(shown).not.toContain(PARTNER_RATE);
    },
  );

  it.each(CASES)(
    "given %s > then the headline rule never returns the partner's rate",
    (_name, offer) => {
      // The whole offer document goes in, partner terms included.
      const headline = formatMerchantCashback(
        offer as Parameters<typeof formatMerchantCashback>[0],
      );
      expect(headline).not.toBe(PARTNER_RATE);
    },
  );

  it.each(CASES)(
    "given %s > then the GoGoLink result shows the same rate as the shop page",
    (_name, offer) => {
      const shop = mapMerchantOfferToShopDetail(offer, SHOP_PAGE_FIXTURE);

      expect(goLinkCashbackLabel(offer as GoLinkOfferLike)).toBe(
        resolveShopV2HeadlineRate(shop.cashback),
      );
    },
  );

  it("given a partner rate saved as a bare number > then it is never shown either", () => {
    const shop = mapMerchantOfferToShopDetail(
      liveOffer({ commissions: [{ Commission: "7.25" }] }),
      SHOP_PAGE_FIXTURE,
    );

    expect(resolveShopV2HeadlineRate(shop.cashback)).toBeNull();
    expect(JSON.stringify(shop.productRates)).not.toContain("7.25");
  });

  it("the no-figure label reuses the GoGoLink copy, already translated", () => {
    // No new string: the hero's "Earn cashback" is the GoGoLink result's own.
    expect(translateCopy("Earn cashback", "th")).toBe("รับเงินคืน");
    expect(translateCopy("Earn cashback", "vi")).toBe("Nhận hoàn tiền");
  });
});
