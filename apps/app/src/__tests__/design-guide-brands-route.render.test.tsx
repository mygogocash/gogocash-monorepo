import { createElement } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Explore Brands in the new look (owner approved the layout 2026-10-10): the
 * same page as All shops design C, with today's brand list, five sorts and
 * words, and no shop-type button. The sort button reads "Sort by" until a
 * sort is picked ("All" would repeat the "All" category). Phone width only;
 * the mix piece is "guideBrands".
 */
const nav = vi.hoisted(() => ({ back: vi.fn(), canGoBack: vi.fn(() => true), navigate: vi.fn(), replace: vi.fn() }));
const dock = vi.hoisted(() => ({ suppress: vi.fn() }));

vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    useWindowDimensions: () => ({ fontScale: 1, height: 844, scale: 1, width: 390 }),
  };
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

import { CustomerBrandDirectoryScreen } from "@mobile/screens/discovery/CustomerBrandDirectoryScreen";

function tileNames(): string[] {
  return screen
    .queryAllByTestId(/^shops-tile-link-/)
    .map((link) => link.getAttribute("aria-label") ?? "");
}

function rates(): number[] {
  return tileNames().map((label) => Number.parseFloat(label.match(/ ([\d.]+)% cashback$/)?.[1] ?? "NaN"));
}

beforeEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "guideBrands";
  nav.back.mockReset();
  nav.navigate.mockReset();
  nav.replace.mockReset();
  nav.canGoBack.mockReset();
  nav.canGoBack.mockReturnValue(true);
  dock.suppress.mockReset();
});

afterEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
});

describe("Explore Brands · the All shops design on the real page", () => {
  it("mix on > given a phone > shows the new page with today's title, brands and count", () => {
    render(createElement(CustomerBrandDirectoryScreen));

    expect(screen.getByTestId("shops-guide-screen")).toBeTruthy();
    expect(screen.getByText("Explore Brands")).toBeTruthy();
    expect(tileNames().length).toBeGreaterThan(0);
    expect(tileNames().length).toBeLessThanOrEqual(24);
    expect(screen.getByText(/^\d+ brands$/)).toBeTruthy();
  });

  it("mix off > given a phone > keeps today's page", () => {
    process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
    render(createElement(CustomerBrandDirectoryScreen));

    expect(screen.queryByTestId("shops-guide-screen")).toBeNull();
  });

  it("filters > given the page > has no shop-type button, and sort reads 'Sort by' (no colon, as drawn) until one is picked", () => {
    render(createElement(CustomerBrandDirectoryScreen));

    expect(screen.queryByTestId("shops-type-button")).toBeNull();
    expect(screen.getByTestId("shops-sort-button").textContent).toBe("Sort by");
  });

  it("sort > given today's five > lowest cashback reorders the brands and names the button", () => {
    render(createElement(CustomerBrandDirectoryScreen));

    fireEvent.click(screen.getByTestId("shops-sort-button"));
    const sheet = screen.getByTestId("shops-sort-sheet");
    for (const label of ["All", "Popular", "Latest", "Highest Cashback", "Lowest Cashback"]) {
      expect(within(sheet).getByText(label)).toBeTruthy();
    }
    expect(within(sheet).getByTestId("shops-option-all").getAttribute("aria-selected")).toBe("true");
    fireEvent.click(within(sheet).getByTestId("shops-option-lowest_cashback"));

    const lowestFirst = rates();
    expect([...lowestFirst].sort((x, y) => x - y)).toEqual(lowestFirst);
    expect(screen.getByTestId("shops-sort-button").textContent).toContain("Lowest Cashback");
  });

  it("nothing found > given a search with no match > shows today's brand words", () => {
    render(createElement(CustomerBrandDirectoryScreen));

    fireEvent.change(screen.getByLabelText("Search partners"), { target: { value: "zzzz-no-such-brand" } });

    expect(tileNames()).toEqual([]);
    expect(screen.getByText("No brands match those filters.")).toBeTruthy();
    expect(screen.getByText("Try another search or category.")).toBeTruthy();
  });

  it("bottom bar and back > given the new page in front > the bar stands down; back goes back, else Home", () => {
    render(createElement(CustomerBrandDirectoryScreen));
    expect(dock.suppress).toHaveBeenLastCalledWith(true);

    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(nav.back).toHaveBeenCalledTimes(1);
    nav.canGoBack.mockReturnValue(false);
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    // No page behind: the fallback takes this page's place (goBackOr, owner 2026-10-18).
    expect(nav.replace).toHaveBeenCalledWith("/");
  });
});
