import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { Text } from "react-native";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  dataSource: "backend" as "backend" | "fixtures",
  categories: { data: null as unknown, status: "loading" as string, retry: vi.fn() },
  coupons: { data: null as unknown, status: "ready" as string, retry: vi.fn() },
  browse: { data: null as unknown, status: "loading" as string },
  authed: false,
  routeName: "Electronics" as string | undefined,
  canGoBack: false,
  router: {
    back: vi.fn(),
    dismissTo: vi.fn(),
    navigate: vi.fn(),
    push: vi.fn(),
    replace: vi.fn(),
  },
  trackCategorySelect: vi.fn(),
  toggleFavorite: vi.fn(),
  haptic: vi.fn(),
}));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
vi.mock("expo-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("expo-router")>()),
  useLocalSearchParams: () => ({ name: state.routeName }),
  useRouter: () => ({ ...state.router, canGoBack: () => state.canGoBack }),
}));
vi.mock("@mobile/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/config/env")>();
  return {
    ...actual,
    getMobileEnv: () => ({ ...actual.getMobileEnv(), accountDataSource: state.dataSource }),
  };
});
vi.mock("@mobile/account/customerAccountResource", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@mobile/account/customerAccountResource")>();
  return {
    ...actual,
    useCustomerAccountResource: (options: { resourceId: string; fixtureData: unknown }) => {
      const resource =
        options.resourceId === "categoryList"
          ? state.categories
          : options.resourceId === "publicCoupons"
            ? state.coupons
            : null;
      if (!resource) return actual.useCustomerAccountResource(options as never);
      const fixtures = state.dataSource !== "backend";
      return {
        data: fixtures ? options.fixtureData : resource.data,
        endpoint: `/${options.resourceId}`,
        error: resource.status === "error" ? new Error("failed") : null,
        retry: resource.retry,
        source: fixtures ? "fixtures" : "backend",
        status: fixtures ? "ready" : resource.status,
      };
    },
  };
});
vi.mock("@mobile/account/useCategoryOfferBrowse", () => ({
  useCategoryOfferBrowse: () => state.browse,
}));
vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => ({ isAuthed: state.authed, ready: true }),
}));
vi.mock("@mobile/account/FavoriteBrandsProvider", () => ({
  useFavoriteBrands: () => ({
    favoriteBrands: null,
    favoriteIds: [],
    isFavorite: () => false,
    toggleFavorite: state.toggleFavorite,
  }),
}));
vi.mock("@mobile/analytics/events", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/analytics/events")>()),
  trackCategorySelect: state.trackCategorySelect,
}));
vi.mock("@mobile/lib/hapticMoment", () => ({ playHaptic: state.haptic }));
vi.mock("@mobile/components/CustomerMobileBottomNav", () => ({
  CustomerMobileBottomNav: () => null,
}));
vi.mock("@mobile/screens/CustomerCategoryDetailScreen", () => ({
  CustomerCategoryDetailScreen: ({ categoryName }: { categoryName?: string }) => (
    <Text testID="legacy-category-detail">{`legacy ${categoryName ?? ""}`}</Text>
  ),
}));
vi.mock("@mobile/screens/CustomerDiscoveryScreen", () => ({
  CustomerDiscoveryScreen: ({ routeId }: { routeId: string }) => (
    <Text testID="legacy-discovery">{`legacy ${routeId}`}</Text>
  ),
}));

import CategoryDetailRoute from "../../app/category/[name]";
import CategoryRoute from "../../app/category/index";
import { resetSessionEntrances } from "@mobile/components/v2/useSessionEntrance";
import { webCategoryExploreHealthBeauty } from "@mobile/design/webDesignParity";
import { CustomerShellContext } from "@mobile/navigation/CustomerShellProvider";
import { CategoryDetailV2Screen } from "@mobile/screens/v2/category/CategoryDetailV2Screen";
import { CategoryIndexV2Screen } from "@mobile/screens/v2/category/CategoryIndexV2Screen";

const CATEGORIES = {
  data: [
    { name: "Travel", icon_key: "travel" },
    { name: "Health & Beauty" },
    { name: "Electronics" },
  ],
};

