import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRef } from "react";
import { AccessibilityInfo } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@mobile/api/client";

const state = vi.hoisted(() => ({
  flag: true,
  dataSource: "backend" as "backend" | "fixtures" | "disabled",
  region: "TH",
  get: vi.fn(),
  track: vi.fn(),
  brandNav: vi.fn(),
  openLink: vi.fn(),
  /** The OS text multiplier (`useWindowDimensions().fontScale`); 1 = default. */
  fontScale: 1,
}));

// happy-dom reports a 0dp window and no OS text size: a 390dp phone, at the
// text multiplier a test sets.
vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    useWindowDimensions: () => ({ fontScale: state.fontScale, height: 844, scale: 2, width: 390 }),
  };
});

vi.mock("@mobile/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/config/env")>();
  return {
    ...actual,
    getMobileEnv: () => ({
      ...actual.getMobileEnv(),
      accountDataSource: state.dataSource,
      apiUrl: "https://api.example.test",
    }),
  };
});
vi.mock("@mobile/config/featureFlags", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/config/featureFlags")>();
  return { ...actual, isHomeMoreFeedEnabled: () => state.flag };
});
vi.mock("@mobile/i18n/useCatalogCountry", () => ({
  useCatalogCountry: () => state.region,
}));
// 2026-10-15 10:00 Bangkok.
vi.mock("@mobile/screens/v2/deals/useBangkokDayClock", () => ({
  useBangkokDayClock: () => Date.parse("2026-10-15T03:00:00Z"),
}));
vi.mock("@mobile/api/sharedClient", () => ({
  getSharedMobileApiClient: async () => ({ get: state.get }),
}));
vi.mock("@mobile/navigation/useOpenCustomerV2Link", () => ({
  useOpenCustomerV2Link: () => state.openLink,
}));
// events.ts is already loaded (with the real bus) by the render setup's
// providers, so the brand-detail boundary is observed at its own module.
vi.mock("@mobile/analytics/brandDetailNavigation", () => ({
  trackBrandDetailNavigation: state.brandNav,
}));
vi.mock("@mobile/analytics/bus", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/analytics/bus")>();
  return { ...actual, trackClientEvent: state.track };
});

import {
  BRAND_CARD_MAX_FONT_SCALE,
  getScaledLargeBrandCardMetrics,
  PHONE_CARD_SCALE,
} from "@mobile/components/brandCardMetrics";
import { resetSessionEntrances } from "@mobile/components/v2/useSessionEntrance";
import {
  HomeV2MoreFeed,
  resetHomeFeedRailSession,
  type HomeMoreFeedHandle,
} from "@mobile/screens/home/moreFeed/HomeV2MoreFeed";
import { resetHomeFeed } from "@mobile/screens/home/moreFeed/useHomeFeed";

const coupon = (id: string, overrides: Record<string, unknown> = {}) => ({
  kind: "coupon",
  id,
  brandId: `offer-${id}`,
  brandName: "Siam Mall",
  logoUrl: null,
  imageUrl: "https://cdn.example.test/banner.png",
  title: `Coupon ${id}`,
  value: { type: "cash", amountMinor: 2000, currency: "THB" },
  hasCode: true,
  minSpend: { amountMinor: 30000, currency: "THB" },
  endsAt: "2026-10-17T16:59:59Z",
  // Hostile extras the parser must never let through to a card.
  tracking_link: "https://track.example.test/click",
  code: "SECRET20",
  ...overrides,
});

const deal = (id: string) => ({
  kind: "deal",
  id,
  brandId: `offer-${id}`,
  brandName: "Glow Theory",
  logoUrl: null,
  imageUrl: null,
  title: `Deal ${id}`,
  hasCode: false,
  endsAt: null,
});

const brand = (id: string, overrides: Record<string, unknown> = {}) => ({
  kind: "brand",
  id,
  brandId: id,
  brandName: "Tech Hub",
  logoUrl: null,
  imageUrl: null,
  title: "Tech Hub",
  cashbackRate: "8%",
  ...overrides,
});

const body = (items: unknown[], nextCursor: string | null = null) => ({
  items,
  nextCursor,
  snapshotAt: "2026-10-15T02:55:00Z",
});

const couponsPage = (prefix: string, count: number, nextCursor: string | null) =>
  body(
    Array.from({ length: count }, (_, index) => coupon(`${prefix}${index}`)),
    nextCursor,
  );

let client: QueryClient;

