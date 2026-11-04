import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createElement, type ReactElement, type ReactNode } from "react";
import { AccessibilityInfo, AppState } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  dataSource: "backend" as "backend" | "fixtures",
  session: { _id: "user-a", access_token: "user-a-token" } as Record<string, string> | null,
  get: vi.fn<(path: string) => Promise<unknown>>(),
  post: vi.fn<(path: string, body?: unknown, headers?: Record<string, string>) => Promise<unknown>>(),
  push: vi.fn(),
  track: vi.fn(),
  toast: vi.fn(),
  haptic: vi.fn(),
  prompt: vi.fn(() => 1),
  /** The rewarded-ad double UI flag (`rewarded-ad-double-v1`); on unless a test turns it off. */
  doubleFlag: true,
}));

vi.mock("@mobile/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/config/env")>();
  return {
    ...actual,
    getMobileEnv: () => ({
      ...actual.getMobileEnv(),
      accountDataSource: state.dataSource,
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
vi.mock("@mobile/legal/legalAcceptanceRecheck", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/legal/legalAcceptanceRecheck")>();
  return { ...actual, requestLegalAcceptancePrompt: () => state.prompt() };
});
vi.mock("@mobile/analytics/uiFlags", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/analytics/uiFlags")>()),
  useUiFlag: <T,>(key: string, safeDefault: T) =>
    (key === "rewarded-ad-double-v1" ? state.doubleFlag : safeDefault) as T,
}));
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
import {
  DAILY_REWARDS_RESET_RETRY_LIMIT,
  DAILY_REWARDS_RESET_RETRY_MS,
} from "@mobile/rewards/dailyCheckin/dailyCheckinModel";
import { useDailyCheckinResume } from "@mobile/rewards/dailyCheckin/useDailyCheckinResume";
import { dailyRewardsTokenSize, HomeV2DailyRewardsCard } from "@mobile/screens/home/HomeV2DailyRewardsCard";
import { takeWithdrawCouponHandoff } from "@mobile/withdraw/withdrawCouponHandoff";

const SCHEDULE = [5, 10, 15, 20, 25, 35, 50];
const COUPON_CODE = "FREEWD-ABCD2345";

