import { createElement } from "react";
import { Linking } from "react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { HomeHeroBanner } from "@mobile/account/homeBannerResource";
import type { SearchSuggestionSource } from "@mobile/screens/v2/search/searchV2Model";

// expo-localization needs the native `expo` global (same seam as search-v2.render).
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

// happy-dom reports a 0dp window and never fires onLayout: give the carousel a
// phone width to size its cards from (same seam as customer-search.render).
vi.mock("react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native")>();
  return {
    ...actual,
    useWindowDimensions: () => ({ fontScale: 1, height: 800, scale: 1, width: 390 }),
  };
});

const routerMock = vi.hoisted(() => ({
  back: vi.fn(),
  canGoBack: vi.fn(() => true),
  dismissTo: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  setParams: vi.fn(),
}));

vi.mock("expo-router", async (importOriginal) => ({
  // Cards navigate through useOpenCustomerV2Link: push, or dismissTo for a tab root.
  ...(await importOriginal<Record<string, unknown>>()),
  useLocalSearchParams: () => ({}),
  usePathname: () => "/search",
  useRouter: () => routerMock,
}));

const promo = vi.hoisted(() => ({
  value: { banners: [] as HomeHeroBanner[], loading: false },
}));
vi.mock("@mobile/screens/home/HomeV2HeroCarousel", () => ({
  useHomeV2PromoBanners: () => promo.value,
}));

const chromeState = vi.hoisted(() => ({ quest: "live" as string }));
vi.mock("@mobile/navigation/appChrome", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/navigation/appChrome")>();
  return {
    ...actual,
    useSessionAppChrome: () => {
      const real = actual.useSessionAppChrome();
      return { ...real, features: { ...real.features, quest: chromeState.quest } };
    },
  };
});

const suggestionTerms = vi.hoisted(() =>
  vi.fn<() => { terms: string[]; source: SearchSuggestionSource }>(() => ({
    source: "featured",
    terms: ["Grocery Galaxy", "Pocket Pantry", "flights"],
  })),
);
vi.mock("@mobile/screens/v2/search/useSearchSuggestionTerms", () => ({
  useSearchSuggestionTerms: () => suggestionTerms(),
}));
vi.mock("@mobile/account/useOfferSearch", () => ({
  useOfferSearch: () => ({ matches: [], status: "ready" }),
}));
vi.mock("@mobile/components/v2/shops/usePublicCouponCounts", () => ({
  usePublicCouponCounts: () => ({ counts: new Map(), retry: vi.fn(), status: "ready" }),
}));

const analytics = vi.hoisted(() => ({
  trackBrandDetailOpened: vi.fn(() => true),
  trackPromotionSelect: vi.fn(),
  trackSearchOpen: vi.fn(),
  trackSearchSubmit: vi.fn(),
  trackSearchSubmitted: vi.fn(),
}));
vi.mock("@mobile/analytics/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ...analytics,
}));

import { resetSessionEntrances } from "@mobile/components/v2/useSessionEntrance";
import { translateCopy } from "@mobile/i18n/messages";
import {
  SEARCH_DISCOVER_CREATIVE_SLOT,
  SEARCH_DISCOVER_DESTINATIONS,
  SearchV2DiscoverBanners,
} from "@mobile/screens/v2/search/SearchV2DiscoverBanners";
import { SearchV2Screen } from "@mobile/screens/v2/search/SearchV2Screen";

const HISTORY_KEY = "gogocash.search.recent.v1";

function banner(overrides: Partial<HomeHeroBanner> & { id: string }): HomeHeroBanner {
  return {
    href: "/coupons",
    imageUri: `https://cdn.test/${overrides.id}.png`,
    linkKind: "app",
    placement: "main",
    ...overrides,
  };
}

function renderDiscover() {
  return render(createElement(SearchV2DiscoverBanners));
}

function renderSearch() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    createElement(QueryClientProvider, { client: queryClient }, createElement(SearchV2Screen)),
  );
}