function renderFeed(
  props: { excludeIds?: readonly string[] } = {},
  ref = createRef<HomeMoreFeedHandle>(),
) {
  // Inside the ui, not a wrapper: the render setup wraps its own QueryClient
  // around any wrapper, and the nearest provider wins.
  const view = render(
    <QueryClientProvider client={client}>
      <HomeV2MoreFeed railPosition={5} ref={ref} {...props} />
    </QueryClientProvider>,
  );
  return { ref, view };
}

function requestedPaths(): string[] {
  return state.get.mock.calls.map((call) => call[0] as string);
}

function events(name: string): unknown[] {
  return state.track.mock.calls.filter((call) => call[0] === name).map((call) => call[1]);
}

function scrollEvent(y: number, viewport = 800, content = 5000) {
  return {
    contentOffset: { x: 0, y },
    contentSize: { height: content, width: 390 },
    layoutMeasurement: { height: viewport, width: 390 },
  };
}

/** react-native-web wires onLayout through ResizeObserver, which happy-dom lacks. */
function layoutSection(height: number) {
  const node = screen.getByTestId("home-v2-more-feed") as HTMLElement & {
    __reactLayoutHandler?: (event: unknown) => void;
  };
  act(() => {
    node.__reactLayoutHandler?.({
      nativeEvent: { layout: { x: 0, y: 0, width: 390, height } },
    });
  });
}

beforeEach(() => {
  resetSessionEntrances();
  resetHomeFeedRailSession();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  state.flag = true;
  state.dataSource = "backend";
  state.region = "TH";
  state.fontScale = 1;
  state.get.mockReset();
  state.track.mockReset();
  state.brandNav.mockReset();
  state.openLink.mockReset();
});

afterEach(() => {
  cleanup();
  client.clear();
  vi.restoreAllMocks();
});

describe("HomeV2MoreFeed > hidden", () => {
  it("renders nothing and requests nothing with the flag off", async () => {
    state.flag = false;
    renderFeed();
    await act(async () => {});
    expect(screen.queryByTestId("home-v2-more-feed")).toBeNull();
    expect(state.get).not.toHaveBeenCalled();
  });

  it("renders nothing and requests nothing in fixtures mode", async () => {
    state.dataSource = "fixtures";
    renderFeed();
    await act(async () => {});
    expect(screen.queryByTestId("home-v2-more-feed")).toBeNull();
    expect(state.get).not.toHaveBeenCalled();
  });

  it("collapses when page 1 is empty", async () => {
    state.get.mockResolvedValueOnce(body([]));
    renderFeed();
    await waitFor(() => expect(state.get).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByTestId("home-v2-more-feed")).toBeNull());
  });
});

