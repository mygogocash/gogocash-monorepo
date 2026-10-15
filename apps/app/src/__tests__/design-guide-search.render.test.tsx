import { createElement } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

/*
 * Search (owner, 2026-10-11, canvas "ค้นหา" C1 + A2): back and a grey search
 * pill; before typing (design C), recent searches, a category grid and three
 * trending rows; after typing (design A), today's heading and one row per
 * shop, no filter chips; nothing found shows the empty card and popular brands.
 */
vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return { ...actual, useWindowDimensions: () => ({ fontScale: 1, height: 852, scale: 1, width: 393 }) };
});

vi.mock("expo-router", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("expo-router");
  return { ...actual, useRouter: () => ({ back: vi.fn(), canGoBack: () => true, navigate: vi.fn(), push: vi.fn() }) };
});

// The icon stub drops colour and size; this one writes them onto the element.
vi.mock("@mobile/theme/icons", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/theme/icons")>();
  const { View } = await vi.importActual<typeof import("react-native")>("react-native");
  const Search = (props: { color?: string; size?: number }) =>
    createElement(View as never, { dataSet: { color: props.color, size: String(props.size) }, testID: "icon-search" });
  return { ...actual, Search };
});

import { SearchGuide, type SearchGuideProps } from "@mobile/screens/guide/search/SearchGuide";

const item = (brand: string, cashback: string, category?: string) => ({
  brand,
  cashback,
  category,
  href: `/shop/${brand}`,
  id: brand,
  logoBackground: "#fff",
  logoText: brand.slice(0, 2).toUpperCase(),
  logoTextColor: "#000",
  logoUri: `https://media.example/${brand}.png`,
});

/** Today's trending rows always carry a category (SUGGESTION_FALLBACK_CATEGORY). */
const trend = (brand: string, cashback: string, category: string) => ({ ...item(brand, cashback, category), category });

function renderGuide(overrides: Partial<SearchGuideProps> = {}) {
  const value: SearchGuideProps = {
    categories: [
      { count: 26, href: "/category/Travel", iconKey: "travel", title: "Travel" },
      { count: 22, href: "/category/Digital Services", iconKey: null, title: "Digital Services" },
    ],
    matches: [],
    onBack: vi.fn(),
    onClearRecent: vi.fn(),
    onQuery: vi.fn(),
    onRecent: vi.fn(),
    onRemoveRecent: vi.fn(),
    onResult: vi.fn(),
    onRetry: vi.fn(),
    onSubmit: vi.fn(),
    onTrending: vi.fn(),
    popular: [
      { brand: "Shopee", cashback: "0.29%", href: "/shop/shopee", id: "shopee", logoUri: "https://media.example/shopee.png", tint: "#fff" },
      { brand: "CapCut", cashback: "29.4%", href: "/shop/capcut", id: "capcut", logoUri: "https://media.example/capcut.png", tint: "#fff" },
    ],
    query: "",
    recent: ["air", "klook"],
    status: "ready",
    trending: [
      trend("CapCut", "29.4%", "Digital Services"),
      trend("Klook Travel", "14%", "Travel"),
      trend("Shein", "12.2%", "Fashion"),
      trend("Traveloka", "9.8%", "Travel"),
    ],
    ...overrides,
  };
  render(createElement(SearchGuide, value));
  return value;
}

