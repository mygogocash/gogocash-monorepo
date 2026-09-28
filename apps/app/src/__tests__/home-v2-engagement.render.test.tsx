import {
  createElement,
  useEffect,
  useImperativeHandle,
  useSyncExternalStore,
  type Ref,
} from "react";
import {
  QueryClient,
  QueryClientProvider,
  useInfiniteQuery,
  useQuery,
} from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * I-home (plan 2026-09-27-v2-engagement, Wave 2): v2 Home mounts the four
 * engagement surfaces behind their build flags. The surfaces are stubbed here
 * (each has its own render suite); this suite pins Home's side of the
 * contract: what mounts under which flag, the overlay geometry Home hands
 * them, the scroll hook-in, Back to top, pull-to-refetch and the identity
 * churn purge. Every flag off must leave v2 Home exactly as it was.
 */

type Bounds = { width: number; height: number; top: number; bottom: number };
type FeedProps = {
  excludeIds?: readonly string[];
  railPosition: number;
  ref?: Ref<unknown>;
};
type FlashProps = {
  bottom: number;
  hidden?: boolean;
  onVisibilityChange?: (visible: boolean, overlayHeight: number) => void;
};
type WidgetProps = { bounds: Bounds; hidden?: boolean };
type PillProps = {
  visible: boolean;
  bottomOffset?: number;
  testID?: string;
  onScrollToTop: (options: { readonly animated: boolean }) => void;
};

const state = vi.hoisted(() => ({
  flags: { daily: false, feed: false, flash: false, widget: false },
  insets: { top: 0, right: 0, bottom: 34, left: 0 },
  flash: { visible: false, height: 0 },
  flashListeners: new Set<() => void>(),
  feedProps: [] as FeedProps[],
  feedScroll: vi.fn(),
  feedLoadMore: vi.fn(),
  flashProps: [] as FlashProps[],
  widgetProps: [] as WidgetProps[],
  pillProps: [] as PillProps[],
  resources: {} as Record<string, { data: unknown }>,
  resourceCalls: [] as { resourceId: string; enabled: boolean | undefined; fixtureData: unknown }[],
  /** null keeps the real (compiled default) home composer. */
  homeModules: null as null | { id: string; state: string }[],
}));

