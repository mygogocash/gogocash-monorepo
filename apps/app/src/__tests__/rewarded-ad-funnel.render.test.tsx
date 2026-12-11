import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * #4005: the rewarded-ad funnel. Home's Daily Bonus and the Quest tab's Watch
 * ads card report the same steps from the shared hook: card shown (once per
 * mount), tap, ad loaded, ad finished, then one outcome. Each carries the
 * server placement and the surface, and nothing personal.
 */

const telemetry = vi.hoisted(() => ({ track: vi.fn() }));

const ads = vi.hoisted(() => ({
  client: {
    supportsRewardedAd: true,
    configure: vi.fn(async () => undefined),
    load: vi.fn(async () => undefined),
    show: vi.fn(),
  },
}));

const api = vi.hoisted(() => ({
  status: {
    remainingToday: 3,
    dailyCap: 5,
    lastGrantAt: null as string | null,
    double: undefined as { maxPoints: number; offers: unknown[] } | undefined,
  },
  permitError: null as unknown,
  get: vi.fn(),
  post: vi.fn(),
}));

const auth = vi.hoisted(() => ({
  session: { _id: "member-1", access_token: "test-token" } as Record<string, unknown> | null,
}));

const flags = vi.hoisted(() => ({ double: false }));

vi.mock("@mobile/analytics/uiFlags", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/analytics/uiFlags")>()),
  useUiFlag: <T,>(key: string, safeDefault: T) =>
    (key === "rewarded-ad-double-v1" ? flags.double : safeDefault) as T,
}));

vi.mock("@mobile/analytics/bus", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/analytics/bus")>()),
  trackClientEvent: telemetry.track,
}));

// The confirm re-reads after a watched ad run back to back here, not 1.5 s apart.
vi.mock("@mobile/ads/playRewardedAd", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/ads/playRewardedAd")>()),
  REWARDED_AD_CONFIRM_RETRY_DELAYS_MS: [0, 0, 0],
}));

vi.mock("@mobile/ads/rewardedAdClient", () => ({
  createRewardedAdPlatformClient: () => ads.client,
  rewardedAdPlatformClient: ads.client,
}));

vi.mock("@mobile/api/sharedClient", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/api/sharedClient")>()),
  getSharedMobileApiClient: vi.fn(async () => ({ get: api.get, post: api.post })),
}));

vi.mock("@mobile/auth/useMobileSessionSnapshot", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/auth/useMobileSessionSnapshot")>()),
  useMobileSessionSnapshot: () => auth.session,
}));

import { ApiError } from "@mobile/api/client";
import { DailyBonusSection } from "@mobile/ads/DailyBonusSection";
import { RewardedAdError } from "@mobile/ads/rewardedAdClient.types";
import { ToastProvider } from "@mobile/components/Toast";
import type { QuestTaskRow } from "@mobile/quest/questTaskMapper";
import { QuestTasksSheet } from "@mobile/screens/guide/quest/QuestGuideTasks";
import type { QuestGuideTask } from "@mobile/screens/guide/quest/questGuideModel";

const STATUS_PATH = "/ads/rewarded/status";
const PERMIT_PATH = "/ads/rewarded/permit";
const QUEST_CARD = /^Watch ads, get bonus points/;
const FUNNEL_KEYS = new Set(["placement", "source_section", "remaining_today", "daily_cap", "show_outcome", "outcome"]);

function withProviders(child: ReturnType<typeof createElement>) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(createElement(QueryClientProvider, { client: queryClient }, createElement(ToastProvider, {}, child)));
}

const renderQuest = (tasks: QuestGuideTask[] = []) =>
  withProviders(createElement(QuestTasksSheet, { onGo: vi.fn(), sample: false, tasks }));

const QUEST = "65c000000000000000000003";
const DOUBLE_OFFER = { source: "quest_task", questId: QUEST, taskKey: "task_alpha", points: 30 };
const doneTask: QuestGuideTask = {
  action: "shop",
  brand: "Shopee",
  done: true,
  key: `${QUEST}:task_alpha`,
  once: false,
  points: 30,
  title: "Shop Shopee for the first time",
  row: { questId: QUEST, taskKey: "task_alpha" } as unknown as QuestTaskRow,
};
const renderHome = () => withProviders(createElement(DailyBonusSection, { client: ads.client, enabled: true }));

