import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * The v2 identity sheet in isolation: the Xtra chip (the controller's
 * liveXtra, passed as `isXtra`) and the sheet's no-Shop-Now contract. The
 * full-screen activation matrix lives in shop-detail-v2.render.test.tsx.
 */
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("@mobile/account/customerAccountResource", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/account/customerAccountResource")>();
  return {
    ...actual,
    useCustomerAccountResource: (options: { fixtureData: unknown }) => ({
      data: options.fixtureData,
      endpoint: "/fixture",
      error: null,
      retry: vi.fn(),
      source: "fixtures" as const,
      status: "ready" as const,
    }),
  };
});

import { resetSessionEntrances } from "@mobile/components/v2/useSessionEntrance";
import { webShopDetailGroceryGalaxy } from "@mobile/design/webDesignParity";
import { ShopV2IdentityCard } from "@mobile/screens/v2/shop/ShopV2IdentityCard";
import type { ShopDetailV2Shop } from "@mobile/screens/v2/shop/shopDetailV2Model";

const shop: ShopDetailV2Shop = {
  ...webShopDetailGroceryGalaxy,
  id: "merchant-xtra",
  brand: "Xtra Merchant",
  cashback: "6%",
  category: "Fashion",
  trackingPeriod: webShopDetailGroceryGalaxy.trackingPeriod,
};

function renderCard(props: Partial<Parameters<typeof ShopV2IdentityCard>[0]> = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(ShopV2IdentityCard, { bestRate: false, shop, ...props }),
    ),
  );
}

beforeEach(() => {
  resetSessionEntrances();
});

describe("ShopV2IdentityCard (GoFood sheet)", () => {
  it("shows the Xtra chip beside the category chip only for an Xtra shop", () => {
    const plain = renderCard();
    expect(screen.queryByTestId("shop-detail-v2-xtra-chip")).toBeNull();
    plain.unmount();

    renderCard({ isXtra: true });
    const chip = screen.getByTestId("shop-detail-v2-xtra-chip");
    expect(chip.textContent).toBe("Xtra cashback");
    expect(screen.getByRole("link", { name: /Fashion/ })).toBeTruthy();
  });

  it("holds no Shop Now and names the brand as the page heading", () => {
    renderCard({ isXtra: true });
    const sheet = screen.getByTestId("shop-detail-v2-identity");
    expect(within(sheet).queryByRole("button", { name: /Shop now/i })).toBeNull();
    expect(within(sheet).queryByText(/Shop now/i)).toBeNull();
    expect(screen.getByRole("heading", { name: "Xtra Merchant" })).toBeTruthy();
  });

  it("owner, 2026-09-27: no stat strip and no Terms link — the sheet repeats no figure", () => {
    renderCard({ shop: { ...shop, maxCap: 150000, maxCapCurrency: "VND" } });
    const sheet = screen.getByTestId("shop-detail-v2-identity");
    expect(screen.queryByTestId("shop-detail-v2-rate-plate")).toBeNull();
    expect(sheet.querySelectorAll("[data-testid^='shop-detail-v2-stat-']")).toHaveLength(0);
    expect(screen.queryByTestId("shop-detail-v2-terms-link")).toBeNull();
    expect(within(sheet).queryByText("Terms & Conditions")).toBeNull();
    // The cap lives in the rates card, not here.
    expect(sheet.textContent).not.toContain("Max cap");
    expect(sheet.textContent).not.toContain("—");
  });

  it("owner, 2026-09-29: shows the real headline rate top right of the brand name", () => {
    renderCard();
    expect(screen.getByTestId("shop-detail-v2-rate-badge").textContent).toBe("Up to 6%");
  });

  it("shows no rate badge without a real rate (never '0%' or '—')", () => {
    for (const cashback of ["—", "", "0%"]) {
      const view = renderCard({ shop: { ...shop, cashback } });
      expect(screen.queryByTestId("shop-detail-v2-rate-badge")).toBeNull();
      expect(screen.getByTestId("shop-detail-v2-identity").textContent).not.toContain("—");
      view.unmount();
    }
  });

  it("the Extra Cashback chip is text only: no figure in colour, never 'Extra Cashback —'", () => {
    for (const cashback of ["6%", "—", ""]) {
      const view = renderCard({
        shop: { ...shop, cashback, extraCashback: cashback, showExtraCashbackTag: true },
      });
      expect(screen.getByTestId("shop-detail-extra-cashback-tag").textContent).toBe("Extra Cashback");
      view.unmount();
    }
  });

  // #3885 — Brand info tags on the shop sheet.
  it("given isPlatform and isTopBrand on > then shows Platform brand and Top brand chips", () => {
    renderCard({
      shop: { ...shop, isPlatform: true, isTopBrand: true },
    });
    expect(screen.getByTestId("shop-detail-platform-brand-tag").textContent).toBe(
      "Platform brand",
    );
    expect(screen.getByTestId("shop-detail-top-brand-tag").textContent).toBe(
      "Top brand",
    );
  });

  it("given Brand info flags off > then invents neither Platform nor Top brand chip", () => {
    renderCard({ shop: { ...shop, isPlatform: false, isTopBrand: false } });
    expect(screen.queryByTestId("shop-detail-platform-brand-tag")).toBeNull();
    expect(screen.queryByTestId("shop-detail-top-brand-tag")).toBeNull();
  });
});
