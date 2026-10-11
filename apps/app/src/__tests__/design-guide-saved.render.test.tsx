import { createElement } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

/*
 * รายการโปรด, layout A (owner picked 2026-10-11: "A, รายการโปรด ok, drop the rest"):
 * back + title, today's search, a three-tab switch (brands / shops / products), the
 * count, then the tab's own approved cards: brand tiles, shop tiles (Xtra tag,
 * "Shopee"), product cards. An empty tab says so with the heart. No category chips,
 * no sort, no banner, no recently visited, no invite card.
 */
vi.mock("expo-router", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("expo-router");
  return { ...actual, useRouter: () => ({ back: vi.fn(), canGoBack: () => true, navigate: vi.fn(), push: vi.fn() }) };
});
vi.mock("@mobile/account/useSavedItems", () => ({
  useSavedItems: () => ({ isSaved: () => true, refs: [], retry: vi.fn(), status: "ready", stores: [], toggle: vi.fn() }),
}));

import { SavedGuide, type SavedGuideProps } from "@mobile/screens/guide/saved/SavedGuide";
import { savedProducts } from "@mobile/screens/guide/saved/savedGuideModel";

const BRANDS = [
  { brand: "Shopee", cashback: "0.29%", href: "/shop/shopee", id: "shopee", logoUri: "", tint: "#000" },
  { brand: "Klook Travel", cashback: "14%", href: "/shop/klook", id: "klook", logoUri: "", tint: "#000" },
];
const SHOPS = [{ brand: "BoxHero", cashback: "58.1%", href: "/shop/o?xtra=1&xtraShopId=7", id: "xtra-7", isXtra: true, logoUri: "", platform: "Shopee", tint: "#000", xtraShopId: 7 }];
const PRODUCTS = savedProducts(["pack"], [{ brand: "Shein", cashback: "12.2%", href: "/shop/shein", id: "shein", logoUri: "", tint: "#000" }]);

function renderSaved(overrides: Partial<SavedGuideProps> = {}) {
  const value: SavedGuideProps = {
    brands: BRANDS,
    onBack: vi.fn(),
    onQuery: vi.fn(),
    onRetry: vi.fn(),
    onTab: vi.fn(),
    products: PRODUCTS,
    query: "",
    shops: SHOPS,
    status: "ready",
    tab: "brands",
    ...overrides,
  };
  render(createElement(SavedGuide, value));
  return value;
}

describe("รายการโปรด · layout A", () => {
  it("page > given saved brands > the title, today's search, three tabs with Brands picked, the count and the brand tiles", () => {
    renderSaved();

    expect(screen.getByText("My favorites")).toBeTruthy();
    expect(screen.getByLabelText("Search partners")).toBeTruthy();
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toEqual(["Brands", "Shops", "Items"]);
    expect(tabs[0].getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText("2 brands")).toBeTruthy();
    expect(screen.getByTestId("shops-tile-shopee").textContent).toContain("0.29%");
    expect(screen.getByTestId("shops-tile-klook")).toBeTruthy();
  });

  it("page > given the drawing > no category chips, no sort and none of today's extras", () => {
    renderSaved();

    expect(screen.queryByTestId("shops-category-All")).toBeNull();
    expect(screen.queryByTestId("shops-sort-button")).toBeNull();
    expect(screen.queryByText("Find Your Brands")).toBeNull();
    expect(screen.queryByText("Recently Visited Brands")).toBeNull();
  });

  it("tabs > given a tap on another tab > asks for it", () => {
    const props = renderSaved();

    fireEvent.click(screen.getByRole("tab", { name: "Items" }));

    expect(props.onTab).toHaveBeenCalledWith("products");
  });

  it("shops tab > given a saved Xtra shop > its tile with the Xtra tag and 'Shopee', and the count in shops", () => {
    renderSaved({ tab: "shops" });

    const tile = screen.getByTestId("shops-tile-xtra-7");
    expect(within(tile).getByTestId("shops-tile-xtra")).toBeTruthy();
    expect(within(tile).getByTestId("shops-tile-platform").textContent).toBe("Shopee");
    expect(screen.getByText("1 shops")).toBeTruthy();
    expect(screen.queryByTestId("shops-tile-shopee")).toBeNull();
  });

  it("products tab > given a saved product > its Discover card, and the count in products", () => {
    renderSaved({ tab: "products" });

    expect(screen.getByTestId("discover-card-pack")).toBeTruthy();
    expect(screen.getByText("1 products")).toBeTruthy();
  });

  it.each([
    ["brands", "No saved brands yet", "Tap the heart on a brand to save it here for quick access."],
    ["shops", "No saved shops yet", "Tap the heart on a shop to save it here for quick access."],
    ["products", "No saved products yet", "Tap the heart on a product to save it here for quick access."],
  ] as const)("empty > given nothing saved under %s > that tab says so", (tab, title, line) => {
    renderSaved({ brands: [], products: [], shops: [], tab });

    expect(screen.getByText(title)).toBeTruthy();
    expect(screen.getByText(line)).toBeTruthy();
  });

  it("search > given a search that finds nothing > today's no-match words, not 'nothing saved'", () => {
    renderSaved({ brands: [], query: "zzz" });

    expect(screen.getByText("No matches found")).toBeTruthy();
    expect(screen.getByText("Try a different search.")).toBeTruthy();
    expect(screen.queryByText("No saved brands yet")).toBeNull();
  });

  it("loading > given the list on its way > loading, not 'nothing saved'", () => {
    renderSaved({ brands: [], status: "loading" });

    expect(screen.getByText("Loading…")).toBeTruthy();
    expect(screen.queryByText("No saved brands yet")).toBeNull();
  });

  it("error > given the list failed > a retry", () => {
    const props = renderSaved({ shops: [], status: "error", tab: "shops" });

    fireEvent.click(screen.getByText("Try again"));

    expect(props.onRetry).toHaveBeenCalledTimes(1);
  });

  it("back > given the back arrow > goes back", () => {
    const props = renderSaved();

    fireEvent.click(screen.getByRole("button", { name: "Back" }));

    expect(props.onBack).toHaveBeenCalledTimes(1);
  });
});
