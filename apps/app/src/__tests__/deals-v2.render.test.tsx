import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useEffect, useSyncExternalStore, type EffectCallback } from "react";
import { AppState } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  dismissTo: vi.fn(),
  push: vi.fn(),
  retry: vi.fn(),
  resource: { data: null as unknown, status: "loading" as string },
  copy: vi.fn(async (_text: string) => true),
  haptic: vi.fn(),
  record: vi.fn(async () => true),
  viewed: vi.fn(),
  copied: vi.fn(),
  focused: true,
  focusListeners: new Set<() => void>(),
}));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
vi.mock("expo-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("expo-router")>()),
  usePathname: () => "/coupons",
  useRouter: () => ({ dismissTo: state.dismissTo, push: state.push, navigate: vi.fn() }),
  // The render harness stubs useFocusEffect as a no-op. Model navigation focus
  // instead: the effect runs while focused and its cleanup runs on blur.
  useFocusEffect: (effect: EffectCallback) => {
    const focused = useSyncExternalStore(
      (notify) => {
        state.focusListeners.add(notify);
        return () => state.focusListeners.delete(notify);
      },
      () => state.focused,
    );
    useEffect(() => (focused ? effect() : undefined), [effect, focused]);
  },
}));
vi.mock("@mobile/account/customerAccountResource", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@mobile/account/customerAccountResource")>();
  return {
    ...actual,
    useCustomerAccountResource: (options: { resourceId: string }) =>
      options.resourceId === "publicCoupons"
        ? {
            data: state.resource.data,
            endpoint: "/offer/coupons",
            error: null,
            retry: state.retry,
            source: "backend",
            status: state.resource.status,
          }
        : actual.useCustomerAccountResource(options as never),
  };
});
vi.mock("@mobile/api/couponAnalytics", () => ({
  createCouponEventId: (type: string) => `${type}-event`,
  recordCouponEngagement: state.record,
}));
vi.mock("@mobile/analytics/events", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/analytics/events")>()),
  trackCouponCopied: state.copied,
  trackCouponViewed: state.viewed,
}));
vi.mock("@mobile/lib/clipboard", () => ({ copyToClipboard: state.copy }));
vi.mock("@mobile/lib/hapticMoment", () => ({ playHaptic: state.haptic }));

import { ToastProvider } from "@mobile/components/Toast";
import { CustomerShellContext } from "@mobile/navigation/CustomerShellProvider";
import { bangkokDay } from "@mobile/screens/v2/deals/couponPresentation";
import { DealsV2Content } from "@mobile/screens/v2/deals/DealsV2Content";

const DAY = 24 * 60 * 60 * 1000;
const dayFromToday = (offset: number) =>
  new Date(bangkokDay(Date.now()) + offset * DAY).toISOString().slice(0, 10);

const brand = (id: string, name: string) => ({
  _id: id,
  offer_name_display: name,
  logo_circle: `https://cdn.test/${id}.png`,
});

function couponRows() {
  return [
    {
      _id: "c-code",
      name: "Alpha welcome",
      code: "SAVE10",
      code_enabled: true,
      discount: 10,
      discount_type: "percent",
      max_cap: 100,
      max_cap_enabled: true,
      max_cap_currency: "THB",
      end_date: dayFromToday(1),
      offer_id: brand("b1", "Alpha Mart"),
    },
    {
      _id: "c-link",
      name: "Beta link deal",
      code_enabled: false,
      destination_url: "https://beta.test/deal",
      discount: 50,
      discount_type: "cash",
      discount_currency: "VND",
      end_date: dayFromToday(2),
      offer_id: brand("b2", "Beta Shop"),
    },
    {
      _id: "c-later",
      name: "Gamma later",
      code: "LATER5",
      code_enabled: true,
      discount: 5,
      discount_type: "percent",
      min_spend: "500",
      min_spend_currency: "THB",
      end_date: "2099-12-31",
      offer_id: brand("b3", "Gamma"),
    },
    {
      _id: "c-plain",
      name: "Delta code pending",
      code_enabled: true,
      offer_id: brand("b4", "Delta"),
    },
    {
      _id: "c-orphan",
      name: "No brand, no link",
      code_enabled: false,
    },
  ];
}

function setFocused(focused: boolean) {
  state.focused = focused;
  for (const notify of state.focusListeners) notify();
}

function mount(onRetryReady?: (retry: () => unknown) => void) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <CustomerShellContext.Provider value="v2">
          <DealsV2Content onRetryReady={onRetryReady} />
        </CustomerShellContext.Provider>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  for (const fn of [
    state.dismissTo,
    state.push,
    state.retry,
    state.copy,
    state.haptic,
    state.record,
    state.viewed,
    state.copied,
  ]) {
    fn.mockClear();
  }
  state.resource = { data: couponRows(), status: "ready" };
});

