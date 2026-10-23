import { createElement } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * All shops, design C wired to the real page, now SHOPS ONLY (owner,
 * 2026-10-11: "brand > brand page, shop > shop page, product > product page";
 * the shop-type button goes, it "is the same as ทั้งหมด"). Every Xtra shop
 * comes from the server a page at a time, searched and sorted there; the
 * category chips stay (shops have no category yet, so any chip but All finds
 * nothing). Phone width only; the mix piece is "guideShops". Opened from
 * Home's "See all", it has a back arrow and stands the bottom bar down.
 */
const nav = vi.hoisted(() => ({ back: vi.fn(), canGoBack: vi.fn(() => true), navigate: vi.fn(), replace: vi.fn() }));
const dock = vi.hoisted(() => ({ suppress: vi.fn() }));
const region = vi.hoisted(() => ({ code: "TH" }));
const legacy = vi.hoisted(() => ({ shopViews: [] as number[] }));
const feed = vi.hoisted(() => ({
  calls: [] as { enabled: boolean; page: number; query: string; sort: string }[],
  retry: vi.fn(),
  status: "ready" as "error" | "loading" | "ready",
}));

vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    useWindowDimensions: () => ({ fontScale: 1, height: 844, scale: 1, width: 390 }),
  };
});

vi.mock("expo-router", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("expo-router");
  return {
    ...actual,
    useRouter: () => ({ back: nav.back, canGoBack: nav.canGoBack, navigate: nav.navigate, push: vi.fn(), replace: nav.replace }),
  };
});

vi.mock("@mobile/navigation/bottomNavHost", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/navigation/bottomNavHost")>();
  return { ...actual, useSuppressHostedBottomNav: dock.suppress };
});

vi.mock("@mobile/i18n/useCatalogCountry", () => ({ useCatalogCountry: () => region.code }));

vi.mock("@mobile/analytics/events", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/analytics/events")>();
  return { ...actual, trackXtraShopView: (_user: unknown, props: { count: number }) => legacy.shopViews.push(props.count) };
});

vi.mock("@mobile/account/useXtraShopsPage", () => ({
  useXtraShopsPage: (args: { enabled: boolean; page: number; query: string; sort: string }) => {
    feed.calls.push(args);
    const shop = (id: number, brand: string, cashback: string) => ({
      addedAt: "",
      brand,
      cashback,
      category: "",
      href: `/shop/offer-1?xtra=1&xtraShopId=${id}`,
      id: `xtra-${id}`,
      isXtra: true,
      label: "",
      logoUri: "",
      platform: "Shopee",
      popularity: id,
      position: id,
      shopType: "normal",
      showGrabCoupon: false,
      tint: "#EAF4FF",
    });
    const ready = args.enabled && feed.status === "ready";
    return {
      retry: feed.retry,
      status: args.enabled ? feed.status : "idle",
      stores: ready ? [shop(1, "B&W.th", "71.47%"), shop(2, "BoxHero", "58.1%")] : [],
      total: ready ? 4369 : 0,
      totalPages: ready ? 183 : 0,
    };
  },
}));

import { CustomerShopDirectoryScreen } from "@mobile/screens/discovery/CustomerShopDirectoryScreen";

function tileNames(): string[] {
  return screen.queryAllByTestId(/^shops-tile-link-/).map((link) => link.getAttribute("aria-label") ?? "");
}

function lastCall() {
  return feed.calls.at(-1);
}

beforeEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "guideShops";
  nav.back.mockReset();
  nav.navigate.mockReset();
  nav.replace.mockReset();
  nav.canGoBack.mockReset();
  nav.canGoBack.mockReturnValue(true);
  dock.suppress.mockReset();
  feed.calls = [];
  region.code = "TH";
  legacy.shopViews = [];
  feed.retry.mockReset();
  feed.status = "ready";
});

afterEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
});

