import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { AppState } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveFlashSaleAppearance } from "@gogocash/contracts";

import type { UseFlashSaleResult } from "@mobile/screens/home/flashSale/useFlashSale";

const state = vi.hoisted(() => ({
  flag: true,
  openLink: vi.fn(),
  track: vi.fn(),
  brandNav: vi.fn(() => true),
  fetch: vi.fn(),
  override: null as UseFlashSaleResult | null,
  /** The OS text multiplier (`useWindowDimensions().fontScale`); 1 = default. */
  fontScale: 1,
  /** The OS Reduce Motion setting. */
  reducedMotion: false,
}));

// Shared values persist across renders here, as they do on a device: the
// stub's fresh box per render would forget the scroll offset. Styles still
// paint the value at render time, so a test re-renders after a scroll frame.
vi.mock("react-native-reanimated", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const React = await import("react");
  return {
    ...actual,
    // The stub has no layout-animation builders; the Home bar (imported via
    // the lightning glyph) reads these optionally, as it does off the stub.
    SlideInDown: undefined,
    SlideOutDown: undefined,
    useSharedValue: <T,>(initial: T) => React.useState(() => ({ value: initial }))[0],
  };
});
vi.mock("@mobile/hooks/useReducedMotion", () => ({
  useReducedMotion: () => state.reducedMotion,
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

vi.mock("@mobile/config/featureFlags", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/config/featureFlags")>();
  return { ...actual, isFlashSaleEnabled: () => state.flag };
});
vi.mock("@mobile/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/config/env")>();
  return {
    ...actual,
    getMobileEnv: () => ({
      ...actual.getMobileEnv(),
      accountDataSource: "backend",
      apiUrl: "https://api.test",
    }),
  };
});
vi.mock("@mobile/i18n/useCatalogCountry", () => ({ useCatalogCountry: () => "TH" }));
vi.mock("@mobile/navigation/useOpenCustomerV2Link", () => ({
  useOpenCustomerV2Link: () => state.openLink,
}));
vi.mock("@mobile/analytics/bus", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/analytics/bus")>();
  return { ...actual, trackClientEvent: state.track };
});
// brand_detail_opened is the BrandDetailLink boundary's job; assert its input.
vi.mock("@mobile/analytics/brandDetailNavigation", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@mobile/analytics/brandDetailNavigation")>();
  return { ...actual, trackBrandDetailNavigation: state.brandNav };
});
// The real hook by default; one test pins a stale-offline result directly.
vi.mock("@mobile/screens/home/flashSale/useFlashSale", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@mobile/screens/home/flashSale/useFlashSale")>();
  return {
    ...actual,
    useFlashSale: (options?: { enabled?: boolean }) =>
      state.override ?? actual.useFlashSale(options),
  };
});
vi.mock("expo-router", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    Redirect: ({ href }: { href: string }): ReactNode => (
      <div data-href={href} data-testid="redirect" />
    ),
  };
});

import FlashSaleRoute from "../../app/flash-sale";
import {
  BRAND_CARD_MAX_FONT_SCALE,
  getScaledLargeBrandCardMetrics,
  PHONE_CARD_SCALE,
} from "@mobile/components/brandCardMetrics";
import { resetSessionEntrances } from "@mobile/components/v2/useSessionEntrance";
import {
  parseFlashSaleCurrentResponse,
  resolveFlashSaleView,
} from "@mobile/screens/home/flashSale/flashSaleModel";
import { FlashSaleScreenV2 } from "@mobile/screens/v2/flashSale/FlashSaleScreenV2";
import { resolveFlashSaleBarTitleRange } from "@mobile/screens/v2/flashSale/flashSaleTopBarModel";

const SERVER_NOW = "2026-09-27T10:00:00.000Z";
const SERVER_NOW_MS = Date.parse(SERVER_NOW);
const HOUR = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();

