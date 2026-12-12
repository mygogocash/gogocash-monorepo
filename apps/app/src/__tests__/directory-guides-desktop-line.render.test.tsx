import { createElement, type ReactElement } from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * The directory guides across the desktop line (1024): slice 1.4, item 24. Below the line,
 * with its design mix on, each of All shops, Explore Brands, Discover and a category's page
 * is a drawn guide; from 1024 up it is today's page. The screen returns one or the other,
 * so a crossing unmounts the guide. The search, category, sort and page were the screen's
 * already; the guide's open sort sheet is the screen's now, so a fold, an unfold or a
 * rotation keeps it.
 */
const state = vi.hoisted(() => ({ width: 390 }));

vi.mock("react-native", async () => {
  const actual =
    await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    useWindowDimensions: () => ({
      fontScale: 1,
      height: 852,
      scale: 1,
      width: state.width,
    }),
  };
});
vi.mock("expo-router", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("expo-router");
  return {
    ...actual,
    useRouter: () => ({
      back: vi.fn(),
      canGoBack: () => true,
      navigate: vi.fn(),
      push: vi.fn(),
      replace: vi.fn(),
    }),
  };
});
vi.mock("@mobile/navigation/bottomNavHost", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@mobile/navigation/bottomNavHost")>();
  return { ...actual, useSuppressHostedBottomNav: vi.fn() };
});
// The lists two guides read from the server, empty: the cases need only the page around them.
vi.mock("@mobile/account/useDirectoryOfferBrowse", () => ({
  useDirectoryOfferBrowse: () => ({
    error: null,
    refresh: vi.fn(),
    retry: vi.fn(),
    status: "ready",
    stores: [],
  }),
}));
vi.mock("@mobile/account/useXtraShopsPage", () => ({
  useXtraShopsPage: () => ({
    refresh: vi.fn(),
    retry: vi.fn(),
    status: "ready",
    stores: [],
    total: 0,
    totalPages: 0,
  }),
}));

import { CustomerCategoryDetailScreen } from "@mobile/screens/CustomerCategoryDetailScreen";
import { CustomerBrandDirectoryScreen } from "@mobile/screens/discovery/CustomerBrandDirectoryScreen";
import { CustomerProductDiscoveryScreen } from "@mobile/screens/discovery/CustomerProductDiscoveryScreen";
import { CustomerShopDirectoryScreen } from "@mobile/screens/discovery/CustomerShopDirectoryScreen";

const PAGES: ReadonlyArray<{
  name: string;
  piece: string;
  guide: string;
  page: () => ReactElement;
}> = [
  {
    name: "All shops",
    piece: "guideShops",
    guide: "shops-guide-screen",
    page: () => createElement(CustomerShopDirectoryScreen),
  },
  {
    name: "Explore Brands",
    piece: "guideBrands",
    guide: "shops-guide-screen",
    page: () => createElement(CustomerBrandDirectoryScreen),
  },
  {
    name: "Discover",
    piece: "guideDiscover",
    guide: "discover-guide-screen",
    page: () => createElement(CustomerProductDiscoveryScreen),
  },
  {
    name: "A category's page",
    piece: "guideCategoryPage",
    guide: "shops-guide-screen",
    page: () =>
      createElement(CustomerCategoryDetailScreen, { categoryName: "Travel" }),
  },
];

/** Draws the page, and redraws it after each width change, as a fold or a rotation does. */
function drawPage(page: () => ReactElement, width: number) {
  state.width = width;
  const view = render(page());
  return {
    resizeTo(next: number) {
      state.width = next;
      act(() => view.rerender(page()));
    },
  };
}

const sortSheet = () => screen.queryByTestId("shops-sort-sheet");

beforeEach(() => {
  state.width = 390;
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe.each(PAGES)(
  "$name across the desktop line",
  ({ guide, page, piece }) => {
    beforeEach(() => {
      vi.stubEnv("EXPO_PUBLIC_DESIGN_MIX", piece);
    });

    it("sort sheet opened at 390, then 1280 wide and back > the sheet is open again", () => {
      const view = drawPage(page, 390);
      fireEvent.click(screen.getByTestId("shops-sort-button"));
      expect(sortSheet()).toBeTruthy();

      view.resizeTo(1280);
      // Today's page: no guide, so no sheet.
      expect(screen.queryByTestId(guide)).toBeNull();
      expect(sortSheet()).toBeNull();

      view.resizeTo(390);
      expect(screen.getByTestId(guide)).toBeTruthy();
      expect(sortSheet()).toBeTruthy();
    });

    it("a sort picked in the sheet at 390, then 1280 wide and back > the sheet stays closed", () => {
      const view = drawPage(page, 390);
      fireEvent.click(screen.getByTestId("shops-sort-button"));
      const [option] = within(
        screen.getByTestId("shops-sort-sheet"),
      ).getAllByTestId(/^shops-option-/);
      fireEvent.click(option);
      expect(sortSheet()).toBeNull();

      view.resizeTo(1280);
      view.resizeTo(390);
      expect(screen.getByTestId(guide)).toBeTruthy();
      expect(sortSheet()).toBeNull();
    });

    it("a visit that starts at 1280, then 390 wide > the guide opens with no sheet, as today", () => {
      const view = drawPage(page, 1280);
      expect(screen.queryByTestId(guide)).toBeNull();

      view.resizeTo(390);
      expect(screen.getByTestId(guide)).toBeTruthy();
      expect(sortSheet()).toBeNull();
    });
  },
);
