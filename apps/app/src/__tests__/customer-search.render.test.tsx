import { createElement, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const replaceMock = vi.fn();
const setParamsMock = vi.fn();
const localSearchParamsMock = vi.fn<() => { q?: string }>(() => ({}));
const useWindowDimensionsMock = vi.fn(() => ({
  fontScale: 1,
  height: 800,
  scale: 1,
  width: 390,
}));

vi.mock("react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native")>();
  return {
    ...actual,
    useWindowDimensions: () => useWindowDimensionsMock(),
  };
});

vi.mock("expo-router", () => ({
  Link: ({ children }: { children: ReactNode }) => createElement("a", {}, children),
  useLocalSearchParams: () => localSearchParamsMock(),
  // CustomerRouteState (mounted by the no-results/error states, #1864) reads the
  // pathname for its friction telemetry.
  usePathname: () => "/search",
  useRouter: () => ({
    back: vi.fn(),
    canGoBack: () => true,
    push: vi.fn(),
    replace: replaceMock,
    setParams: setParamsMock,
  }),
}));

import { CustomerSearchScreen } from "@mobile/screens/CustomerSearchScreen";

function renderSearchScreen() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    createElement(QueryClientProvider, { client: queryClient }, createElement(CustomerSearchScreen))
  );
}

describe("CustomerSearchScreen (render)", () => {
  beforeEach(() => {
    globalThis.localStorage.clear();
    localSearchParamsMock.mockReturnValue({});
  });

  it("mounts the mobile search page without throwing", () => {
    useWindowDimensionsMock.mockReturnValue({
      fontScale: 1,
      height: 800,
      scale: 1,
      width: 390,
    });
    expect(() => renderSearchScreen()).not.toThrow();
  });

  it("renders the autofocus search input", () => {
    useWindowDimensionsMock.mockReturnValue({
      fontScale: 1,
      height: 800,
      scale: 1,
      width: 390,
    });
    renderSearchScreen();
    const input = screen.getByTestId("mobile-search-input");
    expect(input).toBeTruthy();
    expect(screen.getByPlaceholderText("Search brands")).toBeTruthy();
    expect(
      screen.getByLabelText("Search brands, stores, products, or cashback"),
    ).toBeTruthy();
  });

  it("shows one compact popular panel, trending searches, popular brands, and recent history when the query is empty", async () => {
    useWindowDimensionsMock.mockReturnValue({
      fontScale: 1,
      height: 800,
      scale: 1,
      width: 390,
    });
    globalThis.localStorage.setItem(
      "gogocash.search.recent.v1",
      JSON.stringify(["Traveloka"]),
    );
    renderSearchScreen();

    await waitFor(() => {
      expect(screen.getByText("Recent searches")).toBeTruthy();
    });

    // Owner call 2026-08-06 — the popular banner is gone. It was a card with no
    // onPress occupying the top slot and restating the headings below it.
    expect(screen.queryByText("Popular right now")).toBeNull();
    expect(screen.getByText("Trending searches")).toBeTruthy();
    /*
     * "Popular brands" is deliberately ABSENT here, and that is the new contract.
     * The grid now excludes whatever trending already rendered, so the two never
     * show the same brand twice. The fixture catalog holds three brands, all of
     * which trending takes, leaving the grid with nothing — and an empty section
     * heading is worse than no section. It reappears as soon as the catalog has
     * more brands than TRENDING_TERM_LIMIT, which is the backend case.
     */
    expect(screen.queryByText("Popular brands")).toBeNull();
    expect(screen.getByLabelText("Clear recent searches")).toBeTruthy();
    expect(screen.getByLabelText("Remove Traveloka from recent searches")).toBeTruthy();
    expect(
      screen.queryByText("Start typing to search brands, stores, products, or cashback."),
    ).toBeNull();
    // Now rendered as a trending ROW rather than a grid card.
    expect(screen.getAllByText("Grocery Galaxy").length).toBeGreaterThan(0);
    /*
     * "Cashback up to" is the CARD caption, and idle has no cards any more. The
     * row equivalent is the category line, which is always rendered so every row
     * is the same height. Fixture brands have no live catalog entry, so they take
     * the shared "Others" fallback.
     */
    expect(screen.getAllByText("Others").length).toBeGreaterThan(0);
  });

  it("shows one compact popular panel and popular brands, but no trending searches, for an active query", async () => {
    localSearchParamsMock.mockReturnValue({ q: "Traveloka" });
    useWindowDimensionsMock.mockReturnValue({
      fontScale: 1,
      height: 800,
      scale: 1,
      width: 390,
    });
    globalThis.localStorage.setItem(
      "gogocash.search.recent.v1",
      JSON.stringify(["LG"]),
    );

    renderSearchScreen();

    await waitFor(() => {
      expect(
        screen.getByText(
          "No brands or products match that search—browse popular picks below.",
        ),
      ).toBeTruthy();
      expect(screen.getByText("Recent searches")).toBeTruthy();
    });

    expect(screen.getByDisplayValue("Traveloka")).toBeTruthy();
    expect(screen.queryByText("Popular right now")).toBeNull();
    expect(screen.getByText("Popular brands")).toBeTruthy();
    expect(screen.queryByText("Trending searches")).toBeNull();
    expect(screen.queryByText("Searching brands and shops…")).toBeNull();
    expect(screen.getByLabelText("Remove LG from recent searches")).toBeTruthy();
  });

  it("given desktop width > then redirects to home", () => {
    replaceMock.mockClear();
    useWindowDimensionsMock.mockReturnValue({
      fontScale: 1,
      height: 900,
      scale: 1,
      width: 1280,
    });
    renderSearchScreen();
    expect(replaceMock).toHaveBeenCalled();
    expect(screen.queryByTestId("mobile-search-input")).toBeNull();
  });

  it("given desktop width with a query > then the redirect carries it home (UX-03-AC01)", () => {
    replaceMock.mockClear();
    localSearchParamsMock.mockReturnValue({ q: "Shopee" });
    useWindowDimensionsMock.mockReturnValue({
      fontScale: 1,
      height: 900,
      scale: 1,
      width: 1280,
    });
    renderSearchScreen();
    expect(replaceMock).toHaveBeenCalledWith(
      expect.objectContaining({
        params: expect.objectContaining({ q: "Shopee" }),
      }),
    );
  });

  it("submitting syncs the query to the URL without history churn (UX-03-AC06)", () => {
    setParamsMock.mockClear();
    localSearchParamsMock.mockReturnValue({});
    useWindowDimensionsMock.mockReturnValue({
      fontScale: 1,
      height: 800,
      scale: 1,
      width: 390,
    });
    renderSearchScreen();
    // Typing must not write navigation entries per character.
    fireEvent.change(screen.getByTestId("mobile-search-input"), {
      target: { value: "Shopee" },
    });
    expect(setParamsMock).not.toHaveBeenCalled();
    // One explicit submission syncs the URL in place (no push).
    fireEvent.click(screen.getByLabelText("Search"));
    expect(setParamsMock).toHaveBeenCalledTimes(1);
    expect(setParamsMock).toHaveBeenCalledWith({ q: "Shopee" });
  });
});