describe("v2 Promos (the Message module's Promos tab, v2 /coupons)", () => {
  it("renders only real coupons as tickets, with real expiry and codes", async () => {
    mount();
    // The Message module owns the page title; the tab carries only its subtitle.
    expect(screen.queryAllByRole("heading", { name: "Promos" })).toHaveLength(0);
    expect(screen.getByText("Coupons and codes from partner brands")).toBeTruthy();
    expect(screen.getByTestId("deals-v2-count").textContent).toBe("5 coupons");
    for (const id of ["c-code", "c-link", "c-later", "c-plain", "c-orphan"]) {
      expect(screen.getByTestId(`deals-v2-card-${id}`)).toBeTruthy();
    }
    const alpha = within(screen.getByTestId("deals-v2-card-c-code"));
    expect(alpha.getByText("10% off · max THB 100")).toBeTruthy();
    expect(alpha.getByText("Ends tomorrow")).toBeTruthy();
    expect(alpha.getByText("SAVE10")).toBeTruthy();
    const beta = within(screen.getByTestId("deals-v2-card-c-link"));
    expect(beta.getByText("VND 50 off")).toBeTruthy();
    expect(beta.getByText("Ends in 2 days")).toBeTruthy();
    expect(
      within(screen.getByTestId("deals-v2-card-c-later")).getByText(
        "Valid until 31 Dec 2099",
      ),
    ).toBeTruthy();
    expect(
      within(screen.getByTestId("deals-v2-card-c-plain")).getByText(
        "Coupon code unavailable",
      ),
    ).toBeTruthy();
    const orphan = within(screen.getByTestId("deals-v2-card-c-orphan"));
    expect(orphan.getByText("Coupon link unavailable")).toBeTruthy();
    // No brand means no brand page to send anyone to.
    expect(orphan.queryByRole("button", { name: /^Go to shop/ })).toBeNull();
    expect(screen.queryByText(/0\.00/)).toBeNull();
  });

  it("features the coupons ending this week and counts each view once", () => {
    mount();
    expect(screen.getByRole("heading", { name: "Ending soon" })).toBeTruthy();
    expect(screen.getByTestId("deals-v2-featured-c-code")).toBeTruthy();
    expect(screen.getByTestId("deals-v2-featured-c-link")).toBeTruthy();
    expect(screen.queryByTestId("deals-v2-featured-c-later")).toBeNull();
    const viewedIds = state.viewed.mock.calls.map(([, payload]) => payload.couponId);
    expect([...viewedIds].sort()).toEqual(
      ["c-code", "c-link", "c-later", "c-orphan", "c-plain"].sort(),
    );
    expect(state.viewed.mock.calls[0][1].sourceSection).toBe("coupons_directory");
  });

  it("copies a code with the valueCopied haptic, a toast and a Copied label", async () => {
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Copy code SAVE10" }));
    await waitFor(() => expect(state.copy).toHaveBeenCalledWith("SAVE10"));
    expect(await screen.findByRole("button", { name: "Copied" })).toBeTruthy();
    expect(state.haptic).toHaveBeenCalledWith("valueCopied");
    expect(await screen.findByText("Copied to clipboard")).toBeTruthy();
    expect(state.record).toHaveBeenCalledWith(
      expect.objectContaining({ couponId: "c-code", eventType: "copy" }),
    );
    expect(state.copied).toHaveBeenCalledWith(
      null,
      expect.objectContaining({
        brandId: "b1",
        couponId: "c-code",
        sourceSection: "coupons_directory",
      }),
    );
  });

  it("says so when the copy fails and never claims Copied", async () => {
    state.copy.mockResolvedValueOnce(false);
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Copy code SAVE10" }));
    expect(await screen.findByText("Could not copy. Please try again.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Copied" })).toBeNull();
    expect(state.haptic).not.toHaveBeenCalledWith("valueCopied");
  });

  it("names each Ending soon ticket with its expiry, without stray punctuation", () => {
    mount();
    expect(
      screen.getByTestId("deals-v2-featured-c-code").getAttribute("aria-label"),
    ).toBe("10% off · max THB 100, Alpha Mart, Ends tomorrow, Go to shop");
  });

  it("leaves a missing brand name out of the ticket's name instead of a bare comma", () => {
    const rows = couponRows();
    rows[1] = { ...rows[1], offer_id: { _id: "b2", logo_circle: "https://cdn.test/b2.png" } as never };
    state.resource = { data: rows, status: "ready" };
    mount();
    expect(
      screen.getByTestId("deals-v2-featured-c-link").getAttribute("aria-label"),
    ).toBe("VND 50 off, Ends in 2 days, Go to shop");
  });

  it("goes to the brand page through the canonical route", () => {
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Go to shop Beta Shop" }));
    expect(state.push).toHaveBeenCalledWith("/shop/b2");
    // Link-only coupons keep the legacy "use" signal.
    expect(state.copied).toHaveBeenCalledWith(
      null,
      expect.objectContaining({ couponId: "c-link" }),
    );
    fireEvent.click(screen.getByTestId("deals-v2-featured-c-code"));
    expect(state.push).toHaveBeenCalledWith("/shop/b1");
  });

  it("filters on real fields with the segmentChange haptic", () => {
    mount();
    expect(screen.getByRole("tablist", { name: "Filter coupons" })).toBeTruthy();
    const all = screen.getByRole("tab", { name: "All" });
    expect(all.getAttribute("aria-selected")).toBe("true");
    fireEvent.click(screen.getByRole("tab", { name: "With code" }));
    expect(state.haptic).toHaveBeenCalledWith("segmentChange");
    expect(
      screen.getByRole("tab", { name: "With code" }).getAttribute("aria-selected"),
    ).toBe("true");
    expect(screen.getByTestId("deals-v2-count").textContent).toBe("2 coupons");
    expect(screen.getByTestId("deals-v2-card-c-code")).toBeTruthy();
    expect(screen.getByTestId("deals-v2-card-c-later")).toBeTruthy();
    expect(screen.queryByTestId("deals-v2-card-c-link")).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Ending soon" }));
    expect(screen.getByTestId("deals-v2-count").textContent).toBe("2 coupons");
    expect(screen.queryByTestId("deals-v2-card-c-later")).toBeNull();
  });

  it("shows a labelled skeleton while loading, never a zero", () => {
    state.resource = { data: null, status: "loading" };
    mount();
    expect(screen.getByRole("progressbar", { name: "Loading… Promos" })).toBeTruthy();
    expect(screen.queryByTestId("deals-v2-count")).toBeNull();
  });

  it("hands the feed's retry to the Message module for its pull-to-refresh", () => {
    const onRetryReady = vi.fn();
    mount(onRetryReady);
    expect(onRetryReady).toHaveBeenCalledWith(state.retry);
  });

  it("offers a retry when the feed fails", () => {
    state.resource = { data: null, status: "error" };
    mount();
    expect(screen.getByText("Promos didn't load. Please try again.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(state.retry).toHaveBeenCalled();
  });

  it("is truthful when nothing is live and offers Browse shops", () => {
    state.resource = { data: [], status: "ready" };
    mount();
    expect(screen.getByText("No coupons right now")).toBeTruthy();
    expect(screen.queryByTestId("deals-v2-count")).toBeNull();
    expect(screen.queryByRole("tablist")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Browse shops" }));
    expect(state.dismissTo).toHaveBeenCalledWith("/shops");
    expect(state.push).not.toHaveBeenCalledWith("/shops");
  });
});

describe("v2 Deals keep 'today' current", () => {
  // 23:59 on 2026-09-27 in Asia/Bangkok (UTC+7).
  const LAST_MINUTE = Date.UTC(2026, 8, 27, 16, 59, 0);
  const MINUTE = 60 * 1000;
  let onAppState: ((status: string) => void) | undefined;
  const removeAppState = vi.fn();
  let appStateSpy: { mockRestore: () => void } | undefined;
  const card = (id: string) => within(screen.getByTestId(`deals-v2-card-${id}`));

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(LAST_MINUTE);
    // Rebuilt under the fake clock: c-code ends 2026-09-28, c-link 2026-09-29.
    state.resource = { data: couponRows(), status: "ready" };
    onAppState = undefined;
    removeAppState.mockClear();
    appStateSpy = vi
      .spyOn(AppState, "addEventListener")
      .mockImplementation(((_type: string, handler: (status: string) => void) => {
        onAppState = handler;
        return { remove: removeAppState };
      }) as never);
  });

  afterEach(() => {
    appStateSpy?.mockRestore();
    vi.useRealTimers();
    setFocused(true);
  });

  it("turns Ends tomorrow into Ends today at Bangkok midnight, and again the next night", () => {
    mount();
    expect(card("c-code").getByText("Ends tomorrow")).toBeTruthy();
    expect(card("c-link").getByText("Ends in 2 days")).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(MINUTE);
    });
    expect(card("c-code").getByText("Ends today")).toBeTruthy();
    expect(card("c-link").getByText("Ends tomorrow")).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(24 * 60 * MINUTE);
    });
    expect(card("c-link").getByText("Ends today")).toBeTruthy();
  });

  it("catches up when the app returns to the foreground after midnight", () => {
    mount();
    expect(onAppState).toBeTypeOf("function");
    // A suspended app runs no timers: only the wall clock moved.
    vi.setSystemTime(LAST_MINUTE + 2 * MINUTE);
    expect(card("c-code").getByText("Ends tomorrow")).toBeTruthy();
    act(() => onAppState?.("active"));
    expect(card("c-code").getByText("Ends today")).toBeTruthy();
  });

  it("recomputes on focus and releases its timer and listener on blur and unmount", () => {
    const view = mount();
    const timersWhileFocused = vi.getTimerCount();
    act(() => setFocused(false));
    expect(removeAppState).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(timersWhileFocused - 1);
    vi.setSystemTime(LAST_MINUTE + 2 * MINUTE);
    act(() => setFocused(true));
    expect(card("c-code").getByText("Ends today")).toBeTruthy();
    view.unmount();
    expect(removeAppState).toHaveBeenCalledTimes(2);
  });
});
