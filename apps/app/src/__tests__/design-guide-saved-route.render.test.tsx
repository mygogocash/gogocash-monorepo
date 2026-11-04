import { createElement } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * รายการโปรด wired to the real /favorite page (owner, 2026-10-11: layout A, "drop the
 * rest"). Phone width only; the mix piece is "guideSaved". Brands are today's saved
 * brands; shops and products come from the new saved lists; a saved product shows as
 * its Discover card on its shop's live rate. It has a back arrow and stands the bottom
 * bar down, as All shops.
 */
const nav = vi.hoisted(() => ({ back: vi.fn(), canGoBack: vi.fn(() => true), navigate: vi.fn(), replace: vi.fn() }));
const dock = vi.hoisted(() => ({ suppress: vi.fn() }));
const lists = vi.hoisted(() => ({
  productRefs: ["pack"] as string[],
  refresh: { live: vi.fn(async () => undefined), product: vi.fn(async () => undefined), shop: vi.fn(async () => undefined) },
  retry: { product: vi.fn(), shop: vi.fn() },
  shopStatus: "ready" as "error" | "loading" | "ready",
}));

vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return { ...actual, useWindowDimensions: () => ({ fontScale: 1, height: 844, scale: 1, width: 390 }) };
});
vi.mock("expo-router", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("expo-router");
  return { ...actual, useRouter: () => ({ back: nav.back, canGoBack: nav.canGoBack, navigate: nav.navigate, push: vi.fn(), replace: nav.replace }) };
});
vi.mock("@mobile/navigation/bottomNavHost", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/navigation/bottomNavHost")>();
  return { ...actual, useSuppressHostedBottomNav: dock.suppress };
});
vi.mock("@mobile/account/useSavedItems", () => ({
  useSavedItems: (kind: "product" | "shop") => ({
    isSaved: () => true,
    refresh: lists.refresh[kind],
    refs: kind === "product" ? lists.productRefs : ["7"],
    retry: lists.retry[kind],
    status: kind === "shop" ? lists.shopStatus : "ready",
    stores:
      kind === "shop"
        ? [{ brand: "BoxHero", cashback: "58.1%", href: "/shop/o?xtra=1&xtraShopId=7", id: "xtra-7", isXtra: true, logoUri: "", platform: "Shopee", tint: "#000", xtraShopId: 7 }]
        : [],
    toggle: vi.fn(),
  }),
}));
vi.mock("@mobile/account/useDirectoryOfferBrowse", () => ({
  useDirectoryOfferBrowse: () => ({
    error: null,
    refresh: lists.refresh.live,
    retry: vi.fn(),
    status: "ready",
    stores: [
      { brand: "Shein", cashback: "12.2%", href: "/shop/shein", id: "shein", logoUri: "", tint: "#000" },
      { brand: "Grocery Galaxy", cashback: "9.9%", href: "/shop/brand-grocery-galaxy-1001", id: "brand-grocery-galaxy-1001", logoUri: "", tint: "#000" },
    ],
  }),
}));

import { CustomerFavoriteBrandsScreen } from "@mobile/screens/CustomerFavoriteBrandsScreen";
import { getOnlyRefreshControl, pullToRefresh } from "@mobile/test-support/refreshControls";

beforeEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "guideSaved";
  nav.back.mockReset();
  nav.navigate.mockReset();
  nav.replace.mockReset();
  nav.canGoBack.mockReturnValue(true);
  dock.suppress.mockReset();
  lists.productRefs = ["pack"];
  lists.shopStatus = "ready";
  lists.retry.shop.mockReset();
  lists.refresh.live.mockClear();
  lists.refresh.product.mockClear();
  lists.refresh.shop.mockClear();
});

afterEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
});

describe("รายการโปรด · on /favorite", () => {
  it("mix on > given a phone > the new page, opening on Brands with today's saved brands", () => {
    render(createElement(CustomerFavoriteBrandsScreen));

    expect(screen.getByTestId("saved-guide-screen")).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Brands" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getAllByTestId(/^shops-tile-link-/).length).toBeGreaterThan(0);
  });

  it("brands tab > given a saved brand > its live rate from today's shop list (the saved list carries none, so it read 0%)", () => {
    render(createElement(CustomerFavoriteBrandsScreen));

    expect(screen.getByTestId("shops-tile-brand-grocery-galaxy-1001").textContent).toContain("9.9%");
  });

  it("mix off > given a phone > today's page", () => {
    process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
    render(createElement(CustomerFavoriteBrandsScreen));

    expect(screen.queryByTestId("saved-guide-screen")).toBeNull();
  });

  it("shops tab > given a saved Xtra shop > its shop tile", () => {
    render(createElement(CustomerFavoriteBrandsScreen));

    fireEvent.click(screen.getByRole("tab", { name: "Shops" }));

    expect(screen.getByTestId("shops-tile-xtra-7")).toBeTruthy();
    expect(screen.getByText("1 shops")).toBeTruthy();
  });

  it("products tab > given a saved sample > its Discover card on the shop's live rate", () => {
    render(createElement(CustomerFavoriteBrandsScreen));

    fireEvent.click(screen.getByRole("tab", { name: "Items" }));

    expect(screen.getByTestId("discover-card-pack").textContent).toContain("12.2%");
  });

  it("search > given words > only the tab's matches", () => {
    render(createElement(CustomerFavoriteBrandsScreen));
    fireEvent.click(screen.getByRole("tab", { name: "Shops" }));

    fireEvent.change(screen.getByLabelText("Search partners"), { target: { value: "nothing like it" } });

    expect(screen.queryByTestId("shops-tile-xtra-7")).toBeNull();
    expect(screen.getByText("No matches found")).toBeTruthy();
  });

  it("error > given the saved shops failed > a retry that asks again", () => {
    lists.shopStatus = "error";
    render(createElement(CustomerFavoriteBrandsScreen));
    fireEvent.click(screen.getByRole("tab", { name: "Shops" }));

    fireEvent.click(screen.getByText("Try again"));

    expect(lists.retry.shop).toHaveBeenCalledTimes(1);
  });

  it("bottom bar > given the new page in front > asks the bar to stand down", () => {
    render(createElement(CustomerFavoriteBrandsScreen));

    expect(dock.suppress).toHaveBeenLastCalledWith(true);
  });

  it("back > given somewhere to go back to > goes back; otherwise Home", () => {
    render(createElement(CustomerFavoriteBrandsScreen));

    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(nav.back).toHaveBeenCalledTimes(1);

    nav.canGoBack.mockReturnValue(false);
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    // No page behind: the fallback takes this page's place (goBackOr, owner 2026-10-18).
    expect(nav.replace).toHaveBeenCalledWith("/");
  });

  it("refresh > given a pull > one RefreshControl on the page's scroll, and the saved lists and live rates are read again", async () => {
    const { container } = render(createElement(CustomerFavoriteBrandsScreen));
    const control = getOnlyRefreshControl(container);
    expect(control.element?.contains(screen.getByTestId("guide-directory-scroll"))).toBe(true);
    await pullToRefresh(container);
    expect(lists.refresh.shop).toHaveBeenCalledTimes(1);
    expect(lists.refresh.product).toHaveBeenCalledTimes(1);
    expect(lists.refresh.live).toHaveBeenCalledTimes(1);
    expect(getOnlyRefreshControl(container).refreshing).toBe(false);
  });
});
