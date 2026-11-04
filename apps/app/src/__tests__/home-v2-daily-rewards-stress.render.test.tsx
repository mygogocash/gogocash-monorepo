import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createElement, type ReactElement, type ReactNode } from "react";
import { AccessibilityInfo, AppState } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Stress tests for the v2 Home Daily Rewards card (plan
 * 2026-09-27-v2-engagement, A1): tap storms, races between the claim and a
 * status re-read, failure-then-retry chains, account switches mid-claim,
 * hostile payloads and 200% text. The happy paths live in
 * home-v2-daily-rewards.render.test.tsx.
 */

const state = vi.hoisted(() => ({
  session: { _id: "user-a", access_token: "user-a-token" } as Record<string, string> | null,
  get: vi.fn<(path: string) => Promise<unknown>>(),
  post: vi.fn<(path: string, body?: unknown, headers?: Record<string, string>) => Promise<unknown>>(),
  push: vi.fn(),
  track: vi.fn(),
  toast: vi.fn(),
  haptic: vi.fn(),
  prompt: vi.fn(() => 1),
  /** The OS text multiplier (`useWindowDimensions().fontScale`). */
  fontScale: 1,
  locale: "en" as "en" | "th" | "vi",
}));

// The harness stubs useCopy to English; these tests read the shipped catalogs
// so a Thai label is measured, not assumed.
vi.mock("@mobile/i18n/useCopy", async () => {
  const { translateCopy } = await vi.importActual<typeof import("@mobile/i18n/messages")>("@mobile/i18n/messages");
  const tc = (english: string, values?: Readonly<Record<string, string | number>>) =>
    translateCopy(english, state.locale, values);
  return {
    useCopy: () => tc,
    useCopyLine: () => (line: { text: string; values?: Readonly<Record<string, string | number>> }) =>
      tc(line.text, line.values),
    useActiveLocale: () => state.locale,
  };
});

// happy-dom has no OS text size: a 390dp phone at the multiplier a test sets.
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
      accountDataSource: "backend",
      apiUrl: "https://api.test",
      appEnv: "development",
    }),
    isProductionMobileEnv: () => false,
  };
});
vi.mock("@mobile/api/sharedClient", () => ({
  getSharedMobileApiClient: async () => ({ get: state.get, post: state.post }),
}));
vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => state.session,
}));
vi.mock("@mobile/analytics/bus", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/analytics/bus")>();
  return { ...actual, trackClientEvent: (...args: unknown[]) => state.track(...args) };
});
vi.mock("@mobile/lib/hapticMoment", () => ({
  playHaptic: (moment: string) => state.haptic(moment),
}));
// The boost also waits on the rewarded-ad double's UI flag; these stress cases
// run with it on (its off state is pinned in home-v2-daily-rewards.render.test).
vi.mock("@mobile/analytics/uiFlags", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/analytics/uiFlags")>()),
  useUiFlag: <T,>(key: string, safeDefault: T) =>
    (key === "rewarded-ad-double-v1" ? true : safeDefault) as T,
}));
vi.mock("@mobile/legal/legalAcceptanceRecheck", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/legal/legalAcceptanceRecheck")>();
  return { ...actual, requestLegalAcceptancePrompt: () => state.prompt() };
});
vi.mock("expo-router", () => ({
  Link: ({ children, href }: { children: ReactElement; href: string }) =>
    createElement("span", { "data-href": String(href) }, children),
  useRouter: () => ({ push: state.push, replace: state.push, navigate: state.push, back: vi.fn() }),
  usePathname: () => "/",
}));

import { ApiError } from "@mobile/api/client";
import type { RewardedAdPlatformClient } from "@mobile/ads/rewardedAdClient.types";
import { resetSessionEntrances } from "@mobile/components/v2/useSessionEntrance";
import { ToastContext } from "@mobile/hooks/useToast";
import { resetDailyRewardsViewedForTesting } from "@mobile/rewards/dailyCheckin/useDailyCheckin";
import { HomeV2DailyRewardsCard } from "@mobile/screens/home/HomeV2DailyRewardsCard";
import { takeWithdrawCouponHandoff } from "@mobile/withdraw/withdrawCouponHandoff";

