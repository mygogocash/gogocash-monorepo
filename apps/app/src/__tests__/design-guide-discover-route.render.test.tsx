import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Discover, layout 1 (owner picked 2026-10-11, no cashback % chips) on the
 * real page: the drawing's sample products, each on a real shop from today's
 * full shop list, filtered by today's category chips and sorted by today's
 * three sorts ("Popular" first, as drawn). Phone width only; the mix piece
 * is "guideDiscover".
 */
const nav = vi.hoisted(() => ({ back: vi.fn(), canGoBack: vi.fn(() => true), navigate: vi.fn(), replace: vi.fn() }));
const dock = vi.hoisted(() => ({ suppress: vi.fn() }));
const shops = vi.hoisted(() => ({ enabled: [] as boolean[], retry: vi.fn() }));

vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return { ...actual, useWindowDimensions: () => ({ fontScale: 1, height: 852, scale: 1, width: 393 }) };
});

vi.mock("expo-router", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("expo-router");
  return {
    ...actual,
    useRouter: () => ({ back: nav.back, canGoBack: nav.canGoBack, navigate: nav.navigate, push: vi.fn(), replace: nav.replace }),
  };
});

vi.mock("@mobile/navigation/bottomNavHost", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/navigation/bottomNavHost")>();
  return { ...actual, useSuppressHostedBottomNav: dock.suppress };
});

vi.mock("@mobile/account/useDirectoryOfferBrowse", () => ({
  useDirectoryOfferBrowse: (enabled: boolean) => {
    shops.enabled.push(enabled);
    const store = (brand: string, cashback: string) => ({ brand, cashback, href: `/shop/${brand}`, id: brand, logoUri: "", tint: "#000" });
    return {
      error: null,
      retry: shops.retry,
      status: enabled ? "ready" : "idle",
      stores: enabled
        ? [
            store("AliExpress", "4.4%"),
            store("Supersports", "4.1%"),
            store("Power Buy", "2.2%"),
            store("Shein", "12.2%"),
            store("Shopee", "0.29%"),
            store("Lotus's", "2.45%"),
            store("Sephora", "3.9%"),
            store("Kinokuniya", "2.8%"),
          ]
        : null,
    };
  },
}));

import { CustomerProductDiscoveryScreen } from "@mobile/screens/discovery/CustomerProductDiscoveryScreen";

function renderDiscover() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(createElement(QueryClientProvider, { client }, createElement(CustomerProductDiscoveryScreen)));
}

function cardIds(): string[] {
  return screen
    .queryAllByTestId(/^discover-card-link-/)
    .map((link) => link.getAttribute("data-testid")?.replace("discover-card-link-", "") ?? "");
}

beforeEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "guideDiscover";
  nav.back.mockReset();
  nav.navigate.mockReset();
  nav.replace.mockReset();
  nav.canGoBack.mockReturnValue(true);
  dock.suppress.mockReset();
  shops.enabled = [];
});

afterEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
});

describe("Discover · layout 1 on the real page", () => {
  it("mix on > given a phone > shows the new page: Popular across all categories, with the sample count", () => {
    renderDiscover();

    expect(screen.getByTestId("discover-guide-screen")).toBeTruthy();
    expect(screen.getByText("Discover")).toBeTruthy();
    expect(screen.getByTestId("shops-category-All").getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("shops-sort-button").textContent).toBe("Popular");
    expect(cardIds().slice(0, 4)).toEqual(["earbuds", "runner", "watch", "pack"]);
    expect(screen.getByText(`${cardIds().length} products (sample)`)).toBeTruthy();
  });

  it("mix on > given a card > it carries its shop's live rate", () => {
    renderDiscover();

    const card = within(screen.getByTestId("discover-card-pack"));
    expect(card.getByTestId("discover-card-rate").textContent).toBe("Cashback up to 12.2%");
  });

  it("mix off > keeps today's page and loads no shop list", () => {
    process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
    renderDiscover();

    expect(screen.queryByTestId("discover-guide-screen")).toBeNull();
    expect(shops.enabled.every((enabled) => !enabled)).toBe(true);
  });

  it("filters > given the page > no cashback % chips", () => {
    renderDiscover();

    for (const chip of ["Any %", "5%+", "10%+", "15%+"]) {
      expect(screen.queryByText(chip)).toBeNull();
    }
  });

  it("category > given Electronics is tapped > only electronics, and the count follows", () => {
    renderDiscover();

    fireEvent.click(screen.getByTestId("shops-category-Electronics"));

    expect(cardIds()).toEqual(["earbuds", "watch", "laptop", "pad", "tv", "camera"]);
    expect(screen.getByText("6 products (sample)")).toBeTruthy();
  });

  it("sort > given Highest Cashback > the highest rate first and the button names it", () => {
    renderDiscover();

    fireEvent.click(screen.getByTestId("shops-sort-button"));
    fireEvent.click(within(screen.getByTestId("shops-sort-sheet")).getByTestId("shops-option-highCashback"));

    expect(cardIds().slice(0, 3)).toEqual(["pack", "dress", "shades"]);
    expect(screen.getByTestId("shops-sort-button").textContent).toBe("Highest Cashback");
  });

  it("search > given a shop name > only its products", () => {
    renderDiscover();

    fireEvent.change(screen.getByLabelText("Search partners"), { target: { value: "Sephora" } });

    expect(cardIds()).toEqual(["serum"]);
  });

  it("bottom bar and back > given the new page in front > the bar stands down; back goes back, else Home", () => {
    renderDiscover();
    expect(dock.suppress).toHaveBeenLastCalledWith(true);

    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(nav.back).toHaveBeenCalledTimes(1);
    nav.canGoBack.mockReturnValue(false);
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    // No page behind: the fallback takes this page's place (goBackOr, owner 2026-10-18).
    expect(nav.replace).toHaveBeenCalledWith("/");
  });
});