// Same seams as customer-home.render.test: device locale and observability
// are not under test.
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
vi.mock("@mobile/observability/client", () => ({
  resetObservabilityIdentity: vi.fn(),
  captureHandledException: vi.fn(),
}));
vi.mock("@mobile/config/featureFlags", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/config/featureFlags")>();
  return {
    ...actual,
    isDailyCheckinEnabled: () => state.flags.daily,
    isHomeMoreFeedEnabled: () => state.flags.feed,
    isFlashSaleEnabled: () => state.flags.flash,
    isFloatingWidgetEnabled: () => state.flags.widget,
  };
});
vi.mock("react-native-safe-area-context", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native-safe-area-context")>();
  return { ...actual, useSafeAreaInsets: () => state.insets };
});
// Backend-shaped Promotions / Top Brands data for the dedupe case only; every
// other resource (and every other case) keeps the real fixtures behaviour. A
// caller that passes `enabled: false` asks for nothing, so it gets no backend
// data either, the same as the real hook.
vi.mock("@mobile/account/customerAccountResource", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/account/customerAccountResource")>();
  return {
    ...actual,
    useCustomerAccountResource: (options: Parameters<typeof actual.useCustomerAccountResource>[0]) => {
      state.resourceCalls.push({
        resourceId: options.resourceId,
        enabled: options.enabled,
        fixtureData: options.fixtureData,
      });
      const result = actual.useCustomerAccountResource(options);
      const override = options.enabled === false ? undefined : state.resources[options.resourceId];
      return override
        ? { ...result, data: override.data, source: "backend", status: "ready" }
        : result;
    },
  };
});
// A market's admin composer can hide Promotions or Top Brands; null keeps the
// real composer (the compiled default layout in this suite).
vi.mock("@mobile/screens/home/homeComposer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/screens/home/homeComposer")>();
  return {
    ...actual,
    useSessionHomeComposer: () => {
      const live = actual.useSessionHomeComposer();
      return (state.homeModules ?? live) as ReturnType<typeof actual.useSessionHomeComposer>;
    },
  };
});
vi.mock("@mobile/ads/DailyBonusSection", () => ({
  DailyBonusSection: () => createElement("div", { "data-testid": "stub-daily-bonus" }),
}));
vi.mock("@mobile/screens/home/HomeV2DailyRewardsCard", () => ({
  HomeV2DailyRewardsCard: () => createElement("div", { "data-testid": "stub-daily-rewards" }),
}));
vi.mock("@mobile/screens/home/moreFeed/HomeV2MoreFeed", () => ({
  HomeV2MoreFeed: (props: FeedProps) => {
    state.feedProps.push(props);
    useImperativeHandle(
      props.ref as Ref<{ loadMore: () => void; handleHomeScroll: (event: unknown) => void }>,
      () => ({ loadMore: state.feedLoadMore, handleHomeScroll: state.feedScroll }),
      [],
    );
    return createElement("div", { "data-testid": "stub-more-feed" });
  },
}));
vi.mock("@mobile/screens/home/flashSale/HomeV2FlashSaleBar", () => ({
  HomeV2FlashSaleBar: (props: FlashProps) => {
    state.flashProps.push(props);
    const flash = useSyncExternalStore(
      (listener) => {
        state.flashListeners.add(listener);
        return () => state.flashListeners.delete(listener);
      },
      () => state.flash,
    );
    const shown = flash.visible && !props.hidden;
    const height = shown ? flash.height : 0;
    const { onVisibilityChange } = props;
    useEffect(() => {
      onVisibilityChange?.(shown, height);
    }, [height, onVisibilityChange, shown]);
    return shown ? createElement("div", { "data-testid": "stub-flash-sale-bar" }) : null;
  },
}));
vi.mock("@mobile/screens/home/floatingWidget/HomeV2FloatingWidget", () => ({
  HomeV2FloatingWidget: (props: WidgetProps) => {
    state.widgetProps.push(props);
    return createElement("div", { "data-testid": "stub-floating-widget" });
  },
}));
vi.mock("@mobile/components/v2/shops/BackToTopPill", () => ({
  BackToTopPill: (props: PillProps) => {
    state.pillProps.push(props);
    return props.visible
      ? createElement(
          "button",
          {
            "aria-label": "Back to top",
            "data-testid": props.testID,
            onClick: () => props.onScrollToTop({ animated: true }),
          },
          "Back to top",
        )
      : null;
  },
}));

import { usePublicCatalogPullToRefresh } from "@mobile/account/usePublicCatalogPullToRefresh";
import { createSessionQueryCacheBridge } from "@mobile/account/sessionQueryCacheBridge";
import { FavoriteBrandsProvider } from "@mobile/account/FavoriteBrandsProvider";
import { ToastProvider } from "@mobile/components/Toast";
import { webTopBrandCards } from "@mobile/design/webDesignParity";
import { LocaleProvider } from "@mobile/i18n/LocaleProvider";
import { CustomerShellContext } from "@mobile/navigation/CustomerShellProvider";
import { DAILY_CHECKIN_QUERY_KEY } from "@mobile/rewards/dailyCheckin/useDailyCheckin";
import { CustomerHomeScreen } from "@mobile/screens/CustomerHomeScreen";
import { homeV2HeaderHeight } from "@mobile/screens/home/HomeV2Header";
import { flashSaleQueryKey } from "@mobile/screens/home/flashSale/useFlashSale";
import { floatingWidgetQueryKey } from "@mobile/screens/home/floatingWidget/floatingWidgetApi";
import { homeFeedQueryKey } from "@mobile/screens/home/moreFeed/useHomeFeed";

/** v2 dock (72dp cells + hairline) at text scale 1. */
const TAB_BAR = 73;
const INSET_BOTTOM = 34;
/** tab bar + inset + 12: where the pill and the widget sit with no Flash Sale bar. */
const OVERLAY_BOTTOM = TAB_BAR + INSET_BOTTOM + 12;
/** tab bar + inset + 8: the Flash Sale bar's own bottom. */
const FLASH_BAR_BOTTOM = TAB_BAR + INSET_BOTTOM + 8;

const DEFAULT_WIDTH = window.innerWidth;
const DEFAULT_HEIGHT = window.innerHeight;

function setViewport(width: number, height: number) {
  Object.defineProperty(document.documentElement, "clientWidth", { configurable: true, value: width });
  Object.defineProperty(document.documentElement, "clientHeight", { configurable: true, value: height });
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width, writable: true });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: height, writable: true });
  act(() => window.dispatchEvent(new Event("resize")));
}