/** The rewarded-ad events sent so far, in order. */
function funnel(): [string, Record<string, unknown>][] {
  return telemetry.track.mock.calls
    .filter(([name]) => String(name).startsWith("rewarded_ad_"))
    .map(([name, props]) => [String(name), props as Record<string, unknown>]);
}

const names = () => funnel().map(([name]) => name);

/** The server mints during the ad (its SSV callback), so the next status sees a new grant. */
function mintOnShow() {
  api.status = { ...api.status, lastGrantAt: new Date().toISOString(), remainingToday: api.status.remainingToday - 1 };
}

async function pressHomeWatch() {
  expect(await screen.findByText("3 left today")).toBeTruthy();
  await act(async () => {});
  fireEvent.click(screen.getByRole("button", { name: "Watch now" }));
}

beforeEach(() => {
  delete process.env.EXPO_PUBLIC_ENABLE_REWARDED_ADS;
  telemetry.track.mockReset();
  ads.client.supportsRewardedAd = true;
  ads.client.configure.mockReset();
  ads.client.configure.mockImplementation(async () => undefined);
  ads.client.load.mockReset();
  ads.client.load.mockImplementation(async () => undefined);
  ads.client.show.mockReset();
  ads.client.show.mockImplementation(async () => {
    mintOnShow();
    return { outcome: "rewarded" as const, grantId: "grant-1" };
  });
  api.status = { remainingToday: 3, dailyCap: 5, lastGrantAt: null, double: undefined };
  api.permitError = null;
  flags.double = false;
  api.get.mockReset();
  api.get.mockImplementation(async (path: string) => {
    if (path !== STATUS_PATH) throw new Error(`unexpected GET ${path}`);
    return api.status;
  });
  api.post.mockReset();
  api.post.mockImplementation(async (path: string) => {
    if (path !== PERMIT_PATH) throw new Error(`unexpected POST ${path}`);
    if (api.permitError) throw api.permitError;
    return { permitId: "permit-1", remainingToday: api.status.remainingToday, expiresAt: new Date(Date.now() + 60_000).toISOString() };
  });
  auth.session = { _id: "member-1", access_token: "test-token" };
});

afterEach(() => {
  delete process.env.EXPO_PUBLIC_ENABLE_REWARDED_ADS;
});

describe("rewarded-ad funnel > Quest tab", () => {
  it("given the card appears > then card shown is sent once with the placement, the surface and today's allowance", async () => {
    renderQuest();
    await screen.findByLabelText(QUEST_CARD);
    await act(async () => {});
    expect(funnel()).toEqual([
      ["rewarded_ad_card_shown", { placement: "daily_bonus", source_section: "quest_tasks", remaining_today: 3, daily_cap: 5 }],
    ]);
  });

  it("given a press that pays > then tap, loaded, finished and points paid follow, and card shown is not sent again", async () => {
    renderQuest();
    const card = await screen.findByLabelText(QUEST_CARD);
    await act(async () => {});
    fireEvent.click(card);
    await waitFor(() => expect(names()).toContain("rewarded_ad_outcome"));
    // The card's count (the toast's detail line says it too).
    expect(await screen.findByLabelText("Watch ads, get bonus points, 2 left today")).toBeTruthy();
    await act(async () => {});
    const section = { placement: "daily_bonus", source_section: "quest_tasks" };
    expect(funnel()).toEqual([
      ["rewarded_ad_card_shown", { ...section, remaining_today: 3, daily_cap: 5 }],
      ["rewarded_ad_tapped", section],
      ["rewarded_ad_loaded", section],
      ["rewarded_ad_finished", { ...section, show_outcome: "rewarded" }],
      ["rewarded_ad_outcome", { ...section, outcome: "points_paid" }],
    ]);
  });

  it("given a watch-to-double play on a task > then it adds no funnel step and card shown is not sent again", async () => {
    // The double shares the hook (and the daily allowance) but is not part of
    // this funnel yet: only the Watch ads card's own play is counted.
    flags.double = true;
    api.status = { ...api.status, double: { maxPoints: 50, offers: [DOUBLE_OFFER] } };
    renderQuest([doneTask]);
    const offer = await screen.findByTestId(`guide-quest-task-double-${QUEST}:task_alpha`);
    await act(async () => {});
    fireEvent.click(offer);
    await waitFor(() => expect(ads.client.show).toHaveBeenCalledTimes(1));
    expect(api.post).toHaveBeenCalledWith(
      PERMIT_PATH,
      expect.objectContaining({ placementId: "double_reward" }),
      undefined,
      expect.anything(),
    );
    for (let tick = 0; tick < 3; tick += 1) await act(async () => {});
    expect(names()).toEqual(["rewarded_ad_card_shown"]);
  });

  it("given the card cannot show (signed out, ads off, web) > then nothing is sent", async () => {
    auth.session = null;
    renderQuest();
    expect(await screen.findByText("Invite 1 friend = 50 points")).toBeTruthy();
    await act(async () => {});
    expect(funnel()).toEqual([]);
  });
});

