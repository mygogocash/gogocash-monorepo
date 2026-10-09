import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// designMix.ts reads EXPO_PUBLIC_DESIGN_MIX once, at import, so the piece must be
// switched on before any import below runs.
vi.hoisted(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "homeServiceGrid,homeSearchBar,homeQuestBadge";
});

// Same seams as customer-home.render.test.tsx: device locale and observability are
// not the behavior under test.
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("@mobile/observability/client", () => ({
  resetObservabilityIdentity: vi.fn(),
}));

import { FavoriteBrandsProvider } from "@mobile/account/FavoriteBrandsProvider";
import { ToastProvider } from "@mobile/components/Toast";
import { LocaleProvider } from "@mobile/i18n/LocaleProvider";
import { CustomerShellContext } from "@mobile/navigation/CustomerShellProvider";
import { CustomerHomeScreen } from "@mobile/screens/CustomerHomeScreen";

const DEFAULT_WINDOW_WIDTH = window.innerWidth;

function setViewportWidth(width: number) {
  Object.defineProperty(document.documentElement, "clientWidth", {
    configurable: true,
    value: width,
  });
  act(() => window.dispatchEvent(new Event("resize")));
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    value: width,
    writable: true,
  });
}

function renderLegacyHome() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    createElement(
      LocaleProvider,
      {},
      createElement(
        ToastProvider,
        {},
        createElement(
          FavoriteBrandsProvider,
          {},
          createElement(
            QueryClientProvider,
            { client: queryClient },
            createElement(
              CustomerShellContext.Provider,
              { value: "legacy" },
              createElement(CustomerHomeScreen),
            ),
          ),
        ),
      ),
    ),
  );
}

afterEach(() => {
  setViewportWidth(DEFAULT_WINDOW_WIDTH);
});

describe("legacy Home in the local design mix", () => {
  it("legacy Home > given the new service grid is mixed in > then the category row is gone", () => {
    // Owner, 2026-10-07: the grid's Shop entry already reaches every category,
    // so the old row of category pills is a duplicate.
    setViewportWidth(390);
    renderLegacyHome();
    expect(screen.queryByTestId("browse-shortcuts-scroll-viewport")).toBeNull();
  });

  it("legacy Home > given the new search bar is mixed in > then the header shows the search bar", () => {
    setViewportWidth(390);
    renderLegacyHome();
    expect(
      screen.getByRole("button", {
        name: "Search brands, stores, products, and cashback offers",
      }),
    ).toBeTruthy();
  });

  it("legacy Home > given the trophy is mixed in > then it replaces the round search button", () => {
    setViewportWidth(390);
    renderLegacyHome();
    expect(screen.queryByRole("button", { name: "Search" })).toBeNull();
    expect(screen.getByRole("link", { name: /^GoGoQuest/ })).toBeTruthy();
  });
});
