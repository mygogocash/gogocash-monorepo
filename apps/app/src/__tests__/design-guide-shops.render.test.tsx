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

// รายการโปรด: an Xtra shop's heart saves the shop (useSavedItems), a brand's heart the brand.
const saved = vi.hoisted(() => ({ kinds: [] as string[], toggle: vi.fn() }));
vi.mock("@mobile/account/useSavedItems", () => ({
  useSavedItems: (kind: string) => {
    saved.kinds.push(kind);
    return { isSaved: () => false, refs: [], retry: vi.fn(), status: "ready", stores: [], toggle: saved.toggle };
  },
}));

// The icon stub drops colour; this one writes it onto the element.
vi.mock("@mobile/theme/icons", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/theme/icons")>();
  const { View } = await vi.importActual<typeof import("react-native")>("react-native");
  const Storefront = (props: { color?: string }) => createElement(View as never, { dataSet: { color: props.color }, testID: "icon-storefront" });
  const ArrowsDownUp = (props: { color?: string }) => createElement(View as never, { dataSet: { color: props.color }, testID: "icon-sort" });
  const Ticket = (props: { color?: string }) => createElement(View as never, { dataSet: { color: props.color }, testID: "icon-ticket" });
  const Hourglass = (props: { color?: string }) => createElement(View as never, { dataSet: { color: props.color }, testID: "icon-hourglass" });
  return { ...actual, ArrowsDownUp, Hourglass, Storefront, Ticket };
});

/** Hex → the channel list a computed colour reports (react-native-web writes rgb() or rgba(…, 1.00)). */
const rgb = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  return `${(n >> 16) & 255},${(n >> 8) & 255},${n & 255}`;
};
const channels = (css: string) => (css.match(/[\d.]+/g) ?? []).slice(0, 3).map((v) => String(Math.round(Number(v)))).join(",");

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
    count: "4 shops",
    onBack: vi.fn(),
    onCategory: vi.fn(),
    onPage: vi.fn(),
    onQuery: vi.fn(),
    onRefresh: vi.fn(),
    onSort: vi.fn(),
    page: 1,
    query: "",
    refreshing: false,
    sort: "highest_cashback",
    stores: [
      store({}),
      store({ brand: "Klook Travel", cashback: "14%", id: "klook", label: "Grab Coupon", showGrabCoupon: true }),
      store({ brand: "Shein", cashback: "12.2%", expireInDays: 3, id: "shein" }),
      store({ brand: "B&W.th", cashback: "71.47%", id: "xtra-2422275", isXtra: true, platform: "Shopee", xtraShopId: 2422275 }),
    ],
    totalPages: 1,
    words: webShopDirectory,
    ...overrides,
  };
  const view = render(createElement(ShopsGuide, value));
  return { value, view };
}