const offer = (
  id: string,
  name: string,
  commission: number,
  tags: Record<string, unknown> = {},
) => ({
  _id: id,
  commission_store: commission,
  offer_name: name,
  offer_name_display: name,
  categories: "Electronics",
  offer_display_tags: tags,
  status: "approved",
});

/** API order: Oppo (5%), Sony (8%, expiring), Zero Co (no real rate). */
const BROWSE = {
  data: [
    offer("offer-oppo", "Oppo", 5),
    offer("offer-sony", "Sony", 8, { expire_in_days_enabled: true, expire_in_days: 3 }),
    offer("offer-zero", "Zero Co", 0),
  ],
  limit: 80,
  page: 1,
  total: 3,
  totalPages: 1,
};

const COUPONS = [
  { _id: "c-1", name: "Oppo welcome", offer_id: { _id: "offer-oppo" } },
  { _id: "c-2", name: "Oppo weekend", offer_id: { _id: "offer-oppo" } },
];

let queryClient: QueryClient;

function renderWithClient(node: ReactNode) {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={queryClient}>{node}</QueryClientProvider>);
}

/** Row links in on-screen order (brand names come first in their labels). */
function rowBrands(): string[] {
  return screen
    .queryAllByTestId(/^shop-row-v2-offer-/)
    .map((row) => within(row).getByRole("link").getAttribute("aria-label") ?? "")
    .map((label) => label.split(" – ")[0] ?? label);
}

beforeAll(() => {
  Object.defineProperty(globalThis.window, "innerWidth", { configurable: true, value: 390 });
  Object.defineProperty(globalThis.window, "innerHeight", { configurable: true, value: 844 });
  globalThis.window.dispatchEvent(new Event("resize"));
});