const couponItem = {
  kind: "coupon",
  id: "c1",
  brandId: "offer-1",
  brandName: "Siam Mall",
  logoUrl: null,
  imageUrl: "https://media.gogocash.co/banner.webp",
  title: "฿20 off orders over ฿300",
  value: { type: "cash", amountMinor: 2000, currency: "THB" },
  claimedPct: 42.4,
};
const brandItem = {
  kind: "brand",
  id: "offer-2",
  brandId: "offer-2",
  brandName: "Glow Theory",
  logoUrl: "https://media.gogocash.co/logo.png",
  imageUrl: null,
  title: "Glow Theory",
  value: null,
  cashbackRate: "8%",
};
/** A server that sends a value on a brand (owner screenshot "12.25% off"), and no rate. */
const valuedBrandItem = {
  kind: "brand",
  id: "offer-3",
  brandId: "offer-3",
  brandName: "Tech Hub",
  logoUrl: null,
  imageUrl: null,
  title: "Tech Hub",
  value: { type: "percent", percent: 12.25 },
};

function livePayload(items: readonly unknown[] = [couponItem, brandItem, valuedBrandItem]) {
  return {
    status: "live",
    serverNow: SERVER_NOW,
    campaign: {
      id: "fs-1",
      title: "Payday Flash Sale",
      subtitle: "Up to 50% off at partner brands",
      startsAt: iso(SERVER_NOW_MS - HOUR),
      endsAt: iso(SERVER_NOW_MS + HOUR + 22 * 60_000 + 18_000),
      items,
    },
  };
}

function respondWith(...bodies: Array<unknown>) {
  let call = 0;
  state.fetch.mockImplementation(async () => {
    const body = bodies[Math.min(call, bodies.length - 1)];
    call += 1;
    if (body instanceof Error) throw body;
    if (body && typeof body === "object" && "__status" in (body as object)) {
      return new Response("{}", { status: (body as { __status: number }).__status });
    }
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  });
}

/**
 * One real scroll frame through the page's ScrollView (react-native-web reads
 * the offset off the element), then a re-render so the bar paints it. Waiting
 * out the web scroll-end timer lets the next frame emit without the throttle.
 */
async function scrollPageTo(y: number, repaint: () => void) {
  const scroll = screen.getByTestId("flash-sale-v2-scroll");
  scroll.scrollTop = y;
  fireEvent.scroll(scroll);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 120));
  });
  act(repaint);
}

/** The bar title's painted opacity; no opacity style is the CSS default, fully shown. */
function barTitleOpacity(): number {
  const raw = getComputedStyle(screen.getByTestId("flash-sale-v2-bar-title")).opacity;
  return raw === "" ? 1 : Number(raw);
}

