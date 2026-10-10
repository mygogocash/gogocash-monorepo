import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RefreshControl, View } from "react-native";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

/*
 * The brand card, the owner's picks (2026-10-10, canvas "การ์ดแบรนด์"): no
 * outline round the logo, "Cashback up to" in Ink 3, the heart as a bare white
 * heart with no circle (H2) that turns bright red once saved, and the tighter
 * coupon tag (T1: 20 high).
 */
const favorites = vi.hoisted(() => ({ saved: new Set<string>() }));

vi.mock("expo-router", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("expo-router");
  return { ...actual, useRouter: () => ({ back: vi.fn(), canGoBack: () => true, navigate: vi.fn(), push: vi.fn() }) };
});

vi.mock("@mobile/account/FavoriteBrandsProvider", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/account/FavoriteBrandsProvider")>();
  return {
    ...actual,
    useFavoriteBrands: () => ({
      favoriteBrands: null,
      favoriteIds: [...favorites.saved],
      isFavorite: (id: string) => favorites.saved.has(id),
      toggleFavorite: vi.fn(),
    }),
  };
});

// The icon stub drops colour and weight; this one writes them onto the element.
vi.mock("@mobile/theme/icons", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/theme/icons")>();
  const Heart = (props: { color?: string; testID?: string; weight?: string }) =>
    createElement(View as never, { dataSet: { color: props.color, weight: props.weight ?? "regular" }, testID: props.testID });
  return { ...actual, Heart };
});

import { GUIDE } from "@mobile/design/guide/guideTokens";
import { webShopDetailGroceryGalaxy, webShopDirectory } from "@mobile/design/webDesignParity";
import type { ShopDetail } from "@mobile/screens/customerShopDetail/shopDetailModel";
import { BrandGuideBody } from "@mobile/screens/guide/brand/BrandGuide";
import type { ShopDirectoryStore } from "@mobile/screens/discovery/discoveryTypes";
import { ShopsGuide } from "@mobile/screens/guide/shops/ShopsGuide";

const rgb = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  return `${(n >> 16) & 255},${(n >> 8) & 255},${n & 255}`;
};
const channels = (css: string) => (css.match(/[\d.]+/g) ?? []).slice(0, 3).map((v) => String(Math.round(Number(v)))).join(",");

function store(overrides: Partial<ShopDirectoryStore>): ShopDirectoryStore {
  return {
    addedAt: "2026-01-01",
    brand: "Klook Travel",
    cashback: "14%",
    category: "Travel",
    href: "/shop/klook",
    id: "klook",
    label: "Grab Coupon",
    logoUri: "https://media.example/klook.png",
    popularity: 1,
    position: 1,
    shopType: "normal",
    showGrabCoupon: true,
    tint: "#000",
    ...overrides,
  };
}

function renderTile() {
  render(
    createElement(ShopsGuide, {
      categories: ["All"],
      category: "All",
      count: "1 shops",
      onBack: vi.fn(),
      onCategory: vi.fn(),
      onPage: vi.fn(),
      onQuery: vi.fn(),
      onRefresh: vi.fn(),
      onShopType: vi.fn(),
      onSort: vi.fn(),
      page: 1,
      query: "",
      refreshing: false,
      shopType: "all",
      sort: "highest_cashback",
      stores: [store({})],
      totalPages: 1,
      words: webShopDirectory,
    }),
  );
  return screen.getByTestId("shops-tile-klook");
}

describe("brand card · the owner's picks", () => {
  it("logo > given any brand card > has no outline", () => {
    const tile = renderTile();

    expect(["", "0px"]).toContain(getComputedStyle(within(tile).getByTestId("shops-tile-logo")).borderTopWidth);
  });

  it("rate words > given 'Cashback up to' > are Ink 3, the rate stays bold green", () => {
    const tile = renderTile();

    expect(channels(getComputedStyle(within(tile).getByTestId("shops-tile-rate")).color)).toBe(rgb(GUIDE.ink3));
  });

  it("coupon tag > given a coupon > is the tighter T1: 20 high, 6 at each side", () => {
    const tag = within(renderTile()).getByTestId("shops-tile-tag");

    expect(getComputedStyle(tag).height).toBe("20px");
    expect(getComputedStyle(tag).paddingLeft).toBe("6px");
  });

  it("heart > given a shop not saved > is a bare white heart, no circle, on a 44 touch area", () => {
    favorites.saved.clear();
    const heart = within(renderTile()).getByRole("button", { name: "Add to favorites" });

    expect(getComputedStyle(heart).width).toBe("44px");
    expect(getComputedStyle(heart).height).toBe("44px");
    expect(getComputedStyle(heart).backgroundColor).toMatch(/^$|^transparent$|^rgba\(0, 0, 0, 0(\.0+)?\)$/);
    const rim = within(heart).getByTestId("guide-heart-rim");
    expect(rim.getAttribute("data-color")).toBe(GUIDE.white);
    expect(within(heart).queryByTestId("guide-heart-fill")).toBeNull();
  });

  it("heart > given a saved shop > keeps the white rim, filled bright red (not green)", () => {
    favorites.saved.add("klook");
    const heart = within(renderTile()).getByRole("button", { name: "Remove from favorites" });

    const fill = within(heart).getByTestId("guide-heart-fill");
    expect(fill.getAttribute("data-color")).toBe(GUIDE.heart);
    expect(fill.getAttribute("data-weight")).toBe("fill");
    expect(GUIDE.heart).toBe("#CD0D0D");
    expect(within(heart).getByTestId("guide-heart-rim").getAttribute("data-color")).toBe(GUIDE.white);
  });

  it("shop page heart > given a saved shop > is filled bright red too (owner, 2026-10-10)", () => {
    const shop = webShopDetailGroceryGalaxy as unknown as ShopDetail;
    favorites.saved.clear();
    favorites.saved.add(shop.id);
    render(
      createElement(
        QueryClientProvider,
        { client: new QueryClient({ defaultOptions: { queries: { retry: false } } }) },
        createElement(BrandGuideBody, {
          cover: null,
          coupons: [],
          dock: null,
          isAuthed: true,
          onShare: vi.fn(),
          onShopNow: vi.fn(),
          onUseCoupon: vi.fn(),
          refreshControl: createElement(RefreshControl, { onRefresh: () => {}, refreshing: false }),
          shop,
          topInset: 0,
        }),
      ),
    );

    const heart = screen.getByTestId("guide-brand-favorite").querySelector("[data-color]");
    expect(heart?.getAttribute("data-color")).toBe(GUIDE.heart);
    expect(heart?.getAttribute("data-weight")).toBe("fill");
  });
});
