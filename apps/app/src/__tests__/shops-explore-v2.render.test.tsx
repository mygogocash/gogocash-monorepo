import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

type ResourceState = { data: unknown; status: string; source?: string };

const state = vi.hoisted(() => ({
  resources: {} as Record<string, ResourceState>,
  retries: {} as Record<string, ReturnType<typeof vi.fn>>,
  search: { status: "idle", stores: null } as { status: string; stores: unknown },
  browse: { status: "idle", stores: null } as { status: string; stores: unknown },
  browseRetry: vi.fn(),
  promo: null as unknown,
  bannerRetry: vi.fn(),
  session: null as null | Record<string, unknown>,
  xtraEnabled: true,
  webMcpEnabled: false,
  webmcp: { filter: {} as Record<string, unknown>, filterEpoch: 0 },
  setLocalShops: vi.fn(),
  router: {
    back: vi.fn(),
    canGoBack: vi.fn(() => false),
    dismissTo: vi.fn(),
    navigate: vi.fn(),
    push: vi.fn(),
    replace: vi.fn(),
  },
  pathname: "/shops",
  xtraView: vi.fn(),
  categorySelect: vi.fn(),
  headerRenders: 0,
}));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
vi.mock("expo-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("expo-router")>()),
  usePathname: () => state.pathname,
  useRouter: () => state.router,
}));
vi.mock("@mobile/account/customerAccountResource", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@mobile/account/customerAccountResource")>();
  return {
    ...actual,
    useCustomerAccountResource: (options: { resourceId: string; enabled?: boolean }) => {
      const entry = state.resources[options.resourceId];
      if (!entry || options.enabled === false) {
        return actual.useCustomerAccountResource(options as never);
      }
      state.retries[options.resourceId] ??= vi.fn();
      return {
        data: entry.data,
        endpoint: `/${options.resourceId}`,
        error: entry.status === "error" ? new Error("boom") : null,
        retry: state.retries[options.resourceId],
        source: entry.source ?? "backend",
        status: entry.status,
      };
    },
  };
});
vi.mock("@mobile/account/useDirectoryOfferSearch", () => ({
  useDirectoryOfferSearch: (query: string, enabled: boolean) =>
    enabled && query.trim() ? state.search : { status: "idle", stores: null },
}));
vi.mock("@mobile/account/useDirectoryOfferBrowse", () => ({
  useDirectoryOfferBrowse: (enabled: boolean) =>
    enabled
      ? { ...state.browse, error: null, retry: state.browseRetry }
      : { error: null, retry: state.browseRetry, status: "idle", stores: null },
}));
vi.mock("@mobile/account/specificPageBannerResource", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/account/specificPageBannerResource")>()),
  useSpecificPageBanner: () => ({
    promo: state.promo,
    retry: state.bannerRetry,
    status: "ready",
    target: "all-shops",
  }),
}));
vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => state.session,
}));
vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => ({ isAuthed: Boolean(state.session?.access_token), ready: true }),
}));
vi.mock("@mobile/config/featureFlags", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/config/featureFlags")>()),
  isInvolveXtraShopsEnabled: () => state.xtraEnabled,
  isWebMcpEnabled: () => state.webMcpEnabled,
}));
vi.mock("@mobile/webmcp/session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/webmcp/session")>()),
  getWebMcpSession: () => ({ setLocalShops: state.setLocalShops }),
  useWebMcpSnapshot: () => state.webmcp,
}));
vi.mock("@mobile/analytics/events", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/analytics/events")>()),
  trackCategorySelect: state.categorySelect,
  trackXtraShopView: state.xtraView,
}));
vi.mock("@mobile/lib/hapticMoment", () => ({ playHaptic: vi.fn() }));
// The shared render stub returns a fresh copy function per render; the real
// useCopy is a stable useCallback. Keep one identity here so memoized pieces
// (the list header) behave as they do in the app.
vi.mock("@mobile/i18n/useCopy", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/i18n/useCopy")>();
  let stable: ReturnType<typeof actual.useCopy> | null = null;
  return {
    ...actual,
    useCopy: () => {
      const tc = actual.useCopy();
      stable ??= tc;
      return stable;
    },
  };
});
// Counts list-header renders; otherwise the real header.
vi.mock("@mobile/screens/v2/shops/ShopsExploreListHeader", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@mobile/screens/v2/shops/ShopsExploreListHeader")>();
  const { createElement } = await import("react");
  return {
    ...actual,
    ShopsExploreListHeader: (props: Parameters<typeof actual.ShopsExploreListHeader>[0]) => {
      state.headerRenders += 1;
      return createElement(actual.ShopsExploreListHeader, props);
    },
  };
});