describe("Search · before typing (design C)", () => {
  it("page > given no words > shows back, the search pill, recent searches, categories and three trending rows", () => {
    renderGuide();

    expect(screen.getByTestId("search-guide-screen")).toBeTruthy();
    expect(screen.getByLabelText("Back")).toBeTruthy();
    expect(screen.getByPlaceholderText("Search brands")).toBeTruthy();
    expect(screen.getByText("Recent searches")).toBeTruthy();
    expect(screen.getByText("Categories")).toBeTruthy();
    expect(screen.getByText("Trending searches")).toBeTruthy();
    expect(screen.getAllByTestId(/^search-trending-/)).toHaveLength(3);
    expect(screen.queryByText("Traveloka")).toBeNull();
  });

  it("recent chip > given a tap on the word or its cross > searches it or removes it; clear all empties the list", () => {
    const props = renderGuide();

    fireEvent.click(screen.getByLabelText("klook"));
    fireEvent.click(screen.getByLabelText("Remove air from recent searches"));
    fireEvent.click(screen.getByText("Clear all"));

    expect(props.onRecent).toHaveBeenCalledWith("klook");
    expect(props.onRemoveRecent).toHaveBeenCalledWith("air");
    expect(props.onClearRecent).toHaveBeenCalled();
  });

  it("category grid > given categories > shows each name and opens its category page", () => {
    renderGuide();

    const cell = screen.getByTestId("search-category-Travel");
    expect(cell.textContent).toContain("Travel");
    expect(cell.closest("a")?.getAttribute("href")).toBe("/category/Travel");
  });

  it("trending row > given a tap > searches that shop, showing its category and rate", () => {
    const props = renderGuide();

    const row = screen.getByTestId("search-trending-Klook Travel");
    expect(row.textContent).toContain("Travel");
    expect(row.textContent).toContain("14%");
    fireEvent.click(row);

    expect(props.onTrending).toHaveBeenCalledWith("Klook Travel");
  });

  it("recent searches > given none > leaves the section out", () => {
    renderGuide({ recent: [] });

    expect(screen.queryByText("Recent searches")).toBeNull();
  });
});

describe("Search · after typing (design A)", () => {
  const matches = [
    item("AirAsia Move", "1.47%", "Travel"),
    item("Airpaz", "0.98%", "Travel"),
    item("Airalo", "9.8%"),
    item("Airwallex", "0%", "Digital Services"),
  ];

  it("results > given matches > shows today's heading and every shop as a row, in result order; no recent or categories", () => {
    renderGuide({ matches, query: "air" });

    expect(screen.getByText("Matching brands & products")).toBeTruthy();
    expect(screen.getAllByTestId(/^search-result-/).map((row) => row.getAttribute("data-testid"))).toEqual([
      "search-result-AirAsia Move",
      "search-result-Airpaz",
      "search-result-Airalo",
      "search-result-Airwallex",
    ]);
    expect(screen.getByTestId("search-result-Airalo").textContent).toContain("Others");
    expect(screen.queryByText("Recent searches")).toBeNull();
    expect(screen.queryByText("Categories")).toBeNull();
  });

  it("results > given matches in several categories > shows no category filter chips", () => {
    renderGuide({ matches, query: "air" });

    expect(screen.queryAllByTestId(/^search-filter-/)).toHaveLength(0);
    expect(screen.queryByText("All 4")).toBeNull();
  });

  it("result row > given a tap > reports the result with its place in the list", () => {
    const props = renderGuide({ matches, query: "air" });

    fireEvent.click(within(screen.getByTestId("search-result-Airpaz")).getByText("Airpaz"));

    expect(props.onResult).toHaveBeenCalledWith(matches[1], 1);
  });

  it("clear > given words > the cross empties the search", () => {
    const props = renderGuide({ matches, query: "air" });

    fireEvent.click(screen.getByLabelText("Clear search"));

    expect(props.onQuery).toHaveBeenCalledWith("");
  });

  it("nothing found > given no matches > shows today's empty words and popular brand tiles", () => {
    renderGuide({ query: "slippers" });

    expect(screen.getByText("No matches found")).toBeTruthy();
    expect(screen.getByText("Popular brands")).toBeTruthy();
    expect(screen.getAllByTestId(/^shops-tile-link-/)).toHaveLength(2);
  });

  it("nothing found > given the empty card's mint disc > its search icon is the Home menu icon green #00AA80 (owner, 2026-10-15)", () => {
    renderGuide({ query: "slippers" });

    const disc = screen.getAllByTestId("icon-search").find((icon) => icon.getAttribute("data-size") === "28");
    expect(disc?.getAttribute("data-color")).toBe("#00AA80");
  });

  it("loading > given a search in flight > shows today's searching words", () => {
    renderGuide({ query: "air", status: "loading" });

    expect(screen.getByText("Searching brands and shops…")).toBeTruthy();
  });
});