const SCHEDULE = [5, 10, 15, 20, 25, 35, 50];
const COUPON_CODE = "FREEWD-ABCD2345";
const CLAIM = "Claim today's +15";
const CLAIMED = "Come back tomorrow for +20";

type StatusOverrides = {
  currentDay?: number;
  claimedToday?: boolean;
  boost?: unknown;
  coupon?: unknown;
};

function statusPayload(overrides: StatusOverrides = {}) {
  const currentDay = overrides.currentDay ?? 3;
  const claimedToday = overrides.claimedToday ?? false;
  return {
    day_key: "2026-09-27",
    timezone: "Asia/Bangkok",
    next_reset_at: "2099-09-27T17:00:00.000Z",
    daily_point_cap: 50,
    schedule_version: "v1",
    cycle: {
      current_day: currentDay,
      claimed_today: claimedToday,
      streak_length: claimedToday ? currentDay : currentDay - 1,
      days: SCHEDULE.map((points, index) => {
        const day = index + 1;
        return {
          day,
          points,
          reward: day === 7 ? "points_and_withdraw_fee_waiver" : "points",
          state:
            day < currentDay || (day === currentDay && claimedToday)
              ? "claimed"
              : day === currentDay
                ? "today"
                : "upcoming",
        };
      }),
    },
    boost: "boost" in overrides ? overrides.boost : { available: claimedToday, points: 15, claimed: false },
    coupon: overrides.coupon ?? { status: "none", eligible: true },
  };
}

