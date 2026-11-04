import { createElement, type ComponentType } from "react";
import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * All shops, Explore Brands, Categories and Discover (design mix) already had a
 * pull, but it dropped the spinner on the next frame, before anything had been
 * read again — on a phone the list "refreshed" with yesterday's rows. Each now
 * re-reads its own lists and keeps the spinner up until they are in.
 */
const gate = vi.hoisted(() => {
  const state = { open: Promise.resolve(), release: () => undefined as void };
  return {
    close() {
      state.open = new Promise<void>((resolve) => {
        state.release = resolve;
      });
    },
    get promise() {
      return state.open;
    },
    release: () => state.release(),
  };
});
const spies = vi.hoisted(() => ({
  live: vi.fn(() => gate.promise),
  resource: vi.fn(() => gate.promise),
  xtra: vi.fn(() => gate.promise),
}));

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
// Every account resource the pages read (catalog, categories, page banner), with retry gated.
vi.mock("@mobile/account/customerAccountResource", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/account/customerAccountResource")>();
  return {
    ...actual,
    useCustomerAccountResource: (options: Parameters<typeof actual.useCustomerAccountResource>[0]) => ({
      ...actual.useCustomerAccountResource(options),
      retry: spies.resource,
    }),
  };
});
vi.mock("@mobile/account/useDirectoryOfferBrowse", () => ({
  useDirectoryOfferBrowse: () => ({ error: null, refresh: spies.live, retry: vi.fn(), status: "ready", stores: [] }),
}));
vi.mock("@mobile/account/useXtraShopsPage", () => ({
  useXtraShopsPage: () => ({ refresh: spies.xtra, retry: vi.fn(), status: "ready", stores: [], total: 0, totalPages: 0 }),
}));

import { CustomerBrandDirectoryScreen } from "@mobile/screens/discovery/CustomerBrandDirectoryScreen";
import { CustomerCategoryDirectoryScreen } from "@mobile/screens/discovery/CustomerCategoryDirectoryScreen";
import { CustomerProductDiscoveryScreen } from "@mobile/screens/discovery/CustomerProductDiscoveryScreen";
import { CustomerShopDirectoryScreen } from "@mobile/screens/discovery/CustomerShopDirectoryScreen";
import { getOnlyRefreshControl } from "@mobile/test-support/refreshControls";

const PAGES: ReadonlyArray<{ name: string; piece: string; Screen: ComponentType; own: keyof typeof spies }> = [
  { name: "All shops", own: "xtra", piece: "guideShops", Screen: CustomerShopDirectoryScreen },
  { name: "Explore Brands", own: "resource", piece: "guideBrands", Screen: CustomerBrandDirectoryScreen },
  { name: "Categories", own: "live", piece: "guideCategories", Screen: CustomerCategoryDirectoryScreen },
  { name: "Discover", own: "live", piece: "guideDiscover", Screen: CustomerProductDiscoveryScreen },
];

beforeEach(() => {
  gate.close();
  for (const spy of Object.values(spies)) spy.mockClear();
});

afterEach(() => {
  gate.release();
  process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
});

describe("directory pages · pull to refresh waits for the data", () => {
  for (const page of PAGES) {
    it(`${page.name} > given a pull > its lists are read again and the spinner stays up until they are in`, async () => {
      process.env.EXPO_PUBLIC_DESIGN_MIX = page.piece;
      const { container } = render(createElement(page.Screen));
      let done: Promise<unknown> = Promise.resolve();
      act(() => {
        done = Promise.resolve(getOnlyRefreshControl(container).onRefresh?.());
      });
      // Well past a frame: the old pull had already dropped the spinner here.
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 60));
      });
      expect(spies[page.own]).toHaveBeenCalled();
      expect(getOnlyRefreshControl(container).refreshing).toBe(true);
      await act(async () => {
        gate.release();
        await done;
      });
      expect(getOnlyRefreshControl(container).refreshing).toBe(false);
    });
  }
});
