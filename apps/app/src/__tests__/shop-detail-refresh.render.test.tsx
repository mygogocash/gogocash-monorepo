import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * A shop's page (the drawn brand page, design mix "guideBrand", and the borrowed
 * v2 body, "shopPage") had a pull whose spinner was pinned to false: it ended
 * the moment it began, before the shop or its coupons were read again. Each
 * page now carries one RefreshControl that holds until both are in.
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
const retries = vi.hoisted(() => ({ calls: [] as string[] }));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return { ...actual, useWindowDimensions: () => ({ fontScale: 1, height: 844, scale: 1, width: 390 }) };
});
vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => ({ isAuthed: true, ready: true }),
}));
vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => ({ access_token: "backend-jwt", _id: "member-1" }),
}));
vi.mock("@mobile/auth/sharedSessionStore", () => ({
  getSharedSessionStore: async () => ({ getSession: async () => null }),
}));
vi.mock("@mobile/navigation/appChrome", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/navigation/appChrome")>()),
  useMarketCompareEnabled: () => false,
}));
vi.mock("@mobile/account/customerAccountResource", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/account/customerAccountResource")>()),
  useCustomerAccountResource: (options: { fixtureData: unknown; resourceId: string }) => ({
    data: options.fixtureData,
    endpoint: "/fixture",
    error: null,
    retry: () => {
      retries.calls.push(options.resourceId);
      return gate.promise;
    },
    source: "fixtures",
    status: "ready" as const,
  }),
}));

import { ToastProvider } from "@mobile/components/Toast";
import { CustomerShopDetailScreen } from "@mobile/screens/CustomerShopDetailScreen";
import { getOnlyRefreshControl } from "@mobile/test-support/refreshControls";

function renderShop() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    createElement(QueryClientProvider, { client: queryClient }, createElement(ToastProvider, {}, createElement(CustomerShopDetailScreen, {}))),
  );
}

beforeEach(() => {
  gate.close();
  retries.calls = [];
});

afterEach(() => {
  gate.release();
  process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
});

describe("shop page · pull to refresh waits for the shop and its coupons", () => {
  for (const piece of ["guideBrand", "shopPage"]) {
    it(`${piece} > given a pull > one RefreshControl, the shop and coupons are read again, and the spinner holds until they are in`, async () => {
      process.env.EXPO_PUBLIC_DESIGN_MIX = piece;
      const { container } = renderShop();
      expect(screen.getByTestId(piece === "guideBrand" ? "guide-brand" : "shop-detail-v2")).toBeTruthy();
      let done: Promise<unknown> = Promise.resolve();
      act(() => {
        done = Promise.resolve(getOnlyRefreshControl(container).onRefresh?.());
      });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 60));
      });
      expect(retries.calls).toEqual(expect.arrayContaining(["merchant", "merchantCoupons"]));
      expect(getOnlyRefreshControl(container).refreshing).toBe(true);
      await act(async () => {
        gate.release();
        await done;
      });
      expect(getOnlyRefreshControl(container).refreshing).toBe(false);
    });
  }
});