function claimPayload(currentDay = 3, replayed = false) {
  return {
    ...statusPayload({ currentDay, claimedToday: true }),
    granted: { points: SCHEDULE[currentDay - 1], cycle_day: currentDay, streak_length: currentDay, coupon_issued: false },
    replayed,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function toastWrapper({ children }: { children: ReactNode }) {
  return <ToastContext.Provider value={{ show: state.toast }}>{children}</ToastContext.Provider>;
}

function fakeAdClient(supports = true): RewardedAdPlatformClient {
  return {
    supportsRewardedAd: supports,
    configure: vi.fn(async () => {}),
    load: vi.fn(async () => {}),
    show: vi.fn(async () => ({ outcome: "rewarded" as const, grantId: "g1" })),
  };
}

function renderCard(props: Partial<Parameters<typeof HomeV2DailyRewardsCard>[0]> = {}) {
  return render(
    <HomeV2DailyRewardsCard adClient={fakeAdClient(false)} adsEnabled={false} enabled {...props} />,
    { wrapper: toastWrapper },
  );
}

function claimKeys(): string[] {
  return state.post.mock.calls
    .filter(([path]) => path === "/rewards/daily-checkin/claim")
    .map((call) => String(call[2]?.["Idempotency-Key"]));
}

function hapticCount(moment: string): number {
  return state.haptic.mock.calls.filter(([name]) => name === moment).length;
}

/** Captures the AppState listeners the card registers, so a test can foreground the app. */
function captureAppState() {
  const listeners: Array<(next: string) => void> = [];
  vi.spyOn(AppState, "addEventListener").mockImplementation(((_type: string, handler: (next: string) => void) => {
    listeners.push(handler);
    return { remove: vi.fn() };
  }) as typeof AppState.addEventListener);
  return (next: string) => act(() => listeners.forEach((listener) => listener(next)));
}

/** Re-created in beforeEach: afterEach restores every spy. */
let announce = vi.spyOn(AccessibilityInfo, "announceForAccessibility");

/**
 * TanStack Query batches its notifications on a zero-delay timer, so a query
 * result is only on screen a macrotask after its promise settles.
 */
async function flushQueries(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}

beforeEach(() => {
  resetSessionEntrances();
  resetDailyRewardsViewedForTesting();
  takeWithdrawCouponHandoff();
  state.session = { _id: "user-a", access_token: "user-a-token" };
  state.fontScale = 1;
  state.locale = "en";
  state.get.mockReset();
  state.post.mockReset();
  state.push.mockReset();
  state.track.mockReset();
  state.toast.mockReset();
  state.haptic.mockReset();
  state.prompt.mockReset();
  state.prompt.mockReturnValue(1);
  announce = vi.spyOn(AccessibilityInfo, "announceForAccessibility");
  vi.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockResolvedValue(false);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Daily Rewards stress — tap storms", () => {
  it("50 taps in one frame, then 50 more while busy, send one claim and land one celebration", async () => {
    state.get.mockResolvedValue(statusPayload());
    const pending = deferred<unknown>();
    state.post.mockReturnValueOnce(pending.promise);
    renderCard();
    const button = await screen.findByRole("button", { name: CLAIM });

    // One frame: React has not re-rendered between these, so only the
    // in-flight latch stands between them and 50 requests.
    act(() => {
      for (let tap = 0; tap < 50; tap += 1) fireEvent.click(button);
    });
    const busy = await screen.findByRole("button", { name: "Claiming today's reward" });
    for (let tap = 0; tap < 50; tap += 1) fireEvent.click(busy);
    await waitFor(() => expect(state.post).toHaveBeenCalledTimes(1));

    await act(async () => pending.resolve(claimPayload(3)));
    await screen.findByText(CLAIMED);
    expect(state.post).toHaveBeenCalledTimes(1);
    expect(announce).toHaveBeenCalledTimes(1);
    expect(hapticCount("rewardLanded")).toBe(1);
    expect(screen.getAllByTestId("daily-rewards-burst")).toHaveLength(1);
    expect(state.track.mock.calls.filter(([name]) => name === "daily_reward_claim_tapped")).toHaveLength(1);
  });

  it("10 taps on the boost request one ad permit", async () => {
    state.get.mockResolvedValue(statusPayload({ claimedToday: true }));
    const permit = deferred<unknown>();
    state.post.mockReturnValueOnce(permit.promise);
    renderCard({ adsEnabled: true, adClient: fakeAdClient(true) });
    const boost = await screen.findByRole("button", { name: "Watch a video for +15" });
    act(() => {
      for (let tap = 0; tap < 10; tap += 1) fireEvent.click(boost);
    });
    await waitFor(() => expect(state.post).toHaveBeenCalledTimes(1));
    expect(state.post.mock.calls[0][0]).toBe("/ads/rewarded/permit");
    await act(async () => permit.reject(new ApiError("boom", 500)));
    await waitFor(() => expect(state.toast).toHaveBeenCalledTimes(1));
  });
});

describe("Daily Rewards stress — claim vs status re-read", () => {
  it("a status read that started before the claim cannot undo it: no second Claim, no second celebration", async () => {
    const foreground = captureAppState();
    state.get.mockResolvedValueOnce(statusPayload());
    renderCard();
    const button = await screen.findByRole("button", { name: CLAIM });

    // The app returns to the foreground: a re-read starts, and the server
    // answers it (unclaimed) before the claim below commits.
    const staleRead = deferred<unknown>();
    state.get.mockReturnValueOnce(staleRead.promise);
    foreground("active");
    await waitFor(() => expect(state.get).toHaveBeenCalledTimes(2));

    state.post.mockResolvedValueOnce(claimPayload(3));
    fireEvent.click(button);
    await screen.findByText(CLAIMED);

    // The slow read lands after the claim response.
    await act(async () => {
      staleRead.resolve(statusPayload());
      await staleRead.promise;
    });
    await flushQueries();

    expect(screen.getByText(CLAIMED)).toBeTruthy();
    expect(screen.queryByRole("button", { name: CLAIM })).toBeNull();
    expect(screen.getByLabelText("Day 3, 15 points, claimed")).toBeTruthy();
    expect(announce).toHaveBeenCalledTimes(1);
    expect(state.post).toHaveBeenCalledTimes(1);
  });

  it("a burst of 20 background/foreground flaps on a slow network sends one re-read", async () => {
    const foreground = captureAppState();
    state.get.mockResolvedValueOnce(statusPayload());
    renderCard();
    await screen.findByRole("button", { name: CLAIM });
    state.get.mockReturnValue(new Promise(() => {}));
    // Real flaps are frames apart, so the query's batched "fetching" notice
    // lands between them.
    for (let flap = 0; flap < 20; flap += 1) {
      foreground("background");
      foreground("active");
      await flushQueries();
    }
    expect(state.get).toHaveBeenCalledTimes(2);
    // The card keeps today's Claim while the re-read hangs.
    expect(screen.getByRole("button", { name: CLAIM })).toBeTruthy();
  });

  it("a re-read that starts after the claim still refreshes the card", async () => {
    const foreground = captureAppState();
    state.get.mockResolvedValueOnce(statusPayload());
    state.post.mockResolvedValueOnce(claimPayload(3));
    renderCard();
    fireEvent.click(await screen.findByRole("button", { name: CLAIM }));
    await screen.findByText(CLAIMED);

    // Something changed on the server since (a coupon landed): a read that
    // leaves after the claim is newer than it, and must still show.
    state.get.mockResolvedValue(
      statusPayload({
        claimedToday: true,
        coupon: { status: "active", eligible: true, code: COUPON_CODE, expires_at: "2026-10-27T16:59:59.999Z" },
      }),
    );
    foreground("active");
    expect(await screen.findByTestId("daily-rewards-coupon-active")).toBeTruthy();
    expect(screen.getByText(CLAIMED)).toBeTruthy();
    expect(state.get).toHaveBeenCalledTimes(2);
  });
});

describe("Daily Rewards stress — failures then retry", () => {
  it("offline, timeout and 500 in a row, then success: one Idempotency-Key, one toast per failure, one celebration", async () => {
    state.get.mockResolvedValue(statusPayload());
    renderCard();

    // 1. Transport failure: the offline bar replaces Claim.
    state.post.mockRejectedValueOnce(new ApiError("Network request failed", 0, "NETWORK_ERROR"));
    fireEvent.click(await screen.findByRole("button", { name: CLAIM }));
    expect(await screen.findByText("You are offline")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    // 2. The request timed out (the client rethrows an AbortError).
    const timeout = new Error("The operation was aborted.");
    timeout.name = "AbortError";
    state.post.mockRejectedValueOnce(timeout);
    fireEvent.click(await screen.findByRole("button", { name: CLAIM }));
    await waitFor(() => expect(state.toast).toHaveBeenCalledTimes(1));

    // 3. The server failed.
    state.post.mockRejectedValueOnce(new ApiError("boom", 500));
    fireEvent.click(await screen.findByRole("button", { name: CLAIM }));
    await waitFor(() => expect(state.toast).toHaveBeenCalledTimes(2));

    // 4. The first attempt had landed after all: the server replays it.
    state.post.mockResolvedValueOnce(claimPayload(3, true));
    state.get.mockResolvedValue(statusPayload({ claimedToday: true }));
    fireEvent.click(await screen.findByRole("button", { name: CLAIM }));
    await screen.findByText(CLAIMED);
    await flushQueries();

    const keys = claimKeys();
    expect(keys).toHaveLength(4);
    expect(new Set(keys).size).toBe(1);
    expect(state.toast).toHaveBeenCalledTimes(2);
    expect(state.toast).toHaveBeenCalledWith("Couldn't claim today's reward. Please try again.", { variant: "error" });
    expect(announce).toHaveBeenCalledTimes(1);
    expect(hapticCount("rewardLanded")).toBe(1);
  });

  it("a 200 claim body that breaks the contract celebrates nothing, and the retry reuses the key", async () => {
    state.get.mockResolvedValue(statusPayload());
    state.post.mockResolvedValueOnce({ ...claimPayload(3), granted: { points: "15" } });
    renderCard();
    fireEvent.click(await screen.findByRole("button", { name: CLAIM }));
    await waitFor(() => expect(state.toast).toHaveBeenCalledTimes(1));
    expect(announce).not.toHaveBeenCalled();
    expect(screen.queryByTestId("daily-rewards-burst")).toBeNull();

    // The first attempt did land: the server replays it and reads as claimed.
    state.post.mockResolvedValueOnce(claimPayload(3, true));
    state.get.mockResolvedValue(statusPayload({ claimedToday: true }));
    fireEvent.click(await screen.findByRole("button", { name: CLAIM }));
    await screen.findByText(CLAIMED);
    await flushQueries();
    expect(screen.getByText(CLAIMED)).toBeTruthy();
    expect(announce).toHaveBeenCalledTimes(1);
    const keys = claimKeys();
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
  });

  it("the server kill switch answering the claim unmounts the card, with no toast and no retry loop", async () => {
    state.get.mockResolvedValue(statusPayload());
    state.post.mockRejectedValueOnce(new ApiError("off", 404, "DAILY_CHECKIN_DISABLED"));
    const view = renderCard();
    fireEvent.click(await screen.findByRole("button", { name: CLAIM }));
    await waitFor(() => expect(view.container.innerHTML).toBe(""));
    await flushQueries();
    expect(state.toast).not.toHaveBeenCalled();
    expect(state.post).toHaveBeenCalledTimes(1);
    expect(state.get).toHaveBeenCalledTimes(1);
  });

  it("an account switch mid-claim: the next member never sees the first member's reward", async () => {
    state.get.mockResolvedValue(statusPayload());
    const pending = deferred<unknown>();
    state.post.mockReturnValueOnce(pending.promise);
    const view = renderCard();
    fireEvent.click(await screen.findByRole("button", { name: CLAIM }));
    await waitFor(() => expect(state.post).toHaveBeenCalledTimes(1));

    state.session = { _id: "user-b", access_token: "user-b-token" };
    view.rerender(<HomeV2DailyRewardsCard adClient={fakeAdClient(false)} adsEnabled={false} enabled />);
    await act(async () => pending.resolve(claimPayload(3)));
    await flushQueries();

    expect(state.post).toHaveBeenCalledTimes(1);
    expect(announce).not.toHaveBeenCalled();
    expect(hapticCount("rewardLanded")).toBe(0);
    expect(screen.queryByTestId("daily-rewards-burst")).toBeNull();
    expect(screen.queryByText(CLAIMED)).toBeNull();
  });
});

describe("Daily Rewards stress — the Terms wall", () => {
  const terms = () => new ApiError("terms", 428, "TERMS_REACCEPTANCE_REQUIRED");

  it("once the member accepts the Terms in the prompt, the card leaves the wall on its own", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    state.get.mockRejectedValue(terms());
    renderCard();
    fireEvent.click(await screen.findByRole("button", { name: "Review Terms now" }));
    expect(state.prompt).toHaveBeenCalledTimes(1);

    // The prompt is an overlay on Home: no focus or foreground event follows.
    // The member reads for a while, then accepts.
    await act(async () => vi.advanceTimersByTime(12_000));
    expect(screen.getByText("Accept the latest Terms to claim")).toBeTruthy();
    state.get.mockResolvedValue(statusPayload());
    await act(async () => vi.advanceTimersByTime(10_000));
    expect(await screen.findByRole("button", { name: CLAIM })).toBeTruthy();
    expect(state.prompt).toHaveBeenCalledTimes(1);
  });

  it("re-checks for a bounded window only, and a later tap re-reads at once", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    state.get.mockRejectedValue(terms());
    renderCard();
    fireEvent.click(await screen.findByRole("button", { name: "Review Terms now" }));
    await act(async () => vi.advanceTimersByTime(30 * 60_000));
    const afterWindow = state.get.mock.calls.length;
    // Bounded: a member who never accepts does not keep the status route busy.
    expect(afterWindow).toBeLessThanOrEqual(16);
    await act(async () => vi.advanceTimersByTime(30 * 60_000));
    expect(state.get.mock.calls.length).toBe(afterWindow);

    // Accepted long after the window: the next tap re-reads straight away.
    state.get.mockResolvedValue(statusPayload());
    fireEvent.click(screen.getByRole("button", { name: "Review Terms now" }));
    expect(await screen.findByRole("button", { name: CLAIM })).toBeTruthy();
  });

  it("once the wall has lifted, a later Terms change never starts re-checks without a tap", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const foreground = captureAppState();
    state.get.mockRejectedValue(terms());
    renderCard();
    fireEvent.click(await screen.findByRole("button", { name: "Review Terms now" }));
    state.get.mockResolvedValue(statusPayload());
    await act(async () => vi.advanceTimersByTime(6_000));
    await screen.findByRole("button", { name: CLAIM });

    // A newer Terms version lands later in the session.
    state.get.mockRejectedValue(terms());
    foreground("active");
    await screen.findByText("Accept the latest Terms to claim");
    const calls = state.get.mock.calls.length;
    await act(async () => vi.advanceTimersByTime(5 * 60_000));
    expect(state.get.mock.calls.length).toBe(calls);
  });

  it("does not re-check when no Terms prompt could open (it says so instead)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    state.prompt.mockReturnValue(0);
    state.get.mockRejectedValue(terms());
    renderCard();
    fireEvent.click(await screen.findByRole("button", { name: "Review Terms now" }));
    expect(state.toast).toHaveBeenCalledWith("We could not open the Terms right now. Please try again in a moment.");
    const calls = state.get.mock.calls.length;
    await act(async () => vi.advanceTimersByTime(5 * 60_000));
    expect(state.get.mock.calls.length).toBe(calls);
  });
});

