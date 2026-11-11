import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CatalogBrand } from "@mobile/api/catalogMapper";

// designMix.ts reads EXPO_PUBLIC_DESIGN_MIX on use, and only in a dev build.
// The bank Home (no guideHome), where HomeFavoriteShopsRow draws the row.
vi.hoisted(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX =
    "homeServiceGrid,homeSoonTags,homeIconsB,homeBankHeader,homeQuestBadge,homeFavoriteShops,homePromotionsBelow,homeBannerCover,homeBankType,appTextRules";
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

import { ToastProvider } from "@mobile/components/Toast";
import { LocaleProvider } from "@mobile/i18n/LocaleProvider";
import { CustomerHomeScreen } from "@mobile/screens/CustomerHomeScreen";

const DEFAULT_WINDOW_WIDTH = window.innerWidth;

function setViewportWidth(width: number) {
  Object.defineProperty(document.documentElement, "clientWidth", { configurable: true, value: width });
  act(() => window.dispatchEvent(new Event("resize")));
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width, writable: true });
}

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

function renderHome(names: readonly string[]) {
  favorites.brands = names.map(saved);
  setViewportWidth(390);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    createElement(
      LocaleProvider,
      {},
      createElement(ToastProvider, {}, createElement(QueryClientProvider, { client: queryClient }, createElement(CustomerHomeScreen))),
    ),
  );
}

const logoNames = (row: HTMLElement) => within(row).getAllByRole("link").map((link) => link.getAttribute("aria-label"));

afterEach(() => {
  favorites.brands = null;
  setViewportWidth(DEFAULT_WINDOW_WIDTH);
});

describe("bank Home, My favorite brands (founder report 2026-11-08: four at most, and no swipe)", () => {
  it("seven saved shops > then all seven show, in order, with Add last, in a sideways scroller", () => {
    renderHome(SEVEN);
    const row = screen.getByTestId("home-favorite-shops-row");
    expect(getComputedStyle(row).overflowX).toBe("auto");
    expect(logoNames(row)).toEqual(SEVEN);
    const buttons = within(row).getAllByRole("button");
    expect(buttons[buttons.length - 1]).toBe(within(row).getByRole("button", { name: "Add" }));
  });

  it("three saved shops > then three logos and Add sit in the drawn row, which does not scroll", () => {
    renderHome(SEVEN.slice(0, 3));
    const row = screen.getByTestId("home-favorite-shops-row");
    expect(getComputedStyle(row).overflowX).not.toBe("auto");
    expect(getComputedStyle(row).justifyContent).toBe("space-between");
    expect(logoNames(row)).toEqual(SEVEN.slice(0, 3));
    expect(within(row).getByRole("button", { name: "Add" })).toBeTruthy();
  });
});
