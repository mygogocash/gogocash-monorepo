import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { OfferSearchMatch } from "@mobile/account/useOfferSearch";
import type { SearchSuggestionSource } from "@mobile/screens/v2/search/searchV2Model";

// expo-localization needs the native `expo` global (same seam as search-empty-states).
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

const routerMock = vi.hoisted(() => ({
  back: vi.fn(),
  canGoBack: vi.fn(() => true),
  push: vi.fn(),
  replace: vi.fn(),
  setParams: vi.fn(),
}));
const localSearchParams = vi.hoisted(() => vi.fn<() => { q?: string }>(() => ({})));

vi.mock("expo-router", async (importOriginal) => ({
  // The harness stub's Link clones its child with the press handler, so a row
  // press runs BrandDetailLink's tracking and the row's onPress for real.
  ...(await importOriginal<Record<string, unknown>>()),
  useLocalSearchParams: () => localSearchParams(),
  usePathname: () => "/search",
  useRouter: () => routerMock,
}));

type OfferSearchState = {
  matches: readonly OfferSearchMatch[];
  status: "error" | "loading" | "ready";
  hasMore?: boolean;
};
const offerSearch = vi.hoisted(() =>
  vi.fn<(query: string) => OfferSearchState>(() => ({ matches: [], status: "ready" })),
);
vi.mock("@mobile/account/useOfferSearch", () => ({
  useOfferSearch: (query: string) => offerSearch(query),
}));

const suggestionTerms = vi.hoisted(() =>
  vi.fn<() => { terms: string[]; source: SearchSuggestionSource }>(() => ({
    source: "featured",
    terms: ["Grocery Galaxy", "Pocket Pantry", "flights"],
  })),
);
vi.mock("@mobile/screens/v2/search/useSearchSuggestionTerms", () => ({
  useSearchSuggestionTerms: () => suggestionTerms(),
}));

const couponRetry = vi.hoisted(() => vi.fn());
vi.mock("@mobile/components/v2/shops/usePublicCouponCounts", () => ({
  usePublicCouponCounts: () => ({
    counts: new Map([["offer-klook", 3]]),
    retry: couponRetry,
    status: "ready",
  }),
}));

const analytics = vi.hoisted(() => ({
  trackEmptyStateShown: vi.fn(),
  trackErrorScreenShown: vi.fn(),
  trackSearchOpen: vi.fn(),
  trackSearchResultClicked: vi.fn(),
  trackSearchSubmit: vi.fn(),
  trackSearchSubmitted: vi.fn(),
}));
vi.mock("@mobile/analytics/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ...analytics,
}));

const recordSpy = vi.hoisted(() => vi.fn());
vi.mock("@mobile/search/searchHistory", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/search/searchHistory")>();
  return {
    ...actual,
    recordSearchQuery: async (query: string) => {
      recordSpy(query);
      return actual.recordSearchQuery(query);
    },
  };
});

import { webHomeSearchPopularPanel } from "@mobile/design/webDesignParity";
import { resetSessionEntrances } from "@mobile/components/v2/useSessionEntrance";
import { SearchV2Screen } from "@mobile/screens/v2/search/SearchV2Screen";

const HISTORY_KEY = "gogocash.search.recent.v1";

function match(overrides: Partial<OfferSearchMatch> = {}): OfferSearchMatch {
  return {
    brand: "Klook Travel",
    cashback: "3.5%",
    category: "Travel",
    expireInDays: null,
    href: "/shop/offer-klook",
    id: "offer-klook",
    logoBackground: "#1D4ED8",
    logoText: "KL",
    logoTextColor: "#EAF3FB",
    showGrabCoupon: false,
    ...overrides,
  };
}

function renderSearch() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const refetch = vi.spyOn(queryClient, "refetchQueries");
  const view = render(
    createElement(QueryClientProvider, { client: queryClient }, createElement(SearchV2Screen)),
  );
  return { ...view, refetch };
}