describe("Daily Rewards stress — account switch on a mounted card", () => {
  const cardFor = () => <HomeV2DailyRewardsCard adClient={fakeAdClient(true)} adsEnabled enabled />;

  it("the next member's card never replays the previous member's celebration", async () => {
    vi.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockResolvedValue(false);
    state.get.mockResolvedValueOnce(statusPayload());
    state.post.mockResolvedValueOnce(claimPayload(3));
    const view = render(cardFor(), { wrapper: toastWrapper });
    fireEvent.click(await screen.findByRole("button", { name: CLAIM }));
    await screen.findByText(CLAIMED);
    expect(screen.getAllByTestId("daily-rewards-burst")).toHaveLength(1);

    // Member B, on the same Home, unclaimed on the same cycle day.
    state.get.mockResolvedValue(statusPayload());
    state.session = { _id: "user-b", access_token: "user-b-token" };
    view.rerender(cardFor());
    await screen.findByRole("button", { name: CLAIM });
    await flushQueries();
    expect(screen.queryByTestId("daily-rewards-burst")).toBeNull();
    expect(screen.getByLabelText("Day 3, 15 points, today")).toBeTruthy();
  });

  it("the next member never inherits the previous member's pending ad boost", async () => {
    const claimedWithBoost = () => statusPayload({ claimedToday: true, boost: { available: true, points: 15, claimed: false } });
    state.get.mockResolvedValue(claimedWithBoost());
    state.post.mockResolvedValue({ permitId: "p1", remainingToday: 0, expiresAt: "2026-09-27T10:00:00.000Z" });
    const view = render(cardFor(), { wrapper: toastWrapper });
    fireEvent.click(await screen.findByRole("button", { name: "Watch a video for +15" }));
    expect(await screen.findByText("We're confirming your bonus")).toBeTruthy();

    state.session = { _id: "user-b", access_token: "user-b-token" };
    view.rerender(cardFor());
    await flushQueries();
    expect(await screen.findByRole("button", { name: "Watch a video for +15" })).toBeTruthy();
    expect(screen.queryByText("We're confirming your bonus")).toBeNull();
  });
});