describe("CustomerSearchScreen — design feedback (source signals)", () => {
  it("'See all' reads normal weight — it is a link, not a heading", () => {
    // Design feedback 2026-07-10.
    const { readFileSync } = require("node:fs") as typeof import("node:fs");
    const { resolve, dirname } = require("node:path") as typeof import("node:path");
    const { fileURLToPath } = require("node:url") as typeof import("node:url");
    const stylesSource = readFileSync(
      resolve(
        dirname(fileURLToPath(import.meta.url)),
        "../screens/search/createSearchScreenStyles.ts",
      ),
      "utf8",
    );
    expect(stylesSource).toMatch(/seeAllLabel:[\s\S]*?fontWeight: "400"/);
  });

  it("keeps the compact mobile targets and popular-card hierarchy", () => {
    const { readFileSync } = require("node:fs") as typeof import("node:fs");
    const { resolve, dirname } = require("node:path") as typeof import("node:path");
    const { fileURLToPath } = require("node:url") as typeof import("node:url");
    const stylesSource = readFileSync(
      resolve(
        dirname(fileURLToPath(import.meta.url)),
        "../screens/search/createSearchScreenStyles.ts",
      ),
      "utf8",
    );
    const recentChipsSource = readFileSync(
      resolve(
        dirname(fileURLToPath(import.meta.url)),
        "../screens/search/SearchRecentChips.tsx",
      ),
      "utf8",
    );
    const trendingBrandsSource = readFileSync(
      resolve(
        dirname(fileURLToPath(import.meta.url)),
        "../screens/search/SearchTrendingBrands.tsx",
      ),
      "utf8",
    );

    expect(stylesSource).toMatch(/backButton:[\s\S]*?height: 44,[\s\S]*?width: 44/);
    expect(stylesSource).toMatch(/searchFieldShell:[\s\S]*?minHeight: 48/);
    expect(stylesSource).toMatch(/submitButton:[\s\S]*?height: 48,[\s\S]*?width: 48/);
    // The banner's styles went with the component; nothing may reintroduce them.
    expect(stylesSource).not.toMatch(/popularIntro/);
    // Trending rows keep the 44pt tap target the chips had, and always render the
    // category line so every row is the same height (owner call 2026-08-06).
    expect(stylesSource).toMatch(/trendingBrandRow:[\s\S]*?minHeight: 44/);
    expect(stylesSource).toMatch(/trendingBrandCategory:[\s\S]*?color: colors\.muted/);
    expect(trendingBrandsSource).toContain("styles.trendingBrandCategory");
    expect(trendingBrandsSource).toContain("styles.trendingBrandRate");
    expect(stylesSource).toMatch(/clearHistoryButton:[\s\S]*?minHeight: 44/);
    expect(stylesSource).toMatch(/recentChipSelect:[\s\S]*?minHeight: 44/);
    expect(recentChipsSource).toContain("style={styles.recentChipSelect}");
    // #1125 — label must share the vertical center line with clock + X icons.
    expect(stylesSource).toMatch(
      /recentChipSelect:[\s\S]*?alignItems: "center"[\s\S]*?flexDirection: "row"/,
    );
    expect(stylesSource).toMatch(/recentChipSelect:[\s\S]*?justifyContent: "center"/);
    const recentChipTextBlock =
      stylesSource.match(/recentChipText:\s*\{[\s\S]*?\n    \},/)?.[0] ?? "";
    expect(recentChipTextBlock).toMatch(/lineHeight: 18/);
    // Regression: flex:1 on the Text stretched the glyph box and floated the label (#1127).
    expect(recentChipTextBlock).not.toMatch(/flex:\s*1/);
    expect(stylesSource).toMatch(/recentChipLeading:[\s\S]*?height: 32/);
    expect(recentChipsSource).toContain("styles.recentChipLeading");
    expect(stylesSource).not.toMatch(/trendingChip/);
  });
});
