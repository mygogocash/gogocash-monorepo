import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * #3885 — Brand info tags on BrandCard + shop identity: Platform brand /
 * Top brand show only when the mapped flags are true.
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

import { BrandCard } from "@mobile/components/BrandCard";
import { resetSessionEntrances } from "@mobile/components/v2/useSessionEntrance";
import { webShopDetailGroceryGalaxy } from "@mobile/design/webDesignParity";
import { ShopV2IdentityCard } from "@mobile/screens/v2/shop/ShopV2IdentityCard";
import type { ShopDetailV2Shop } from "@mobile/screens/v2/shop/shopDetailV2Model";

const shop: ShopDetailV2Shop = {
  ...webShopDetailGroceryGalaxy,
  id: "brand-info-tags",
  brand: "Tag Merchant",
  cashback: "4%",
  category: "Fashion",
  trackingPeriod: webShopDetailGroceryGalaxy.trackingPeriod,
};

function renderIdentity(extra: Partial<ShopDetailV2Shop> = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(ShopV2IdentityCard, {
        bestRate: false,
        shop: { ...shop, ...extra },
      }),
    ),
  );
}

function renderCard(extra: Record<string, unknown> = {}) {
  return render(
    createElement(BrandCard, {
      size: "L",
      brand: "Tag Merchant",
      cashback: "4%",
      cardHeight: 220,
      cardWidth: 176,
      tint: "#1D4ED8",
      ...extra,
    } as never),
  );
}

beforeEach(() => {
  resetSessionEntrances();
});

describe("Brand info tags (#3885)", () => {
  it("BrandCard > given isPlatform and isTopBrand on > then shows both tags", () => {
    renderCard({ isPlatform: true, isTopBrand: true });
    expect(screen.getByTestId("brand-card-platform-brand-tag").textContent).toBe(
      "Platform brand",
    );
    expect(screen.getByTestId("brand-card-top-brand-tag").textContent).toBe("Top brand");
  });

  it("BrandCard > given both flags off > then shows neither tag", () => {
    renderCard({ isPlatform: false, isTopBrand: false });
    expect(screen.queryByTestId("brand-card-platform-brand-tag")).toBeNull();
    expect(screen.queryByTestId("brand-card-top-brand-tag")).toBeNull();
    expect(screen.queryByText("Platform brand")).toBeNull();
    expect(screen.queryByText("Top brand")).toBeNull();
  });

  it("shop identity > given isPlatform and isTopBrand on > then shows both chips", () => {
    renderIdentity({ isPlatform: true, isTopBrand: true });
    expect(screen.getByTestId("shop-detail-platform-brand-tag").textContent).toBe(
      "Platform brand",
    );
    expect(screen.getByTestId("shop-detail-top-brand-tag").textContent).toBe("Top brand");
  });

  it("shop identity > given both flags off > then shows neither chip", () => {
    renderIdentity({ isPlatform: false, isTopBrand: false });
    expect(screen.queryByTestId("shop-detail-platform-brand-tag")).toBeNull();
    expect(screen.queryByTestId("shop-detail-top-brand-tag")).toBeNull();
  });
});
