import { createElement } from "react";
import { IntlProvider } from "react-intl";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { mapMerchantOfferToShopDetail } from "@mobile/api/merchantMapper";
import { webShopDetailGroceryGalaxy } from "@mobile/design/webDesignParity";
import { ShopV2RatesCard } from "@mobile/screens/v2/shop/ShopV2RatesCard";

/*
 * #3129 — founder decision (2026-10-03), option A, on the design-mix shop page
 * (v2 body behind the `shopPage` piece): fixed-amount rows are listed as plain
 * amounts ("1-month plan — USD 6.37"), "%" is never added to them, and a shop
 * with no % row draws no "Cashback starting from … up to …" summary.
 */
function renderRates(productType: Array<Record<string, unknown>>) {
  const shop = mapMerchantOfferToShopDetail(
    {
      _id: "merchant-fixed-amount",
      all_product_types: false,
      commission_store: 0,
      commissions: [{ Commission: "USD 9.10" }],
      currency: "USD",
      offer_name: "Express VPN",
      offer_name_display: "Express VPN",
      product_type: productType,
    },
    webShopDetailGroceryGalaxy,
  );
  render(
    createElement(
      IntlProvider,
      { locale: "en", messages: {} },
      createElement(ShopV2RatesCard, { onCheckExclusions: vi.fn(), shop }),
    ),
  );
  return shop;
}

describe("design-mix shop page fixed-amount rates (#3129)", () => {
  it("lists plain amounts, heads with the highest one, and draws no % summary", () => {
    const shop = renderRates([
      { name: "1-month plan", pay_in: "cash", amount: 6.37, currency: "USD" },
      { name: "6-month plan", pay_in: "cash", amount: 17.64, currency: "USD" },
    ]);

    const rates = screen.getByTestId("shop-detail-v2-rates");
    expect(within(rates).getByText("1-month plan")).toBeTruthy();
    expect(within(rates).getByText("USD 6.37")).toBeTruthy();
    expect(within(rates).getByText("6-month plan")).toBeTruthy();
    expect(within(rates).getByText("USD 17.64")).toBeTruthy();
    expect(
      within(rates).queryByTestId("shop-detail-v2-rate-summary"),
    ).toBeNull();
    expect(rates.textContent).not.toMatch(/%/);
    // The hero reads the same mapped headline.
    expect(shop.cashback).toBe("USD 17.64");
  });

  it("keeps a % row first in the summary and lists amounts beside it", () => {
    renderRates([
      { name: "Team plans", pay_in: "cashback", commission_info: "14.7" },
      { name: "1-month plan", pay_in: "cash", amount: 6.37, currency: "USD" },
    ]);

    const rates = screen.getByTestId("shop-detail-v2-rates");
    expect(within(rates).getByText("14.7%")).toBeTruthy();
    expect(within(rates).getByText("USD 6.37")).toBeTruthy();
    expect(
      within(rates).getByTestId("shop-detail-v2-rate-summary").textContent,
    ).toContain("14.7%");
    expect(rates.textContent).not.toMatch(/USD [\d.]+%/);
  });

  it("never shows an amount in a partner currency", () => {
    renderRates([
      { name: "Flight", pay_in: "cash", amount: 150000, currency: "VND" },
      { name: "1-month plan", pay_in: "cash", amount: 6.37, currency: "USD" },
    ]);

    const rates = screen.getByTestId("shop-detail-v2-rates");
    expect(within(rates).queryByText("Flight")).toBeNull();
    expect(rates.textContent).not.toMatch(/VND/);
    expect(within(rates).getByText("USD 6.37")).toBeTruthy();
  });
});