describe("rewarded-ad funnel > Home Daily Bonus", () => {
  it("given a press that pays > then the same steps are sent with the home surface", async () => {
    renderHome();
    await pressHomeWatch();
    await waitFor(() => expect(names()).toContain("rewarded_ad_outcome"));
    const section = { placement: "daily_bonus", source_section: "home" };
    expect(funnel()).toEqual([
      ["rewarded_ad_card_shown", { ...section, remaining_today: 3, daily_cap: 5 }],
      ["rewarded_ad_tapped", section],
      ["rewarded_ad_loaded", section],
      ["rewarded_ad_finished", { ...section, show_outcome: "rewarded" }],
      ["rewarded_ad_outcome", { ...section, outcome: "points_paid" }],
    ]);
  });

  it.each([
    {
      outcome: "dismissed_early",
      steps: ["loaded", "finished"],
      arrange: () => ads.client.show.mockImplementation(async () => ({ outcome: "dismissed_early" as const })),
    },
    {
      // The ad reported a reward but the server has not minted yet.
      outcome: "pending",
      steps: ["loaded", "finished"],
      arrange: () => ads.client.show.mockImplementation(async () => ({ outcome: "rewarded" as const, grantId: "grant-1" })),
    },
    {
      outcome: "no_fill",
      steps: [],
      arrange: () => ads.client.load.mockImplementation(async () => {
        throw new RewardedAdError("no_fill", "No ad to show.");
      }),
    },
    {
      outcome: "daily_cap",
      steps: [],
      arrange: () => {
        api.permitError = new ApiError("Daily cap reached", 429, "REWARDED_ADS_DAILY_CAP");
      },
    },
    {
      outcome: "ads_off",
      steps: [],
      arrange: () => {
        api.permitError = new ApiError("Not found", 404);
      },
    },
    {
      outcome: "error",
      steps: [],
      arrange: () => {
        api.permitError = new Error("network down");
      },
    },
  ])("given the play ends as $outcome > then the outcome says so", async ({ arrange, outcome, steps }) => {
    arrange();
    renderHome();
    await pressHomeWatch();
    await waitFor(() => expect(names()).toContain("rewarded_ad_outcome"));
    await act(async () => {});
    expect(names()).toEqual([
      "rewarded_ad_card_shown",
      "rewarded_ad_tapped",
      ...steps.map((step) => `rewarded_ad_${step}`),
      "rewarded_ad_outcome",
    ]);
    expect(funnel().at(-1)).toEqual(["rewarded_ad_outcome", { placement: "daily_bonus", source_section: "home", outcome }]);
  });

  it("given every step > then no payload carries anything but the funnel's own enums and counts", async () => {
    renderHome();
    await pressHomeWatch();
    await waitFor(() => expect(names()).toContain("rewarded_ad_outcome"));
    for (const [, props] of funnel()) {
      for (const key of Object.keys(props)) expect(FUNNEL_KEYS.has(key)).toBe(true);
      expect(JSON.stringify(props)).not.toMatch(/member-1|test-token|permit-1|grant-1|ca-app-pub/);
    }
  });

  it("given a signed-out guest on Home > then no card shown is sent", async () => {
    auth.session = null;
    renderHome();
    expect(await screen.findByText("Sign in to watch")).toBeTruthy();
    await act(async () => {});
    expect(funnel()).toEqual([]);
  });
});
