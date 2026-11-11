import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CatalogBrand } from "@mobile/api/catalogMapper";

// designMix.ts reads EXPO_PUBLIC_DESIGN_MIX on use, and only in a dev build.
vi.hoisted(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "appTextRules,guideHome";
});

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
vi.mock("@mobile/observability/client", () => ({ resetObservabilityIdentity: vi.fn() }));

// The member's saved shops, as the server's favourites list would hand them over.
const favorites = vi.hoisted(() => ({ brands: null as readonly CatalogBrand[] | null }));
vi.mock("@mobile/account/FavoriteBrandsProvider", async () => {
  const actual = await vi.importActual<typeof import("@mobile/account/FavoriteBrandsProvider")>("@mobile/account/FavoriteBrandsProvider");
  return {
    ...actual,
    useFavoriteBrands: () => ({
      favoriteBrands: favorites.brands,
      favoriteIds: [],
      isFavorite: () => false,
      toggleFavorite: async () => "added" as const,
    }),
  };
});

// The preview build's sample favourites are picked by name from the real top shops.
const TOP = vi.hoisted(() =>
  ["Shopee", "Lotus's", "Klook Travel", "Trip.com", "Lazada", "Agoda"].map((brand) => ({
    brand,
    cashback: "5%",
    href: `/brand/${brand}`,
    id: brand,
    label: "",
    logoUri: `https://logo.test/${brand}.png`,
    showGrabCoupon: false,
    tint: "#00AA80",
  })),
);
vi.mock("@mobile/design/guide/GuideShops", async () => {
  const actual = await vi.importActual<typeof import("@mobile/design/guide/GuideShops")>("@mobile/design/guide/GuideShops");
  return { ...actual, useGuideTopBrands: (limit: number) => TOP.slice(0, limit) };
});

import { ToastProvider } from "@mobile/components/Toast";
import { LocaleProvider } from "@mobile/i18n/LocaleProvider";
import { HomeGuideSheet } from "@mobile/screens/guide/home/HomeGuide";

const saved = (name: string): CatalogBrand => ({
  cashback: "5%",
  category: "Shopping",
  expireInDays: null,
  href: `/brand/${name.toLowerCase()}`,
  id: name.toLowerCase(),
  isPlatform: false,
  isTopBrand: false,
  logo: `https://logo.test/${name.toLowerCase()}.png`,
  name,
  showGrabCoupon: false,
  tint: "#00AA80",
});

const SEVEN = ["Shopee", "Lazada", "Agoda", "Klook", "Trip", "Uniqlo", "Nike"];

function renderSheet(names: readonly string[] | null) {
  favorites.brands = names ? names.map(saved) : null;
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    createElement(
      LocaleProvider,
      {},
      createElement(ToastProvider, {}, createElement(QueryClientProvider, { client: queryClient }, createElement(HomeGuideSheet, { brandCatalogData: null }))),
    ),
  );
}

const logoNames = (row: HTMLElement) => within(row).getAllByRole("link").map((link) => link.getAttribute("aria-label"));

afterEach(() => {
  favorites.brands = null;
});

describe("Home guide, My favorite brands (founder report 2026-11-08: four at most, and no swipe)", () => {
  it("seven saved shops > then all seven show, in order, with Add last, in a sideways scroller", () => {
    renderSheet(SEVEN);
    const row = screen.getByTestId("guide-home-favorite-shops");
    expect(getComputedStyle(row).overflowX).toBe("auto");
    expect(logoNames(row)).toEqual(SEVEN);
    const add = within(row).getByRole("button", { name: "Add" });
    const buttons = within(row).getAllByRole("button");
    expect(buttons[buttons.length - 1]).toBe(add);
  });

  it("three saved shops > then three logos and Add sit in the drawn row, which does not scroll", () => {
    renderSheet(SEVEN.slice(0, 3));
    const row = screen.getByTestId("guide-home-favorite-shops");
    expect(getComputedStyle(row).overflowX).not.toBe("auto");
    expect(logoNames(row)).toEqual(SEVEN.slice(0, 3));
    expect(within(row).getByRole("button", { name: "Add" })).toBeTruthy();
  });

  it("four saved shops > then four logos and Add still spread across the width, as drawn", () => {
    renderSheet(SEVEN.slice(0, 4));
    const row = screen.getByTestId("guide-home-favorite-shops");
    expect(getComputedStyle(row).overflowX).not.toBe("auto");
    expect(getComputedStyle(row).justifyContent).toBe("space-between");
    expect(logoNames(row)).toEqual(SEVEN.slice(0, 4));
  });

  it("preview build with nothing saved > then the drawing's four sample shops still show, in the drawn row", () => {
    renderSheet(null);
    const row = screen.getByTestId("guide-home-favorite-shops");
    expect(logoNames(row)).toEqual(["Shopee", "Lotus's", "Klook Travel", "Trip.com"]);
    expect(getComputedStyle(row).overflowX).not.toBe("auto");
    expect(within(row).getByRole("button", { name: "Add" })).toBeTruthy();
  });
});