function renderHome(variant: "legacy" | "v2" = "v2") {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    createElement(
      LocaleProvider,
      {},
      createElement(
        ToastProvider,
        {},
        createElement(
          FavoriteBrandsProvider,
          {},
          createElement(
            QueryClientProvider,
            { client: queryClient },
            createElement(CustomerShellContext.Provider, { value: variant }, createElement(CustomerHomeScreen)),
          ),
        ),
      ),
    ),
  );
}

function lastOf<T>(calls: readonly T[]): T {
  const last = calls[calls.length - 1];
  if (!last) throw new Error("the surface was never rendered");
  return last;
}

/** The v2 page ScrollView's DOM node (react-native-web): the greeting spacer's grandparent. */
function homeScrollNode(): HTMLElement {
  const node = screen.getByTestId("home-v2-greeting-spacer").parentElement?.parentElement;
  if (!node) throw new Error("home scroll view not found");
  return node;
}

function scrollHome(node: HTMLElement, { y, content, viewport }: { y: number; content: number; viewport: number }) {
  Object.defineProperty(node, "scrollTop", { configurable: true, value: y, writable: true });
  Object.defineProperty(node, "scrollHeight", { configurable: true, value: content });
  Object.defineProperty(node, "offsetHeight", { configurable: true, value: viewport });
  act(() => {
    fireEvent.scroll(node);
  });
}

/** The stubbed bar shows or hides while Home stays mounted (a campaign ends, × is tapped). */
function setFlashBar(flash: { visible: boolean; height: number }) {
  act(() => {
    state.flash = flash;
    for (const listener of state.flashListeners) listener();
  });
}

function setFlags(flags: Partial<typeof state.flags>) {
  state.flags = { daily: false, feed: false, flash: false, widget: false, ...flags };
}

beforeEach(() => {
  setFlags({});
  state.insets = { top: 0, right: 0, bottom: INSET_BOTTOM, left: 0 };
  state.flash = { visible: false, height: 0 };
  state.flashListeners.clear();
  state.feedProps = [];
  state.flashProps = [];
  state.widgetProps = [];
  state.pillProps = [];
  state.resources = {};
  state.resourceCalls = [];
  state.homeModules = null;
  state.feedScroll.mockReset();
  state.feedLoadMore.mockReset();
  setViewport(390, 844);
});

afterEach(() => {
  vi.useRealTimers();
  setViewport(DEFAULT_WIDTH, DEFAULT_HEIGHT);
});

describe("v2 Home engagement: every flag off", () => {
  it("keeps today's v2 Home: the Daily Bonus card and no feed, Flash Sale bar, widget or Back to top", () => {
    renderHome();

    expect(screen.getByTestId("stub-daily-bonus")).toBeTruthy();
    expect(screen.queryByTestId("stub-daily-rewards")).toBeNull();
    expect(state.feedProps).toHaveLength(0);
    expect(state.flashProps).toHaveLength(0);
    expect(state.widgetProps).toHaveLength(0);
    expect(state.pillProps).toHaveLength(0);
    expect(screen.queryByTestId("home-v2-flash-sale-spacer")).toBeNull();
  });

  it("forwards no scroll to a feed that is not mounted", () => {
    renderHome();
    scrollHome(homeScrollNode(), { y: 3000, content: 6000, viewport: 800 });
    expect(state.feedScroll).not.toHaveBeenCalled();
    expect(state.pillProps).toHaveLength(0);
  });
});

describe("v2 Home engagement: other shells stay untouched with every flag on", () => {
  it("legacy mobile Home mounts none of the four surfaces and keeps Daily Bonus", () => {
    setFlags({ daily: true, feed: true, flash: true, widget: true });
    renderHome("legacy");

    expect(screen.getByTestId("stub-daily-bonus")).toBeTruthy();
    expect(screen.queryByTestId("stub-daily-rewards")).toBeNull();
    expect(state.feedProps).toHaveLength(0);
    expect(state.flashProps).toHaveLength(0);
    expect(state.widgetProps).toHaveLength(0);
    expect(state.pillProps).toHaveLength(0);
  });

  it("desktop Home (v2 launch variant) mounts none of the four surfaces", () => {
    setFlags({ daily: true, feed: true, flash: true, widget: true });
    setViewport(1280, 900);
    renderHome("v2");

    expect(screen.queryByTestId("stub-daily-rewards")).toBeNull();
    expect(state.feedProps).toHaveLength(0);
    expect(state.flashProps).toHaveLength(0);
    expect(state.widgetProps).toHaveLength(0);
    expect(state.pillProps).toHaveLength(0);
  });
});