import { NavigationContext } from "expo-router/react-navigation";

import { resetSessionEntrances } from "@mobile/components/v2/useSessionEntrance";
import { webShopDirectory } from "@mobile/design/webDesignParity";
import { BottomNavHostProvider } from "@mobile/navigation/bottomNavHost";
import { CustomerShellContext } from "@mobile/navigation/CustomerShellProvider";
import { ShopsExploreV2Screen } from "@mobile/screens/v2/shops/ShopsExploreV2Screen";
import type { ShopsExploreRouteId } from "@mobile/screens/v2/shops/shopsExploreV2Model";

const JOURNEY_LINK = /^Journey Shop .* cashback$/;
/** "{n} shops" / "1 shop" / "Showing {loaded} of {total} shops". */
const COUNT_TEXT = /^(\d+ shops?|Showing \d+ of \d+ shops)$/;

function offer(id: string, name: string, overrides: Record<string, unknown> = {}) {
  return {
    _id: id,
    offer_id: Number(id.replace(/\D/g, "")) || 1,
    offer_name: name,
    offer_name_display: name,
    categories: "Fashion",
    commission_store: 5,
    countries: "TH",
    source: "involve",
    status: "active",
    ...overrides,
  };
}

function catalog(offers: unknown[], total = offers.length) {
  return { data: offers, limit: 20, page: 1, total, totalPages: 1 };
}

function richCatalog() {
  return catalog(
    [
      offer("o1", "Journey Shop", { commission_store: 5 }),
      offer("o2", "Beta Mart", { categories: "Travel", commission_store: 12 }),
      offer("o3", "Gamma Goods", {
        categories: "Beauty",
        commission_store: 0,
        // "Expire in 2 days" — a real admin tag from the list payload.
        offer_display_tags: { expire_in_days: 2, expire_in_days_enabled: true },
      }),
      offer("o4", "Delta Store", { commission_store: 8 }),
    ],
    312,
  );
}

function coupon(id: string, brandId: string) {
  return { _id: id, name: `Coupon ${id}`, offer_id: { _id: brandId } };
}

function topBrand(id: string, brand: string, cashback: string) {
  return { _id: id, offer_id: 1, brand, cashback, countries: "TH", logo: "" };
}

function xtraRow(shopId: number, shopName: string, cashbackRate: number) {
  return { shopId, shopName, cashbackRate, offerId: `xo${shopId}`, shopImage: "" };
}

