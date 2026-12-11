import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * "Watch an ad to double it" on the Quest tab (ads plan step 2). A task whose
 * reward landed today and that the server lists in `double.offers` gets an
 * offer under its "Got it". It plays through the shared rewarded-ad hook on the
 * `double_reward` placement, naming the task, and the server's next status is
 * the only proof of the bonus. Hidden when the UI flag is off, ads are off,
 * none are left today, or the server no longer offers it.
 */

const ads = vi.hoisted(() => ({
  client: {
    supportsRewardedAd: true,
    configure: vi.fn(async () => undefined),
    load: vi.fn(async () => undefined),
    show: vi.fn(),
  },
}));

const QUEST = "65c000000000000000000003";
const OFFER = { source: "quest_task", questId: QUEST, taskKey: "task_alpha", points: 30 };

type Status = {
  remainingToday: number;
  dailyCap: number;
  lastGrantAt: string | null;
  pointsPerAd?: number;
  earnedPoints?: number;
  double?: { maxPoints: number; offers: unknown[] } | null;
};

const api = vi.hoisted(() => ({
  status: {} as Status,
  statusError: null as unknown,
  permitError: null as unknown,
  get: vi.fn(),
  post: vi.fn(),
}));

const flags = vi.hoisted(() => ({ double: true }));

const auth = vi.hoisted(() => ({
  session: { _id: "member-1", access_token: "test-token" } as Record<string, unknown> | null,
}));

// A watched daily ad's confirm re-reads run back to back here, not 1.5 s apart.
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

vi.mock("@mobile/analytics/uiFlags", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/analytics/uiFlags")>()),
  useUiFlag: <T,>(key: string, safeDefault: T) =>
    (key === "rewarded-ad-double-v1" ? flags.double : safeDefault) as T,
}));

import { ApiError } from "@mobile/api/client";
import { ToastProvider } from "@mobile/components/Toast";
import { translateCopy } from "@mobile/i18n/messages";
import type { QuestTaskRow } from "@mobile/quest/questTaskMapper";
import { QuestTasksSheet } from "@mobile/screens/guide/quest/QuestGuideTasks";
import type { QuestGuideTask } from "@mobile/screens/guide/quest/questGuideModel";

const STATUS_PATH = "/ads/rewarded/status";
const PERMIT_PATH = "/ads/rewarded/permit";
const OFFER_LABEL = "Watch an ad to double it (+30)";
const OFFER_TEST_ID = `guide-quest-task-double-${QUEST}:task_alpha`;
const DAILY_CARD = /^Watch ads, get bonus points/;

function task(overrides: Partial<QuestGuideTask> = {}): QuestGuideTask {
  return {
    action: "shop",
    brand: "Shopee",
    done: true,
    key: `${QUEST}:task_alpha`,
    once: false,
    points: 30,
    title: "Shop Shopee for the first time",
    row: { questId: QUEST, taskKey: "task_alpha" } as unknown as QuestTaskRow,
    ...overrides,
  };
}

function renderTasks(tasks: QuestGuideTask[] = [task()]) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(ToastProvider, {}, createElement(QuestTasksSheet, { onGo: vi.fn(), sample: false, tasks })),
    ),
  );
}

async function settle() {
  await waitFor(() => expect(api.get).toHaveBeenCalledWith(STATUS_PATH, expect.anything()));
  await act(async () => {});
}

beforeEach(() => {
  delete process.env.EXPO_PUBLIC_ENABLE_REWARDED_ADS;
  flags.double = true;
  ads.client.supportsRewardedAd = true;
  ads.client.configure.mockClear();
  ads.client.load.mockClear();
  ads.client.show.mockReset();
  ads.client.show.mockImplementation(async () => {
    // The SSV callback mints the double during the ad: the next status no
    // longer offers it and shows the consumed slot.
    api.status = {
      ...api.status,
      lastGrantAt: new Date().toISOString(),
      remainingToday: api.status.remainingToday - 1,
      double: { maxPoints: 50, offers: [] },
    };
    return { outcome: "rewarded" as const, grantId: "grant-1" };
  });
  api.status = { remainingToday: 3, dailyCap: 5, lastGrantAt: null, double: { maxPoints: 50, offers: [OFFER] } };
  api.statusError = null;
  api.permitError = null;
  api.get.mockReset();
  api.get.mockImplementation(async (path: string) => {
    if (path !== STATUS_PATH) throw new Error(`unexpected GET ${path}`);
    if (api.statusError) throw api.statusError;
    return api.status;
  });
  api.post.mockReset();
  api.post.mockImplementation(async (path: string) => {
    if (path !== PERMIT_PATH) throw new Error(`unexpected POST ${path}`);
    if (api.permitError) throw api.permitError;
    return {
      permitId: "permit-1",
      remainingToday: api.status.remainingToday,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      rewardPoints: 30,
    };
  });
  auth.session = { _id: "member-1", access_token: "test-token" };
});

afterEach(() => {
  vi.useRealTimers();
  delete process.env.EXPO_PUBLIC_ENABLE_REWARDED_ADS;
});