beforeEach(() => {
  resetSessionEntrances();
  state.dataSource = "backend";
  state.categories = { data: CATEGORIES, status: "ready", retry: vi.fn() };
  state.coupons = { data: COUPONS, status: "ready", retry: vi.fn() };
  state.browse = { data: BROWSE, status: "ready" };
  state.authed = false;
  state.routeName = "Electronics";
  state.canGoBack = false;
  for (const spy of Object.values(state.router)) spy.mockReset();
  state.trackCategorySelect.mockReset();
  state.toggleFavorite.mockReset();
  state.haptic.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

/* ------------------------------------------------------------------ /category */

describe("CategoryIndexV2Screen", () => {
  it("draws one tile per live backend category, linking to the encoded detail route", () => {
    renderWithClient(<CategoryIndexV2Screen />);

    expect(screen.getByText("All categories")).toBeTruthy();
    expect(screen.getByText("3 categories")).toBeTruthy();
    const beauty = screen.getByRole("link", { name: "Health & Beauty" });
    expect(beauty.getAttribute("href")).toBe("/category/Health%20%26%20Beauty");
    expect(screen.getByRole("link", { name: "Travel" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Electronics" })).toBeTruthy();
    // Illustrated art, not the legacy fixture photos.
    expect(screen.getByTestId("category-art-travel")).toBeTruthy();
  });

  it("fires merchant_category_select with the category title on tap", () => {
    renderWithClient(<CategoryIndexV2Screen />);

    fireEvent.click(screen.getByRole("link", { name: "Health & Beauty" }));
    expect(state.trackCategorySelect).toHaveBeenCalledWith(null, {
      categoryName: "Health & Beauty",
      source: "category_directory",
    });
  });

  it("filters inline with 'Find a category' and clears back to every tile", () => {
    renderWithClient(<CategoryIndexV2Screen />);

    fireEvent.change(screen.getByPlaceholderText("Find a category"), {
      target: { value: "heal" },
    });
    expect(screen.getByRole("link", { name: "Health & Beauty" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Travel" })).toBeNull();
    expect(screen.getByText("1 category")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(screen.getByRole("link", { name: "Travel" })).toBeTruthy();
    expect(screen.getByText("3 categories")).toBeTruthy();
  });

  it("an unmatched search says so and offers Clear search", () => {
    renderWithClient(<CategoryIndexV2Screen />);

    fireEvent.change(screen.getByPlaceholderText("Find a category"), {
      target: { value: "zzz" },
    });
    const empty = screen.getByTestId("category-index-v2-empty");
    expect(within(empty).getByText("No categories match that search.")).toBeTruthy();
    expect(within(empty).getByText("Try another category name.")).toBeTruthy();

    fireEvent.click(screen.getByTestId("category-index-v2-clear-search"));
    expect(screen.getByRole("link", { name: "Electronics" })).toBeTruthy();
  });

  it("a live first load shows the shimmer grid and never the fixture cards", async () => {
    state.categories = { data: null, status: "loading", retry: vi.fn() };
    renderWithClient(<CategoryIndexV2Screen />);

    expect(screen.queryAllByRole("link")).toHaveLength(0);
    // No count until the live list lands.
    expect(screen.queryByText(/^\d+ categor/)).toBeNull();
    const loading = await screen.findByTestId("category-index-v2-loading");
    expect(loading.getAttribute("role")).toBe("progressbar");
  });

  it("a failed load shows the resource state with a retry, and no tiles", () => {
    const retry = vi.fn();
    state.categories = { data: null, status: "error", retry };
    renderWithClient(<CategoryIndexV2Screen />);

    expect(screen.queryAllByRole("link")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalled();
  });

  it("back pops when it can, else replaces with Home", () => {
    renderWithClient(<CategoryIndexV2Screen />);
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(state.router.replace).toHaveBeenCalledWith("/");

    state.canGoBack = true;
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(state.router.back).toHaveBeenCalled();
  });
});

/* ------------------------------------------------------------ /category/[name] */

describe("CategoryDetailV2Screen", () => {
  it("titles the page with the category and the live shop count, rows from real data", () => {
    renderWithClient(<CategoryDetailV2Screen categoryName="Electronics" />);

    expect(screen.getByTestId("category-detail-v2-title").textContent).toBe("Electronics");
    expect(screen.getByTestId("category-detail-v2-count").textContent).toBe("3 shops");
    // Recommended keeps the API order.
    expect(rowBrands()).toEqual(["Oppo", "Sony", "Zero Co"]);
    const oppo = screen.getByRole("link", { name: /^Oppo – / });
    expect(oppo.getAttribute("aria-label")).toBe("Oppo – 2 coupons, Up to 5% cashback");
    expect(oppo.getAttribute("href")).toBe("/shop/offer-oppo");
    // No real rate → no rate line and no "0%".
    const zero = screen.getByRole("link", { name: "Zero Co" });
    expect(within(zero).queryByTestId("shop-row-v2-rate")).toBeNull();
    expect(zero.textContent).not.toContain("0%");
  });

  it("counts a capped (80-row) browse only with a real total", () => {
    const capped = Array.from({ length: 80 }, (_, index) =>
      offer(`offer-c${index}`, `Brand ${index}`, 5),
    );
    state.browse = { data: { ...BROWSE, data: capped, total: 146 }, status: "ready" };
    const withTotal = renderWithClient(<CategoryDetailV2Screen categoryName="Electronics" />);
    expect(screen.getByTestId("category-detail-v2-count").textContent).toBe(
      "Showing 80 of 146 shops",
    );
    withTotal.unmount();

    state.browse = { data: { data: capped, limit: 80, page: 1, totalPages: 1 }, status: "ready" };
    renderWithClient(<CategoryDetailV2Screen categoryName="Electronics" />);
    // 80 rows may be a cut-off page: no "80 shops" claim.
    expect(screen.queryByTestId("category-detail-v2-count")).toBeNull();
    expect(screen.queryByText("80 shops")).toBeNull();
  });

  it("reads header → filters → rows: the bar precedes the list in the tree", () => {
    renderWithClient(<CategoryDetailV2Screen categoryName="Electronics" />);

    const bar = screen.getByTestId("category-detail-v2-bar");
    const list = screen.getByTestId("category-detail-v2-list");
    expect(bar.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The kit circle: its fading fill is a layer UNDER the glyph (zIndex 1),
    // so the glyph never disappears behind it on web.
    const fill = screen.getByTestId("category-detail-v2-back-fill");
    const glyph = screen.getByTestId("category-detail-v2-back-glyph");
    expect(fill.compareDocumentPosition(glyph) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(getComputedStyle(glyph).zIndex).toBe("1");
    expect(glyph.childElementCount).toBeGreaterThan(0);
  });

  it("while the category browse loads it shows skeleton rows, never demo stores", async () => {
    state.browse = { data: null, status: "loading" };
    renderWithClient(<CategoryDetailV2Screen categoryName="Health & Beauty" />);

    expect(screen.queryAllByTestId(/^shop-row-v2-/)).toHaveLength(0);
    for (const demo of webCategoryExploreHealthBeauty.stores) {
      expect(screen.queryByText(demo.brand)).toBeNull();
    }
    expect(screen.queryByTestId("category-detail-v2-count")).toBeNull();
    expect((await screen.findByTestId("category-detail-v2-loading")).getAttribute("role")).toBe(
      "progressbar",
    );
  });

  it("sorts through the sheet: Highest / Lowest cashback keep rateless rows last", async () => {
    renderWithClient(<CategoryDetailV2Screen categoryName="Electronics" />);

    const sortChip = screen.getByTestId("category-detail-v2-sort-chip");
    expect(sortChip.getAttribute("aria-label")).toBe("Sort by: Recommended");
    fireEvent.click(sortChip);
    fireEvent.click(await screen.findByTestId("category-detail-v2-sort-sheet-option-cashback_desc"));
    expect(rowBrands()).toEqual(["Sony", "Oppo", "Zero Co"]);

    fireEvent.click(screen.getByTestId("category-detail-v2-sort-chip"));
    fireEvent.click(await screen.findByTestId("category-detail-v2-sort-sheet-option-cashback_asc"));
    expect(rowBrands()).toEqual(["Oppo", "Sony", "Zero Co"]);
    expect(screen.getByTestId("category-detail-v2-sort-chip").getAttribute("aria-label")).toBe(
      "Sort by: Lowest cashback",
    );
  });

  it("filters by real coupons and real expiry, and clears an emptied list", () => {
    renderWithClient(<CategoryDetailV2Screen categoryName="Electronics" />);

    fireEvent.click(screen.getByRole("button", { name: "Coupons available" }));
    expect(rowBrands()).toEqual(["Oppo"]);

    fireEvent.click(screen.getByRole("button", { name: "Expiring soon" }));
    // Oppo has coupons but no expiry; Sony expires but has no coupons.
    expect(rowBrands()).toEqual([]);
    const empty = screen.getByTestId("category-detail-v2-empty");
    expect(within(empty).getByText("No shops match those filters.")).toBeTruthy();
    fireEvent.click(within(empty).getByRole("button", { name: "Clear filters" }));
    expect(rowBrands()).toEqual(["Oppo", "Sony", "Zero Co"]);
  });

  it("hides a filter chip no loaded shop could match", () => {
    state.browse = {
      data: { ...BROWSE, data: [offer("offer-plain", "Plain", 4)] },
      status: "ready",
    };
    state.coupons = { data: [], status: "ready", retry: vi.fn() };
    renderWithClient(<CategoryDetailV2Screen categoryName="Electronics" />);

    expect(screen.queryByRole("button", { name: "Coupons available" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Expiring soon" })).toBeNull();
    expect(screen.getByTestId("category-detail-v2-sort-chip")).toBeTruthy();
  });

  it("the Category chip opens the switcher; choosing replaces the route", async () => {
    renderWithClient(<CategoryDetailV2Screen categoryName="Electronics" />);

    fireEvent.click(screen.getByRole("button", { name: "Category: Electronics" }));
    const sheet = await screen.findByTestId("category-detail-v2-switch-sheet");
    const current = within(sheet).getByTestId("category-detail-v2-switch-sheet-option-Electronics");
    expect(current.getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(within(sheet).getByRole("button", { name: "Travel" }));
    expect(state.router.replace).toHaveBeenCalledWith("/category/Travel");
    expect(state.router.push).not.toHaveBeenCalled();
    expect(state.trackCategorySelect).toHaveBeenCalledWith(null, {
      categoryName: "Travel",
      source: "category_switcher",
    });
  });

  it("an unknown category shows the empty state with Browse all categories", () => {
    state.browse = { data: { ...BROWSE, data: [], total: 0 }, status: "ready" };
    renderWithClient(<CategoryDetailV2Screen categoryName="Nope" />);

    const empty = screen.getByTestId("category-detail-v2-empty");
    expect(within(empty).getByText("No shops match")).toBeTruthy();
    expect(screen.queryByTestId("category-detail-v2-filters")).toBeNull();
    fireEvent.click(screen.getByTestId("category-detail-v2-browse-all"));
    expect(state.router.dismissTo).toHaveBeenCalledWith("/category");
  });

  it("searches within the category from the header circle", () => {
    renderWithClient(<CategoryDetailV2Screen categoryName="Electronics" />);

    fireEvent.click(screen.getByRole("button", { name: "Search within Electronics" }));
    const field = screen.getByPlaceholderText("Search within Electronics");
    fireEvent.change(field, { target: { value: "so" } });
    expect(rowBrands()).toEqual(["Sony"]);

    fireEvent.change(field, { target: { value: "zz" } });
    const empty = screen.getByTestId("category-detail-v2-empty");
    expect(within(empty).getByText("No stores match that search.")).toBeTruthy();
    fireEvent.click(within(empty).getByRole("button", { name: "Clear search" }));
    expect(rowBrands()).toEqual(["Oppo", "Sony", "Zero Co"]);
  });

  it("shows hearts to signed-in members only", () => {
    const { unmount } = renderWithClient(<CategoryDetailV2Screen categoryName="Electronics" />);
    expect(screen.queryByRole("button", { name: "Save brand: Oppo" })).toBeNull();
    unmount();

    state.authed = true;
    renderWithClient(<CategoryDetailV2Screen categoryName="Electronics" />);
    fireEvent.click(screen.getByRole("button", { name: "Save brand: Oppo" }));
    expect(state.toggleFavorite).toHaveBeenCalledWith("offer-oppo", { sourceSection: "explore" });
  });

  it("a failed browse shows the error card and retries the category request", async () => {
    state.browse = { data: { ...BROWSE, data: [] }, status: "error" };
    renderWithClient(<CategoryDetailV2Screen categoryName="Electronics" />);
    const refetch = vi.spyOn(queryClient, "refetchQueries");

    const error = screen.getByTestId("category-detail-v2-error");
    expect(within(error).getByText("Could not load catalog. Please try again.")).toBeTruthy();
    expect(screen.queryAllByTestId(/^shop-row-v2-/)).toHaveLength(0);
    await act(async () => {
      fireEvent.click(within(error).getByRole("button", { name: "Try again" }));
    });
    expect(refetch).toHaveBeenCalledWith({ queryKey: ["category-offer-browse", "Electronics"] });
  });

  it("back pops when it can, else replaces with the category index", () => {
    renderWithClient(<CategoryDetailV2Screen categoryName="Electronics" />);
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(state.router.replace).toHaveBeenCalledWith("/category");
  });
});

/* ------------------------------------------------------------------- routes */

describe("category routes branch once on the shell variant", () => {
  it("/category renders v2 on the v2 shell and the legacy directory otherwise", () => {
    const { unmount } = renderWithClient(
      <CustomerShellContext.Provider value="v2">
        <CategoryRoute />
      </CustomerShellContext.Provider>,
    );
    expect(screen.getByTestId("category-index-v2")).toBeTruthy();
    unmount();

    renderWithClient(
      <CustomerShellContext.Provider value="legacy">
        <CategoryRoute />
      </CustomerShellContext.Provider>,
    );
    expect(screen.getByTestId("legacy-discovery").textContent).toBe("legacy category");
  });

  it("/category/[name] passes the route param to either screen", async () => {
    state.routeName = "Electronics";
    const { unmount } = renderWithClient(
      <CustomerShellContext.Provider value="v2">
        <CategoryDetailRoute />
      </CustomerShellContext.Provider>,
    );
    await waitFor(() =>
      expect(screen.getByTestId("category-detail-v2-title").textContent).toBe("Electronics"),
    );
    unmount();

    renderWithClient(
      <CustomerShellContext.Provider value="legacy">
        <CategoryDetailRoute />
      </CustomerShellContext.Provider>,
    );
    expect(screen.getByTestId("legacy-category-detail").textContent).toBe("legacy Electronics");
  });
});