/** `a` comes before `b` in document order. */
function precedes(a: Element, b: Element): boolean {
  return Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
}

beforeEach(() => {
  globalThis.localStorage.clear();
  resetSessionEntrances();
  promo.value = { banners: [], loading: false };
  chromeState.quest = "live";
  suggestionTerms.mockReturnValue({
    source: "featured",
    terms: ["Grocery Galaxy", "Pocket Pantry", "flights"],
  });
  for (const spy of Object.values(analytics)) spy.mockClear();
  for (const spy of Object.values(routerMock)) spy.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("SearchV2DiscoverBanners > content", () => {
  it("given CMS banners > renders them first, then the destination cards, under 'Discover'", () => {
    promo.value = {
      banners: [banner({ id: "home-banner-1" }), banner({ id: "home-banner-2" })],
      loading: false,
    };
    renderDiscover();

    expect(screen.getByRole("heading", { name: "Discover" })).toBeTruthy();
    const carousel = screen.getByTestId("search-v2-discover-carousel");
    const first = within(carousel).getByRole("link", { name: "Promotion 1 of 2" });
    const second = within(carousel).getByRole("link", { name: "Promotion 2 of 2" });
    const promotions = within(carousel).getByRole("link", {
      name: "Promotions, Coupons and codes from partner brands",
    });
    expect(precedes(first, second)).toBe(true);
    expect(precedes(second, promotions)).toBe(true);
    // No autoplay pager and no loading slot once banners are here.
    expect(screen.queryByTestId("search-v2-discover-loading")).toBeNull();
  });

  it("given no banners and nothing loading > no banner card and no placeholder, destination cards still render", () => {
    renderDiscover();

    expect(screen.getByTestId("search-v2-discover")).toBeTruthy();
    expect(screen.queryByTestId("search-v2-discover-banner-0")).toBeNull();
    expect(screen.queryByRole("progressbar")).toBeNull();
    const ids = SEARCH_DISCOVER_DESTINATIONS.map((destination) => destination.id);
    const cards = ids.map((id) => screen.getByTestId(`search-v2-discover-${id}`));
    for (let index = 1; index < cards.length; index += 1) {
      expect(precedes(cards[index - 1], cards[index])).toBe(true);
    }
  });

  it("while the first banner answer loads > one labelled shimmer card holds the banner slot", () => {
    promo.value = { banners: [], loading: true };
    renderDiscover();

    const loading = screen.getAllByRole("progressbar", { name: "Loading…" });
    expect(loading).toHaveLength(1);
    expect(precedes(loading[0], screen.getByTestId("search-v2-discover-promotions"))).toBe(true);
  });

  it("names every destination card from real copy and makes no count claim", () => {
    renderDiscover();

    for (const [id, name] of [
      ["promotions", "Promotions, Coupons and codes from partner brands"],
      ["top-brands", "Top brands, Brands to explore"],
      ["all-shops", "All shops, Earn cashback at partner shops"],
      ["categories", "Categories, Browse all categories"],
      ["quest", "GoGoQuest, Complete quests to earn rewards"],
    ] as const) {
      const card = screen.getByTestId(`search-v2-discover-${id}`);
      expect(card.getAttribute("aria-label")).toBe(name);
      expect(card.textContent).not.toMatch(/\d/);
    }
  });

  it("drops the GoGoQuest card when the market does not have quests live", () => {
    chromeState.quest = "hidden";
    renderDiscover();

    expect(screen.queryByTestId("search-v2-discover-quest")).toBeNull();
    expect(screen.getByTestId("search-v2-discover-categories")).toBeTruthy();
  });
});

describe("SearchV2DiscoverBanners > links", () => {
  it("in-app banner > routes in the app, tracks select_promotion without the destination, opens no browser", () => {
    const openUrl = vi.spyOn(Linking, "openURL").mockResolvedValue(true);
    promo.value = {
      banners: [banner({ href: "/shop/brand-grocery-galaxy-1001", id: "home-banner-1" })],
      loading: false,
    };
    renderDiscover();

    fireEvent.click(screen.getByRole("link", { name: "Promotion 1 of 1" }));

    expect(routerMock.push).toHaveBeenCalledWith("/shop/brand-grocery-galaxy-1001");
    expect(openUrl).not.toHaveBeenCalled();
    // HeroBannerLink's pair: brand_detail_opened for a /shop/{id} page, then the promotion.
    expect(analytics.trackBrandDetailOpened).toHaveBeenCalledWith(null, {
      brandId: "brand-grocery-galaxy-1001",
      sourceSection: "search",
    });
    expect(analytics.trackPromotionSelect).toHaveBeenCalledTimes(1);
    expect(analytics.trackPromotionSelect).toHaveBeenCalledWith(null, {
      creativeSlot: SEARCH_DISCOVER_CREATIVE_SLOT,
      promotionId: "home-banner-1",
      promotionName: "home-banner-1",
    });
  });

  it("in-app banner to a tab root > returns to the tab navigator instead of stacking one", () => {
    promo.value = {
      banners: [banner({ href: "/quest", id: "home-banner-4", linkKind: "app" })],
      loading: false,
    };
    renderDiscover();

    fireEvent.click(screen.getByRole("link", { name: "Promotion 1 of 1" }));

    expect(routerMock.dismissTo).toHaveBeenCalledWith("/quest");
    expect(routerMock.push).not.toHaveBeenCalled();
    // Not a brand page: no brand_detail_opened.
    expect(analytics.trackBrandDetailOpened).not.toHaveBeenCalled();
    expect(analytics.trackPromotionSelect).toHaveBeenCalledTimes(1);
  });

  it("external banner > tracks first, then opens the https url; the event carries no URL", () => {
    const openUrl = vi.spyOn(Linking, "openURL").mockResolvedValue(true);
    promo.value = {
      banners: [
        banner({
          href: "http://partner.example/promo?utm_campaign=search",
          id: "home-banner-2",
          linkKind: "external",
        }),
      ],
      loading: false,
    };
    renderDiscover();

    const card = screen.getByRole("link", { name: "Promotion 1 of 1" });
    expect(card.getAttribute("href")).toBeNull();
    fireEvent.click(card);

    expect(openUrl).toHaveBeenCalledWith("https://partner.example/promo?utm_campaign=search");
    expect(analytics.trackPromotionSelect).toHaveBeenCalledTimes(1);
    expect(analytics.trackPromotionSelect.mock.invocationCallOrder[0]).toBeLessThan(
      openUrl.mock.invocationCallOrder[0],
    );
    const [, payload] = analytics.trackPromotionSelect.mock.calls[0] as [null, object];
    expect(payload).not.toHaveProperty("destination");
    expect(JSON.stringify(payload)).not.toMatch(/https?:|partner\.example|\//);
  });

  it("external banner carrying credentials > not a link, and nothing opens", () => {
    const openUrl = vi.spyOn(Linking, "openURL").mockResolvedValue(true);
    promo.value = {
      banners: [
        banner({
          href: "https://user:pw@partner.example/promo",
          id: "home-banner-3",
          linkKind: "external",
        }),
      ],
      loading: false,
    };
    renderDiscover();

    expect(screen.queryByRole("link", { name: "Promotion 1 of 1" })).toBeNull();
    fireEvent.click(screen.getByTestId("search-v2-discover-banner-0"));
    expect(openUrl).not.toHaveBeenCalled();
    expect(analytics.trackPromotionSelect).not.toHaveBeenCalled();
  });

  it("destination cards > push stack pages, return to the tab navigator for tab roots", () => {
    renderDiscover();

    const expected: Array<[string, "push" | "dismissTo", string]> = [
      ["promotions", "push", "/coupons"],
      ["top-brands", "push", "/brand"],
      ["all-shops", "dismissTo", "/shops"],
      ["categories", "push", "/category"],
      ["quest", "dismissTo", "/quest"],
    ];
    for (const [id, method, href] of expected) {
      routerMock.push.mockClear();
      routerMock.dismissTo.mockClear();
      fireEvent.click(screen.getByTestId(`search-v2-discover-${id}`));
      expect(routerMock[method]).toHaveBeenCalledTimes(1);
      expect(routerMock[method]).toHaveBeenCalledWith(href);
    }
    // Destination cards are not promotions.
    expect(analytics.trackPromotionSelect).not.toHaveBeenCalled();
  });
});

describe("SearchV2Screen landing > owner order and headings", () => {
  it("orders Recent searches, Discover, Search by category, Trending searches", async () => {
    globalThis.localStorage.setItem(HISTORY_KEY, JSON.stringify(["Traveloka"]));
    promo.value = { banners: [banner({ id: "home-banner-1" })], loading: false };
    renderSearch();

    const recent = await screen.findByText("Recent searches");
    const discover = screen.getByTestId("search-v2-discover");
    const categories = screen.getByText("Search by category");
    const trending = screen.getByText("Trending searches");
    expect(precedes(recent, discover)).toBe(true);
    expect(precedes(discover, categories)).toBe(true);
    expect(precedes(categories, trending)).toBe(true);
    expect(screen.queryByText("Browse by category")).toBeNull();
    expect(screen.queryByText("Popular searches")).toBeNull();
  });

  it("D5 > the cashback-ranked fallback keeps 'Highest cashback', never 'Trending searches'", () => {
    suggestionTerms.mockReturnValue({
      source: "cashbackRank",
      terms: ["Grocery Galaxy", "Pocket Pantry"],
    });
    renderSearch();

    const categories = screen.getByText("Search by category");
    const highest = screen.getByText("Highest cashback");
    expect(precedes(categories, highest)).toBe(true);
    expect(screen.queryByText("Trending searches")).toBeNull();
  });

  it("Clear all wipes the stored history and removes the recent section", async () => {
    globalThis.localStorage.setItem(HISTORY_KEY, JSON.stringify(["Traveloka", "Shopee"]));
    renderSearch();

    await screen.findByText("Recent searches");
    expect(screen.getByText("Clear all")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear recent searches" }));

    await waitFor(() => expect(screen.queryByText("Recent searches")).toBeNull());
    expect(JSON.parse(globalThis.localStorage.getItem(HISTORY_KEY) ?? "[]")).toEqual([]);
    // The rest of the landing stays.
    expect(screen.getByTestId("search-v2-discover")).toBeTruthy();
    expect(screen.getByText("Search by category")).toBeTruthy();
  });
});

describe("Search Discover copy speaks Thai and Vietnamese", () => {
  it.each([
    ["Discover", "ค้นพบ", "Khám phá"],
    ["Search by category", "ค้นหาตามหมวดหมู่", "Tìm theo danh mục"],
    ["Trending searches", "การค้นหายอดนิยม", "Tìm kiếm thịnh hành"],
    ["Promotion {current} of {total}", "โปรโมชั่น {current} จาก {total}", "Khuyến mãi {current} trên {total}"],
  ])("pins %s", (english, thai, vietnamese) => {
    expect(translateCopy(english, "th")).toBe(thai);
    expect(translateCopy(english, "vi")).toBe(vietnamese);
  });

  it("every destination title and subtitle resolves in th and vi (product names excepted)", () => {
    const lines = SEARCH_DISCOVER_DESTINATIONS.flatMap((destination) => [
      destination.title,
      destination.subtitle,
    ]).filter((line) => line !== "GoGoQuest");
    const untranslated = lines.filter(
      (line) => translateCopy(line, "th") === line || translateCopy(line, "vi") === line,
    );
    expect(untranslated).toEqual([]);
  });
});