describe("Quest tab > watch an ad to double a task reward", () => {
  it("given today's reward is offered > then the done task shows the double offer with its points", async () => {
    renderTasks();
    expect(await screen.findByText(OFFER_LABEL)).toBeTruthy();
    expect(screen.getByTestId(OFFER_TEST_ID)).toBeTruthy();
    expect(screen.getByText("Got it")).toBeTruthy();
  });

  it("given the offer > when pressed > then it plays a double_reward ad naming the task and confirms from the server", async () => {
    renderTasks();
    const offer = await screen.findByTestId(OFFER_TEST_ID);
    await act(async () => {});
    fireEvent.click(offer);
    await waitFor(() => expect(ads.client.show).toHaveBeenCalledTimes(1));
    expect(api.post).toHaveBeenCalledWith(
      PERMIT_PATH,
      { placementId: "double_reward", grant: { source: "quest_task", questId: QUEST, taskKey: "task_alpha" } },
      undefined,
      expect.anything(),
    );
    expect(ads.client.show).toHaveBeenCalledWith(expect.objectContaining({ placementId: "double_reward" }));
    expect(await screen.findByText("You got 30 bonus points.")).toBeTruthy();
    await waitFor(() => expect(screen.queryByTestId(OFFER_TEST_ID)).toBeNull());
  });

  it("given the offer is showing > then today's status was read once, not again on every render", async () => {
    renderTasks();
    await screen.findByTestId(OFFER_TEST_ID);
    for (let tick = 0; tick < 5; tick += 1) await act(async () => {});
    expect(api.get.mock.calls.filter(([path]) => path === STATUS_PATH)).toHaveLength(1);
  });

  it("given the UI flag is off > then no offer shows", async () => {
    flags.double = false;
    renderTasks();
    await settle();
    expect(screen.queryByTestId(OFFER_TEST_ID)).toBeNull();
    expect(screen.queryByText(OFFER_LABEL)).toBeNull();
  });

  it("given no ads are left today > then no offer shows", async () => {
    api.status = { ...api.status, remainingToday: 0 };
    renderTasks();
    await settle();
    expect(screen.queryByTestId(OFFER_TEST_ID)).toBeNull();
  });

  it("given the server no longer offers it (already doubled) > then no offer shows", async () => {
    api.status = { ...api.status, double: { maxPoints: 50, offers: [] } };
    renderTasks();
    await settle();
    expect(screen.queryByTestId(OFFER_TEST_ID)).toBeNull();
  });

  it("given the double is off server-side (no double block) > then no offer shows", async () => {
    api.status = { remainingToday: 3, dailyCap: 5, lastGrantAt: null, double: null };
    renderTasks();
    await settle();
    expect(screen.queryByTestId(OFFER_TEST_ID)).toBeNull();
  });

  it("given rewarded ads are off server-side (404) > then no offer shows", async () => {
    api.statusError = new ApiError("Not found", 404);
    renderTasks();
    await settle();
    expect(screen.queryByTestId(OFFER_TEST_ID)).toBeNull();
  });

  it("given a task that is not done yet > then it never shows an offer", async () => {
    renderTasks([task({ done: false })]);
    await settle();
    expect(screen.queryByTestId(OFFER_TEST_ID)).toBeNull();
  });

  it("given the ad was watched but the bonus has not landed yet > then the row says it is being confirmed instead of offering again", async () => {
    ads.client.show.mockImplementation(async () => ({ outcome: "rewarded" as const, grantId: "grant-1" }));
    renderTasks();
    const offer = await screen.findByTestId(OFFER_TEST_ID);
    await act(async () => {});
    fireEvent.click(offer);
    expect(await screen.findByText("We're confirming your bonus")).toBeTruthy();
    expect(screen.queryByText(OFFER_LABEL)).toBeNull();
  });

  it("given the server refuses the double > then it says the bonus is unavailable and re-reads the offers", async () => {
    api.permitError = new ApiError("Refused", 403, "REWARDED_ADS_DOUBLE_UNAVAILABLE");
    renderTasks();
    const offer = await screen.findByTestId(OFFER_TEST_ID);
    await act(async () => {});
    const readsBefore = api.get.mock.calls.length;
    fireEvent.click(offer);
    expect(await screen.findByText("The bonus isn't available right now.")).toBeTruthy();
    expect(ads.client.show).not.toHaveBeenCalled();
    await waitFor(() => expect(api.get.mock.calls.length).toBeGreaterThan(readsBefore));
  });

  it("given no ad is available > then it says so and keeps the offer", async () => {
    ads.client.show.mockImplementation(async () => ({ outcome: "no_fill" as const }));
    renderTasks();
    const offer = await screen.findByTestId(OFFER_TEST_ID);
    await act(async () => {});
    fireEvent.click(offer);
    expect(await screen.findByText("No video right now. Try again in a moment.")).toBeTruthy();
    expect(screen.getByTestId(OFFER_TEST_ID)).toBeTruthy();
  });

  it("given a daily ad still unconfirmed > when a double then pays > then the daily ad's late re-check never claims those points", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    // No bonus total here, so only the newer play can stop the claim.
    api.status = { ...api.status, pointsPerAd: 10 };
    // The daily ad: AdMob's callback never reaches the server. The double then
    // pays during its ad (the default mock).
    ads.client.show.mockImplementationOnce(async () => ({ outcome: "rewarded" as const, grantId: "grant-1" }));
    renderTasks();
    const card = await screen.findByLabelText(DAILY_CARD);
    await act(async () => {});
    fireEvent.click(card);
    expect(await screen.findByText("Still checking your bonus points")).toBeTruthy();
    fireEvent.click(screen.getByTestId(OFFER_TEST_ID));
    expect(await screen.findByText("You got 30 bonus points.")).toBeTruthy();
    // The daily ad's first quiet re-check runs at 15 s.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(16_000);
    });
    expect(screen.queryByText(/bonus points added/)).toBeNull();
  });

  it("given a double whose bonus lands only after a daily ad went unconfirmed > then the daily ad's re-check never claims that bonus as its own", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    api.status = { ...api.status, pointsPerAd: 10, earnedPoints: 30 };
    // Neither ad's callback has reached the server yet.
    ads.client.show.mockImplementation(async () => ({ outcome: "rewarded" as const, grantId: "grant-1" }));
    renderTasks();
    const offer = await screen.findByTestId(OFFER_TEST_ID);
    await act(async () => {});
    fireEvent.click(offer);
    expect(await screen.findByText("We're confirming your bonus")).toBeTruthy();
    fireEvent.click(screen.getByLabelText(DAILY_CARD));
    expect(await screen.findByText("Still checking your bonus points")).toBeTruthy();
    // Only now does the double's callback land: the last grant moves, and the
    // bonus total (daily ads only) does not.
    api.status = {
      ...api.status,
      lastGrantAt: new Date().toISOString(),
      remainingToday: 2,
      double: { maxPoints: 50, offers: [] },
    };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(16_000);
    });
    expect(screen.queryByText(/bonus points added/)).toBeNull();
  });

  it("given a member leaves and comes back while a double is being confirmed > then that double never frees the card while their newer ad plays", async () => {
    const rerenderAs = (view: ReturnType<typeof renderTasks>, session: Record<string, unknown>) => {
      auth.session = session;
      view.rerender(
        createElement(
          QueryClientProvider,
          { client: new QueryClient() },
          createElement(ToastProvider, {}, createElement(QuestTasksSheet, { onGo: vi.fn(), sample: false, tasks: [task()] })),
        ),
      );
    };
    let doubleClosed = false;
    let answerDoublesRead: () => void = () => undefined;
    let endDailyAd: () => void = () => undefined;
    ads.client.show
      .mockImplementationOnce(async () => {
        doubleClosed = true;
        return { outcome: "rewarded" as const, grantId: "grant-1" };
      })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            endDailyAd = () => resolve({ outcome: "rewarded" as const, grantId: "grant-2" });
          }),
      );
    // The double's read after its ad answers only when the test says so.
    let heldOne = false;
    api.get.mockImplementation(async (path: string) => {
      if (path !== STATUS_PATH) throw new Error(`unexpected GET ${path}`);
      if (doubleClosed && !heldOne) {
        heldOne = true;
        return new Promise((resolve) => {
          answerDoublesRead = () => resolve(api.status);
        });
      }
      return api.status;
    });
    const view = renderTasks();
    const offer = await screen.findByTestId(OFFER_TEST_ID);
    await act(async () => {});
    fireEvent.click(offer);
    await waitFor(() => expect(heldOne).toBe(true));
    rerenderAs(view, { _id: "member-2", access_token: "member-2-token" });
    await act(async () => {});
    rerenderAs(view, { _id: "member-1", access_token: "test-token" });
    await waitFor(() => expect(screen.getByLabelText(DAILY_CARD).getAttribute("aria-disabled")).not.toBe("true"));
    fireEvent.click(screen.getByLabelText(DAILY_CARD));
    await waitFor(() => expect(ads.client.show).toHaveBeenCalledTimes(2));
    expect(screen.getByLabelText(DAILY_CARD).getAttribute("aria-disabled")).toBe("true");
    // The double's read answers, its bonus paid, while the daily ad still plays.
    api.status = { ...api.status, lastGrantAt: new Date().toISOString(), double: { maxPoints: 50, offers: [] } };
    await act(async () => answerDoublesRead());
    for (let tick = 0; tick < 10; tick += 1) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    }
    expect(screen.getByLabelText(DAILY_CARD).getAttribute("aria-disabled")).toBe("true");
    // The daily ad ends and frees the card itself.
    await act(async () => endDailyAd());
    await waitFor(() => expect(screen.getByLabelText(DAILY_CARD).getAttribute("aria-disabled")).not.toBe("true"));
  });

  it("has Thai and Vietnamese copy for the offer", () => {
    const english = "Watch an ad to double it (+{points})";
    for (const locale of ["th", "vi"] as const) {
      const translated = translateCopy(english, locale);
      expect(translated).not.toBe(english);
      expect(translated).toContain("{points}");
    }
  });
});