describe("v2 Home engagement: one flag at a time", () => {
  it("Daily Rewards takes the quest_promo slot in place of Daily Bonus", () => {
    setFlags({ daily: true });
    renderHome();

    expect(screen.getByTestId("stub-daily-rewards")).toBeTruthy();
    expect(screen.queryByTestId("stub-daily-bonus")).toBeNull();
    expect(state.feedProps).toHaveLength(0);
    expect(state.flashProps).toHaveLength(0);
    expect(state.widgetProps).toHaveLength(0);
  });

  it("the More feed mounts after the module loop, drives paging from Home's scroll, and owns Back to top", () => {
    setFlags({ feed: true });
    renderHome();

    const feed = screen.getByTestId("stub-more-feed");
    // After every module the loop rendered (the quest_promo slot is the last one here).
    const lastModule = screen.getByTestId("stub-daily-bonus");
    expect(lastModule.compareDocumentPosition(feed) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Four module slots after the hero, so the feed is the fifth section.
    expect(lastOf(state.feedProps).railPosition).toBe(5);
    expect(state.flashProps).toHaveLength(0);
    expect(state.widgetProps).toHaveLength(0);

    const node = homeScrollNode();
    scrollHome(node, { y: 400, content: 6000, viewport: 800 });
    expect(state.feedScroll).toHaveBeenCalledTimes(1);
    const event = state.feedScroll.mock.calls[0]?.[0] as {
      contentOffset: { y: number };
      contentSize: { height: number };
      layoutMeasurement: { height: number };
    };
    expect(event.contentOffset.y).toBe(400);
    expect(event.contentSize.height).toBe(6000);
    expect(event.layoutMeasurement.height).toBe(800);

    // Back to top: mounted with the feed, hidden until three viewports down.
    expect(lastOf(state.pillProps)).toMatchObject({
      visible: false,
      bottomOffset: OVERLAY_BOTTOM,
      testID: "home-v2-back-to-top",
    });
    expect(screen.queryByRole("button", { name: "Back to top" })).toBeNull();
  });

  it("Back to top shows past three viewports and scrolls Home to the top", async () => {
    setFlags({ feed: true });
    renderHome();
    const node = homeScrollNode();
    const scrollTo = vi.fn();
    Object.defineProperty(node, "scroll", { configurable: true, value: scrollTo });
    Object.defineProperty(node, "scrollTo", { configurable: true, value: scrollTo });

    scrollHome(node, { y: 2400, content: 9000, viewport: 800 });
    expect(lastOf(state.pillProps).visible).toBe(false);

    // RN-web throttles onScroll to one event per tick; let the next one through.
    await new Promise((resolve) => setTimeout(resolve, 20));
    scrollHome(node, { y: 2401, content: 9000, viewport: 800 });
    await waitFor(() => expect(lastOf(state.pillProps).visible).toBe(true));

    fireEvent.click(screen.getByRole("button", { name: "Back to top" }));
    expect(scrollTo).toHaveBeenCalled();
  });

  it("the Flash Sale bar is pinned above the tab bar and lifts nothing while it is not showing", () => {
    setFlags({ flash: true });
    renderHome();

    expect(lastOf(state.flashProps)).toMatchObject({ bottom: FLASH_BAR_BOTTOM, hidden: false });
    expect(screen.queryByTestId("home-v2-flash-sale-spacer")).toBeNull();
    expect(state.feedProps).toHaveLength(0);
    expect(state.widgetProps).toHaveLength(0);
    expect(state.pillProps).toHaveLength(0);
  });

  it("a showing Flash Sale bar pads Home's scroll content by its reported height + 8", async () => {
    setFlags({ flash: true });
    state.flash = { visible: true, height: 96 };
    renderHome();

    const spacer = await screen.findByTestId("home-v2-flash-sale-spacer");
    expect(spacer.style.height).toBe("104px");
    // Inside the scroll content, after the page.
    expect(homeScrollNode().contains(spacer)).toBe(true);
  });

  it("the floating widget gets the overlay frame: below the header, above the tab bar", () => {
    setFlags({ widget: true });
    renderHome();

    expect(lastOf(state.widgetProps)).toEqual({
      bounds: {
        width: 390,
        height: 844,
        // The bubble's × hit box reaches 22dp above it; it must clear the pinned header.
        top: homeV2HeaderHeight(0) + 22,
        bottom: OVERLAY_BOTTOM,
      },
      hidden: false,
    });
    expect(state.flashProps).toHaveLength(0);
    expect(state.pillProps).toHaveLength(0);
  });

  it("the widget frame follows the safe-area insets", () => {
    setFlags({ widget: true });
    state.insets = { top: 47, right: 0, bottom: 0, left: 0 };
    renderHome();

    expect(lastOf(state.widgetProps).bounds).toMatchObject({
      top: homeV2HeaderHeight(47) + 22,
      bottom: TAB_BAR + 12,
    });
  });
});

describe("v2 Home engagement: every flag on", () => {
  it("mounts all four surfaces and lifts Back to top and the widget above a showing Flash Sale bar", async () => {
    setFlags({ daily: true, feed: true, flash: true, widget: true });
    state.flash = { visible: true, height: 96 };
    renderHome();

    expect(screen.getByTestId("stub-daily-rewards")).toBeTruthy();
    expect(screen.queryByTestId("stub-daily-bonus")).toBeNull();
    expect(screen.getByTestId("stub-more-feed")).toBeTruthy();
    expect(screen.getByTestId("stub-flash-sale-bar")).toBeTruthy();
    expect(screen.getByTestId("stub-floating-widget")).toBeTruthy();

    const lifted = OVERLAY_BOTTOM + 96 + 8;
    await waitFor(() => expect(lastOf(state.widgetProps).bounds.bottom).toBe(lifted));
    expect(lastOf(state.pillProps).bottomOffset).toBe(lifted);
    // The bar itself never moves: it stays pinned on the tab bar.
    expect(lastOf(state.flashProps).bottom).toBe(FLASH_BAR_BOTTOM);
  });

  it("drops the overlays back down when the Flash Sale bar hides", async () => {
    setFlags({ feed: true, flash: true, widget: true });
    state.flash = { visible: true, height: 96 };
    renderHome();
    await waitFor(() => expect(lastOf(state.widgetProps).bounds.bottom).toBe(OVERLAY_BOTTOM + 104));
    expect(screen.getByTestId("home-v2-flash-sale-spacer")).toBeTruthy();

    setFlashBar({ visible: false, height: 0 });

    await waitFor(() => expect(lastOf(state.widgetProps).bounds.bottom).toBe(OVERLAY_BOTTOM));
    expect(lastOf(state.pillProps).bottomOffset).toBe(OVERLAY_BOTTOM);
    expect(screen.queryByTestId("home-v2-flash-sale-spacer")).toBeNull();
  });

  it("dedupes the feed against the Promotions and Top Brands cards shown above it", () => {
    setFlags({ feed: true });
    const future = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
    state.resources = {
      publicCoupons: {
        data: [
          { _id: "coupon-1", name: "20 off", end_date: future, offer_id: { _id: "offer-a", offer_name: "Brand A" } },
          // No brand behind it: Promotions never shows it, so the feed may.
          { _id: "coupon-orphan", name: "Orphan", end_date: future },
        ],
      },
      topBrand: {
        data: {
          dataMobile: [
            { _id: "offer-top-1", offer_id: 1, brand: "Top One", cashback: "5%", status: "active" },
            // No real rate: the rail leaves it out, so the feed may show it.
            { _id: "offer-no-rate", offer_id: 2, brand: "No Rate", cashback: "", status: "active" },
          ],
        },
      },
    };
    renderHome();

    const excludeIds = [...(lastOf(state.feedProps).excludeIds ?? [])].sort();
    expect(excludeIds).toEqual(["coupon-1", "offer-top-1"]);
  });

  it("asks for no Promotions or Top Brands data when the market's composer hides both sections", () => {
    setFlags({ feed: true });
    state.homeModules = [
      { id: "hero_banners", state: "live" },
      { id: "top_brands", state: "hidden" },
      { id: "categories", state: "hidden" },
      { id: "landing_rails", state: "live" },
      { id: "quest_promo", state: "live" },
    ];
    const future = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
    state.resources = {
      publicCoupons: {
        data: [{ _id: "coupon-1", name: "20 off", end_date: future, offer_id: { _id: "offer-a", offer_name: "Brand A" } }],
      },
      topBrand: {
        data: { dataMobile: [{ _id: "offer-top-1", offer_id: 1, brand: "Top One", cashback: "5%", status: "active" }] },
      },
    };
    renderHome();

    // Nothing above the feed shows those cards, so it has nothing to skip.
    expect(lastOf(state.feedProps).excludeIds).toEqual([]);
    // With Promotions hidden, the feed section is Home's only public-coupons
    // reader, and it must not start that request just to ignore the answer.
    const couponReads = state.resourceCalls.filter((call) => call.resourceId === "publicCoupons");
    expect(couponReads.length).toBeGreaterThan(0);
    expect(couponReads.filter((call) => call.enabled !== false)).toEqual([]);
    // The header's typing hint reads Top Brands on its own (with no fixture);
    // the feed section's read is the one that carries the Top Brands fixture.
    const feedTopBrandReads = state.resourceCalls.filter(
      (call) => call.resourceId === "topBrand" && call.fixtureData === webTopBrandCards,
    );
    expect(feedTopBrandReads.length).toBeGreaterThan(0);
    expect(feedTopBrandReads.filter((call) => call.enabled !== false)).toEqual([]);
  });
});

describe("v2 Home engagement: pull to refetch", () => {
  const API = "https://api.test";

  function Observers({ counts }: { counts: Record<string, number> }) {
    const bump = (name: string) => () => {
      counts[name] = (counts[name] ?? 0) + 1;
      return Promise.resolve({ name });
    };
    useQuery({ queryKey: flashSaleQueryKey(API, "TH"), queryFn: bump("flash"), staleTime: Infinity });
    useQuery({ queryKey: floatingWidgetQueryKey(API, "TH"), queryFn: bump("widget"), staleTime: Infinity });
    useQuery({
      queryKey: [...DAILY_CHECKIN_QUERY_KEY, "status", API, "user-a"],
      queryFn: bump("daily"),
      staleTime: Infinity,
    });
    useInfiniteQuery({
      queryKey: homeFeedQueryKey(API, "TH"),
      queryFn: bump("feed"),
      initialPageParam: null as string | null,
      getNextPageParam: () => undefined,
      staleTime: Infinity,
    });
    return null;
  }

  function RefetchButton({ includeHomeEngagement }: { includeHomeEngagement: boolean }) {
    const { onRefresh } = usePublicCatalogPullToRefresh({ includeHomeEngagement });
    return createElement("button", { onClick: () => void onRefresh() }, "Pull");
  }

  async function mountObservers(includeHomeEngagement: boolean) {
    const counts: Record<string, number> = {};
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(Observers, { counts }),
        createElement(RefetchButton, { includeHomeEngagement }),
      ),
    );
    await waitFor(() => expect(counts).toEqual({ flash: 1, widget: 1, daily: 1, feed: 1 }));
    return counts;
  }

  it("re-reads Daily Rewards, the feed and widget while fresh Flash Sale data stays cached", async () => {
    const counts = await mountObservers(true);
    fireEvent.click(screen.getByRole("button", { name: "Pull" }));
    await waitFor(() => expect(counts).toEqual({ flash: 1, widget: 2, daily: 2, feed: 2 }));
  });

  it("leaves them alone for callers that did not opt in (Search)", async () => {
    const counts = await mountObservers(false);
    fireEvent.click(screen.getByRole("button", { name: "Pull" }));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(counts).toEqual({ flash: 1, widget: 1, daily: 1, feed: 1 });
  });
});

describe("v2 Home engagement: identity churn", () => {
  it("drops the engagement caches, including the Daily Rewards coupon code, built by the real key builders", () => {
    const client = new QueryClient();
    client.setQueryData([...DAILY_CHECKIN_QUERY_KEY, "status", "https://api", "user-a"], {
      coupon: { status: "active", code: "FREEWD-ABCDEFGH" },
    });
    client.setQueryData(homeFeedQueryKey("https://api", "TH"), { pages: [], pageParams: [] });
    client.setQueryData(flashSaleQueryKey("https://api", "TH"), { status: "none" });
    client.setQueryData(floatingWidgetQueryKey("https://api", "TH"), null);
    let listener: (() => void) | undefined;
    createSessionQueryCacheBridge({
      queryClient: client,
      subscribe: (fn) => {
        listener = fn;
        return () => {};
      },
    });

    listener?.();

    expect(client.getQueryCache().findAll()).toHaveLength(0);
  });
});
