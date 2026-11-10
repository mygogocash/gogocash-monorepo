import { createElement, type ComponentType } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { webBrandDirectory, webProductDiscovery, webShopDirectory } from "@mobile/design/webDesignParity";

/*
 * #6058 task 4: the directory pages' own sort and filter pills (the design-mix
 * off layouts: Explore Brands, All shops, Discover). A pill that changes the
 * sort or the cashback minimum ticks `segmentChange`; the pill already on is
 * silent. Only the policy MOMENT is observed. The guide layouts share one sort
 * sheet, pinned in picker-haptics-guides.render.test.tsx.
 */
const playHaptic = vi.hoisted(() => vi.fn());
vi.mock("@mobile/lib/hapticMoment", () => ({ playHaptic }));

vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return { ...actual, useWindowDimensions: () => ({ fontScale: 1, height: 844, scale: 1, width: 390 }) };
});
vi.mock("expo-router", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("expo-router");
  return {
    ...actual,
    useRouter: () => ({ back: vi.fn(), canGoBack: () => true, navigate: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  };
});
vi.mock("@mobile/navigation/bottomNavHost", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/navigation/bottomNavHost")>();
  return { ...actual, useSuppressHostedBottomNav: vi.fn() };
});
vi.mock("@mobile/account/useDirectoryOfferBrowse", () => ({
  useDirectoryOfferBrowse: () => ({ error: null, refresh: vi.fn(), retry: vi.fn(), status: "ready", stores: [] }),
}));
vi.mock("@mobile/account/useXtraShopsPage", () => ({
  useXtraShopsPage: () => ({ refresh: vi.fn(), retry: vi.fn(), status: "ready", stores: [], total: 0, totalPages: 0 }),
}));

import { CustomerBrandDirectoryScreen } from "@mobile/screens/discovery/CustomerBrandDirectoryScreen";
import { CustomerProductDiscoveryScreen } from "@mobile/screens/discovery/CustomerProductDiscoveryScreen";
import { CustomerShopDirectoryScreen } from "@mobile/screens/discovery/CustomerShopDirectoryScreen";

beforeEach(() => {
  playHaptic.mockClear();
  process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
});

type Pill = { readonly label: string; readonly value: string };

/** One sort pill that is not the page's default, taken from the page's own list. */
function otherPill(all: readonly Pill[], defaultValue: string): Pill {
  return all.find((pill) => pill.value !== defaultValue) as Pill;
}

const SORTS: ReadonlyArray<{ name: string; Screen: ComponentType; all: readonly Pill[]; defaultValue: string }> = [
  { name: "Explore Brands", Screen: CustomerBrandDirectoryScreen, all: webBrandDirectory.sortPills, defaultValue: "all" },
  { name: "All shops", Screen: CustomerShopDirectoryScreen, all: webShopDirectory.sortPills, defaultValue: "highest_cashback" },
  { name: "Discover", Screen: CustomerProductDiscoveryScreen, all: webProductDiscovery.sortPills, defaultValue: "popular" },
];

describe("directory pages: the sort pills", () => {
  for (const page of SORTS) {
    it(`${page.name} > given another sort > then one segmentChange, and the sort already on is silent`, () => {
      const other = otherPill(page.all, page.defaultValue);
      render(createElement(page.Screen));

      fireEvent.click(screen.getByRole("button", { name: other.label }));
      expect(playHaptic.mock.calls).toEqual([["segmentChange"]]);

      // The pill just chosen is now the one on: pressing it again changes nothing.
      fireEvent.click(screen.getByRole("button", { name: other.label }));
      expect(playHaptic).toHaveBeenCalledTimes(1);
    });
  }
});

describe("Discover: the cashback minimum pills", () => {
  it("cashback > given a higher minimum > then one segmentChange, and the minimum already on is silent", () => {
    const [anyPercent, fivePercent] = webProductDiscovery.cashbackFilters;
    render(createElement(CustomerProductDiscoveryScreen));

    fireEvent.click(screen.getByRole("button", { name: anyPercent?.label }));
    expect(playHaptic).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: fivePercent?.label }));
    expect(playHaptic.mock.calls).toEqual([["segmentChange"]]);

    fireEvent.click(screen.getByRole("button", { name: fivePercent?.label }));
    expect(playHaptic).toHaveBeenCalledTimes(1);
  });
});
