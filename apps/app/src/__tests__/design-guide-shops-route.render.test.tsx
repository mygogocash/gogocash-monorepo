import { createElement } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * All shops, design C wired to the real page (owner picked 2026-10-10): the
 * same search, categories, shop type, sort, count and pages as today, through
 * the new three-a-row page. Phone width only; the mix piece is "guideShops".
 * Opened from Home's "See all", it has a back arrow and stands the bottom bar
 * down while it is in front.
 */
const nav = vi.hoisted(() => ({ back: vi.fn(), canGoBack: vi.fn(() => true), navigate: vi.fn() }));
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
    useRouter: () => ({ back: nav.back, canGoBack: nav.canGoBack, navigate: nav.navigate, push: vi.fn(), replace: vi.fn() }),
  };
});

vi.mock("@mobile/navigation/bottomNavHost", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/navigation/bottomNavHost")>();
  return { ...actual, useSuppressHostedBottomNav: dock.suppress };
});

import { CustomerShopDirectoryScreen } from "@mobile/screens/discovery/CustomerShopDirectoryScreen";

function rates(): number[] {
  return tileNames().map((label) => Number.parseFloat(label.match(/ ([\d.]+)% cashback$/)?.[1] ?? "NaN"));
}

function tileNames(): string[] {
  return screen
    .getAllByTestId(/^shops-tile-link-/)
    .map((link) => link.getAttribute("aria-label") ?? "");
}

beforeEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "guideShops";
  nav.back.mockReset();
  nav.navigate.mockReset();
  nav.canGoBack.mockReset();
  nav.canGoBack.mockReturnValue(true);
  dock.suppress.mockReset();
});

afterEach(() => {
  delete process.env.EXPO_PUBLIC_DESIGN_MIX;
});

describe("All shops · design C on the real page", () => {
  it("mix on > given a phone > shows the new page with today's shops and count", () => {
    render(createElement(CustomerShopDirectoryScreen));

    expect(screen.getByTestId("shops-guide-screen")).toBeTruthy();
    expect(tileNames().length).toBeGreaterThan(0);
    // Today's count is every match; a page shows 24 of them.
    expect(screen.getByText(/^\d+ shops$/)).toBeTruthy();
    expect(tileNames().length).toBeLessThanOrEqual(24);
  });

  it("mix off > given a phone > keeps today's page", () => {
    delete process.env.EXPO_PUBLIC_DESIGN_MIX;
    render(createElement(CustomerShopDirectoryScreen));

    expect(screen.queryByTestId("shops-guide-screen")).toBeNull();
  });

  it("sort > given lowest cashback > the page's own sort reorders the tiles", () => {
    render(createElement(CustomerShopDirectoryScreen));
    const highestFirst = rates();
    expect(highestFirst[0]).toBeGreaterThan(highestFirst.at(-1) ?? 0);

    fireEvent.click(screen.getByTestId("shops-sort-button"));
    fireEvent.click(within(screen.getByTestId("shops-sort-sheet")).getByTestId("shops-option-lowest_cashback"));

    const lowestFirst = rates();
    expect(lowestFirst[0]).toBeLessThan(lowestFirst.at(-1) ?? 0);
    expect([...lowestFirst].sort((x, y) => x - y)).toEqual(lowestFirst);
    expect(screen.getByTestId("shops-sort-button").textContent).toContain("Lowest Cashback");
  });

  it("search > given a shop's name > only that shop is left", () => {
    render(createElement(CustomerShopDirectoryScreen));
    const first = tileNames()[0] ?? "";
    const name = first.replace(/ \S+ cashback$/, "");

    fireEvent.change(screen.getByLabelText("Search partners"), { target: { value: name } });

    expect(tileNames().every((label) => label.startsWith(name))).toBe(true);
  });

  it("bottom bar > given the new page in front > asks the bar to stand down", () => {
    render(createElement(CustomerShopDirectoryScreen));

    expect(dock.suppress).toHaveBeenLastCalledWith(true);
  });

  it("back > given somewhere to go back to > goes back; otherwise Home", () => {
    render(createElement(CustomerShopDirectoryScreen));

    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(nav.back).toHaveBeenCalledTimes(1);

    nav.canGoBack.mockReturnValue(false);
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(nav.navigate).toHaveBeenCalledWith("/");
  });
});