describe("FlashSaleScreenV2", () => {
  beforeEach(() => {
    state.flag = true;
    state.override = null;
    state.fontScale = 1;
    state.reducedMotion = false;
    state.openLink.mockClear();
    state.track.mockClear();
    state.brandNav.mockClear();
    state.fetch.mockReset();
    vi.stubGlobal("fetch", state.fetch);
    resetSessionEntrances();
    globalThis.localStorage.clear();
  });

  it.each(["light", "dark"])("shares the appearance across the page header and countdown in %s mode", async (mode) => {
    globalThis.localStorage.setItem("gogocash.theme.preference", mode);
    state.fontScale = 2;
    for (const appearance of [{ preset: "coral" }, { preset: "green" }, { preset: "blue" }, {
      preset: "custom", light: { background: "#FFFFFF", text: "#111111", accent: "#005500" },
      dark: { background: "#000000", text: "#FFFFFF", accent: "#FFFF00" },
    }]) {
      const payload = livePayload();
      respondWith({ ...payload, campaign: { ...payload.campaign, appearance } });
      const view = render(<FlashSaleScreenV2 />);
      const title = await screen.findByTestId("flash-sale-v2-title");
      await screen.findByTestId("flash-sale-v2-countdown");
      const theme = resolveFlashSaleAppearance(appearance, mode === "dark");
      const css = (color: string) => `rgba(${[1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16)).join(", ")}, 1.00)`;
      expect(getComputedStyle(screen.getByTestId("flash-sale-v2-top-bar")).backgroundColor).toBe(css(theme.background));
      expect(getComputedStyle(screen.getByTestId("flash-sale-v2-hero")).backgroundColor).toBe(css(theme.background));
      expect(getComputedStyle(title).color).toBe(css(theme.text));
      const badge = screen.getByTestId("flash-sale-v2-countdown");
      expect(getComputedStyle(badge).backgroundColor).toBe(css(theme.accent));
      expect(getComputedStyle(badge.firstElementChild as HTMLElement).color).toBe(css(theme.onAccent));
      if (appearance.preset === "custom") expect(screen.getByTestId("flash-sale-v2-hero").querySelector("linearGradient")).toBeNull();
      expect(screen.getByText("฿20 off orders over ฿300")).toBeTruthy();
      view.unmount();
    }
  });

  it("live: the campaign hero with a server countdown, and a grid of real items that open their shop", async () => {
    respondWith(livePayload());
    render(<FlashSaleScreenV2 />);

    expect(await screen.findByTestId("flash-sale-v2-grid")).toBeTruthy();
    expect(screen.getByTestId("flash-sale-v2-title").textContent).toBe("Payday Flash Sale");
    expect(screen.getByTestId("flash-sale-v2-countdown").textContent).toBe("01:22:18");
    expect(screen.getByLabelText("Ends in 1 hour 22 minutes")).toBeTruthy();
    expect(screen.getByTestId("flash-sale-v2-promise").textContent).toBe(
      "Up to 50% off at partner brands",
    );

    const coupon = screen.getByRole("link", {
      name: "Siam Mall, ฿20 off orders over ฿300, ฿20 off, 42% claimed",
    });
    expect(coupon.getAttribute("href")).toBe("/shop/offer-1");
    expect(screen.getByText("฿20 off")).toBeTruthy();
    expect(screen.getByText("42% claimed")).toBeTruthy();

    // Brand items are Home's Top Brands card (owner 2026-09-27): the shared
    // BrandCard L with its favourite heart and "Cashback up to" + the rate.
    const brand = screen.getByRole("button", { name: "Glow Theory, Up to 8%" });
    expect(brand.getAttribute("href")).toBe("/shop/offer-2");
    expect(brand.getAttribute("data-testid")).toBe("flash-sale-v2-brand-offer-2");
    expect(screen.getByRole("button", { name: "Save brand: Glow Theory" })).toBeTruthy();
    expect(brand.textContent).toContain("Cashback up to");
    expect(brand.textContent).toContain("8%");
    expect(brand.textContent).not.toMatch(/off/i);
    expect(screen.queryByTestId("flash-sale-v2-claimed-offer-2")).toBeNull();

    // A brand never shows a promo value as an "off" tag, and without a real
    // rate it shows no rate line rather than a blank or invented one.
    const valued = screen.getByRole("button", { name: "Tech Hub" });
    expect(valued.textContent).not.toMatch(/off|12\.25|Cashback up to/i);
    expect(document.body.textContent).not.toContain("12.25");
    expect(screen.getAllByText(/ off$/)).toHaveLength(1);

    fireEvent.click(brand);
    expect(state.track).toHaveBeenCalledWith("flash_sale_item_clicked", {
      campaign_id: "fs-1",
      item_kind: "brand",
      position: 2,
    });
    expect(state.brandNav).toHaveBeenCalledWith({
      href: "/shop/offer-2",
      sourceSection: "flash_sale",
    });
  });

  it("every coupon card fills its row's height (the claimed bar and title length vary)", async () => {
    const shortCoupon = { ...couponItem, id: "c2", title: "฿5 off", claimedPct: undefined };
    respondWith(livePayload([couponItem, shortCoupon]));
    render(<FlashSaleScreenV2 />);
    await screen.findByTestId("flash-sale-v2-grid");
    const cards = screen.getAllByTestId(/^flash-sale-v2-item-/);
    expect(cards).toHaveLength(2);
    for (const card of cards) {
      const surface = card.firstElementChild as HTMLElement;
      const frame = surface.firstElementChild as HTMLElement;
      expect(getComputedStyle(card).flexGrow).toBe("1");
      expect(getComputedStyle(surface).flexGrow).toBe("1");
      expect(getComputedStyle(frame).flexGrow).toBe("1");
    }
  });

  it("a brand card never shares a row with a coupon card, so every row is one height", async () => {
    // Admin order brand, coupon, brand, coupon: brands pair with brands.
    respondWith(livePayload([brandItem, couponItem, valuedBrandItem, { ...couponItem, id: "c2" }]));
    render(<FlashSaleScreenV2 />);
    await screen.findByTestId("flash-sale-v2-grid");
    const rows = screen.getAllByTestId(/^flash-sale-v2-row-/);
    expect(rows).toHaveLength(2);
    const kinds = rows.map((row) =>
      Array.from(row.querySelectorAll("[data-testid^='flash-sale-v2-']"))
        .map((node) => node.getAttribute("data-testid") ?? "")
        .filter((id) => /^flash-sale-v2-(brand|item-coupon)-/.test(id))
        .map((id) => (id.startsWith("flash-sale-v2-brand-") ? "brand" : "coupon")),
    );
    expect(kinds).toEqual([
      ["brand", "brand"],
      ["coupon", "coupon"],
    ]);

    // Analytics keep the admin position, not the row slot.
    fireEvent.click(screen.getByRole("button", { name: "Tech Hub" }));
    expect(state.track).toHaveBeenCalledWith("flash_sale_item_clicked", {
      campaign_id: "fs-1",
      item_kind: "brand",
      position: 3,
    });
  });

  it("at 200% text the brand cards grow so the name and rate are never clipped; 1x stays today's card", async () => {
    // A second brand with a real rate, so the row holds two rate lines.
    const ratedBrand = {
      ...brandItem,
      id: "offer-4",
      brandId: "offer-4",
      brandName: "Tech Hub",
      title: "Tech Hub",
      cashbackRate: "12.25%",
    };
    respondWith(livePayload([brandItem, ratedBrand]));
    const sizeOf = (name: string) => {
      const style = getComputedStyle(screen.getByRole("button", { name }));
      return { width: Number.parseFloat(style.width), height: Number.parseFloat(style.height) };
    };
    const measured = new Map<number, Array<{ width: number; height: number }>>();
    for (const fontScale of [1, 2]) {
      state.fontScale = fontScale;
      const view = render(<FlashSaleScreenV2 />);
      await screen.findByTestId("flash-sale-v2-grid");
      expect(screen.getAllByTestId(/^flash-sale-v2-row-/)).toHaveLength(1);
      measured.set(fontScale, [sizeOf("Glow Theory, Up to 8%"), sizeOf("Tech Hub, Up to 12.25%")]);
      view.unmount();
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

  it("pins the top bar: the back button and title stay above the scrolling hero and grid", async () => {
    respondWith(livePayload());
    render(<FlashSaleScreenV2 />);
    await screen.findByTestId("flash-sale-v2-grid");
    const back = screen.getByRole("button", { name: "Back" });
    const bar = screen.getByTestId("flash-sale-v2-top-bar");
    const scroll = screen.getByTestId("flash-sale-v2-scroll");
    expect(bar.contains(back)).toBe(true);
    expect(scroll.contains(back)).toBe(false);
    expect(scroll.contains(bar)).toBe(false);
    expect(bar.textContent).toContain("Flash Sale");
    // The countdown stays in the hero, which scrolls.
    expect(scroll.contains(screen.getByTestId("flash-sale-v2-countdown"))).toBe(true);
  });

  it("owner 2026-09-27: the bar's page name hides while the hero title shows, comes in once it scrolls under the bar, and hides again on the way back", async () => {
    respondWith(livePayload());
    const view = render(<FlashSaleScreenV2 />);
    await screen.findByTestId("flash-sale-v2-grid");
    const repaint = () => view.rerender(<FlashSaleScreenV2 />);
    const barTitle = screen.getByTestId("flash-sale-v2-bar-title");
    const [, end] = resolveFlashSaleBarTitleRange(null);

    // At rest the hero title is the only page name on screen, and the only header.
    expect(barTitle.textContent).toBe("Flash Sale");
    expect(barTitleOpacity()).toBe(0);
    expect(screen.getAllByRole("heading").map((node) => node.textContent)).toEqual([
      "Payday Flash Sale",
    ]);

    // Past the hero title: the bar names the page; the back button never moved.
    await scrollPageTo(end + 200, repaint);
    expect(barTitleOpacity()).toBe(1);
    expect(screen.getByRole("button", { name: "Back" })).toBeTruthy();
    // The hero stays the one header: the bar's copy never joins the tree.
    expect(screen.getByTestId("flash-sale-v2-bar-title").getAttribute("aria-hidden")).toBe("true");
    expect(screen.getAllByRole("heading")).toHaveLength(1);

    await scrollPageTo(0, repaint);
    expect(barTitleOpacity()).toBe(0);
  });

  it("the bar's page name fades in over the last stretch of the hero title; Reduce Motion switches it at the threshold instead", async () => {
    const [start, end] = resolveFlashSaleBarTitleRange(null);
    const mid = (start + end) / 2;
    respondWith(livePayload());

    const animated = render(<FlashSaleScreenV2 />);
    await screen.findByTestId("flash-sale-v2-grid");
    await scrollPageTo(mid, () => animated.rerender(<FlashSaleScreenV2 />));
    expect(barTitleOpacity()).toBeGreaterThan(0);
    expect(barTitleOpacity()).toBeLessThan(1);
    animated.unmount();

    state.reducedMotion = true;
    const reduced = render(<FlashSaleScreenV2 />);
    await screen.findByTestId("flash-sale-v2-grid");
    const repaint = () => reduced.rerender(<FlashSaleScreenV2 />);
    await scrollPageTo(mid, repaint);
    expect(barTitleOpacity()).toBe(0);
    await scrollPageTo(end, repaint);
    expect(barTitleOpacity()).toBe(1);
    await scrollPageTo(start, repaint);
    expect(barTitleOpacity()).toBe(0);
  });

  it("none: an honest empty state that points to all promotions", async () => {
    respondWith({ status: "none", serverNow: SERVER_NOW, campaign: null });
    render(<FlashSaleScreenV2 />);
    expect(await screen.findByText("No flash sale right now")).toBeTruthy();
    expect(screen.queryByTestId("flash-sale-v2-grid")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "See all promotions" }));
    expect(state.openLink).toHaveBeenCalledWith("/coupons");
  });

  it("upcoming: says when it starts and shows no items yet", async () => {
    respondWith({
      status: "upcoming",
      serverNow: SERVER_NOW,
      campaign: {
        id: "fs-up",
        title: "Midnight deals",
        subtitle: null,
        startsAt: iso(SERVER_NOW_MS + 2 * HOUR),
        endsAt: iso(SERVER_NOW_MS + 5 * HOUR),
      },
    });
    render(<FlashSaleScreenV2 />);
    expect(await screen.findByText("Deals unlock when the sale starts.")).toBeTruthy();
    expect(screen.getByTestId("flash-sale-v2-title").textContent).toBe("Midnight deals");
    expect(screen.getByTestId("flash-sale-v2-starts").textContent).toMatch(
      /^Starts (tomorrow )?at \d{2}:\d{2}$/,
    );
    expect(screen.queryByTestId("flash-sale-v2-countdown")).toBeNull();
    expect(screen.queryByTestId("flash-sale-v2-grid")).toBeNull();
  });

  it("upcoming: the hero rolls 'tomorrow' over to today at local midnight", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date(2026, 8, 27, 23, 59, 0, 0) });
    try {
      const nowMs = Date.now();
      const startsAtMs = new Date(2026, 8, 28, 1, 0, 0, 0).getTime();
      respondWith({
        status: "upcoming",
        serverNow: iso(nowMs),
        campaign: {
          id: "fs-midnight",
          title: "Midnight deals",
          subtitle: null,
          startsAt: iso(startsAtMs),
          endsAt: iso(startsAtMs + 3 * HOUR),
        },
      });
      render(<FlashSaleScreenV2 />);
      const starts = await screen.findByTestId("flash-sale-v2-starts");
      expect(starts.textContent).toMatch(/^Starts tomorrow at \d{2}:\d{2}$/);
      await act(async () => {
        vi.advanceTimersByTime(2 * 60_000);
      });
      expect(screen.getByTestId("flash-sale-v2-starts").textContent).toMatch(
        /^Starts at \d{2}:\d{2}$/,
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("error: a retry that asks the server again", async () => {
    respondWith({ __status: 500 }, livePayload());
    render(<FlashSaleScreenV2 />);
    expect(await screen.findByText("Couldn't load the Flash Sale")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByTestId("flash-sale-v2-grid")).toBeTruthy();
    expect(state.fetch).toHaveBeenCalledTimes(2);
  });

  it("offline without a saved response: says so, with a retry", async () => {
    respondWith(new TypeError("Network request failed"));
    render(<FlashSaleScreenV2 />);
    expect(await screen.findByText("You're offline")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("offline with a saved response: keeps showing it, marked stale", async () => {
    const response = parseFlashSaleCurrentResponse(livePayload())!;
    const snapshot = { response, receivedAtMs: Date.now() };
    state.override = {
      status: "ready",
      snapshot,
      view: resolveFlashSaleView(snapshot, Date.now()),
      offsetMs: SERVER_NOW_MS - snapshot.receivedAtMs,
      stale: true,
      active: true,
      refetch: vi.fn(async () => {}),
    };
    render(<FlashSaleScreenV2 />);
    expect(screen.getByTestId("flash-sale-v2-stale").textContent).toContain(
      "You're offline. Showing the last deals we loaded.",
    );
    expect(screen.getByTestId("flash-sale-v2-grid")).toBeTruthy();
  });

  it("a loading skeleton owns one labelled progressbar", async () => {
    state.fetch.mockImplementation(() => new Promise(() => {}));
    render(<FlashSaleScreenV2 />);
    expect(await screen.findByRole("progressbar", { name: "Loading…" })).toBeTruthy();
  });
});

describe("/flash-sale route", () => {
  beforeEach(() => {
    state.override = null;
    state.fetch.mockReset();
    vi.stubGlobal("fetch", state.fetch);
    // The page belongs to the local design mix (the Home bar's piece).
    vi.stubEnv("EXPO_PUBLIC_DESIGN_MIX", "homeFlashSale");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("redirects to Promos with the design-mix piece off, even with the flag on", async () => {
    vi.stubEnv("EXPO_PUBLIC_DESIGN_MIX", "none");
    state.flag = true;
    render(<FlashSaleRoute />);
    await act(async () => {});
    expect(screen.getByTestId("redirect").getAttribute("data-href")).toBe("/coupons");
    expect(screen.queryByTestId("flash-sale-v2-screen")).toBeNull();
    expect(state.fetch).not.toHaveBeenCalled();
  });

  it("redirects to Promos with the flag off, without asking the server", async () => {
    state.flag = false;
    render(<FlashSaleRoute />);
    await act(async () => {});
    expect(screen.getByTestId("redirect").getAttribute("data-href")).toBe("/coupons");
    expect(screen.queryByTestId("flash-sale-v2-screen")).toBeNull();
    expect(state.fetch).not.toHaveBeenCalled();
  });

  it("opens the page with the flag on", async () => {
    state.flag = true;
    respondWith({ status: "none", serverNow: SERVER_NOW, campaign: null });
    render(<FlashSaleRoute />);
    expect(screen.getByTestId("flash-sale-v2-screen")).toBeTruthy();
    await waitFor(() => expect(state.fetch).toHaveBeenCalledTimes(1));
  });
});

describe("FlashSaleScreenV2 — stress", () => {
  beforeEach(() => {
    state.flag = true;
    state.override = null;
    state.fontScale = 1;
    state.reducedMotion = false;
    state.openLink.mockClear();
    state.track.mockClear();
    state.brandNav.mockClear();
    state.fetch.mockReset();
    vi.stubGlobal("fetch", state.fetch);
    resetSessionEntrances();
  });

  it("500 items from a runaway server render at most 12 cards", async () => {
    const items = Array.from({ length: 500 }, (_, index) => ({
      ...couponItem,
      id: `c${index}`,
      brandId: `offer-${index}`,
    }));
    respondWith(livePayload(items));
    const started = performance.now();
    render(<FlashSaleScreenV2 />);
    await screen.findByTestId("flash-sale-v2-grid");
    const elapsed = performance.now() - started;
    expect(screen.getAllByTestId(/^flash-sale-v2-item-coupon-/)).toHaveLength(12);
    // Bounded work: the grid never grows with the payload.
    expect(elapsed).toBeLessThan(3_000);
  });

  it("a repeated item renders one card, and React never sees two children with one key", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      respondWith(livePayload([couponItem, couponItem, brandItem, brandItem, couponItem]));
      render(<FlashSaleScreenV2 />);
      await screen.findByTestId("flash-sale-v2-grid");
      expect(screen.getAllByTestId("flash-sale-v2-item-coupon-c1")).toHaveLength(1);
      expect(screen.getAllByTestId("flash-sale-v2-brand-offer-2")).toHaveLength(1);
      expect(errors.mock.calls.flat().map(String).join(" ")).not.toMatch(/same key/);
    } finally {
      errors.mockRestore();
    }
  });

  it("a burst of background/foreground flaps re-reads a stale sale once, not once per flap", async () => {
    const listeners: Array<(next: string) => void> = [];
    vi.spyOn(AppState, "addEventListener").mockImplementation(((_type: string, handler: (next: string) => void) => {
      listeners.push(handler);
      return { remove: vi.fn() };
    }) as typeof AppState.addEventListener);
    const realNow = Date.now.bind(Date);
    let skew = 0;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => realNow() + skew);
    try {
      respondWith(livePayload());
      render(<FlashSaleScreenV2 />);
      await screen.findByTestId("flash-sale-v2-grid");
      expect(state.fetch).toHaveBeenCalledTimes(1);

      // Past the server's 30s cache window, on a slow network: the re-read hangs.
      skew = 31_000;
      state.fetch.mockImplementation(() => new Promise(() => {}));
      // Real flaps are frames apart: let the query's batched notices land between them.
      for (let flap = 0; flap < 20; flap += 1) {
        act(() => listeners.forEach((listener) => listener("inactive")));
        act(() => listeners.forEach((listener) => listener("active")));
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 5));
        });
      }
      expect(state.fetch).toHaveBeenCalledTimes(2);
    } finally {
      clock.mockRestore();
      vi.restoreAllMocks();
    }
  });

  it("a device clock five hours fast still shows the server's time left", async () => {
    const realNow = Date.now.bind(Date);
    const skewed = vi.spyOn(Date, "now").mockImplementation(() => realNow() + 5 * HOUR);
    try {
      respondWith(livePayload());
      render(<FlashSaleScreenV2 />);
      expect((await screen.findByTestId("flash-sale-v2-countdown")).textContent).toBe("01:22:18");
      expect(screen.getByLabelText("Ends in 1 hour 22 minutes")).toBeTruthy();
    } finally {
      skewed.mockRestore();
    }
  });
});