beforeEach(() => {
  globalThis.localStorage.clear();
  resetSessionEntrances();
  localSearchParams.mockReturnValue({});
  offerSearch.mockImplementation(() => ({ matches: [], status: "ready" }));
  suggestionTerms.mockReturnValue({
    source: "featured",
    terms: ["Grocery Galaxy", "Pocket Pantry", "flights"],
  });
  for (const spy of Object.values(analytics)) spy.mockClear();
  for (const spy of Object.values(routerMock)) spy.mockClear();
  routerMock.canGoBack.mockReturnValue(true);
  recordSpy.mockClear();
  couponRetry.mockClear();
});

describe("SearchV2Screen > landing", () => {
  it("given no history > shows suggestions and categories, no recent section, and fires search_open once", async () => {
    renderSearch();

    expect(screen.getByTestId("mobile-search-input")).toBeTruthy();
    expect(screen.getByPlaceholderText("Search brands")).toBeTruthy();
    expect(screen.getByLabelText("Search brands, stores, products, or cashback")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Back" })).toBeTruthy();
    expect(screen.queryByText("Recent searches")).toBeNull();

    // Resolvable brands become compact rows; a keyword with no shop stays a chip.
    const firstRow = screen.getByTestId("search-v2-suggestion-row-0");
    expect(within(firstRow).getByRole("link", { name: /^Grocery Galaxy/ })).toBeTruthy();
    expect(screen.getByTestId("search-v2-suggestion-row-1")).toBeTruthy();
    expect(screen.queryByTestId("search-v2-suggestion-row-2")).toBeNull();
    expect(screen.getByRole("button", { name: "flights" })).toBeTruthy();

    // Search by category: a 4-column grid of links into /category/{name}.
    expect(screen.getByText("Search by category")).toBeTruthy();
    expect(screen.getByTestId("search-v2-category-grid")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Travel" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Health & Beauty" })).toBeTruthy();

    await waitFor(() => expect(analytics.trackSearchOpen).toHaveBeenCalledTimes(1));
    expect(analytics.trackSearchOpen).toHaveBeenCalledWith(null, { source: "mobile_search" });
    expect(analytics.trackSearchSubmit).not.toHaveBeenCalled();
  });

  it("given history > shows recent chips with Clear all and the legacy remove label, and removes one", async () => {
    globalThis.localStorage.setItem(HISTORY_KEY, JSON.stringify(["Traveloka", "Shopee"]));
    renderSearch();

    await waitFor(() => expect(screen.getByText("Recent searches")).toBeTruthy());
    expect(screen.getByRole("button", { name: "Clear recent searches" })).toBeTruthy();
    expect(screen.getByText("Clear all")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Traveloka" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Remove Traveloka from recent searches" }));

    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Traveloka" })).toBeNull(),
    );
    expect(screen.getByRole("button", { name: "Shopee" })).toBeTruthy();
    expect(JSON.parse(globalThis.localStorage.getItem(HISTORY_KEY) ?? "[]")).toEqual(["Shopee"]);
    // Removing is not a search.
    expect(recordSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Clear recent searches" }));
    await waitFor(() => expect(screen.queryByText("Recent searches")).toBeNull());
  });

  it("D5 > admin featured terms read 'Trending searches'", () => {
    renderSearch();
    expect(screen.getByText("Trending searches")).toBeTruthy();
    expect(screen.queryByText("Popular searches")).toBeNull();
    expect(screen.queryByText("Highest cashback")).toBeNull();
  });

  it("D5 > the cashback-ranked fallback reads 'Highest cashback', never 'Trending searches'", () => {
    suggestionTerms.mockReturnValue({
      source: "cashbackRank",
      terms: ["Grocery Galaxy", "Pocket Pantry"],
    });
    renderSearch();
    expect(screen.getByText("Highest cashback")).toBeTruthy();
    expect(screen.queryByText("Popular searches")).toBeNull();
    expect(screen.queryByText("Trending searches")).toBeNull();
  });

  it("D5 > with no terms at all > renders no suggestion section", () => {
    suggestionTerms.mockReturnValue({ source: "none", terms: [] });
    renderSearch();
    expect(screen.queryByTestId("search-v2-suggestions")).toBeNull();
    expect(screen.queryByText("Trending searches")).toBeNull();
  });

  it("tapping a suggestion chip runs the search and writes history once", async () => {
    renderSearch();
    fireEvent.click(screen.getByRole("button", { name: "flights" }));

    await waitFor(() => expect(recordSpy).toHaveBeenCalledTimes(1));
    expect(recordSpy).toHaveBeenCalledWith("flights");
    expect(routerMock.setParams).toHaveBeenCalledWith({ q: "flights" });
    expect(analytics.trackSearchSubmitted).toHaveBeenCalledWith(null, {
      queryLength: 7,
      source: "mobile_search",
    });
  });
});

