import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

// designMix.ts reads EXPO_PUBLIC_DESIGN_MIX on use, and only in a dev build.
vi.hoisted(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "shopPage";
});

// Same seams as shop-detail-v2-extras.render.test.tsx, trimmed to what the first paint needs.
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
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
  useCustomerAccountResource: (options: { fixtureData: unknown }) => ({
    data: options.fixtureData,
    endpoint: "/fixture",
    error: null,
    retry: vi.fn(),
    source: "fixtures",
    status: "ready" as const,
  }),
}));

import { ToastProvider } from "@mobile/components/Toast";
import { CustomerShopDetailScreen } from "@mobile/screens/CustomerShopDetailScreen";

function setViewportWidth(width: number) {
  Object.defineProperty(document.documentElement, "clientWidth", { configurable: true, value: width });
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width, writable: true });
  act(() => window.dispatchEvent(new Event("resize")));
}

describe("shop page in the local design mix (owner, 2 Oct: the new shop page on the old base)", () => {
  it("given the shopPage piece on the old (legacy) shell on a phone > then the new shop page body renders", () => {
    setViewportWidth(390);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(
          ToastProvider,
          {},
          // Production has no 2.0 shell switch: the legacy shell is the only one, so v2's
          // CustomerShellContext "legacy" wrapper is dropped.
          createElement(CustomerShopDetailScreen, {}),
        ),
      ),
    );
    expect(screen.getByTestId("shop-detail-v2")).toBeTruthy();
  });
});