function seedRich() {
  state.resources = {
    brandCatalog: { data: richCatalog(), status: "ready" },
    categoryList: {
      data: [
        { _id: "c1", name: "Fashion", icon_key: "fashion" },
        { _id: "c2", name: "Travel", icon_key: "travel" },
        { _id: "c3", name: "Beauty" },
      ],
      status: "ready",
    },
    topBrand: {
      data: {
        data: [
          topBrand("o1", "Journey Shop", "5%"),
          topBrand("o2", "Beta Mart", "12%"),
          topBrand("o4", "Delta Store", "8%"),
        ],
      },
      status: "ready",
    },
    publicCoupons: {
      data: [coupon("k1", "o1"), coupon("k2", "o1"), coupon("k3", "o2"), coupon("k4", "o4")],
      status: "ready",
    },
    exploreXtraShops: {
      data: {
        data: [xtraRow(1, "Xtra One", 0.1), xtraRow(2, "Xtra Two", 0.2), xtraRow(3, "Xtra Three", 0.03)],
      },
      status: "ready",
    },
  };
  state.promo = {
    aspectRatio: 800 / 450,
    title: "Promotion by Brands",
    slides: [
      {
        accessibilityLabel: "All Shops promotion 1",
        href: "/shop/o2",
        id: "all-shops-banner-1",
        imageUri: "https://cdn.test/banner-1.png",
        slot: 1,
      },
      {
        accessibilityLabel: "All Shops promotion 2",
        id: "all-shops-banner-2",
        imageUri: "https://cdn.test/banner-2.png",
        slot: 2,
      },
    ],
  };
}

/** The e2e/home-first-shop payload: one offer, one category, one top brand, no coupons. */
function seedJourney() {
  const journey = offer("first-shop-browser-offer", "Journey Shop", {
    categories: "Shopping",
    commissions: [{ Commission: "5%" }],
  });
  state.resources = {
    brandCatalog: { data: catalog([journey]), status: "ready" },
    categoryList: { data: [{ _id: "shopping", name: "Shopping" }], status: "ready" },
    topBrand: {
      data: { data: [{ ...journey, brand: "Journey Shop", cashback: "5%" }] },
      status: "ready",
    },
    publicCoupons: { data: [], status: "ready" },
    exploreXtraShops: { data: { data: [] }, status: "ready" },
  };
  state.promo = null;
}

function mount(routeId: ShopsExploreRouteId = "shops", navigation?: { isFocused: () => boolean }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const screen = (
    <QueryClientProvider client={client}>
      <CustomerShellContext.Provider value="v2">
        <BottomNavHostProvider>
          <ShopsExploreV2Screen routeId={routeId} />
        </BottomNavHostProvider>
      </CustomerShellContext.Provider>
    </QueryClientProvider>
  );
  if (!navigation) return render(screen);
  const value = { ...navigation, addListener: () => () => undefined };
  return render(
    <NavigationContext.Provider value={value as never}>{screen}</NavigationContext.Provider>,
  );
}

function rowIds(): string[] {
  return screen
    .queryAllByTestId(/^shop-row-v2-/)
    .map((node) => node.getAttribute("data-testid") ?? "")
    .filter((id) => /^shop-row-v2-(o\d+|xtra-\d+|first-shop-browser-offer)$/.test(id))
    .map((id) => id.replace("shop-row-v2-", ""));
}

beforeEach(() => {
  resetSessionEntrances();
  state.retries = {};
  state.search = { status: "idle", stores: null };
  state.browse = { status: "idle", stores: null };
  state.session = null;
  state.xtraEnabled = true;
  state.webMcpEnabled = false;
  state.webmcp = { filter: {}, filterEpoch: 0 };
  state.pathname = "/shops";
  for (const fn of [
    state.browseRetry,
    state.bannerRetry,
    state.setLocalShops,
    state.xtraView,
    state.categorySelect,
    ...Object.values(state.router),
  ]) {
    fn.mockClear();
  }
  state.router.canGoBack.mockReturnValue(false);
  seedRich();
});

