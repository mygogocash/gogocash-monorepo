import { createElement } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * One category's page, design A (owner picked 2026-10-10, canvas "หน้าหมวดหมู่"
 * A1): the All shops page opened on the category — its name as the title, All
 * shops' search words, today's chips with this one picked, today's five sorts
 * behind "Sort by", the count in shops, and today's shops as small tiles.
 * Phone width only; the mix piece is "guideCategoryPage".
 */
const nav = vi.hoisted(() => ({ back: vi.fn(), canGoBack: vi.fn(() => true), navigate: vi.fn(), replace: vi.fn(), push: vi.fn() }));
const dock = vi.hoisted(() => ({ suppress: vi.fn() }));
const browse = vi.hoisted(() => ({ refetch: vi.fn(async () => undefined) }));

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
    useRouter: () => ({ back: nav.back, canGoBack: nav.canGoBack, navigate: nav.navigate, push: nav.push, replace: nav.replace }),
  };
});

vi.mock("@mobile/navigation/bottomNavHost", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/navigation/bottomNavHost")>();
  return { ...actual, useSuppressHostedBottomNav: dock.suppress };
});

// Today's category list read, with its refetch watched (pull to refresh).
vi.mock("@mobile/account/useCategoryOfferBrowse", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/account/useCategoryOfferBrowse")>();
  return {
    useCategoryOfferBrowse: (...args: Parameters<typeof actual.useCategoryOfferBrowse>) => ({
      ...actual.useCategoryOfferBrowse(...args),
      refetch: browse.refetch,
    }),
  };
});

import { CustomerCategoryDetailScreen } from "@mobile/screens/CustomerCategoryDetailScreen";
import { getOnlyRefreshControl, pullToRefresh } from "@mobile/test-support/refreshControls";

function tileNames(): string[] {
  return screen.queryAllByTestId(/^shops-tile-link-/).map((link) => link.getAttribute("aria-label") ?? "");
}

function renderTravel() {
  return render(createElement(CustomerCategoryDetailScreen, { categoryName: "Travel" }));
}

beforeEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "guideCategoryPage";
  for (const fn of [nav.back, nav.navigate, nav.replace, nav.push, nav.canGoBack, dock.suppress]) fn.mockReset();
  nav.canGoBack.mockReturnValue(true);
  browse.refetch.mockClear();
});

afterEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
});

describe("Category page · design A on the real page", () => {
  it("mix on > given a phone > the category's name heads the All shops page, with its shops and count", () => {
    renderTravel();

    expect(screen.getByTestId("shops-guide-screen")).toBeTruthy();
    expect(screen.getByRole("heading").textContent).toBe("Travel");
    expect(screen.getByLabelText("Search partners")).toBeTruthy();
    expect(tileNames().length).toBeGreaterThan(0);
    expect(screen.getByText(`${tileNames().length} shops`)).toBeTruthy();
  });

  it("mix off > given a phone > keeps today's page", () => {
    process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
    renderTravel();

    expect(screen.queryByTestId("shops-guide-screen")).toBeNull();
  });

  it("filters > given the page > no shop type; sort reads 'Sort by' and holds today's five", () => {
    renderTravel();

    expect(screen.queryByTestId("shops-type-button")).toBeNull();
    expect(screen.getByTestId("shops-sort-button").textContent).toBe("Sort by");
    fireEvent.click(screen.getByTestId("shops-sort-button"));
    const sheet = screen.getByTestId("shops-sort-sheet");
    for (const label of ["All", "Popular", "Latest", "Highest Cashback", "Lowest Cashback"]) {
      expect(within(sheet).getByText(label)).toBeTruthy();
    }
  });

  it("chips > given today's list > this category is picked; another opens its page, All opens Explore Brands", () => {
    renderTravel();

    expect(screen.getByTestId("shops-category-Travel").getAttribute("aria-selected")).toBe("true");
    fireEvent.click(screen.getByTestId("shops-category-Others"));
    expect(nav.push).toHaveBeenLastCalledWith("/category/Others");
    fireEvent.click(screen.getByTestId("shops-category-All"));
    expect(nav.push).toHaveBeenLastCalledWith("/brand");
  });

  it("search > given no match > shows today's words", () => {
    renderTravel();

    fireEvent.change(screen.getByLabelText("Search partners"), { target: { value: "zzz-no-such-shop" } });

    expect(tileNames()).toEqual([]);
    expect(screen.getByText("No stores match that search.")).toBeTruthy();
    expect(screen.getByText("Try another brand or clear the search field.")).toBeTruthy();
  });

  it("bottom bar and back > given the new page in front > the bar stands down; back goes back, else Categories", () => {
    renderTravel();
    expect(dock.suppress).toHaveBeenLastCalledWith(true);

    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(nav.back).toHaveBeenCalledTimes(1);
    nav.canGoBack.mockReturnValue(false);
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    // No page behind: the fallback takes this page's place (goBackOr, owner 2026-10-18).
    expect(nav.replace).toHaveBeenCalledWith("/category");
  });

  it("refresh > given a pull > one RefreshControl on the page's scroll, and the category's shops are read again", async () => {
    const { container } = renderTravel();
    expect(getOnlyRefreshControl(container).element?.contains(screen.getByTestId("guide-directory-scroll"))).toBe(true);
    await pullToRefresh(container);
    expect(browse.refetch).toHaveBeenCalledTimes(1);
    expect(getOnlyRefreshControl(container).refreshing).toBe(false);
  });
});
