import { createElement } from "react";
import { View } from "react-native";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

/*
 * Categories, design B with grey icons (owner picked 2026-10-10, canvas
 * "หมวดหมู่" B1): a back bar, today's search, then one row per category —
 * a grey icon on a Surface disc, the name, its shop count, its first three
 * shops' logos and an arrow — opening the category.
 */
vi.mock("expo-router", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("expo-router");
  return { ...actual, useRouter: () => ({ back: vi.fn(), canGoBack: () => true, navigate: vi.fn(), push: vi.fn() }) };
});

// The icon stub drops colour; this one writes the icon's colour onto the element.
vi.mock("@mobile/theme/categoryIcons", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/theme/categoryIcons")>();
  const Glyph = (props: { color?: string }) => createElement(View as never, { dataSet: { color: props.color }, testID: "category-glyph" });
  return { ...actual, getCategoryIcon: () => Glyph };
});
vi.mock("@mobile/theme/icons", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/theme/icons")>();
  const Search = (props: { color?: string; size?: number }) =>
    createElement(View as never, { dataSet: { color: props.color, size: String(props.size) }, testID: "icon-search" });
  return { ...actual, Search };
});

import { GUIDE } from "@mobile/design/guide/guideTokens";
import { CategoriesGuide, type CategoriesGuideProps } from "@mobile/screens/guide/categories/CategoriesGuide";

const rgb = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  return `${(n >> 16) & 255},${(n >> 8) & 255},${n & 255}`;
};
const channels = (css: string) => (css.match(/[\d.]+/g) ?? []).slice(0, 3).map((v) => String(Math.round(Number(v)))).join(",");

function renderGuide(overrides: Partial<CategoriesGuideProps> = {}) {
  const value: CategoriesGuideProps = {
    onBack: vi.fn(),
    onPage: vi.fn(),
    onQuery: vi.fn(),
    onRefresh: vi.fn(),
    page: 1,
    query: "",
    refreshing: false,
    rows: [
      {
        count: 26,
        href: "/category/Travel",
        iconKey: "travel",
        imageAsset: "popular-dinner",
        logos: [
          { brand: "Klook Travel", logoUri: "https://media.example/klook.png" },
          { brand: "Traveloka", logoUri: "https://media.example/traveloka.png" },
          { brand: "Cheap Oair", logoUri: "" },
          { brand: "Agoda", logoUri: "https://media.example/agoda.png" },
        ],
        title: "Travel",
      },
      { count: 0, href: "/category/Beauty", iconKey: "beauty", imageAsset: "popular-dinner", logos: [], title: "Beauty" },
    ],
    totalPages: 1,
    ...overrides,
  };
  render(createElement(CategoriesGuide, value));
  return value;
}

describe("Categories · design B", () => {
  it("page > given categories > shows the back bar, today's title and search", () => {
    renderGuide();

    expect(screen.getByTestId("categories-guide-screen")).toBeTruthy();
    expect(screen.getByText("Categories")).toBeTruthy();
    expect(screen.getByLabelText("Find a category")).toBeTruthy();
  });

  it("row > given a category > shows its name, shop count and at most three logos, opening the category", () => {
    renderGuide();

    const row = screen.getByTestId("categories-row-Travel");
    expect(row.textContent).toContain("Travel");
    expect(row.textContent).toContain("26 shops");
    expect(within(row).getAllByTestId(/^categories-row-logo-/)).toHaveLength(3);
    expect(within(row).getByText("CO")).toBeTruthy();
    expect(row.getAttribute("href")).toBe("/category/Travel");
  });

  it("row > given a category > sits on one line, 68 tall, with a line under it", () => {
    renderGuide();

    const row = screen.getByTestId("categories-row-Travel");
    expect(getComputedStyle(row).flexDirection).toBe("row");
    expect(getComputedStyle(row).minHeight).toBe("68px");
    expect(getComputedStyle(row).borderBottomWidth).toBe("1px");
  });

  it("row > given a category with no shops > shows 0 and no logos", () => {
    renderGuide();

    const row = screen.getByTestId("categories-row-Beauty");
    expect(row.textContent).toContain("0 shops");
    expect(within(row).queryAllByTestId(/^categories-row-logo-/)).toHaveLength(0);
  });

  it("icon > given a row > is grey on a Surface disc (owner: B with grey icon)", () => {
    renderGuide();

    const row = screen.getByTestId("categories-row-Travel");
    expect(within(row).getByTestId("category-glyph").getAttribute("data-color")).toBe(GUIDE.ink2);
    expect(channels(getComputedStyle(within(row).getByTestId("categories-row-disc")).backgroundColor)).toBe(rgb(GUIDE.surface));
  });

  it("search > given typing > hands the words to the page", () => {
    const value = renderGuide();

    fireEvent.change(screen.getByLabelText("Find a category"), { target: { value: "trav" } });

    expect(value.onQuery).toHaveBeenCalledWith("trav");
  });

  it("nothing found > given no rows > shows today's words", () => {
    renderGuide({ query: "zzz", rows: [] });

    expect(screen.getByText("No categories match that search.")).toBeTruthy();
    expect(screen.getByText("Try another category name.")).toBeTruthy();
  });

  it("nothing found > given the mint disc > its search icon is the Home menu icon green #00AA80 (owner, 2026-10-15)", () => {
    renderGuide({ query: "zzz", rows: [] });

    const disc = screen.getAllByTestId("icon-search").find((icon) => icon.getAttribute("data-size") === "28");
    expect(disc?.getAttribute("data-color")).toBe("#00AA80");
  });

  it("back > given a tap > leaves the page", () => {
    const value = renderGuide();

    fireEvent.click(screen.getByRole("button", { name: "Back" }));

    expect(value.onBack).toHaveBeenCalledTimes(1);
  });
});
