import { createElement } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Favourites across the desktop line (1024): slice 1.4, item 18. Below the line, with the
 * guideSaved mix on, the page is the drawn guide; from the line up it is today's page, and
 * the screen swaps one for the other there. The screen keeps one search for both, and the
 * guide's tab for when the guide comes back.
 */
const screenSize = vi.hoisted(() => ({ width: 390 }));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return { ...actual, useWindowDimensions: () => ({ fontScale: 1, height: 844, scale: 1, width: screenSize.width }) };
});

vi.mock("expo-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("expo-router")>()),
  useRouter: () => ({ back: vi.fn(), canGoBack: () => true, navigate: vi.fn(), push: vi.fn(), replace: vi.fn() }),
}));

// One saved Xtra shop and no saved products; the saved brands are the fixture rows.
vi.mock("@mobile/account/useSavedItems", () => ({
  useSavedItems: (kind: "product" | "shop") => ({
    isSaved: () => true,
    refresh: async () => undefined,
    refs: [],
    retry: () => undefined,
    status: "ready",
    stores:
      kind === "shop"
        ? [{ brand: "BoxHero", cashback: "58.1%", href: "/shop/o?xtra=1&xtraShopId=7", id: "xtra-7", isXtra: true, logoUri: "", platform: "Shopee", tint: "#000", xtraShopId: 7 }]
        : [],
    toggle: () => undefined,
  }),
}));
vi.mock("@mobile/account/useDirectoryOfferBrowse", () => ({
  useDirectoryOfferBrowse: () => ({ error: null, refresh: async () => undefined, retry: () => undefined, status: "ready", stores: [] }),
}));

import { CustomerFavoriteBrandsScreen } from "@mobile/screens/CustomerFavoriteBrandsScreen";

/** Redraws the screen after each width change, as a fold or a rotation does. */
function drawFavorites(width: number) {
  screenSize.width = width;
  const view = render(createElement(CustomerFavoriteBrandsScreen));
  return {
    resizeTo(next: number) {
      screenSize.width = next;
      act(() => view.rerender(createElement(CustomerFavoriteBrandsScreen)));
    },
  };
}

const guideSearch = () => screen.getByLabelText("Search partners") as HTMLInputElement;
const pageSearch = () => screen.getByPlaceholderText("Search brands") as HTMLInputElement;
const tabSelected = (name: string) => screen.getByRole("tab", { name }).getAttribute("aria-selected");

beforeEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "guideSaved";
});
afterEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
});

describe("Favourites across the desktop line (1024)", () => {
  it("guide > Shops and a search, then 1280 wide > today's saved brands have the search, and back at 390 the guide is on Shops with it", () => {
    const page = drawFavorites(390);
    fireEvent.click(screen.getByRole("tab", { name: "Shops" }));
    fireEvent.change(guideSearch(), { target: { value: "box" } });
    expect(screen.getByTestId("shops-tile-xtra-7")).toBeTruthy();

    page.resizeTo(1280);
    expect(pageSearch().value).toBe("box");
    expect(screen.getByText("No brands match")).toBeTruthy();

    page.resizeTo(390);
    expect(tabSelected("Shops")).toBe("true");
    expect(guideSearch().value).toBe("box");
    expect(screen.getByTestId("shops-tile-xtra-7")).toBeTruthy();
  });

  it("desktop > a search, then 390 wide > the guide's brands have it, and a new search there is today's at 1280", () => {
    const page = drawFavorites(1280);
    fireEvent.change(pageSearch(), { target: { value: "glow" } });

    page.resizeTo(390);
    expect(tabSelected("Brands")).toBe("true");
    expect(guideSearch().value).toBe("glow");
    expect(screen.getByTestId("shops-tile-brand-glow-theory-1005")).toBeTruthy();
    expect(screen.queryByTestId("shops-tile-brand-grocery-galaxy-1001")).toBeNull();

    fireEvent.change(guideSearch(), { target: { value: "galaxy" } });
    page.resizeTo(1280);
    expect(pageSearch().value).toBe("galaxy");
  });
});