describe("All shops · shops only on the real page", () => {
  it("mix on > given a phone > only shops, each with its marketplace, and the server's count", () => {
    render(createElement(CustomerShopDirectoryScreen));

    expect(screen.getByTestId("shops-guide-screen")).toBeTruthy();
    expect(tileNames()).toEqual(["B&W.th 71.47% cashback", "BoxHero 58.1% cashback"]);
    expect(screen.getAllByTestId("shops-tile-platform").map((line) => line.textContent)).toEqual(["Shopee", "Shopee"]);
    expect(screen.getByText("4,369 shops")).toBeTruthy();
    expect(lastCall()).toEqual({ enabled: true, page: 1, query: "", sort: "highest_cashback" });
  });

  it("mix on > given the page > no shop-type button", () => {
    render(createElement(CustomerShopDirectoryScreen));

    expect(screen.queryByTestId("shops-type-button")).toBeNull();
  });

  it("mix off > given a phone > keeps today's page and loads no shop pages", () => {
    process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
    render(createElement(CustomerShopDirectoryScreen));

    expect(screen.queryByTestId("shops-guide-screen")).toBeNull();
    expect(feed.calls.every((call) => !call.enabled)).toBe(true);
  });

  it("search > given typing > the server searches shops from page 1", () => {
    render(createElement(CustomerShopDirectoryScreen));
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));

    fireEvent.change(screen.getByLabelText("Search partners"), { target: { value: "box" } });

    expect(lastCall()).toMatchObject({ page: 1, query: "box" });
  });

  it("sort > given today's four > lowest cashback goes to the server and names the button", () => {
    render(createElement(CustomerShopDirectoryScreen));

    fireEvent.click(screen.getByTestId("shops-sort-button"));
    const sheet = screen.getByTestId("shops-sort-sheet");
    for (const label of ["Most Popular", "Newest", "Highest Cashback", "Lowest Cashback"]) {
      expect(within(sheet).getByText(label)).toBeTruthy();
    }
    fireEvent.click(within(sheet).getByTestId("shops-option-lowest_cashback"));

    expect(lastCall()).toMatchObject({ page: 1, sort: "lowest_cashback" });
    expect(screen.getByTestId("shops-sort-button").textContent).toContain("Lowest Cashback");
  });

  it("pages > given 183 pages > a short page bar, and next loads page 2", () => {
    render(createElement(CustomerShopDirectoryScreen));

    expect(screen.getByText("183")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));

    expect(lastCall()).toMatchObject({ page: 2 });
  });

  it("category > given a chip other than All > nothing found (shops have no category yet), with the brand page's words", () => {
    render(createElement(CustomerShopDirectoryScreen));

    fireEvent.click(screen.getByTestId("shops-category-Education"));

    expect(lastCall()).toMatchObject({ enabled: false });
    expect(tileNames()).toEqual([]);
    expect(screen.getByText("0 shops")).toBeTruthy();
    expect(screen.getByText("No shops match those filters.")).toBeTruthy();
    expect(screen.getByText("Try another search or category.")).toBeTruthy();
  });

  it("loading > given the first page on its way > loading, no count yet, not nothing-found", () => {
    feed.status = "loading";
    render(createElement(CustomerShopDirectoryScreen));

    expect(screen.getByText("Loading…")).toBeTruthy();
    expect(screen.queryByText("0 shops")).toBeNull();
    expect(screen.queryByText("No shops match those filters.")).toBeNull();
  });

  it("region > given the region changes > back to page 1", () => {
    const view = render(createElement(CustomerShopDirectoryScreen));
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(lastCall()).toMatchObject({ page: 2 });

    region.code = "VN";
    view.rerender(createElement(CustomerShopDirectoryScreen));

    expect(lastCall()).toMatchObject({ page: 1 });
  });

  it("analytics > given shops on screen > the shop-seen event counts the shops shown", () => {
    render(createElement(CustomerShopDirectoryScreen));

    expect(legacy.shopViews.at(-1)).toBe(2);
  });

  it("error > given the shops failed to load > a retry", () => {
    feed.status = "error";
    render(createElement(CustomerShopDirectoryScreen));

    fireEvent.click(screen.getByText("Try again"));

    expect(feed.retry).toHaveBeenCalledTimes(1);
  });

  it("bottom bar > given the new page in front > asks the bar to stand down", () => {
    render(createElement(CustomerShopDirectoryScreen));

    expect(dock.suppress).toHaveBeenLastCalledWith(true);
  });

  it("back > given somewhere to go back to > goes back; otherwise Home", () => {
    render(createElement(CustomerShopDirectoryScreen));

    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(nav.back).toHaveBeenCalledTimes(1);

    nav.canGoBack.mockReturnValue(false);
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    // No page behind: the fallback takes this page's place (goBackOr, owner 2026-10-18).
    expect(nav.replace).toHaveBeenCalledWith("/");
  });
});