function statusPayload(
  overrides: {
    currentDay?: number;
    claimedToday?: boolean;
    couponOn?: boolean;
    boost?: unknown;
    coupon?: unknown;
    dayKey?: string;
    nextResetAt?: string;
  } = {},
) {
  const currentDay = overrides.currentDay ?? 3;
  const claimedToday = overrides.claimedToday ?? false;
  return {
    day_key: overrides.dayKey ?? "2026-09-27",
    timezone: "Asia/Bangkok",
    next_reset_at: overrides.nextResetAt ?? "2099-09-27T17:00:00.000Z",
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
          reward: day === 7 && (overrides.couponOn ?? true) ? "points_and_withdraw_fee_waiver" : "points",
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

function claimPayload(currentDay = 3, replayed = false, couponIssued = false) {
  return {
    ...statusPayload({ currentDay, claimedToday: true }),
    granted: { points: SCHEDULE[currentDay - 1], cycle_day: currentDay, streak_length: currentDay, coupon_issued: couponIssued },
    replayed,
  };
}

function schedulePayload() {
  return {
    days: SCHEDULE.map((points, index) => ({
      day: index + 1,
      points,
      reward: index === 6 ? "points_and_withdraw_fee_waiver" : "points",
    })),
    daily_point_cap: 50,
  };
}

function toastWrapper({ children }: { children: ReactNode }) {
  return <ToastContext.Provider value={{ show: state.toast }}>{children}</ToastContext.Provider>;
}

function fakeAdClient(outcome: "rewarded" | "dismissed_early" = "rewarded", supports = true): RewardedAdPlatformClient {
  return {
    supportsRewardedAd: supports,
    configure: vi.fn(async () => {}),
    load: vi.fn(async () => {}),
    show: vi.fn(async () => (outcome === "rewarded" ? { outcome: "rewarded" as const, grantId: "g1" } : { outcome })),
  };
}

function renderCard(props: Partial<Parameters<typeof HomeV2DailyRewardsCard>[0]> = {}) {
  return render(
    <HomeV2DailyRewardsCard adClient={fakeAdClient("rewarded", false)} adsEnabled={false} enabled {...props} />,
    { wrapper: toastWrapper },
  );
}

function trackedNames(): string[] {
  return state.track.mock.calls.map((call) => String(call[0]));
}

const announce = vi.spyOn(AccessibilityInfo, "announceForAccessibility");

beforeEach(() => {
  resetSessionEntrances();
  resetDailyRewardsViewedForTesting();
  takeWithdrawCouponHandoff();
  state.dataSource = "backend";
  state.session = { _id: "user-a", access_token: "user-a-token" };
  state.get.mockReset();
  state.post.mockReset();
  state.push.mockReset();
  state.track.mockReset();
  state.toast.mockReset();
  state.haptic.mockReset();
  state.prompt.mockReset();
  state.prompt.mockReturnValue(1);
  announce.mockClear();
  vi.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockResolvedValue(false);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("HomeV2DailyRewardsCard — mount gates", () => {
  it("renders nothing and fetches nothing with the build flag off (the default)", async () => {
    const view = render(<HomeV2DailyRewardsCard />);
    await act(async () => {});
    expect(view.container.innerHTML).toBe("");
    expect(state.get).not.toHaveBeenCalled();
  });

  it("unmounts when the server kill switch answers 404", async () => {
    state.get.mockRejectedValue(new ApiError("off", 404, "DAILY_CHECKIN_DISABLED"));
    const view = renderCard();
    await waitFor(() => expect(state.get).toHaveBeenCalledWith("/rewards/daily-checkin", expect.anything()));
    await waitFor(() => expect(view.container.innerHTML).toBe(""));
  });

  it("embedded > given the server kill switch inside the Home sheet > says check-in isn't available instead of leaving the sheet empty", async () => {
    state.get.mockRejectedValue(new ApiError("off", 404, "DAILY_CHECKIN_DISABLED"));
    renderCard({ embedded: true });
    expect(await screen.findByText("Check-in isn't available right now")).toBeTruthy();
  });

  it("stays hidden on the fixtures data source instead of painting a demo streak", async () => {
    state.dataSource = "fixtures";
    const view = renderCard();
    await act(async () => {});
    expect(view.container.innerHTML).toBe("");
    expect(state.get).not.toHaveBeenCalled();
  });
});

describe("HomeV2DailyRewardsCard — states", () => {
  it("loading: a shimmer track with no numbers", async () => {
    state.get.mockReturnValue(new Promise(() => {}));
    renderCard();
    const loading = await screen.findByRole("progressbar", { name: "Loading Daily Rewards" });
    expect(loading).toBeTruthy();
    expect(screen.queryByText(/\+\d/)).toBeNull();
    expect(screen.queryByTestId("daily-rewards-claim")).toBeNull();
  });

  it("guest: previews the public schedule and links to sign-in with a callback", async () => {
    state.session = null;
    state.get.mockResolvedValue(schedulePayload());
    renderCard();
    expect(await screen.findByText("Sign in to start your streak")).toBeTruthy();
    expect(state.get).toHaveBeenCalledWith("/rewards/daily-checkin/schedule");
    expect(within(screen.getByTestId("daily-rewards-track")).getAllByRole("listitem")).toHaveLength(7);
    const signIn = screen.getByRole("link", { name: "Sign in" });
    expect(signIn.closest("[data-href]")?.getAttribute("data-href")).toBe("/login?callbackUrl=%2F");
    await waitFor(() => expect(state.track).toHaveBeenCalledWith("daily_reward_viewed", { state: "guest" }));
  });

  it("unclaimed: labels every token and offers today's server points", async () => {
    state.get.mockResolvedValue(statusPayload({ currentDay: 3 }));
    renderCard();
    expect(await screen.findByRole("button", { name: "Claim today's +15" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Daily Rewards" })).toBeTruthy();
    const items = within(screen.getByTestId("daily-rewards-track")).getAllByRole("listitem");
    expect(items).toHaveLength(7);
    expect(screen.getByLabelText("Day 1, 5 points, claimed")).toBeTruthy();
    expect(screen.getByLabelText("Day 3, 15 points, today")).toBeTruthy();
    expect(screen.getByLabelText("Day 4, 20 points")).toBeTruthy();
    expect(screen.getByLabelText("Day 7, 50 points plus one free withdrawal")).toBeTruthy();
    expect(screen.getByTestId("daily-rewards-free-withdrawal-chip").textContent).toContain("Free withdrawal");
    await waitFor(() =>
      expect(state.track).toHaveBeenCalledWith("daily_reward_viewed", { state: "unclaimed", cycle_day: 3 }),
    );
  });

  it("claims once with an empty body and an Idempotency-Key, then celebrates and announces", async () => {
    state.get.mockResolvedValue(statusPayload({ currentDay: 3 }));
    state.post.mockResolvedValue(claimPayload(3));
    renderCard();
    fireEvent.click(await screen.findByRole("button", { name: "Claim today's +15" }));

    await screen.findByText("Come back tomorrow for +20");
    expect(state.post).toHaveBeenCalledTimes(1);
    const [path, body, headers] = state.post.mock.calls[0];
    expect(path).toBe("/rewards/daily-checkin/claim");
    expect(body).toEqual({});
    expect(headers?.["Idempotency-Key"]).toMatch(/^[0-9a-f-]{36}$/);
    expect(state.track).toHaveBeenCalledWith("daily_reward_claim_tapped", { cycle_day: 3 });
    expect(announce).toHaveBeenCalledWith("You got 15 points. Day 3 of 7.");
    expect(state.haptic).toHaveBeenCalledWith("rewardLanded");
    expect(screen.getByLabelText("Day 3, 15 points, claimed")).toBeTruthy();
    expect(screen.getByTestId("daily-rewards-burst")).toBeTruthy();
  });

  it("shows a busy claim and ignores a double tap while in flight", async () => {
    state.get.mockResolvedValue(statusPayload({ currentDay: 3 }));
    state.post.mockReturnValue(new Promise(() => {}));
    renderCard();
    const button = await screen.findByRole("button", { name: "Claim today's +15" });
    fireEvent.click(button);
    const busy = await screen.findByRole("button", { name: "Claiming today's reward" });
    fireEvent.click(busy);
    expect(state.post).toHaveBeenCalledTimes(1);
  });

  it("offline claim disables Claim, and the retry reuses the same Idempotency-Key", async () => {
    state.get.mockResolvedValue(statusPayload({ currentDay: 3 }));
    state.post.mockRejectedValueOnce(new ApiError("Network request failed", 0, "NETWORK_ERROR"));
    renderCard();
    fireEvent.click(await screen.findByRole("button", { name: "Claim today's +15" }));

    expect(await screen.findByText("You are offline")).toBeTruthy();
    expect(screen.queryByTestId("daily-rewards-claim")).toBeNull();
    // Offline is not a refusal: the claim may have landed, so no failure haptic.
    expect(state.haptic).not.toHaveBeenCalledWith("saveFailed");

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    state.post.mockResolvedValueOnce(claimPayload(3, true));
    fireEvent.click(await screen.findByRole("button", { name: "Claim today's +15" }));
    // The first attempt did land server-side: every later read is claimed.
    state.get.mockResolvedValue(statusPayload({ currentDay: 3, claimedToday: true }));
    await screen.findByText("Come back tomorrow for +20");

    const keys = state.post.mock.calls.map((call) => call[2]?.["Idempotency-Key"]);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
  });

  it("a replayed claim is success, then the status is re-read", async () => {
    state.get
      .mockResolvedValueOnce(statusPayload({ currentDay: 3 }))
      .mockResolvedValue(statusPayload({ currentDay: 3, claimedToday: true }));
    state.post.mockResolvedValue(claimPayload(3, true));
    renderCard();
    fireEvent.click(await screen.findByRole("button", { name: "Claim today's +15" }));
    await screen.findByText("Come back tomorrow for +20");
    expect(state.toast).not.toHaveBeenCalled();
    await waitFor(() => expect(state.get).toHaveBeenCalledTimes(2));
  });

  it("a claim superseded by the next Bangkok day is handled like a replay: no error toast, the status is re-read", async () => {
    // Tapped at 23:59:59 while a claim for the next day already landed:
    // the server wrote nothing and answers 409 DAILY_CHECKIN_SUPERSEDED.
    state.get
      .mockResolvedValueOnce(statusPayload({ currentDay: 3 }))
      .mockResolvedValue(statusPayload({ currentDay: 1, claimedToday: true, dayKey: "2026-09-28" }));
    state.post.mockRejectedValue(new ApiError("superseded", 409, "DAILY_CHECKIN_SUPERSEDED"));
    renderCard();
    fireEvent.click(await screen.findByRole("button", { name: "Claim today's +15" }));
    await waitFor(() => expect(state.get).toHaveBeenCalledTimes(2));
    await screen.findByText("Come back tomorrow for +10");
    expect(state.toast).not.toHaveBeenCalled();
    expect(state.post).toHaveBeenCalledTimes(1);
  });

  it("a status read superseded at midnight retries once instead of showing an error", async () => {
    state.get
      .mockRejectedValueOnce(new ApiError("superseded", 409, "DAILY_CHECKIN_SUPERSEDED"))
      .mockResolvedValue(statusPayload({ currentDay: 3 }));
    renderCard();
    expect(await screen.findByRole("button", { name: "Claim today's +15" })).toBeTruthy();
    expect(screen.queryByText("Couldn't load Daily Rewards")).toBeNull();
    expect(state.get).toHaveBeenCalledTimes(2);
  });

  it("a failed claim toasts once and keeps the claim available", async () => {
    state.get.mockResolvedValue(statusPayload({ currentDay: 3 }));
    state.post.mockRejectedValue(new ApiError("boom", 500));
    renderCard();
    fireEvent.click(await screen.findByRole("button", { name: "Claim today's +15" }));
    await waitFor(() =>
      expect(state.toast).toHaveBeenCalledWith("Couldn't claim today's reward. Please try again.", { variant: "error" }),
    );
    expect(await screen.findByRole("button", { name: "Claim today's +15" })).toBeTruthy();
    // Haptic language (2026-10-22): the claim failed, so one failure haptic.
    expect(state.haptic.mock.calls.filter(([moment]) => moment === "saveFailed")).toHaveLength(1);
  });

  it("error: an inline message with Try again, no toast loop", async () => {
    state.get.mockRejectedValueOnce(new ApiError("bad", 503, "DAILY_CHECKIN_MISCONFIGURED"));
    renderCard();
    expect(await screen.findByText("Couldn't load Daily Rewards")).toBeTruthy();
    expect(state.toast).not.toHaveBeenCalled();
    state.get.mockResolvedValueOnce(statusPayload());
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("button", { name: "Claim today's +15" })).toBeTruthy();
  });

  it("error: an invalid payload is an error, never defaulted numbers", async () => {
    state.get.mockResolvedValue({ ...statusPayload(), daily_point_cap: undefined });
    renderCard();
    expect(await screen.findByText("Couldn't load Daily Rewards")).toBeTruthy();
    expect(screen.queryByText(/\+\d/)).toBeNull();
  });

  it("offline load: says so and offers Try again", async () => {
    state.get.mockRejectedValue(new ApiError("Network request failed", 0, "NETWORK_ERROR"));
    renderCard();
    expect(await screen.findByText("You are offline")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("terms not accepted: opens the existing Terms prompt", async () => {
    state.get.mockRejectedValue(new ApiError("terms", 428, "TERMS_REACCEPTANCE_REQUIRED"));
    renderCard();
    expect(await screen.findByText("Accept the latest Terms to claim")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Review Terms now" }));
    expect(state.prompt).toHaveBeenCalledTimes(1);
  });

  it("terms changed after the status loaded: a 428 on claim asks for the latest Terms and grants nothing", async () => {
    // Claiming requires the latest Terms (current_required): the status read
    // can succeed while the claim is refused with 428.
    state.get.mockResolvedValue(statusPayload({ currentDay: 3 }));
    state.post.mockRejectedValueOnce(new ApiError("terms", 428, "TERMS_REACCEPTANCE_REQUIRED"));
    renderCard();
    fireEvent.click(await screen.findByRole("button", { name: "Claim today's +15" }));

    expect(await screen.findByText("Accept the latest Terms to claim")).toBeTruthy();
    expect(screen.queryByTestId("daily-rewards-claim")).toBeNull();
    // No granted state: today is still unclaimed, nothing celebrated or announced.
    expect(screen.getByLabelText("Day 3, 15 points, today")).toBeTruthy();
    expect(screen.queryByText("Come back tomorrow for +20")).toBeNull();
    expect(screen.queryByTestId("daily-rewards-burst")).toBeNull();
    expect(state.haptic).not.toHaveBeenCalledWith("rewardLanded");
    expect(announce).not.toHaveBeenCalled();
    // A Terms refusal is not a generic failure: no error toast, no failure haptic.
    expect(state.toast).not.toHaveBeenCalled();
    expect(state.haptic).not.toHaveBeenCalledWith("saveFailed");

    fireEvent.click(screen.getByRole("button", { name: "Review Terms now" }));
    expect(state.prompt).toHaveBeenCalledTimes(1);
    // Once the prompt is up, the card offers the claim again for after acceptance.
    expect(await screen.findByRole("button", { name: "Claim today's +15" })).toBeTruthy();
    expect(state.post).toHaveBeenCalledTimes(1);
  });

  it("claimed Day 7 reports cycle_complete and promises no number it cannot vouch for", async () => {
    // By Day 7 the status holds Day 1's GRANTED points, not the live schedule
    // tomorrow's new cycle will pay (an operator may have changed it).
    state.get.mockResolvedValue(statusPayload({ currentDay: 7, claimedToday: true }));
    renderCard();
    expect(await screen.findByText("Come back tomorrow to start your next streak")).toBeTruthy();
    expect(screen.queryByText(/^Come back tomorrow for \+/)).toBeNull();
    await waitFor(() =>
      expect(state.track).toHaveBeenCalledWith("daily_reward_viewed", { state: "cycle_complete", cycle_day: 7 }),
    );
  });

  it("a points-only cycle (coupon brake off) shows no voucher and no chip", async () => {
    state.get.mockResolvedValue(statusPayload({ couponOn: false }));
    renderCard();
    expect(await screen.findByLabelText("Day 7, 50 points")).toBeTruthy();
    expect(screen.queryByTestId("daily-rewards-free-withdrawal-chip")).toBeNull();
  });
});

describe("HomeV2DailyRewardsCard — ad boost (boost, never gate)", () => {
  const claimedWithBoost = () => statusPayload({ claimedToday: true, boost: { available: true, points: 15, claimed: false } });

  it("shows only with the ads flag, rewarded-ad support and an available boost", async () => {
    state.get.mockResolvedValue(claimedWithBoost());
    const view = renderCard({ adsEnabled: true, adClient: fakeAdClient("rewarded", true) });
    expect(await screen.findByRole("button", { name: "Watch a video for +15" })).toBeTruthy();
    view.unmount();

    renderCard({ adsEnabled: false, adClient: fakeAdClient("rewarded", true) });
    await screen.findByText("Come back tomorrow for +20");
    expect(screen.queryByTestId("daily-rewards-boost")).toBeNull();
  });

  it("stays hidden while the rewarded-ad double UI flag is off", async () => {
    state.doubleFlag = false;
    try {
      state.get.mockResolvedValue(claimedWithBoost());
      renderCard({ adsEnabled: true, adClient: fakeAdClient("rewarded", true) });
      await screen.findByText("Come back tomorrow for +20");
      expect(screen.queryByTestId("daily-rewards-boost")).toBeNull();
    } finally {
      state.doubleFlag = true;
    }
  });

  it("stays hidden on a platform without rewarded ads (web)", async () => {
    state.get.mockResolvedValue(claimedWithBoost());
    renderCard({ adsEnabled: true, adClient: fakeAdClient("rewarded", false) });
    await screen.findByText("Come back tomorrow for +20");
    expect(screen.queryByTestId("daily-rewards-boost")).toBeNull();
  });

  it("stays hidden when the server says the boost is unavailable", async () => {
    state.get.mockResolvedValue(statusPayload({ claimedToday: true, boost: { available: false, points: 15, claimed: false } }));
    renderCard({ adsEnabled: true, adClient: fakeAdClient("rewarded", true) });
    await screen.findByText("Come back tomorrow for +20");
    expect(screen.queryByTestId("daily-rewards-boost")).toBeNull();
  });

  it("plays the boost ad on the daily_checkin_boost placement and confirms from the server", async () => {
    state.get
      .mockResolvedValueOnce(claimedWithBoost())
      .mockResolvedValue(statusPayload({ claimedToday: true, boost: { available: false, points: 15, claimed: true } }));
    state.post.mockResolvedValue({ permitId: "p1", remainingToday: 0, expiresAt: "2026-09-27T10:00:00.000Z" });
    const client = fakeAdClient("rewarded", true);
    renderCard({ adsEnabled: true, adClient: client });
    fireEvent.click(await screen.findByRole("button", { name: "Watch a video for +15" }));
    await waitFor(() => expect(state.toast).toHaveBeenCalledWith("You got 15 bonus points.", { variant: "success" }));
    expect(state.post).toHaveBeenCalledWith("/ads/rewarded/permit", { placementId: "daily_checkin_boost" }, undefined, expect.anything());
    expect(client.show).toHaveBeenCalledWith(expect.objectContaining({ placementId: "daily_checkin_boost" }));
    expect(state.track).toHaveBeenCalledWith("daily_reward_boost_tapped", { cycle_day: 3 });
    expect(screen.queryByTestId("daily-rewards-boost")).toBeNull();
  });

  it("shows the pending line when the ad rewarded but the mint has not landed", async () => {
    state.get.mockResolvedValue(claimedWithBoost());
    state.post.mockResolvedValue({ permitId: "p1", remainingToday: 0, expiresAt: "2026-09-27T10:00:00.000Z" });
    renderCard({ adsEnabled: true, adClient: fakeAdClient("rewarded", true) });
    fireEvent.click(await screen.findByRole("button", { name: "Watch a video for +15" }));
    expect(await screen.findByText("We're confirming your bonus")).toBeTruthy();
  });
});

describe("HomeV2DailyRewardsCard — Day-7 coupon", () => {
  it("Use opens plain /withdraw, hands the code off in memory, and the code reaches no URL or analytics call", async () => {
    state.get.mockResolvedValue(
      statusPayload({
        coupon: { status: "active", eligible: false, code: COUPON_CODE, expires_at: "2026-10-27T16:59:59.999Z", currency: "THB", ineligible_reason: "already_holding" },
      }),
    );
    renderCard();
    expect(await screen.findByText("Free withdrawal ready · Use by 27 Oct 2026")).toBeTruthy();
    expect(screen.getByText("Use it before your next Day 7 to earn another")).toBeTruthy();
    // The visible label stays "Use"; a screen reader hears what it does.
    const use = screen.getByRole("button", { name: "Use your free withdrawal" });
    expect(within(use).getByText("Use")).toBeTruthy();
    fireEvent.click(use);
    // On web the router writes the href into window.location, which analytics
    // attach to every event: the bearer code must never be in it.
    expect(state.push).toHaveBeenCalledTimes(1);
    expect(state.push).toHaveBeenCalledWith("/withdraw");
    expect(JSON.stringify(state.push.mock.calls)).not.toContain(COUPON_CODE);
    expect(takeWithdrawCouponHandoff()).toBe(COUPON_CODE);
    expect(takeWithdrawCouponHandoff()).toBeNull();
    expect(state.track).toHaveBeenCalledWith("daily_reward_coupon_use_tapped", {});
    expect(JSON.stringify(state.track.mock.calls)).not.toContain(COUPON_CODE);
    expect(trackedNames()).toContain("daily_reward_viewed");
  });

  it("an unverified phone links to phone verification", async () => {
    state.get.mockResolvedValue(statusPayload({ coupon: { status: "none", eligible: false, ineligible_reason: "phone_unverified" } }));
    renderCard();
    expect(await screen.findByText("Verify your phone to receive your free withdrawal")).toBeTruthy();
    expect(screen.queryByTestId("daily-rewards-free-withdrawal-chip")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Verify phone" }));
    expect(state.push).toHaveBeenCalledWith("/profile/verify-phone");
  });

  it.each([
    ["lane_unsupported", "Free withdrawals are for THB bank transfers only"],
    ["deletion_scheduled", "Free withdrawals aren't available while your account is set to be deleted"],
  ])("explains the %s reason", async (reason, copy) => {
    state.get.mockResolvedValue(statusPayload({ coupon: { status: "none", eligible: false, ineligible_reason: reason } }));
    renderCard();
    expect(await screen.findByText(copy)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Verify phone" })).toBeNull();
  });

  it.each([
    ["redeemed", "Your last free withdrawal has been used"],
    ["expired", "Your last free withdrawal has expired"],
  ])("a %s coupon is a quiet caption", async (status, copy) => {
    state.get.mockResolvedValue(statusPayload({ coupon: { status, eligible: true } }));
    renderCard();
    expect(await screen.findByText(copy)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Use" })).toBeNull();
  });
});

describe("HomeV2DailyRewardsCard — token size", () => {
  // Track width = window − 2×16 gutter − 2×16 card padding − 2×1 card border.
  const trackFor = (windowWidth: number) => windowWidth - 66;

  it("shrinks the token at 320dp so it stays inside today's 2dp outline", () => {
    // 254dp track: (254 − 6×2 gaps) / 7 = 34.6dp columns, 30.6dp inside the outline.
    expect(dailyRewardsTokenSize(trackFor(320), false)).toBe(30);
    expect(dailyRewardsTokenSize(trackFor(360), false)).toBe(34);
    expect(dailyRewardsTokenSize(trackFor(430), false)).toBe(34);
  });

  it("never overflows its column at any phone width, and never grows past 34dp", () => {
    for (let windowWidth = 300; windowWidth <= 600; windowWidth += 1) {
      const track = trackFor(windowWidth);
      const token = dailyRewardsTokenSize(track, false);
      const inside = (track - 6 * 2) / 7 - 2 * 2;
      expect(token, `window ${windowWidth}`).toBeLessThanOrEqual(inside);
      expect(token).toBeLessThanOrEqual(34);
    }
  });

  it("keeps the full token when large text wraps the track to four columns", () => {
    expect(dailyRewardsTokenSize(trackFor(320), true)).toBe(34);
  });
});

describe("HomeV2DailyRewardsCard — rules and motion", () => {
  it("the (i) button opens the rules with the server schedule and the key terms", async () => {
    state.get.mockResolvedValue(statusPayload());
    renderCard();
    fireEvent.click(await screen.findByRole("button", { name: "How Daily Rewards work" }));
    const sheet = await screen.findByTestId("daily-rewards-rules-sheet");
    expect(within(sheet).getByTestId("daily-rewards-rules-day-1").textContent).toContain("+5");
    expect(within(sheet).getByTestId("daily-rewards-rules-day-7").textContent).toContain("+50 and a free withdrawal");
    expect(within(sheet).getByText(/^Resets daily at /)).toBeTruthy();
    expect(within(sheet).getByText("GoGoQuest Points aren't cash and can't be withdrawn.")).toBeTruthy();
    expect(within(sheet).getByText("Daily Rewards points don't count toward monthly prize rankings.")).toBeTruthy();
    expect(within(sheet).getByText("You can get up to 50 points a day from Daily Rewards.")).toBeTruthy();
    expect(within(sheet).getByText(/can't be combined on the same withdrawal/)).toBeTruthy();
    fireEvent.click(within(sheet).getByTestId("daily-rewards-rules-close"));
  });

  it("Reduce Motion: a claim lands without the sparkle burst", async () => {
    vi.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockResolvedValue(true);
    state.get.mockResolvedValue(statusPayload({ currentDay: 3 }));
    state.post.mockResolvedValue(claimPayload(3));
    renderCard();
    const button = await screen.findByRole("button", { name: "Claim today's +15" });
    await act(async () => {});
    fireEvent.click(button);
    await screen.findByText("Come back tomorrow for +20");
    expect(announce).toHaveBeenCalledWith("You got 15 points. Day 3 of 7.");
    expect(screen.queryByTestId("daily-rewards-burst")).toBeNull();
  });
});

describe("useDailyCheckinResume", () => {
  function Probe(props: { enabled: boolean; nextResetAt: string | null; onResume: () => void; now: () => number }) {
    useDailyCheckinResume(props);
    return null;
  }

  it("refetches when the app returns to the foreground", () => {
    const listeners: Array<(next: string) => void> = [];
    const spy = vi.spyOn(AppState, "addEventListener").mockImplementation(((_type: string, handler: (next: string) => void) => {
      listeners.push(handler);
      return { remove: vi.fn() };
    }) as typeof AppState.addEventListener);
    const onResume = vi.fn();
    render(<Probe enabled nextResetAt={null} now={() => 0} onResume={onResume} />);
    act(() => listeners.forEach((listener) => listener("background")));
    expect(onResume).not.toHaveBeenCalled();
    act(() => listeners.forEach((listener) => listener("active")));
    expect(onResume).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });

  it("refetches just after next_reset_at, retries a bounded number of times on the same value, and never spins", () => {
    vi.useFakeTimers();
    const reset = "2026-09-27T17:00:00.000Z";
    const onResume = vi.fn();
    const clock = { now: Date.parse(reset) - 10_000 };
    const view = render(<Probe enabled nextResetAt={reset} now={() => clock.now} onResume={onResume} />);
    act(() => vi.advanceTimersByTime(10_000));
    expect(onResume).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(2_000));
    expect(onResume).toHaveBeenCalledTimes(1);
    // The refetch returned the same next_reset_at: the device clock runs ahead
    // of the server, which has not rolled the day yet. Retry, a bounded number
    // of times, so a member who keeps Home open still gets today's Claim.
    view.rerender(<Probe enabled nextResetAt={reset} now={() => clock.now + 60_000} onResume={onResume} />);
    // The first refetch fired 0.5s ago (11.5s after mount).
    act(() => vi.advanceTimersByTime(DAILY_REWARDS_RESET_RETRY_MS - 1_000));
    expect(onResume).toHaveBeenCalledTimes(1);
    act(() => vi.advanceTimersByTime(1_000));
    expect(onResume).toHaveBeenCalledTimes(2);
    act(() => vi.advanceTimersByTime(DAILY_REWARDS_RESET_RETRY_MS * 20));
    expect(onResume).toHaveBeenCalledTimes(1 + DAILY_REWARDS_RESET_RETRY_LIMIT);
    // The server rolled: the next reset is scheduled afresh.
    view.rerender(<Probe enabled nextResetAt="2026-09-28T17:00:00.000Z" now={() => Date.parse("2026-09-28T16:59:59.000Z")} onResume={onResume} />);
    act(() => vi.advanceTimersByTime(3_000));
    expect(onResume).toHaveBeenCalledTimes(2 + DAILY_REWARDS_RESET_RETRY_LIMIT);
  });

  it("stops retrying as soon as the server returns the next day's reset", () => {
    vi.useFakeTimers();
    const reset = "2026-09-27T17:00:00.000Z";
    const onResume = vi.fn();
    const view = render(<Probe enabled nextResetAt={reset} now={() => Date.parse(reset)} onResume={onResume} />);
    act(() => vi.advanceTimersByTime(2_000));
    expect(onResume).toHaveBeenCalledTimes(1);
    view.rerender(<Probe enabled nextResetAt="2026-09-28T17:00:00.000Z" now={() => Date.parse(reset) + 2_000} onResume={onResume} />);
    act(() => vi.advanceTimersByTime(DAILY_REWARDS_RESET_RETRY_MS * 10));
    expect(onResume).toHaveBeenCalledTimes(1);
  });

  it("does nothing while disabled", () => {
    vi.useFakeTimers();
    const onResume = vi.fn();
    render(<Probe enabled={false} nextResetAt="2026-09-27T17:00:00.000Z" now={() => Date.parse("2026-09-27T16:59:59.000Z")} onResume={onResume} />);
    act(() => vi.advanceTimersByTime(10_000));
    expect(onResume).not.toHaveBeenCalled();
  });
});
