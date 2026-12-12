import { createElement, type ReactElement } from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { NavigationContext } from "expo-router/react-navigation";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * The directory guides across the desktop line (1024): slice 1.4, item 24. Below the line,
 * with its design mix on, each of All shops, Explore Brands, Discover and a category's page
 * is a drawn guide; from 1024 up it is today's page. The screen returns one or the other,
 * so a crossing unmounts the guide. The search, category, sort and page were the screen's
 * already; the guide's open sort sheet is the screen's now, so a fold, an unfold or a
 * rotation keeps it. Leaving the page closes the sheet: the screen stays mounted behind
 * the tab or page in front, so a sheet kept through a widen would be drawn again there.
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

/**
 * The page's navigator: whether the page is in front, and its focus and blur listeners.
 * A tab behind the tab in front, or a page under one opened over it, stays mounted.
 */
function pageNavigation() {
  const listeners = new Map<string, Set<() => void>>();
  let focused = true;
  return {
    value: {
      addListener: (event: string, listener: () => void) => {
        const set = listeners.get(event) ?? new Set<() => void>();
        set.add(listener);
        listeners.set(event, set);
        return () => {
          set.delete(listener);
        };
      },
      isFocused: () => focused,
    },
    /** Another tab or page in front (false), or this page in front again (true). */
    focus(next: boolean) {
      act(() => {
        focused = next;
        for (const listener of listeners.get(next ? "focus" : "blur") ?? []) {
          listener();
        }
      });
    },
  };
}

/**
 * Draws the page in its navigator, and redraws it after each width change, as a fold or
 * a rotation does. leave() puts another tab or page in front; comeBack() undoes it.
 */
function drawPage(page: () => ReactElement, width: number) {
  state.width = width;
  const navigation = pageNavigation();
  const inNavigator = () =>
    createElement(
      NavigationContext.Provider,
      { value: navigation.value as never },
      page(),
    );
  const view = render(inNavigator());
  return {
    resizeTo(next: number) {
      state.width = next;
      act(() => view.rerender(inNavigator()));
    },
    leave: () => navigation.focus(false),
    comeBack: () => navigation.focus(true),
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

    it("sort sheet opened at 390, then the page left and come back to > the sheet is closed", () => {
      const view = drawPage(page, 390);
      fireEvent.click(screen.getByTestId("shops-sort-button"));
      expect(sortSheet()).toBeTruthy();

      view.leave();
      view.comeBack();
      expect(screen.getByTestId(guide)).toBeTruthy();
      expect(sortSheet()).toBeNull();
    });

    it("sort sheet opened at 390, then 1280 wide, the page left and 390 wide > no sheet, while away or on return", () => {
      const view = drawPage(page, 390);
      fireEvent.click(screen.getByTestId("shops-sort-button"));
      expect(sortSheet()).toBeTruthy();

      view.resizeTo(1280);
      view.leave();
      // Still mounted behind the tab or page in front, the guide is drawn again at 390.
      view.resizeTo(390);
      expect(screen.getByTestId(guide)).toBeTruthy();
      expect(sortSheet()).toBeNull();

      view.comeBack();
      expect(screen.getByTestId(guide)).toBeTruthy();
      expect(sortSheet()).toBeNull();
    });
  },
);