describe("v2 /shops explore", () => {
  it("renders every section from real data only", () => {
    mount();

    expect(screen.getByTestId("shops-v2-banner")).toBeTruthy();
    expect(screen.getByTestId("shops-v2-banner-slide-all-shops-banner-1").getAttribute("role")).toBe(
      "link",
    );
    // A slide without a CMS link is a picture, not a dead button.
    expect(
      screen.getByTestId("shops-v2-banner-slide-all-shops-banner-2").getAttribute("role"),
    ).not.toBe("link");

    expect(screen.getByRole("heading", { name: "Shop by category" })).toBeTruthy();
    const travel = screen.getByRole("link", { name: "Travel" });
    expect(travel.getAttribute("href")).toBe("/category/Travel");

    const top = within(screen.getByTestId("shops-v2-shelf-top-brands"));
    expect(top.getByRole("heading", { name: "Top brands" })).toBeTruthy();
    // Shelf cards carry the real coupon count as their corner tag.
    expect(top.getByRole("link", { name: "Journey Shop, 2 coupons, Up to 5%" })).toBeTruthy();

    const coupons = within(screen.getByTestId("shops-v2-shelf-coupons"));
    // Most coupons first (o1 has 2), then API order.
    expect(coupons.getAllByRole("link").map((node) => node.getAttribute("aria-label"))).toEqual([
      "Journey Shop, 2 coupons, Up to 5%",
      "Beta Mart, 1 coupon, Up to 12%",
      "Delta Store, 1 coupon, Up to 8%",
    ]);

    expect(screen.getByTestId("shops-v2-shelf-xtra")).toBeTruthy();
    expect(state.xtraView).toHaveBeenCalledWith(null, {
      count: 3,
      country: expect.any(String),
      source: "shop_directory",
    });

    // One catalogue page (4 of 312) plus 3 Xtra shops: never "312 shops" over 7 rows.
    expect(
      within(screen.getByTestId("shops-v2-all-shops")).getByText("Showing 7 of 315 shops"),
    ).toBeTruthy();
    expect(screen.queryByText("312 shops")).toBeNull();
    expect(rowIds()).toEqual(["xtra-1", "xtra-2", "xtra-3", "o1", "o2", "o3", "o4"]);
  });

  it("never shows a 0% rate, a price or a second journey link", () => {
    mount();

    const gamma = screen.getByTestId("shop-row-v2-o3");
    expect(within(gamma).queryByTestId("shop-row-v2-rate")).toBeNull();
    expect(document.body.textContent).not.toMatch(/(^|\D)0%|THB|฿/);
    // Journey Shop sits in two shelves and the list; only the row ends with "cashback".
    expect(screen.getAllByRole("link", { name: JOURNEY_LINK })).toHaveLength(1);
  });

  it("keeps the e2e journey payload to exactly one matching link and hides thin sections", () => {
    seedJourney();
    mount();

    const links = screen.getAllByRole("link", { name: JOURNEY_LINK });
    expect(links).toHaveLength(1);
    expect(links[0].getAttribute("href")).toBe("/shop/first-shop-browser-offer");
    expect(links[0].getAttribute("aria-label")).toBe("Journey Shop – Up to 5% cashback");
    expect(screen.queryByTestId("shops-v2-banner")).toBeNull();
    expect(screen.queryByTestId("shops-v2-categories")).toBeNull();
    expect(screen.queryByTestId("shops-v2-shelf-top-brands")).toBeNull();
    expect(screen.queryByTestId("shops-v2-shelf-coupons")).toBeNull();
    expect(screen.queryByTestId("shops-v2-shelf-xtra")).toBeNull();
    // A chip whose filter matches no loaded shop is not offered.
    expect(screen.queryByTestId("shops-v2-filter-coupons")).toBeNull();
    expect(screen.queryByTestId("shops-v2-filter-expiring")).toBeNull();
    expect(screen.queryByTestId("shops-v2-filter-xtra")).toBeNull();
    expect(screen.getByTestId("shops-v2-sort-chip")).toBeTruthy();
    expect(screen.getByText("1 shop")).toBeTruthy();
  });

  it("shows the skeleton while the catalog loads, never bundled stores", async () => {
    state.resources.brandCatalog = { data: null, status: "loading" };
    mount();

    expect(await screen.findByTestId("shops-v2-loading")).toBeTruthy();
    expect(screen.getByRole("progressbar", { name: "Loading shops" })).toBeTruthy();
    expect(rowIds()).toEqual([]);
    expect(document.body.textContent).not.toMatch(/\d+ shops?\b/);
    for (const fixture of webShopDirectory.stores.slice(0, 5)) {
      expect(screen.queryByText(fixture.brand)).toBeNull();
    }
    expect(screen.queryByTestId("shops-v2-filter-rail")).toBeNull();
  });

  it("offers a retry when the catalog fails, without inventing rows", () => {
    state.resources.brandCatalog = { data: null, status: "error" };
    mount();

    expect(screen.getByRole("heading", { name: "All shops" })).toBeTruthy();
    expect(rowIds()).toEqual([]);
    // No "0 shops" beside a failed list.
    expect(within(screen.getByTestId("shops-v2-all-shops")).queryByText(COUNT_TEXT)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(state.retries.brandCatalog).toHaveBeenCalledTimes(1);
  });

  it("claims no count while a live search is in flight or has failed", () => {
    state.search = { status: "loading", stores: null };
    const view = mount();
    fireEvent.change(screen.getByTestId("shops-v2-search"), { target: { value: "beta" } });
    expect(within(screen.getByTestId("shops-v2-all-shops")).queryByText(COUNT_TEXT)).toBeNull();
    view.unmount();

    state.search = { status: "error", stores: [] };
    mount();
    fireEvent.change(screen.getByTestId("shops-v2-search"), { target: { value: "beta" } });
    expect(within(screen.getByTestId("shops-v2-all-shops")).queryByText(COUNT_TEXT)).toBeNull();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("does not re-render the list header for screen state it does not use", async () => {
    mount();
    await screen.findByTestId("shops-v2-filter-coupons");
    const before = state.headerRenders;
    expect(before).toBeGreaterThan(0);

    // Opening and closing the sort sheet re-renders the screen, not the header.
    fireEvent.click(screen.getByRole("button", { name: "Sort by: Recommended" }));
    await screen.findByTestId("shops-v2-sort-sheet-option-cashback_desc");

    expect(state.headerRenders).toBe(before);
  });

  it("filters with chips, sorts through the sheet, and empties honestly", async () => {
    mount();

    fireEvent.click(screen.getByTestId("shops-v2-filter-coupons"));
    expect(rowIds()).toEqual(["o1", "o2", "o4"]);
    expect(within(screen.getByTestId("shops-v2-all-shops")).getByText("3 shops")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Sort by: Recommended" }));
    fireEvent.click(await screen.findByTestId("shops-v2-sort-sheet-option-cashback_desc"));
    await waitFor(() => expect(rowIds()).toEqual(["o2", "o4", "o1"]));
    expect(screen.getByRole("button", { name: "Sort by: Highest cashback" })).toBeTruthy();

    // Coupons AND expiring: no shop has both.
    fireEvent.click(screen.getByTestId("shops-v2-filter-expiring"));
    expect(rowIds()).toEqual([]);
    expect(screen.getByText("No shops match")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(rowIds()).toHaveLength(7);
  });

  it("selects the Xtra chip from the Xtra shelf's See all", () => {
    mount();

    const shelf = within(screen.getByTestId("shops-v2-shelf-xtra"));
    fireEvent.click(shelf.getByRole("button", { name: "See all" }));
    expect(rowIds()).toEqual(["xtra-1", "xtra-2", "xtra-3"]);
    expect(screen.getByTestId("shops-v2-filter-xtra").getAttribute("aria-pressed")).toBe("true");
  });

  it("sends coupon See all to Promos and category See all to the index", () => {
    mount();

    fireEvent.click(
      within(screen.getByTestId("shops-v2-shelf-coupons")).getByRole("button", { name: "See all" }),
    );
    expect(state.router.navigate).toHaveBeenCalledWith("/coupons");
    fireEvent.click(
      within(screen.getByTestId("shops-v2-categories")).getByRole("button", { name: "See all" }),
    );
    expect(state.router.push).toHaveBeenCalledWith("/category");
  });

  it("shows the saved-brands heart and row hearts only to signed-in members", () => {
    const guest = mount();
    expect(screen.queryByRole("link", { name: "Favorite Brands" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Save brand: Journey Shop" })).toBeNull();
    guest.unmount();

    state.session = { _id: "member-1", access_token: "token" };
    mount();
    // It opens a page, so it is a link, not a button.
    fireEvent.click(screen.getByRole("link", { name: "Favorite Brands" }));
    expect(state.router.push).toHaveBeenCalledWith("/favorite");
    expect(screen.getByRole("button", { name: "Save brand: Journey Shop" })).toBeTruthy();
  });

  it("never offers a heart on an Xtra row (xtra-… ids are not saveable offers)", () => {
    state.session = { _id: "member-1", access_token: "token" };
    mount();

    expect(screen.getByTestId("shop-row-v2-o1").querySelector('[data-testid^="shop-row-v2-heart-"]')).not.toBeNull();
    for (const id of ["xtra-1", "xtra-2", "xtra-3"]) {
      expect(
        screen.getByTestId(`shop-row-v2-${id}`).querySelector('[data-testid^="shop-row-v2-heart-"]'),
      ).toBeNull();
    }
  });

  it("goes back when it can, and home when it cannot (D7)", () => {
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(state.router.replace).toHaveBeenCalledWith("/");

    state.router.canGoBack.mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(state.router.back).toHaveBeenCalledTimes(1);
  });

  it("searches live, hides the discovery sections, and can clear an empty search", () => {
    state.search = { status: "ready", stores: [] };
    mount();

    fireEvent.change(screen.getByTestId("shops-v2-search"), { target: { value: "zzz" } });
    expect(screen.queryByTestId("shops-v2-banner")).toBeNull();
    expect(screen.queryByTestId("shops-v2-categories")).toBeNull();
    expect(screen.getByText("No matches found")).toBeTruthy();
    fireEvent.click(screen.getByTestId("shops-v2-clear-search"));
    expect(screen.getByTestId("shops-v2-banner")).toBeTruthy();
  });

  it("keeps the WebMCP category as a removable chip and narrows the list", () => {
    state.webMcpEnabled = true;
    state.webmcp = { filter: { category: "Travel", sort: "highest_cashback" }, filterEpoch: 1 };
    mount();

    const chip = screen.getByTestId("shops-v2-filter-category");
    expect(chip.getAttribute("aria-label")).toBe("Category: Travel, Remove filter");
    expect(rowIds()).toEqual(["o2"]);
    expect(state.setLocalShops).toHaveBeenLastCalledWith([
      expect.objectContaining({ brand: "Beta Mart", href: "/shop/o2" }),
    ]);
    act(() => {
      fireEvent.click(chip);
    });
    expect(screen.queryByTestId("shops-v2-filter-category")).toBeNull();
    // highest_cashback from WebMCP still applies.
    expect(rowIds()[0]).toBe("xtra-2");
  });

  it("treats a WebMCP category of 'all' as no category chip", () => {
    state.webMcpEnabled = true;
    state.webmcp = { filter: { category: "all" }, filterEpoch: 1 };
    mount();

    expect(screen.queryByTestId("shops-v2-filter-category")).toBeNull();
    expect(rowIds()).toHaveLength(7);
  });

  it("drives WebMCP only from /shops, and only while it is on screen", () => {
    state.webMcpEnabled = true;
    state.webmcp = { filter: { category: "Travel" }, filterEpoch: 1 };

    state.pathname = "/discover";
    const discover = mount("discover");
    expect(state.setLocalShops).not.toHaveBeenCalled();
    expect(screen.queryByTestId("shops-v2-filter-category")).toBeNull();
    discover.unmount();

    state.pathname = "/shops";
    const blurred = mount("shops", { isFocused: () => false });
    expect(state.setLocalShops).not.toHaveBeenCalled();
    expect(screen.queryByTestId("shops-v2-filter-category")).toBeNull();
    blurred.unmount();

    mount("shops", { isFocused: () => true });
    expect(state.setLocalShops).toHaveBeenCalled();
    expect(screen.getByTestId("shops-v2-filter-category")).toBeTruthy();
  });
});

describe("v2 /discover explore (D1-A)", () => {
  it("is the shop Explore layout with real min-rate chips and no product, price or discount", () => {
    state.pathname = "/discover";
    mount("discover");

    expect(screen.getByRole("heading", { name: "Discover" })).toBeTruthy();
    const text = document.body.textContent ?? "";
    expect(text).not.toMatch(/THB|฿|% off|-\d+%|Product Discovery|Popular|Latest|Newest/);
    expect(screen.getByTestId("shops-v2-terms").textContent).toContain(
      "Purchases made through partner links",
    );
    // The T&C link text uses accentSoft (#007D5E, 5:1 on white), not primaryDark (2.97:1).
    const termsLink = within(screen.getByTestId("shops-v2-terms")).getByRole("link");
    expect(getComputedStyle(termsLink.querySelector("div") ?? termsLink).color).toMatch(
      /^rgba?\(0, 125, 94(, 1(\.0+)?)?\)$/,
    );

    // Real rates reach 12% (catalog) and 20% (Xtra): Any, 5%+, 10%+, 15%+.
    expect(screen.getByTestId("shops-v2-min-rate-0").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByTestId("shops-v2-min-rate-10"));
    expect(rowIds()).toEqual(["xtra-1", "xtra-2", "o2"]);
    expect(screen.getByTestId("shops-v2-min-rate-10").getAttribute("aria-label")).toBe(
      "Cashback Rate: 10%+",
    );
  });

  it("drops min-rate chips no shop reaches", () => {
    state.resources.exploreXtraShops = { data: { data: [] }, status: "ready" };
    mount("discover");

    expect(screen.getByTestId("shops-v2-min-rate-10")).toBeTruthy();
    expect(screen.queryByTestId("shops-v2-min-rate-15")).toBeNull();
  });
});

describe("v2 /brand explore", () => {
  it("lists the brand browse under the legacy Explore Brands name, without Xtra", () => {
    state.pathname = "/brand";
    state.browse = {
      status: "ready",
      stores: [
        {
          addedAt: "",
          brand: "Journey Shop",
          cashback: "5%",
          category: "Fashion",
          href: "/shop/o1",
          id: "o1",
          label: "Grab Coupon",
          logoUri: "",
          popularity: 1,
          position: 1,
          showGrabCoupon: false,
          shopType: "normal",
          tint: "#1D4ED8",
        },
      ],
    };
    mount("brand");

    expect(screen.getByRole("heading", { name: "Explore Brands" })).toBeTruthy();
    expect(rowIds()).toEqual(["o1"]);
    expect(screen.queryByTestId("shops-v2-shelf-xtra")).toBeNull();
    expect(state.xtraView).not.toHaveBeenCalled();
    // The curated Top Brands stay a shelf above the full browse.
    expect(screen.getByTestId("shops-v2-shelf-top-brands")).toBeTruthy();
  });

  it("lists the live browse even when brandCatalog (a shelf's data) fails", () => {
    state.pathname = "/brand";
    state.resources.brandCatalog = { data: null, status: "error" };
    state.browse = {
      status: "ready",
      stores: [
        {
          brand: "Journey Shop",
          cashback: "5%",
          category: "Fashion",
          href: "/shop/o1",
          id: "o1",
          logoUri: "",
          showGrabCoupon: false,
          tint: "#1D4ED8",
        },
      ],
    };
    mount("brand");

    expect(rowIds()).toEqual(["o1"]);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("skeletons while the browse loads and retries it on failure", async () => {
    state.browse = { status: "loading", stores: null };
    const view = mount("brand");
    expect(await screen.findByTestId("shops-v2-loading")).toBeTruthy();
    view.unmount();

    state.browse = { status: "error", stores: [] };
    mount("brand");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(state.browseRetry).toHaveBeenCalledTimes(1);
  });
});