describe("Daily Rewards stress — hostile status payloads", () => {
  const base = () => statusPayload();
  const mutations: Array<[string, () => unknown]> = [
    ["null body", () => null],
    ["an array body", () => [base()]],
    ["an HTML error page", () => "<html>502 Bad Gateway</html>"],
    ["eight days", () => ({ ...base(), cycle: { ...base().cycle, days: [...base().cycle.days, base().cycle.days[0]] } })],
    ["no days", () => ({ ...base(), cycle: { ...base().cycle, days: [] } })],
    ["current_day 0", () => ({ ...base(), cycle: { ...base().cycle, current_day: 0 } })],
    ["current_day 8", () => ({ ...base(), cycle: { ...base().cycle, current_day: 8 } })],
    ["points as a string", () => ({ ...base(), cycle: { ...base().cycle, days: base().cycle.days.map((d) => ({ ...d, points: String(d.points) })) } })],
    ["points over the cap", () => ({ ...base(), cycle: { ...base().cycle, days: base().cycle.days.map((d) => ({ ...d, points: 51 })) } })],
    ["negative points", () => ({ ...base(), cycle: { ...base().cycle, days: base().cycle.days.map((d) => ({ ...d, points: -5 })) } })],
    ["fractional points", () => ({ ...base(), cycle: { ...base().cycle, days: base().cycle.days.map((d) => ({ ...d, points: 5.5 })) } })],
    ["a huge cap", () => ({ ...base(), daily_point_cap: 1e12 })],
    ["a Mongo operator for the cap", () => ({ ...base(), daily_point_cap: { $gt: 0 } })],
    ["the wrong timezone", () => ({ ...base(), timezone: "UTC" })],
    ["a non-day day_key", () => ({ ...base(), day_key: "2026-13-45" })],
    ["an unparseable reset", () => ({ ...base(), next_reset_at: "tomorrow" })],
    ["no boost key", () => { const { boost: _boost, ...rest } = base(); return rest; }],
    ["an active coupon with no code", () => ({ ...base(), coupon: { status: "active", eligible: false, expires_at: "2026-10-27T16:59:59.999Z" } })],
    ["an active coupon whose code is a URL", () => ({ ...base(), coupon: { status: "active", eligible: false, code: "https://evil.test/?c=1", expires_at: "2026-10-27T16:59:59.999Z" } })],
    ["a fee waiver on day 3", () => ({ ...base(), cycle: { ...base().cycle, days: base().cycle.days.map((d) => (d.day === 3 ? { ...d, reward: "points_and_withdraw_fee_waiver" } : d)) } })],
    ["a 10 kB schedule version", () => ({ ...base(), schedule_version: "v".repeat(10_000) })],
  ];

  it.each(mutations)("%s: an inline error with Try again, never a crash or a number", async (_name, payload) => {
    state.get.mockResolvedValue(payload());
    renderCard();
    expect(await screen.findByText("Couldn't load Daily Rewards")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(screen.queryByText(/\+\d/)).toBeNull();
    expect(screen.queryByTestId("daily-rewards-claim")).toBeNull();
    expect(state.toast).not.toHaveBeenCalled();
  });

  it("unknown extra fields (including __proto__) are ignored, never rendered", async () => {
    const payload = JSON.parse(
      JSON.stringify({ ...statusPayload(), tracking_url: "https://evil.test/track", admin_note: "<b>x</b>" }).replace(
        /^\{/,
        '{"__proto__":{"polluted":true},',
      ),
    );
    state.get.mockResolvedValue(payload);
    const view = renderCard();
    await screen.findByRole("button", { name: CLAIM });
    expect(view.container.innerHTML).not.toContain("evil.test");
    expect(view.container.innerHTML).not.toContain("admin_note");
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe("Daily Rewards stress — Day-7 coupon", () => {
  it("a double tap on Use opens /withdraw once, and that screen still gets the code", async () => {
    state.get.mockResolvedValue(
      statusPayload({
        coupon: { status: "active", eligible: false, code: COUPON_CODE, expires_at: "2026-10-27T16:59:59.999Z", currency: "THB", ineligible_reason: "already_holding" },
      }),
    );
    renderCard();
    const use = await screen.findByRole("button", { name: "Use your free withdrawal" });
    act(() => {
      fireEvent.click(use);
      fireEvent.click(use);
      fireEvent.click(use);
    });
    expect(state.push).toHaveBeenCalledTimes(1);
    expect(state.push).toHaveBeenCalledWith("/withdraw");
    expect(takeWithdrawCouponHandoff()).toBe(COUPON_CODE);
    expect(JSON.stringify(state.push.mock.calls)).not.toContain(COUPON_CODE);
    expect(JSON.stringify(state.track.mock.calls)).not.toContain(COUPON_CODE);
    expect(state.track.mock.calls.filter(([name]) => name === "daily_reward_coupon_use_tapped")).toHaveLength(1);
  });

  it("Use works again once the first navigation has had time to land", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    state.get.mockResolvedValue(
      statusPayload({ coupon: { status: "active", eligible: true, code: COUPON_CODE, expires_at: "2026-10-27T16:59:59.999Z" } }),
    );
    renderCard();
    const use = await screen.findByRole("button", { name: "Use your free withdrawal" });
    fireEvent.click(use);
    expect(takeWithdrawCouponHandoff()).toBe(COUPON_CODE);
    act(() => vi.advanceTimersByTime(5_000));
    fireEvent.click(use);
    expect(state.push).toHaveBeenCalledTimes(2);
    expect(takeWithdrawCouponHandoff()).toBe(COUPON_CODE);
  });
});

describe("Daily Rewards stress — 200% text and Thai", () => {
  function barDirection(): string {
    return getComputedStyle(screen.getByTestId("daily-rewards-bar")).flexDirection;
  }

  it("at 200% text a bar stacks its action under its text so the CTA is never squeezed off the card; 1x keeps one row", async () => {
    for (const fontScale of [1, 2]) {
      state.fontScale = fontScale;
      state.get.mockResolvedValue(statusPayload());
      state.post.mockRejectedValueOnce(new ApiError("terms", 428, "TERMS_REACCEPTANCE_REQUIRED"));
      const view = renderCard();
      fireEvent.click(await screen.findByRole("button", { name: CLAIM }));
      await screen.findByText("Accept the latest Terms to claim");
      expect(barDirection(), `fontScale ${fontScale}`).toBe(fontScale === 1 ? "row" : "column");
      // A long label may take a second line at large text instead of an ellipsis.
      const label = screen.getByText("Review Terms now");
      expect(getComputedStyle(label).whiteSpace, `fontScale ${fontScale}`).toBe(fontScale === 1 ? "nowrap" : "pre-wrap");
      view.unmount();
    }
  });

  it("in Thai at 200% text every state keeps its CTA label whole", async () => {
    state.locale = "th";
    state.fontScale = 2;
    state.get.mockResolvedValue(statusPayload());
    renderCard();
    const claim = await screen.findByTestId("daily-rewards-claim");
    // The server's number survives translation: the label is never cut before it.
    expect(claim.textContent).toBe("รับ +15 ของวันนี้");
    expect(getComputedStyle(screen.getByText("รับ +15 ของวันนี้")).whiteSpace).not.toBe("nowrap");
    expect(getComputedStyle(screen.getByTestId("daily-rewards-bar")).flexDirection).toBe("column");
    // The 7 tokens wrap to 4 + 3 instead of shrinking under large text.
    expect(getComputedStyle(screen.getByTestId("daily-rewards-track")).flexWrap).toBe("wrap");
  });
});
