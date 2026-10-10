import { createElement } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

/*
 * All shops, design C (owner picked 2026-10-10, canvas "ร้านค้าทั้งหมด" C1
 * + the sort sheet and nothing-found): a back bar, today's search, category
 * chips, shop type and sort as two buttons that open a sheet, the count, and
 * three small logo tiles a row. Every filter is today's.
 */

vi.mock("expo-router", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("expo-router");
  return { ...actual, useRouter: () => ({ back: vi.fn(), canGoBack: () => true, navigate: vi.fn(), push: vi.fn() }) };
});

import { ShopsGuide, type ShopsGuideProps } from "@mobile/screens/guide/shops/ShopsGuide";
import type { ShopDirectoryStore } from "@mobile/screens/discovery/discoveryTypes";
import { webShopDirectory } from "@mobile/design/webDesignParity";

function store(overrides: Partial<ShopDirectoryStore>): ShopDirectoryStore {
  return {
    addedAt: "2026-01-01",
    brand: "CapCut",
    cashback: "29.4%",
    category: "Digital Services",
    href: "/shop/capcut",
    id: "capcut",
    label: "",
    logoUri: "https://media.example/capcut.png",
    popularity: 1,
    position: 1,
    shopType: "normal",
    showGrabCoupon: false,
    tint: "#000",
    ...overrides,
  };
}

function renderGuide(overrides: Partial<ShopsGuideProps> = {}) {
  const value: ShopsGuideProps = {
    categories: ["All", "Digital Services", "Education"],
    category: "All",
    count: "3 shops",
    onBack: vi.fn(),
    onCategory: vi.fn(),
    onPage: vi.fn(),
    onQuery: vi.fn(),
    onRefresh: vi.fn(),
    onShopType: vi.fn(),
    onSort: vi.fn(),
    page: 1,
    query: "",
    refreshing: false,
    shopType: "all",
    sort: "highest_cashback",
    stores: [
      store({}),
      store({ brand: "Klook Travel", cashback: "14%", id: "klook", label: "Grab Coupon", showGrabCoupon: true }),
      store({ brand: "Shein", cashback: "12.2%", expireInDays: 3, id: "shein" }),
    ],
    totalPages: 1,
    words: webShopDirectory,
    ...overrides,
  };
  const view = render(createElement(ShopsGuide, value));
  return { value, view };
}

describe("All shops · design C", () => {
  it("page > given shops > shows the back bar, today's search, chips, the two buttons and the count", () => {
    renderGuide();

    expect(screen.getByText("All Shops")).toBeTruthy();
    expect(screen.getByLabelText("Search partners")).toBeTruthy();
    expect(screen.getByTestId("shops-category-All").getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("shops-type-button").textContent).toContain("All shop types");
    expect(screen.getByTestId("shops-sort-button").textContent).toContain("Highest Cashback");
    expect(screen.getByText("3 shops")).toBeTruthy();
  });

  it("tiles > given shops > three a row: logo, heart, name and 'Cashback up to' with the rate, opening the shop", () => {
    renderGuide();

    const tile = screen.getByTestId("shops-tile-capcut");
    expect(tile.textContent).toContain("CapCut");
    expect(tile.textContent).toContain("Cashback up to");
    expect(tile.textContent).toContain("29.4%");
    expect(screen.getByTestId("shops-tile-link-capcut").getAttribute("href")).toBe("/shop/capcut");
    expect(within(tile).getByRole("button", { name: "Add to favorites" })).toBeTruthy();
  });

  it("tiles > given a coupon or a closing date > keeps today's one tag on the logo", () => {
    renderGuide();

    expect(within(screen.getByTestId("shops-tile-klook")).getByText("Grab Coupon")).toBeTruthy();
    expect(within(screen.getByTestId("shops-tile-shein")).getByText("Expire in 3 days")).toBeTruthy();
    expect(within(screen.getByTestId("shops-tile-capcut")).queryByTestId("shops-tile-tag")).toBeNull();
  });

  it("chips > given a tap on a category > hands it to the page", () => {
    const { value } = renderGuide();

    fireEvent.click(screen.getByTestId("shops-category-Education"));

    expect(value.onCategory).toHaveBeenCalledWith("Education");
  });

  it("search > given typing > hands the words to the page", () => {
    const { value } = renderGuide();

    fireEvent.change(screen.getByLabelText("Search partners"), { target: { value: "klook" } });

    expect(value.onQuery).toHaveBeenCalledWith("klook");
  });

  it("sort > given the sort button > opens 'Sort by' with today's four, ticks the current one and applies a tap", () => {
    const { value } = renderGuide();

    fireEvent.click(screen.getByTestId("shops-sort-button"));
    const sheet = screen.getByTestId("shops-sort-sheet");
    expect(within(sheet).getByText("Sort by")).toBeTruthy();
    for (const label of ["Most Popular", "Newest", "Highest Cashback", "Lowest Cashback"]) {
      expect(within(sheet).getByText(label)).toBeTruthy();
    }
    expect(within(sheet).getByTestId("shops-option-highest_cashback").getAttribute("aria-selected")).toBe("true");

    fireEvent.click(within(sheet).getByTestId("shops-option-lowest_cashback"));

    expect(value.onSort).toHaveBeenCalledWith("lowest_cashback");
    expect(screen.queryByTestId("shops-sort-sheet")).toBeNull();
  });

  it("shop type > given the type button > opens the same sheet with today's four types", () => {
    const { value } = renderGuide();

    fireEvent.click(screen.getByTestId("shops-type-button"));
    const sheet = screen.getByTestId("shops-type-sheet");
    expect(within(sheet).getByText("Shop type")).toBeTruthy();
    fireEvent.click(within(sheet).getByTestId("shops-option-mall"));

    expect(value.onShopType).toHaveBeenCalledWith("mall");
  });

  it("nothing found > given no shops > shows today's words", () => {
    renderGuide({ count: "0 shops", stores: [] });

    expect(screen.getByText("No shops match those filters.")).toBeTruthy();
    expect(screen.getByText("Try another search, category, or shop type.")).toBeTruthy();
  });

  it("back > given a tap > leaves the page", () => {
    const { value } = renderGuide();

    fireEvent.click(screen.getByRole("button", { name: "Back" }));

    expect(value.onBack).toHaveBeenCalledTimes(1);
  });
});
