import { createElement } from "react";
import { IntlProvider } from "react-intl";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { mapMerchantOfferToShopDetail } from "@mobile/api/merchantMapper";
import { webShopDetailGroceryGalaxy } from "@mobile/design/webDesignParity";
import { ShopV2RatesCard } from "@mobile/screens/v2/shop/ShopV2RatesCard";

/*
 * #2846 — the design-mix shop page (v2 body behind the `shopPage` piece) shows
 * the Max cap from the same mapped shop the classic page reads. The ledger
 * converts every non-THB purchase to USD at ingest, so a cap stored against a
 * VND partner is a USD cap; the label must not echo the partner currency.
 */
function renderRates(offer: { currency?: string; max_cap: number }) {
  const shop = mapMerchantOfferToShopDetail(
    {
      _id: "merchant-cap",
      commissions: [{ Commission: "2%" }],
      offer_name: "Cap Merchant",
      offer_name_display: "Cap Merchant",
      ...offer,
    },
    webShopDetailGroceryGalaxy,
  );
  return render(
    createElement(
      IntlProvider,
      { locale: "en", messages: {} },
      createElement(ShopV2RatesCard, { onCheckExclusions: vi.fn(), shop }),
    ),
  );
}

describe("design-mix shop page Max cap currency (#2846)", () => {
  it("a 6-digit cap on a VND shop is shown in USD, digit-grouped", () => {
    renderRates({ currency: "VND", max_cap: 150000 });

    expect(screen.getByTestId("shop-detail-max-cap").textContent).toBe(
      "150,000 USD",
    );
  });

  it("a THB shop keeps its cap in THB", () => {
    renderRates({ currency: "THB", max_cap: 500 });

    expect(screen.getByTestId("shop-detail-max-cap").textContent).toBe(
      "500 THB",
    );
  });
});
