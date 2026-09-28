import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveFlashSaleAppearance } from "@gogocash/contracts";

const state = vi.hoisted(() => ({
  fontScale: 1,
  flag: true,
  openLink: vi.fn(),
  track: vi.fn(),
  fetch: vi.fn(),
}));

vi.mock("react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native")>();
  return { ...actual, useWindowDimensions: () => ({ ...actual.useWindowDimensions(), fontScale: state.fontScale }) };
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

import {
  FLASH_BAR_HEIGHT,
  HomeV2FlashSaleBar,
  resetFlashSaleBarSession,
} from "@mobile/screens/home/flashSale/HomeV2FlashSaleBar";
import {
  FLASH_BAR_ARROW_DISC,
  FLASH_BAR_CLOSE_HIT,
  FLASH_BAR_DOCK_TOP_ROOM,
  flashSaleBarOverlayEstimate,
} from "@mobile/screens/home/flashSale/flashSaleModel";
import {
  FLASH_SALE_DISMISSAL_STORAGE_KEY,
  resetFlashSaleDismissalsForTests,
} from "@mobile/screens/home/flashSale/flashSaleDismissal";

const SERVER_NOW = "2026-09-27T10:00:00.000Z";
const SERVER_NOW_MS = Date.parse(SERVER_NOW);
const HOUR = 3_600_000;

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function livePayload({
  id = "fs-1",
  endsInMs = HOUR + 22 * 60_000 + 18_000,
  subtitle = "Up to 50% off at partner brands" as string | null,
} = {}) {
  return {
    status: "live",
    serverNow: SERVER_NOW,
    campaign: {
      id,
      title: "Payday Flash Sale",
      subtitle,
      startsAt: iso(SERVER_NOW_MS - HOUR),
      endsAt: iso(SERVER_NOW_MS + endsInMs),
      items: [
        {
          kind: "coupon",
          id: "c1",
          brandId: "offer-1",
          brandName: "Siam Mall",
          logoUrl: null,
          imageUrl: null,
          title: "฿20 off",
          value: { type: "cash", amountMinor: 2000, currency: "THB" },
        },
      ],
    },
  };
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function respondWith(...bodies: Array<unknown | Error>) {
  let call = 0;
  state.fetch.mockImplementation(async () => {
    const body = bodies[Math.min(call, bodies.length - 1)];
    call += 1;
    if (body instanceof Error) throw body;
    if (body && typeof body === "object" && "__status" in (body as object)) {
      return jsonResponse({ message: "boom" }, (body as { __status: number }).__status);
    }
    return jsonResponse(body);
  });
}

describe("HomeV2FlashSaleBar", () => {
  beforeEach(() => {
    state.fontScale = 1;
    state.flag = true;
    state.openLink.mockClear();
    state.track.mockClear();
    state.fetch.mockReset();
    vi.stubGlobal("fetch", state.fetch);
    resetFlashSaleBarSession();
    resetFlashSaleDismissalsForTests();
    globalThis.localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(["light", "dark"])("uses shared presets and solid custom palettes in %s mode", async (mode) => {
    globalThis.localStorage.setItem("gogocash.theme.preference", mode);
    const custom = { preset: "custom", light: { background: "#FFFFFF", text: "#111111", accent: "#005500" }, dark: { background: "#000000", text: "#FFFFFF", accent: "#FFFF00" } };
    for (const appearance of [{ preset: "coral" }, { preset: "green" }, { preset: "blue" }, custom]) {
      const payload = livePayload();
      respondWith({ ...payload, campaign: { ...payload.campaign, appearance } });
      const view = render(<HomeV2FlashSaleBar bottom={90} />);
      const open = await screen.findByTestId("home-v2-flash-sale-open");
      const theme = resolveFlashSaleAppearance(appearance, mode === "dark");
      const css = (color: string) => `rgba(${[1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16)).join(", ")}, 1.00)`;
      expect(getComputedStyle(open.firstElementChild as HTMLElement).backgroundColor).toBe(css(theme.background));
      expect(getComputedStyle(screen.getByText("Flash Sale")).color).toBe(css(theme.text));
      const badge = screen.getByTestId("home-v2-flash-sale-countdown");
      expect(getComputedStyle(badge).backgroundColor).toBe(css(theme.accent));
      expect(getComputedStyle(badge.firstElementChild as HTMLElement).color).toBe(css(theme.onAccent));
      if (appearance.preset === "custom") expect(open.querySelector("linearGradient")).toBeNull();
      view.unmount();
    }
  });

  it("stacks the title and countdown at accessibility text sizes", async () => {
    state.fontScale = 3.12;
    respondWith(livePayload());
    render(<HomeV2FlashSaleBar bottom={90} />);
    const title = await screen.findByText("Flash Sale");
    expect(getComputedStyle(title.parentElement!).flexDirection).toBe("column");
    // RN Web uses a multiline box rather than the single-line nowrap rule.
    expect(title.className).toContain("r-WebkitBoxOrient-");
  });

  it("renders nothing and fetches nothing with the flag off", async () => {
    state.flag = false;
    const onVisibilityChange = vi.fn();
    render(<HomeV2FlashSaleBar bottom={90} onVisibilityChange={onVisibilityChange} />);
    await act(async () => {});
    expect(screen.queryByTestId("home-v2-flash-sale-bar")).toBeNull();
    expect(state.fetch).not.toHaveBeenCalled();
    expect(onVisibilityChange.mock.calls.some(([visible]) => visible === true)).toBe(false);
  });

  it("shows a live campaign with the server countdown, its promise, and opens /flash-sale", async () => {
    respondWith(livePayload());
    const onVisibilityChange = vi.fn();
    render(<HomeV2FlashSaleBar bottom={90} onVisibilityChange={onVisibilityChange} />);

    const open = await screen.findByRole("link", {
      name: "Flash Sale, ends in 1 hour 22 minutes, opens deals",
    });
    expect(state.fetch).toHaveBeenCalledWith(
      "https://api.test/flash-sale/current?country=TH",
      expect.objectContaining({ method: "GET" }),
    );
    expect(screen.getByText("Flash Sale")).toBeTruthy();
    expect(screen.getByTestId("home-v2-flash-sale-countdown").textContent).toBe("01:22:18");
    expect(screen.getByTestId("home-v2-flash-sale-promise").textContent).toBe(
      "Up to 50% off at partner brands",
    );
    // The bar reports the room it really takes — the plate plus the × room
    // above it — so I-home lifts the pill and the widget clear of it, and pads
    // Home's scroll to match, instead of using the plate's minimum height.
    const [visible, overlayHeight] = onVisibilityChange.mock.lastCall as [boolean, number];
    expect(visible).toBe(true);
    expect(overlayHeight).toBeGreaterThanOrEqual(flashSaleBarOverlayEstimate(1));
    expect(overlayHeight).toBeGreaterThan(FLASH_BAR_HEIGHT + FLASH_BAR_DOCK_TOP_ROOM);

    // The × hit box sits in the room above the plate and ends before the arrow.
    const dock = screen.getByTestId("home-v2-flash-sale-bar");
    expect(getComputedStyle(dock).paddingTop).toBe(`${FLASH_BAR_DOCK_TOP_ROOM}px`);
    const closeHit = screen.getByTestId("home-v2-flash-sale-dismiss").firstElementChild as HTMLElement;
    expect(getComputedStyle(closeHit).height).toBe(`${FLASH_BAR_CLOSE_HIT}px`);
    expect(getComputedStyle(screen.getByTestId("home-v2-flash-sale-arrow")).height).toBe(
      `${FLASH_BAR_ARROW_DISC}px`,
    );

    fireEvent.click(open);
    expect(state.openLink).toHaveBeenCalledWith("/flash-sale");

    const viewed = state.track.mock.calls.filter(([name]) => name === "flash_sale_viewed");
    expect(viewed).toEqual([["flash_sale_viewed", { campaign_id: "fs-1", status: "live" }]]);
  });

  it("counts down on the server clock even when the device clock is an hour fast", async () => {
    const realNow = Date.now.bind(Date);
    vi.spyOn(Date, "now").mockImplementation(() => realNow() + HOUR);
    respondWith(livePayload());
    render(<HomeV2FlashSaleBar bottom={90} />);
    const countdown = await screen.findByTestId("home-v2-flash-sale-countdown");
    expect(countdown.textContent).toBe("01:22:18");
  });

  it("says when an upcoming sale starts, with no countdown", async () => {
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
    render(<HomeV2FlashSaleBar bottom={90} />);
    const promise = await screen.findByTestId("home-v2-flash-sale-promise");
    expect(promise.textContent).toMatch(/^Starts (tomorrow )?at \d{2}:\d{2}$/);
    expect(screen.queryByTestId("home-v2-flash-sale-countdown")).toBeNull();
    expect(
      screen.getByRole("link", { name: /^Flash Sale starts (tomorrow )?at \d{2}:\d{2}, opens deals$/ }),
    ).toBeTruthy();
    expect(state.track).toHaveBeenCalledWith("flash_sale_viewed", {
      campaign_id: "fs-up",
      status: "upcoming",
    });
  });

  it("an upcoming bar rolls 'tomorrow' over to today at local midnight", async () => {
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
      render(<HomeV2FlashSaleBar bottom={90} />);
      const promise = await screen.findByTestId("home-v2-flash-sale-promise");
      expect(promise.textContent).toMatch(/^Starts tomorrow at \d{2}:\d{2}$/);
      // Home stays open past midnight: the same start is now "today".
      await act(async () => {
        vi.advanceTimersByTime(2 * 60_000);
      });
      expect(screen.getByTestId("home-v2-flash-sale-promise").textContent).toMatch(
        /^Starts at \d{2}:\d{2}$/,
      );
      expect(
        screen.getByRole("link", { name: /^Flash Sale starts at \d{2}:\d{2}, opens deals$/ }),
      ).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("renders nothing for none, a server error, or while Home hides overlays", async () => {
    respondWith({ status: "none", serverNow: SERVER_NOW, campaign: null });
    const view = render(<HomeV2FlashSaleBar bottom={90} />);
    await waitFor(() => expect(state.fetch).toHaveBeenCalledTimes(1));
    await act(async () => {});
    expect(screen.queryByTestId("home-v2-flash-sale-bar")).toBeNull();
    view.unmount();

    respondWith({ __status: 500 });
    const failed = render(<HomeV2FlashSaleBar bottom={90} />);
    await waitFor(() => expect(state.fetch).toHaveBeenCalledTimes(2));
    await act(async () => {});
    expect(screen.queryByTestId("home-v2-flash-sale-bar")).toBeNull();
    failed.unmount();

    respondWith(livePayload());
    render(<HomeV2FlashSaleBar bottom={90} hidden />);
    await waitFor(() => expect(state.fetch).toHaveBeenCalledTimes(3));
    await act(async () => {});
    expect(screen.queryByTestId("home-v2-flash-sale-bar")).toBeNull();
  });

  it("× hides that campaign only — never opens the page — and the choice survives a restart", async () => {
    respondWith(livePayload({ id: "fs-1" }));
    const onVisibilityChange = vi.fn();
    const first = render(<HomeV2FlashSaleBar bottom={90} onVisibilityChange={onVisibilityChange} />);
    fireEvent.click(await screen.findByRole("button", { name: "Hide Flash Sale" }));
    await waitFor(() => expect(screen.queryByTestId("home-v2-flash-sale-bar")).toBeNull());
    expect(state.openLink).not.toHaveBeenCalled();
    expect(onVisibilityChange).toHaveBeenLastCalledWith(false, 0);
    expect(globalThis.localStorage.getItem(FLASH_SALE_DISMISSAL_STORAGE_KEY)).toContain("fs-1");
    first.unmount();

    // Cold start: memory gone, the device store remembers.
    resetFlashSaleDismissalsForTests();
    const again = render(<HomeV2FlashSaleBar bottom={90} />);
    await waitFor(() => expect(state.fetch).toHaveBeenCalledTimes(2));
    await act(async () => {});
    expect(screen.queryByTestId("home-v2-flash-sale-bar")).toBeNull();
    again.unmount();

    // A new campaign shows again.
    respondWith(livePayload({ id: "fs-2" }));
    render(<HomeV2FlashSaleBar bottom={90} />);
    expect(await screen.findByTestId("home-v2-flash-sale-bar")).toBeTruthy();
  });

  it("at zero re-reads once, then collapses when the server says none", async () => {
    respondWith(livePayload({ endsInMs: 1_200 }), {
      status: "none",
      serverNow: SERVER_NOW,
      campaign: null,
    });
    const onVisibilityChange = vi.fn();
    render(<HomeV2FlashSaleBar bottom={90} onVisibilityChange={onVisibilityChange} />);
    expect(await screen.findByTestId("home-v2-flash-sale-bar")).toBeTruthy();

    await waitFor(() => expect(screen.queryByTestId("home-v2-flash-sale-bar")).toBeNull(), {
      timeout: 5_000,
    });
    await waitFor(() => expect(state.fetch).toHaveBeenCalledTimes(2));
    expect(onVisibilityChange).toHaveBeenLastCalledWith(false, 0);
    // Settles: no retry loop after the boundary read.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(state.fetch).toHaveBeenCalledTimes(2);
  });

  it("falls back to 'today only' only for a sale that ends today", async () => {
    respondWith(livePayload({ subtitle: null, endsInMs: 30 * 60_000 }));
    render(<HomeV2FlashSaleBar bottom={90} />);
    const promise = await screen.findByTestId("home-v2-flash-sale-promise");
    // 10:00Z → 10:30Z sits inside one local day in every real time zone.
    expect(promise.textContent).toBe("Limited-time deals, today only");
  });
});