describe("HomeV2MoreFeed > page 1", () => {
  it("shows a labelled shimmer, then two-up cards built only from server values", async () => {
    let resolve: (value: unknown) => void = () => {};
    state.get.mockReturnValueOnce(new Promise((done) => (resolve = done)));
    renderFeed();

    expect(await screen.findByRole("progressbar", { name: "Loading…" })).toBeTruthy();
    expect(screen.getByText("More from GoGoCash")).toBeTruthy();
    expect(requestedPaths()).toEqual(["/offer/home-feed?country=TH&limit=20"]);

    await act(async () => resolve(body([coupon("c1"), deal("d1"), brand("b1")])));

    const couponLink = await screen.findByRole("link", {
      name: "Siam Mall, Coupon c1, ฿20 off, Min. spend ฿300 · Ends in 2 days",
    });
    expect(couponLink.getAttribute("href")).toBe("/shop/offer-c1");
    expect(screen.getByText("฿20 off")).toBeTruthy();
    expect(screen.getByText("Min. spend ฿300 · Ends in 2 days")).toBeTruthy();
    expect(screen.getByTestId("home-v2-feed-image-coupon:c1")).toBeTruthy();

    // No image: the catalog-tint fallback, never a stock photo.
    expect(screen.getByTestId("home-v2-feed-fallback-deal:d1")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Glow Theory, Deal d1" }).getAttribute("href")).toBe(
      "/shop/offer-d1",
    );

    // Brand: Home's Top Brands card (owner 2026-09-27), the shared BrandCard L
    // with its heart and "Cashback up to" + the catalog rate. Its label never
    // ends in "cashback", and it carries no "off" tag.
    const brandCard = screen.getByRole("button", { name: "Tech Hub, Up to 8%" });
    expect(brandCard.getAttribute("href")).toBe("/shop/b1");
    expect(brandCard.getAttribute("data-testid")).toBe("home-v2-feed-brand-brand:b1");
    expect(screen.getByRole("button", { name: "Save brand: Tech Hub" })).toBeTruthy();
    expect(brandCard.textContent).toContain("Cashback up to");
    expect(brandCard.textContent).toContain("8%");
    expect(brandCard.textContent).not.toMatch(/off/i);
    expect(screen.queryByTestId("home-v2-feed-card-brand:b1")).toBeNull();

    // Nothing sponsored in v1, no code value, no tracking URL anywhere.
    expect(screen.queryByText("Ad")).toBeNull();
    expect(document.body.innerHTML).not.toContain("SECRET20");
    expect(document.body.innerHTML).not.toContain("track.example.test");
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("every card fills its row's height: equal Grab-style rows, not masonry", async () => {
    state.get.mockResolvedValueOnce(
      body([coupon("c1"), coupon("c2", { brandName: null, title: "A title long enough to wrap onto two lines" })]),
    );
    renderFeed();
    const cards = await screen.findAllByTestId(/^home-v2-feed-card-/);
    expect(cards).toHaveLength(2);
    for (const card of cards) {
      // The row stretches the pressable; its springing surface and the framed
      // card inside it must both grow with it, or cards end at their content.
      const surface = card.firstElementChild as HTMLElement;
      const frame = surface.firstElementChild as HTMLElement;
      expect(getComputedStyle(card).flexGrow).toBe("1");
      expect(getComputedStyle(surface).flexGrow).toBe("1");
      expect(getComputedStyle(frame).flexGrow).toBe("1");
    }
  });

  it("a brand card never shares a row with a promo card, so every row is one height", async () => {
    state.get.mockResolvedValueOnce(
      body([coupon("c1"), brand("b1"), coupon("c2"), brand("b2", { brandName: "Glow Theory", title: "Glow Theory" })]),
    );
    renderFeed();
    await screen.findByRole("button", { name: "Tech Hub, Up to 8%" });
    const rows = screen.getAllByTestId(/^home-v2-more-feed-row-/);
    const kinds = rows.map((row) =>
      Array.from(row.querySelectorAll("[data-testid^='home-v2-feed-']"))
        .map((node) => node.getAttribute("data-testid") ?? "")
        .filter((id) => /^home-v2-feed-(brand|card)-/.test(id))
        .map((id) => (id.startsWith("home-v2-feed-brand-") ? "brand" : "promo")),
    );
    expect(kinds).toEqual([
      ["promo", "promo"],
      ["brand", "brand"],
    ]);
  });

  it("at 200% text the brand cards grow so the name and rate are never clipped; 1x stays today's card", async () => {
    state.get.mockResolvedValue(
      body([brand("b1"), brand("b2", { brandName: "Glow Theory", title: "Glow Theory", cashbackRate: "12.25%" })]),
    );
    const sizeOf = (name: string) => {
      const style = getComputedStyle(screen.getByRole("button", { name }));
      return { width: Number.parseFloat(style.width), height: Number.parseFloat(style.height) };
    };
    const measured = new Map<number, Array<{ width: number; height: number }>>();
    for (const fontScale of [1, 2]) {
      state.fontScale = fontScale;
      client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const { view } = renderFeed();
      await screen.findByRole("button", { name: "Tech Hub, Up to 8%" });
      expect(screen.getAllByTestId(/^home-v2-more-feed-row-/)).toHaveLength(1);
      measured.set(fontScale, [sizeOf("Tech Hub, Up to 8%"), sizeOf("Glow Theory, Up to 12.25%")]);
      view.unmount();
      client.clear();
    }
    const [plain, plainNext] = measured.get(1)!;
    const [large, largeNext] = measured.get(2)!;

    // Default text: exactly today's Home Top Brands card.
    expect(plain.height).toBeCloseTo(
      getScaledLargeBrandCardMetrics(plain.width, PHONE_CARD_SCALE).cardHeight,
      5,
    );
    expect(plainNext).toEqual(plain);

    // 200% text: the same two-up width, one height across the row, and room
    // for the name and rate line boxes at the scale the card renders its text
    // (the OS scale, capped by the card at BRAND_CARD_MAX_FONT_SCALE).
    expect(large.width).toBe(plain.width);
    expect(largeNext).toEqual(large);
    const m = getScaledLargeBrandCardMetrics(large.width, PHONE_CARD_SCALE);
    const textScale = Math.min(2, BRAND_CARD_MAX_FONT_SCALE);
    expect(large.height).toBeGreaterThanOrEqual(
      (m.padding + m.border) * 2 +
        m.logoSquare +
        m.metaSpacing * 2 +
        (m.titleLineHeight + m.cashbackRowHeight) * textScale,
    );
  });

  it("a brand without a real rate shows the card with no rate line, never a blank or 0%", async () => {
    state.get.mockResolvedValueOnce(body([brand("b1", { cashbackRate: "0%" }), brand("b2", { cashbackRate: null })]));
    renderFeed();
    const cards = await screen.findAllByRole("button", { name: "Tech Hub" });
    expect(cards).toHaveLength(2);
    for (const card of cards) {
      expect(card.textContent).not.toMatch(/Cashback up to|0%/);
    }
  });

  it("page 1 failure is inline with a retry, never a blocker", async () => {
    state.get.mockRejectedValueOnce(new ApiError("Server error", 500));
    state.get.mockResolvedValueOnce(body([coupon("c1")]));
    renderFeed();

    expect(await screen.findByText("Couldn't load promotions")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Coupon c1")).toBeTruthy();
    expect(state.get).toHaveBeenCalledTimes(2);
  });

  it("page 1 network failure reads as offline", async () => {
    state.get.mockRejectedValueOnce(new ApiError("Network request failed", 0, "NETWORK_ERROR"));
    renderFeed();
    expect(await screen.findByText("You are offline")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("a malformed body is an error state, not a crash", async () => {
    state.get.mockResolvedValueOnce("<html>proxy</html>");
    renderFeed();
    expect(await screen.findByText("Couldn't load promotions")).toBeTruthy();
  });
});

describe("HomeV2MoreFeed > paging", () => {
  it("loadMore fetches the next cursor once, appends with a polite announcement", async () => {
    const announce = vi.spyOn(AccessibilityInfo, "announceForAccessibility");
    let resolveNext: (value: unknown) => void = () => {};
    state.get.mockResolvedValueOnce(couponsPage("a", 20, "cur1"));
    state.get.mockReturnValueOnce(new Promise((done) => (resolveNext = done)));
    const { ref } = renderFeed();
    expect(await screen.findByText("Coupon a0")).toBeTruthy();
    expect(announce).not.toHaveBeenCalled();

    act(() => {
      ref.current?.loadMore();
      ref.current?.loadMore();
    });
    // In-flight guard: a double call is one request.
    await waitFor(() => expect(state.get).toHaveBeenCalledTimes(2));
    expect(requestedPaths()[1]).toBe("/offer/home-feed?country=TH&cursor=cur1&limit=20");
    expect(await screen.findByTestId("home-v2-more-feed-loading-more")).toBeTruthy();

    await act(async () => resolveNext(couponsPage("b", 20, "cur2")));
    expect(await screen.findByText("Coupon b0")).toBeTruthy();
    expect(announce).toHaveBeenCalledWith("More promotions loaded");
    expect(state.get).toHaveBeenCalledTimes(2);
  });

  it("a failed next page shows the footer retry, keeps the cards, and scrolling does not retry", async () => {
    state.get.mockResolvedValueOnce(couponsPage("a", 20, "cur1"));
    state.get.mockRejectedValueOnce(new ApiError("Server error", 502));
    state.get.mockResolvedValueOnce(couponsPage("b", 4, null));
    const { ref } = renderFeed();
    await screen.findByText("Coupon a0");

    act(() => ref.current?.loadMore());
    expect(await screen.findByText("Couldn't load more")).toBeTruthy();
    expect(screen.getByText("Coupon a0")).toBeTruthy();

    act(() => ref.current?.handleHomeScroll(scrollEvent(4200)));
    await act(async () => {});
    expect(state.get).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Coupon b0")).toBeTruthy();
    expect(requestedPaths()[2]).toBe("/offer/home-feed?country=TH&cursor=cur1&limit=20");
  });

  it("a next-page network failure reads as offline in the footer", async () => {
    state.get.mockResolvedValueOnce(couponsPage("a", 20, "cur1"));
    state.get.mockRejectedValueOnce(new ApiError("Network request failed", 0, "NETWORK_ERROR"));
    const { ref } = renderFeed();
    await screen.findByText("Coupon a0");
    act(() => ref.current?.loadMore());
    expect(await screen.findByTestId("home-v2-more-feed-footer-offline")).toBeTruthy();
    expect(screen.getByText("You are offline")).toBeTruthy();
  });

  it("stops at 60 cards with the footer and See all promotions, and loadMore stops", async () => {
    state.get.mockResolvedValueOnce(couponsPage("a", 20, "cur1"));
    state.get.mockResolvedValueOnce(couponsPage("b", 20, "cur2"));
    state.get.mockResolvedValueOnce(couponsPage("c", 20, "cur3"));
    const { ref } = renderFeed();
    await screen.findByText("Coupon a0");
    act(() => ref.current?.loadMore());
    await screen.findByText("Coupon b0");
    act(() => ref.current?.loadMore());
    await screen.findByText("Coupon c19");

    expect(screen.getAllByRole("link")).toHaveLength(60);
    expect(await screen.findByText("You're all caught up")).toBeTruthy();
    act(() => ref.current?.loadMore());
    await act(async () => {});
    expect(state.get).toHaveBeenCalledTimes(3);

    fireEvent.click(screen.getByRole("button", { name: "See all promotions" }));
    expect(state.openLink).toHaveBeenCalledWith("/coupons");
    expect(events("home_feed_end_reached")).toEqual([{ items_seen: 60, pages: 3, reason: "cap" }]);
  });

  it("ends with 'exhausted' when the server has no next cursor", async () => {
    state.get.mockResolvedValueOnce(body([coupon("c1"), coupon("c2")]));
    renderFeed();
    expect(await screen.findByText("You're all caught up")).toBeTruthy();
    expect(events("home_feed_end_reached")).toEqual([{ items_seen: 2, pages: 1, reason: "exhausted" }]);
  });

  it("dedupes against ids shown above and hops past a fully deduped page", async () => {
    state.get.mockResolvedValueOnce(body([coupon("shown"), brand("top-brand")], "cur1"));
    state.get.mockResolvedValueOnce(body([coupon("fresh")]));
    renderFeed({ excludeIds: ["shown", "top-brand"] });

    expect(await screen.findByText("Coupon fresh")).toBeTruthy();
    expect(screen.queryByText("Coupon shown")).toBeNull();
    expect(requestedPaths()).toEqual([
      "/offer/home-feed?country=TH&limit=20",
      "/offer/home-feed?country=TH&cursor=cur1&limit=20",
    ]);
  });

  it("gives up after two automatic hops and stays hidden", async () => {
    state.get.mockResolvedValueOnce(body([coupon("shown")], "cur1"));
    state.get.mockResolvedValueOnce(body([coupon("shown")], "cur2"));
    state.get.mockResolvedValueOnce(body([coupon("shown")], "cur3"));
    state.get.mockResolvedValueOnce(body([coupon("never")]));
    renderFeed({ excludeIds: ["shown"] });

    await waitFor(() => expect(state.get).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(screen.queryByTestId("home-v2-more-feed")).toBeNull());
    await act(async () => {});
    expect(state.get).toHaveBeenCalledTimes(3);
  });

  it("pull-to-refresh via resetHomeFeed starts again from page 1", async () => {
    state.get.mockResolvedValueOnce(couponsPage("a", 20, "cur1"));
    state.get.mockResolvedValueOnce(couponsPage("b", 20, "cur2"));
    state.get.mockResolvedValueOnce(body([coupon("fresh")]));
    const { ref } = renderFeed();
    await screen.findByText("Coupon a0");
    act(() => ref.current?.loadMore());
    await screen.findByText("Coupon b0");

    await act(async () => {
      await resetHomeFeed(client);
    });

    expect(await screen.findByText("Coupon fresh")).toBeTruthy();
    expect(screen.queryByText("Coupon b0")).toBeNull();
    expect(requestedPaths()[2]).toBe("/offer/home-feed?country=TH&limit=20");
  });
});

describe("HomeV2MoreFeed > analytics and scroll", () => {
  it("a card tap reports kind, 1-based position and page, and opens the brand page only", async () => {
    state.get.mockResolvedValueOnce(body([coupon("c1"), brand("b1")]));
    renderFeed();
    const card = await screen.findByRole("button", { name: "Tech Hub, Up to 8%" });
    fireEvent.click(card);

    expect(events("home_feed_item_clicked")).toEqual([
      { item_kind: "brand", position: 2, page_index: 0 },
    ]);
    expect(state.brandNav).toHaveBeenCalledTimes(1);
    expect(state.brandNav).toHaveBeenCalledWith({ href: "/shop/b1", sourceSection: "home_feed" });
    const payloads = JSON.stringify(state.track.mock.calls);
    expect(payloads).not.toContain("SECRET20");
    expect(payloads).not.toContain("https://");
  });

  it("handleHomeScroll loads more near the end and reports the rail view once per session", async () => {
    state.get.mockResolvedValueOnce(couponsPage("a", 20, "cur1"));
    state.get.mockResolvedValueOnce(couponsPage("b", 20, null));
    const { ref } = renderFeed();
    await screen.findByText("Coupon a0");
    layoutSection(3000);

    // Feed top at 2000 is still below the fold: no view, no page.
    act(() => ref.current?.handleHomeScroll(scrollEvent(1000)));
    expect(events("home_rail_viewed")).toEqual([]);
    expect(state.get).toHaveBeenCalledTimes(1);

    act(() => ref.current?.handleHomeScroll(scrollEvent(1400)));
    expect(events("home_rail_viewed")).toEqual([
      { rail_id: "more_from_gogocash", rail_type: "feed", rail_position: 5, item_count: 20 },
    ]);

    act(() => ref.current?.handleHomeScroll(scrollEvent(3100)));
    await screen.findByText("Coupon b0");
    act(() => ref.current?.handleHomeScroll(scrollEvent(3200)));
    expect(events("home_rail_viewed")).toHaveLength(1);
    expect(state.get).toHaveBeenCalledTimes(2);
  });
});

describe("HomeV2MoreFeed > stress", () => {
  it("a 500-row page renders one maximum page of cards (30), in bounded time", async () => {
    state.get.mockResolvedValueOnce(couponsPage("c", 500, null));
    const started = performance.now();
    renderFeed();
    await screen.findByRole("link", { name: /Coupon c0,/ });
    const elapsed = performance.now() - started;
    expect(screen.getAllByRole("link", { name: /^Siam Mall, Coupon c\d+,/ })).toHaveLength(30);
    expect(screen.queryByRole("link", { name: /Coupon c30,/ })).toBeNull();
    expect(elapsed).toBeLessThan(3_000);
  });

  it("a scroll storm (200 loadMore calls) and a retry storm after a failure each send one request", async () => {
    let failNext: (reason: unknown) => void = () => {};
    let resolveRetry: (value: unknown) => void = () => {};
    state.get.mockResolvedValueOnce(couponsPage("a", 20, "cur1"));
    state.get.mockReturnValueOnce(new Promise((_, reject) => (failNext = reject)));
    state.get.mockReturnValueOnce(new Promise((done) => (resolveRetry = done)));
    const { ref } = renderFeed();
    await screen.findByText("Coupon a0");

    act(() => {
      for (let call = 0; call < 200; call += 1) ref.current?.loadMore();
    });
    await waitFor(() => expect(state.get).toHaveBeenCalledTimes(2));
    await act(async () => failNext(new ApiError("boom", 503)));
    const tryAgain = await screen.findByRole("button", { name: "Try again" });

    act(() => {
      for (let call = 0; call < 50; call += 1) {
        fireEvent.click(tryAgain);
        ref.current?.loadMore();
      }
    });
    await waitFor(() => expect(state.get).toHaveBeenCalledTimes(3));
    expect(requestedPaths()[2]).toBe("/offer/home-feed?country=TH&cursor=cur1&limit=20");
    await act(async () => resolveRetry(couponsPage("b", 20, null)));
    expect(await screen.findByText("Coupon b0")).toBeTruthy();
    expect(state.get).toHaveBeenCalledTimes(3);
  });

  it("a page of repeats, operator objects and hostile ids renders only the one real card", async () => {
    state.get.mockResolvedValueOnce(
      body([
        coupon("c1"),
        coupon("c1"),
        { ...coupon("c2"), id: { $gt: "" } },
        { ...coupon("c3"), brandId: "../../admin" },
        { ...coupon("c4"), kind: { $in: ["coupon"] } },
        coupon("c1"),
      ]),
    );
    renderFeed();
    await screen.findByRole("link", { name: /Coupon c1,/ });
    expect(screen.getAllByRole("link", { name: /^Siam Mall, Coupon/ })).toHaveLength(1);
    expect(document.body.innerHTML).not.toContain("admin");
  });
});
