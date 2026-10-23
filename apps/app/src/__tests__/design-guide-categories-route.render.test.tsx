import { createElement } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Categories, design B wired to the real page (owner picked 2026-10-10, "B
 * with gray icon > apply"): today's categories and search through the new
 * rows, each with its shop count and logos from the same shop list as All
 * shops. Phone width only; the mix piece is "guideCategories". It has a back
 * arrow and stands the bottom bar down while it is in front.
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

import { CustomerCategoryDirectoryScreen } from "@mobile/screens/discovery/CustomerCategoryDirectoryScreen";

function rows(): HTMLElement[] {
  return screen.queryAllByTestId(/^categories-row-(?!disc|logo)/);
}

beforeEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "guideCategories";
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

describe("Categories · design B on the real page", () => {
  it("mix on > given a phone > shows a row per category of today's list, each with its shop count", () => {
    render(createElement(CustomerCategoryDirectoryScreen));

    expect(screen.getByTestId("categories-guide-screen")).toBeTruthy();
    expect(rows().map((row) => row.getAttribute("data-testid"))).toContain("categories-row-Travel");
    for (const row of rows()) {
      expect(row.textContent).toMatch(/\d+ shops$/);
      expect(within(row).queryAllByTestId(/^categories-row-logo-/).length).toBeLessThanOrEqual(3);
    }
    expect(rows().some((row) => within(row).queryAllByTestId(/^categories-row-logo-/).length > 0)).toBe(true);
  });

  it("mix off > given a phone > keeps today's page", () => {
    process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
    render(createElement(CustomerCategoryDirectoryScreen));

    expect(screen.queryByTestId("categories-guide-screen")).toBeNull();
  });

  it("search > given a category's name > only that category is left; no match shows today's words", () => {
    render(createElement(CustomerCategoryDirectoryScreen));

    fireEvent.change(screen.getByLabelText("Find a category"), { target: { value: "trav" } });
    expect(rows().map((row) => row.getAttribute("data-testid"))).toEqual(["categories-row-Travel"]);

    fireEvent.change(screen.getByLabelText("Find a category"), { target: { value: "zzz-no-such" } });
    expect(rows()).toEqual([]);
    expect(screen.getByText("No categories match that search.")).toBeTruthy();
  });

  it("bottom bar and back > given the new page in front > the bar stands down; back goes back, else Home", () => {
    render(createElement(CustomerCategoryDirectoryScreen));
    expect(dock.suppress).toHaveBeenLastCalledWith(true);

    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(nav.back).toHaveBeenCalledTimes(1);
    nav.canGoBack.mockReturnValue(false);
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    // No page behind: the fallback takes this page's place (goBackOr, owner 2026-10-18).
    expect(nav.replace).toHaveBeenCalledWith("/");
  });
});
