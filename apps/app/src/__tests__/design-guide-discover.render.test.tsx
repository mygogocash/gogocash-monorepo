import { createElement } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

/*
 * Discover, layout 1 (owner picked 2026-10-11, "without % filter"): the All
 * shops frame (back bar, search, category chips, sort, count) over two
 * product cards a row. The card is the owner's V2 with the small pill: the
 * picture with a "-N%" tag only when there is an old price, the shop, the
 * name, "Cashback up to X%" in a green pill, then the price and the old price.
 * Cashback is a rate only, never a baht amount.
 */

vi.mock("expo-router", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("expo-router");
  return { ...actual, useRouter: () => ({ back: vi.fn(), canGoBack: () => true, navigate: vi.fn(), push: vi.fn() }) };
});

// รายการโปรด (owner picked 1, 2026-10-11): the card's heart saves the product, not its shop.
const saved = vi.hoisted(() => ({ kinds: [] as string[], toggle: vi.fn() }));
vi.mock("@mobile/account/useSavedItems", () => ({
  useSavedItems: (kind: string) => {
    saved.kinds.push(kind);
    return { isSaved: () => false, refs: [], retry: vi.fn(), status: "ready", stores: [], toggle: saved.toggle };
  },
}));

import { DISCOVER_GUIDE_WORDS, DiscoverGuide, type DiscoverGuideProps } from "@mobile/screens/guide/discover/DiscoverGuide";
import { DISCOVER_SAMPLES, withLiveShops } from "@mobile/screens/guide/discover/discoverGuideModel";

const LIVE = [
  { brand: "AliExpress", cashback: "4.4%", href: "/shop/ali", id: "ali", logoUri: "", tint: "#000" },
  { brand: "Power Buy", cashback: "2.2%", href: "/shop/powerbuy", id: "powerbuy", logoUri: "", tint: "#000" },
];
const PRODUCTS = withLiveShops(DISCOVER_SAMPLES, LIVE);

function renderGuide(overrides: Partial<DiscoverGuideProps> = {}) {
  const value: DiscoverGuideProps = {
    categories: ["All", "Digital Services", "Electronics"],
    category: "All",
    count: "6 products (sample)",
    onBack: vi.fn(),
    onCategory: vi.fn(),
    onQuery: vi.fn(),
    onRetry: vi.fn(),
    onSort: vi.fn(),
    products: PRODUCTS,
    query: "",
    sort: "popular",
    status: "ready",
    words: DISCOVER_GUIDE_WORDS,
    ...overrides,
  };
  render(createElement(DiscoverGuide, value));
  return value;
}

/** Hex → the channel list a computed colour reports (react-native-web writes rgb() or rgba(…, 1.00)). */
const rgb = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  return `${(n >> 16) & 255},${(n >> 8) & 255},${n & 255}`;
};
const channels = (css: string) => (css.match(/[\d.]+/g) ?? []).slice(0, 3).map((v) => String(Math.round(Number(v)))).join(",");

describe("DiscoverGuide · layout 1", () => {
  it("frame > given the page > shows the title, search, category chips, sort and count", () => {
    renderGuide();

    expect(screen.getByTestId("discover-guide-screen")).toBeTruthy();
    expect(screen.getByText("Discover")).toBeTruthy();
    expect(screen.getByLabelText("Search partners")).toBeTruthy();
    expect(screen.getByTestId("shops-category-Electronics")).toBeTruthy();
    expect(screen.getByTestId("shops-sort-button").textContent).toBe("Popular");
    expect(screen.getByText("6 products (sample)")).toBeTruthy();
  });

  it("filters > given the page > has no cashback % chips and no shop-type button", () => {
    renderGuide();

    for (const chip of ["Any %", "5%+", "10%+", "15%+"]) {
      expect(screen.queryByText(chip)).toBeNull();
    }
    expect(screen.queryByTestId("shops-type-button")).toBeNull();
  });

  it("card > given a product with an old price > shows the tag, shop, name, rate pill, price and old price", () => {
    renderGuide();

    const card = within(screen.getByTestId("discover-card-earbuds"));
    expect(card.getByTestId("discover-card-tag").textContent).toBe("-18%");
    expect(card.getByText("AliExpress")).toBeTruthy();
    expect(card.getByText("Noise-cancelling wireless earbuds")).toBeTruthy();
    expect(card.getByTestId("discover-card-rate").textContent).toBe("Cashback up to 4.4%");
    expect(card.getByTestId("discover-card-price").textContent).toBe("฿1,290");
    expect(card.getByTestId("discover-card-old-price").textContent).toBe("฿1,590");
  });

  it("card > given a product without an old price > no tag and no old price", () => {
    renderGuide();

    const card = within(screen.getByTestId("discover-card-watch"));
    expect(card.queryByTestId("discover-card-tag")).toBeNull();
    expect(card.queryByTestId("discover-card-old-price")).toBeNull();
    expect(card.getByTestId("discover-card-price").textContent).toBe("฿3,990");
  });

  it("card > given any product > never shows a baht cashback amount", () => {
    renderGuide();

    for (const rate of screen.getAllByTestId("discover-card-rate")) {
      expect(rate.textContent).toMatch(/^Cashback up to [\d.]+%$/);
    }
  });

  it("card > given the rate pill's mint fill > its words are the Home menu icon green #00AA80 (owner, 2026-10-15)", () => {
    renderGuide();

    const rate = within(screen.getByTestId("discover-card-earbuds")).getByTestId("discover-card-rate");
    expect(channels(getComputedStyle(rate).color)).toBe(rgb("#00AA80"));
  });

  it("card > given a product > opens its shop's page", () => {
    renderGuide();

    expect(screen.getByTestId("discover-card-link-earbuds").getAttribute("aria-label")).toContain("AliExpress");
  });

  it("heart > given a product (รายการโปรด) > the heart saves the product itself", () => {
    renderGuide();
    const card = screen.getByTestId(`discover-card-${PRODUCTS[0].id}`);

    fireEvent.click(within(card).getByRole("button", { name: "Add to favorites" }));

    expect(saved.kinds).toContain("product");
    expect(saved.toggle).toHaveBeenCalledWith(PRODUCTS[0].id);
  });

  it("sort > given the sheet > lists today's three and picks one", () => {
    const props = renderGuide();

    fireEvent.click(screen.getByTestId("shops-sort-button"));
    const sheet = screen.getByTestId("shops-sort-sheet");
    for (const label of ["Popular", "Latest", "Highest Cashback"]) {
      expect(within(sheet).getByText(label)).toBeTruthy();
    }
    fireEvent.click(within(sheet).getByTestId("shops-option-highCashback"));

    expect(props.onSort).toHaveBeenCalledWith("highCashback");
  });

  it("nothing found > given no products > shows today's words", () => {
    renderGuide({ products: [] });

    expect(screen.queryAllByTestId(/^discover-card-/)).toHaveLength(0);
    expect(screen.getByText("No partners found. Try adjusting your filters.")).toBeTruthy();
  });

  it("loading > given the shop list on its way > shows loading, no cards and no nothing-found", () => {
    renderGuide({ products: [], status: "loading" });

    expect(screen.getByText("Loading…")).toBeTruthy();
    expect(screen.queryByText("No partners found. Try adjusting your filters.")).toBeNull();
  });

  it("error > given the shop list failed > offers a retry", () => {
    const props = renderGuide({ products: [], status: "error" });

    fireEvent.click(screen.getByText("Try again"));

    expect(props.onRetry).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("No partners found. Try adjusting your filters.")).toBeNull();
  });
});