describe("SearchV2Screen > results", () => {
  it("renders Shops + count, v2 rows with real tags only, and tracks the click with bounded props", async () => {
    localSearchParams.mockReturnValue({ q: "klook" });
    offerSearch.mockImplementation(() => ({
      matches: [
        match({ showGrabCoupon: true }),
        match({ brand: "Agoda", cashback: "0%", href: "/shop/offer-agoda", id: "offer-agoda" }),
      ],
      status: "ready",
      hasMore: false,
    }));
    renderSearch();

    expect(screen.getByDisplayValue("klook")).toBeTruthy();
    expect(screen.getByText("Shops")).toBeTruthy();
    expect(screen.getByText("2 shops")).toBeTruthy();
    // No landing chrome while a query is active.
    expect(screen.queryByText("Search by category")).toBeNull();

    const first = screen.getByTestId("search-result-row-0");
    expect(within(first).getByTestId("shop-row-v2-rate").textContent).toBe("Cashback up to 3.5%");
    expect(within(first).getByTestId("shop-row-v2-tag-coupons").textContent).toContain(
      "3 coupons",
    );
    // A "0%" rate is not a rate: no rate line, no figure.
    const second = screen.getByTestId("search-result-row-1");
    expect(within(second).queryByTestId("shop-row-v2-rate")).toBeNull();
    expect(second.textContent).not.toContain("0%");

    fireEvent.click(within(first).getByRole("link"));
    expect(analytics.trackSearchResultClicked).toHaveBeenCalledTimes(1);
    expect(analytics.trackSearchResultClicked).toHaveBeenCalledWith(null, {
      position: 0,
      queryLength: 5,
      resultId: "offer-klook",
      resultType: "brand",
    });

    // Results-resolved signal: bounded metadata, never the raw term.
    await waitFor(() => expect(analytics.trackSearchSubmit).toHaveBeenCalledTimes(1));
    const [, submitted] = analytics.trackSearchSubmit.mock.calls[0] as [null, object];
    expect(submitted).toEqual({
      hasResults: true,
      queryLength: 5,
      resultCount: 2,
      source: "mobile_search",
    });
    // Suggestions stay reachable below the results, as chips.
    expect(screen.getByTestId("search-v2-more-suggestions")).toBeTruthy();
  });

  it("claims no count when the server holds more matches than the page", () => {
    localSearchParams.mockReturnValue({ q: "a" });
    offerSearch.mockImplementation(() => ({
      matches: [match()],
      status: "ready",
      hasMore: true,
    }));
    renderSearch();
    expect(screen.getByText("Shops")).toBeTruthy();
    expect(screen.queryByText("1 shop")).toBeNull();
  });

  it("shows compact skeleton rows with the legacy progressbar label while searching", async () => {
    localSearchParams.mockReturnValue({ q: "klo" });
    offerSearch.mockImplementation(() => ({ matches: [], status: "loading" }));
    renderSearch();

    const loading = await screen.findByTestId("search-v2-loading");
    expect(loading.getAttribute("role")).toBe("progressbar");
    expect(loading.getAttribute("aria-label")).toBe("Searching brands and shops…");
    expect(analytics.trackSearchSubmit).not.toHaveBeenCalled();
  });

  it("no results > 'No matches found' with the parity body, then the suggestion chips", async () => {
    localSearchParams.mockReturnValue({ q: "zzzz" });
    renderSearch();

    expect(screen.getByTestId("search-no-results")).toBeTruthy();
    expect(screen.getByText("No matches found")).toBeTruthy();
    expect(screen.getByText(webHomeSearchPopularPanel.noMatches)).toBeTruthy();
    const chips = screen.getByTestId("search-v2-empty-chips");
    expect(within(chips).getByRole("button", { name: "flights" })).toBeTruthy();
    expect(screen.getByText("Trending searches")).toBeTruthy();
    // The chips live in the empty state, not twice.
    expect(screen.queryByTestId("search-v2-more-suggestions")).toBeNull();
    await waitFor(() =>
      expect(analytics.trackEmptyStateShown).toHaveBeenCalledWith({
        emptyReason: "no-results",
        pageType: expect.any(String),
      }),
    );
  });

  it("error > the outage copy and a Try again that re-runs the search", async () => {
    localSearchParams.mockReturnValue({ q: "shopee" });
    offerSearch.mockImplementation(() => ({ matches: [], status: "error" }));
    const { refetch } = renderSearch();

    expect(screen.getByTestId("search-error")).toBeTruthy();
    expect(
      screen.getByText("Search is temporarily unavailable. Try again in a moment."),
    ).toBeTruthy();
    expect(screen.queryByText(webHomeSearchPopularPanel.noMatches)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    // Only the search on screen re-runs, never every cached term.
    expect(refetch).toHaveBeenCalledWith({ queryKey: ["offer-search"], type: "active" });
    await waitFor(() =>
      expect(analytics.trackErrorScreenShown).toHaveBeenCalledWith(
        expect.objectContaining({ errorType: "error", isRetryable: true }),
      ),
    );
  });
});

describe("SearchV2Screen > submit", () => {
  it("typing writes nothing; one explicit submit syncs the URL and writes history once", async () => {
    renderSearch();
    const input = screen.getByTestId("mobile-search-input");

    fireEvent.change(input, { target: { value: "Sho" } });
    fireEvent.change(input, { target: { value: "Shopee" } });
    expect(routerMock.setParams).not.toHaveBeenCalled();
    expect(recordSpy).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { code: "Enter", key: "Enter" });

    await waitFor(() => expect(recordSpy).toHaveBeenCalledTimes(1));
    expect(recordSpy).toHaveBeenCalledWith("Shopee");
    expect(routerMock.setParams).toHaveBeenCalledTimes(1);
    expect(routerMock.setParams).toHaveBeenCalledWith({ q: "Shopee" });
    expect(analytics.trackSearchSubmitted).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(JSON.parse(globalThis.localStorage.getItem(HISTORY_KEY) ?? "[]")).toEqual([
        "Shopee",
      ]),
    );
  });

  it("the clear button empties the field and returns to the landing", () => {
    localSearchParams.mockReturnValue({ q: "klook" });
    renderSearch();
    expect(screen.getByTestId("search-no-results")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));

    expect(screen.getByTestId("search-v2-landing")).toBeTruthy();
    expect(screen.queryByTestId("search-no-results")).toBeNull();
    expect(recordSpy).not.toHaveBeenCalled();
  });

  it("back pops the stack, or replaces to Home when there is nothing to pop", () => {
    renderSearch();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(routerMock.back).toHaveBeenCalledTimes(1);

    routerMock.canGoBack.mockReturnValue(false);
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(routerMock.replace).toHaveBeenCalledWith("/");
  });
});