describe("All shops · design C", () => {
  it("page > given shops > shows the back bar, today's search, chips, the sort button and the count", () => {
    renderGuide();

    expect(screen.getByText("All Shops")).toBeTruthy();
    expect(screen.getByLabelText("Search partners")).toBeTruthy();
    expect(screen.getByTestId("shops-category-All").getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("shops-sort-button").textContent).toContain("Highest Cashback");
    expect(screen.getByText("4 shops")).toBeTruthy();
  });

  it("sort button > given its leading icon beside the Ink words > the icon is Ink too (owner, 2026-10-15: one colour per button)", () => {
    renderGuide();

    const sort = screen.getByTestId("shops-sort-button");
    const words = channels(getComputedStyle(within(sort).getByText("Highest Cashback")).color);
    expect(words).toBe(rgb("#1F2421"));
    expect(rgb(within(sort).getByTestId("icon-sort").getAttribute("data-color") ?? "#000000")).toBe(words);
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

  it("heart > given an Xtra shop (รายการโปรด) > the heart saves the shop itself, by its own number", () => {
    saved.toggle.mockReset();
    renderGuide();

    fireEvent.click(within(screen.getByTestId("shops-tile-xtra-2422275")).getByRole("button", { name: "Add to favorites" }));

    expect(saved.kinds).toContain("shop");
    expect(saved.toggle).toHaveBeenCalledWith("2422275");
  });

  it("heart > given a brand tile > the heart still saves the brand, not a shop", () => {
    saved.toggle.mockReset();
    renderGuide();

    fireEvent.click(within(screen.getByTestId("shops-tile-capcut")).getByRole("button", { name: "Add to favorites" }));

    expect(saved.toggle).not.toHaveBeenCalled();
    expect(within(screen.getByTestId("shops-tile-capcut")).getByRole("button", { name: "Remove from favorites" })).toBeTruthy();
  });

  it("shop type > given the page (owner, 2026-10-11: same as the All category) > no shop-type button", () => {
    renderGuide();

    expect(screen.queryByTestId("shops-type-button")).toBeNull();
    expect(screen.queryByText("All shop types")).toBeNull();
  });

  it("tiles > given an Xtra shop > its tag sits top-left like the other tags, and its marketplace sits above its name", () => {
    renderGuide();

    const tile = screen.getByTestId("shops-tile-xtra-2422275");
    const badge = within(tile).getByTestId("shops-tile-xtra");
    expect(getComputedStyle(badge).left).toBe("6px");
    expect(getComputedStyle(badge).right).not.toBe("6px");
    const platform = within(tile).getByTestId("shops-tile-platform");
    expect(platform.textContent).toBe("Shopee");
    const name = within(tile).getByText("B&W.th");
    expect(platform.compareDocumentPosition(name) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("tiles > given a brand (no marketplace) > no marketplace line", () => {
    renderGuide();

    expect(within(screen.getByTestId("shops-tile-capcut")).queryByTestId("shops-tile-platform")).toBeNull();
  });

  it("tiles > given a coupon or a closing date > keeps today's one tag on the logo", () => {
    renderGuide();

    expect(within(screen.getByTestId("shops-tile-klook")).getByText("Grab Coupon")).toBeTruthy();
    expect(within(screen.getByTestId("shops-tile-shein")).getByText("Expire in 3 days")).toBeTruthy();
    expect(within(screen.getByTestId("shops-tile-capcut")).queryByTestId("shops-tile-tag")).toBeNull();
  });

  it("tiles > given the coupon tag > then its words are red like its ticket (owner: icon and label one colour, 2026-10-15)", () => {
    renderGuide();

    const tag = within(screen.getByTestId("shops-tile-klook")).getByTestId("shops-tile-tag");
    expect(within(tag).getByTestId("icon-ticket").getAttribute("data-color")).toBe("#C2410C");
    expect(channels(getComputedStyle(within(tag).getByText("Grab Coupon")).color)).toBe(rgb("#C2410C"));
  });

  it("tiles > given the closing-date tag > then its hourglass is ink like its words (owner: icon and label one colour, 2026-10-15)", () => {
    renderGuide();

    const tag = within(screen.getByTestId("shops-tile-shein")).getByTestId("shops-tile-tag");
    expect(within(tag).getByTestId("icon-hourglass").getAttribute("data-color")).toBe("#1F2421");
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

  it("nothing found > given no shops > shows today's words", () => {
    renderGuide({ count: "0 shops", stores: [] });

    expect(screen.getByText("No shops match those filters.")).toBeTruthy();
    expect(screen.getByText("Try another search, category, or shop type.")).toBeTruthy();
  });

  it("nothing found > given the mint disc > its shop icon is the Home menu icon green #00AA80 (owner, 2026-10-15)", () => {
    renderGuide({ count: "0 shops", stores: [] });

    expect(screen.getByTestId("icon-storefront").getAttribute("data-color")).toBe("#00AA80");
  });

  it("loading > given the shops on their way > loading, not nothing-found", () => {
    renderGuide({ count: "0 shops", status: "loading", stores: [] });

    expect(screen.getByText("Loading…")).toBeTruthy();
    expect(screen.queryByText("No shops match those filters.")).toBeNull();
  });

  it("error > given the shops failed to load > a retry, not nothing-found", () => {
    const onRetry = vi.fn();
    renderGuide({ count: "0 shops", onRetry, status: "error", stores: [] });

    fireEvent.click(screen.getByText("Try again"));

    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("No shops match those filters.")).toBeNull();
  });

  it("pages > given another page is picked > the list starts again from the top", () => {
    const { value, view } = renderGuide({ totalPages: 3 });
    const scroller = screen.getByTestId("guide-directory-scroll");
    scroller.scrollTop = 900;

    view.rerender(createElement(ShopsGuide, { ...value, page: 2 }));

    expect(scroller.scrollTop).toBe(0);
  });

  it("back > given a tap > leaves the page", () => {
    const { value } = renderGuide();

    fireEvent.click(screen.getByRole("button", { name: "Back" }));

    expect(value.onBack).toHaveBeenCalledTimes(1);
  });
});
