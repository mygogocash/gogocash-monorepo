import { createElement, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Search (design C before typing, A after; owner 2026-10-11) wired to the
 * real page: the same search words, history, trending shops and reports as
 * today, through the new page. Phone width only; the mix piece is
 * "guideSearch".
 */
const nav = vi.hoisted(() => ({ back: vi.fn(), replace: vi.fn(), setParams: vi.fn() }));

vi.mock("react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native")>();
  return { ...actual, useWindowDimensions: () => ({ fontScale: 1, height: 852, scale: 1, width: 393 }) };
});

vi.mock("expo-router", () => ({
  Link: ({ children }: { children: ReactNode }) => createElement("a", {}, children),
  useLocalSearchParams: () => ({}),
  usePathname: () => "/search",
  useRouter: () => ({ back: nav.back, canGoBack: () => true, push: vi.fn(), replace: nav.replace, setParams: nav.setParams }),
}));

import { CustomerSearchScreen } from "@mobile/screens/CustomerSearchScreen";

function renderSearch() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(createElement(QueryClientProvider, { client }, createElement(CustomerSearchScreen)));
}

beforeEach(() => {
  globalThis.localStorage.clear();
  nav.back.mockReset();
  nav.setParams.mockReset();
});

afterEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
});

describe("CustomerSearchScreen · new search page", () => {
  it("given the piece is on > then the new page shows today's history, a category grid and three trending shops", async () => {
    process.env.EXPO_PUBLIC_DESIGN_MIX = "guideSearch";
    globalThis.localStorage.setItem("gogocash.search.recent.v1", JSON.stringify(["Traveloka"]));

    renderSearch();

    expect(screen.getByTestId("search-guide-screen")).toBeTruthy();
    expect(await screen.findByLabelText("Traveloka")).toBeTruthy();
    expect(screen.getAllByTestId(/^search-category-/).length).toBeGreaterThan(0);
    expect(screen.getAllByTestId(/^search-trending-/).length).toBeLessThanOrEqual(3);
  });

  it("given a recent search is tapped > then it is searched and synced to the URL as today", async () => {
    process.env.EXPO_PUBLIC_DESIGN_MIX = "guideSearch";
    globalThis.localStorage.setItem("gogocash.search.recent.v1", JSON.stringify(["Traveloka"]));
    renderSearch();

    expect(screen.getByTestId("search-guide-screen")).toBeTruthy();
    fireEvent.click(await screen.findByLabelText("Traveloka"));

    await waitFor(() => expect(nav.setParams).toHaveBeenCalledWith({ q: "Traveloka" }));
  });

  it("given the piece is off > then today's page", () => {
    renderSearch();

    expect(screen.queryByTestId("search-guide-screen")).toBeNull();
    expect(screen.getByTestId("mobile-search-input")).toBeTruthy();
  });
});
