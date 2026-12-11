import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createEvent, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { router } from "expo-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * #4000: on the Quest tab the dark "Watch ads" card went back to
 * Home. It now plays the same rewarded ad as Home's Daily Bonus, and shows only
 * when an ad can really run. Home's Daily Bonus is pinned here too, so the
 * shared play flow is proven on both surfaces.
 */

const ads = vi.hoisted(() => ({
  client: {
    supportsRewardedAd: true,
    /** True only in the web build's client (web option A): the slot points to the app stores. */
    storeAppOnly: false as boolean,
    configure: vi.fn(async () => undefined),
    load: vi.fn(async () => undefined),
    show: vi.fn(async () => ({ outcome: "rewarded" as const, grantId: "grant-1" })),
  },
}));

const api = vi.hoisted(() => ({
  status: { remainingToday: 3, dailyCap: 5, lastGrantAt: null } as {
    remainingToday: number;
    dailyCap: number;
    lastGrantAt: string | null;
    pointsPerAd?: number;
    earnedPoints?: number;
  },
  statusError: null as unknown,
  permitError: null as unknown,
  get: vi.fn(),
  post: vi.fn(),
}));

const auth = vi.hoisted(() => ({
  session: { _id: "member-1", access_token: "test-token" } as Record<string, unknown> | null,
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
import { ToastProvider } from "@mobile/components/Toast";
import { translateCopy } from "@mobile/i18n/messages";
import { QuestTasksSheet } from "@mobile/screens/guide/quest/QuestGuideTasks";

const STATUS_PATH = "/ads/rewarded/status";
const PERMIT_PATH = "/ads/rewarded/permit";
const CARD = /^Watch ads, get bonus points/;

function withProviders(child: ReturnType<typeof createElement>) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(createElement(QueryClientProvider, { client: queryClient }, createElement(ToastProvider, {}, child)));
}

function renderQuestTasks() {
  return withProviders(createElement(QuestTasksSheet, { onGo: vi.fn(), sample: false, tasks: [] }));
}

/** Let the status load (and anything it schedules) finish. */
async function settle() {
  await waitFor(() => expect(api.get).toHaveBeenCalledWith(STATUS_PATH, expect.anything()));
  await act(async () => {});
}

let push: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  delete process.env.EXPO_PUBLIC_ENABLE_REWARDED_ADS;
  ads.client.supportsRewardedAd = true;
  ads.client.storeAppOnly = false;
  ads.client.configure.mockClear();
  ads.client.load.mockClear();
  ads.client.show.mockReset();
  ads.client.show.mockImplementation(async () => {
    // The server's SSV callback mints during the ad; the next status sees it.
    api.status = { ...api.status, lastGrantAt: new Date().toISOString(), remainingToday: api.status.remainingToday - 1 };
    return { outcome: "rewarded" as const, grantId: "grant-1" };
  });
  api.status = { remainingToday: 3, dailyCap: 5, lastGrantAt: null };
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
    return { permitId: "permit-1", remainingToday: api.status.remainingToday, expiresAt: new Date(Date.now() + 60_000).toISOString() };
  });
  auth.session = { _id: "member-1", access_token: "test-token" };
  push = vi.spyOn(router, "push");
});

afterEach(() => {
  vi.useRealTimers();
  push.mockRestore();
  delete process.env.EXPO_PUBLIC_ENABLE_REWARDED_ADS;
});

describe("Quest tab > Watch ads card (#4000)", () => {
  it("given ads can run > when the member presses the card > then the rewarded ad plays and nothing routes Home", async () => {
    renderQuestTasks();
    const card = await screen.findByLabelText(CARD);
    await act(async () => {});
    fireEvent.click(card);
    await waitFor(() => expect(ads.client.show).toHaveBeenCalledTimes(1));
    expect(api.post).toHaveBeenCalledWith(PERMIT_PATH, { placementId: "daily_bonus" }, undefined, expect.anything());
    expect(push).not.toHaveBeenCalled();
    // Same toast as Home's Daily Bonus, and the count follows the server.
    const toast = await screen.findByTestId("toast-pill");
    expect(within(toast).getByText("Bonus points added")).toBeTruthy();
    expect(within(toast).getByText("2 left today")).toBeTruthy();
    expect(await screen.findByLabelText("Watch ads, get bonus points, 2 left today")).toBeTruthy();
  });

  it("given the server's ad points total > then the pill shows the member's bonus points, and it grows once an ad lands", async () => {
    api.status = { remainingToday: 3, dailyCap: 5, lastGrantAt: null, pointsPerAd: 10, earnedPoints: 1230 };
    ads.client.show.mockImplementation(async () => {
      api.status = {
        ...api.status,
        lastGrantAt: new Date().toISOString(),
        remainingToday: api.status.remainingToday - 1,
        earnedPoints: (api.status.earnedPoints ?? 0) + 10,
      };
      return { outcome: "rewarded" as const, grantId: "grant-1" };
    });
    renderQuestTasks();
    const card = await screen.findByLabelText(CARD);
    expect(await screen.findByText("1,230 bonus points")).toBeTruthy();
    expect(card.textContent).not.toContain("Daily bonus");
    expect(screen.getByLabelText("Watch ads, get bonus points, 1,230 bonus points, 3 left today")).toBeTruthy();
    await act(async () => {});
    fireEvent.click(card);
    expect(await screen.findByText("1,240 bonus points")).toBeTruthy();
    expect(await screen.findByLabelText("Watch ads, get bonus points, 1,240 bonus points, 2 left today")).toBeTruthy();
    // The toast names what one ad paid, as the server says.
    expect(within(screen.getByTestId("toast-pill")).getByText("+10 bonus points added")).toBeTruthy();
  });

  it("given the ad paid less than today's rate (the rate changed) > then the toast names what the total grew by", async () => {
    api.status = { remainingToday: 3, dailyCap: 5, lastGrantAt: null, pointsPerAd: 10, earnedPoints: 30 };
    ads.client.show.mockImplementation(async () => {
      api.status = { ...api.status, lastGrantAt: new Date().toISOString(), remainingToday: 2, earnedPoints: 31 };
      return { outcome: "rewarded" as const, grantId: "grant-1" };
    });
    renderQuestTasks();
    const card = await screen.findByLabelText(CARD);
    await act(async () => {});
    fireEvent.click(card);
    expect(within(await screen.findByTestId("toast-pill")).getByText("+1 bonus point added")).toBeTruthy();
  });

  it("given the server confirms a moment after the ad closes > then the card says it is checking, and the toast says the points were added", async () => {
    api.status = { remainingToday: 3, dailyCap: 5, lastGrantAt: null, pointsPerAd: 10, earnedPoints: 30 };
    let afterAd = false;
    let readsAfterAd = 0;
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    ads.client.show.mockImplementation(async () => {
      afterAd = true;
      return { outcome: "rewarded" as const, grantId: "grant-1" };
    });
    api.get.mockImplementation(async (path: string) => {
      if (path !== STATUS_PATH) throw new Error(`unexpected GET ${path}`);
      if (!afterAd) return api.status;
      readsAfterAd += 1;
      if (readsAfterAd === 1) {
        // AdMob's callback has not reached the server yet.
        await held;
        return api.status;
      }
      return { ...api.status, lastGrantAt: new Date().toISOString(), remainingToday: 2, earnedPoints: 40 };
    });
    renderQuestTasks();
    const card = await screen.findByLabelText(CARD);
    await act(async () => {});
    fireEvent.click(card);
    expect(await screen.findByText("Checking your points…")).toBeTruthy();
    expect(screen.getByLabelText(CARD).getAttribute("aria-disabled")).toBe("true");
    expect(screen.queryByTestId("toast-pill")).toBeNull();
    await act(async () => release());
    const toast = await screen.findByTestId("toast-pill");
    expect(within(toast).getByText("+10 bonus points added")).toBeTruthy();
    expect(within(toast).getByText("2 left today")).toBeTruthy();
    expect(await screen.findByLabelText("Watch ads, get bonus points, 40 bonus points, 2 left today")).toBeTruthy();
    expect(screen.queryByText("Checking your points…")).toBeNull();
  });

  it("given the points land between the last check and the card's refresh > then the toast says they were added, and nothing re-checks", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    api.status = { remainingToday: 3, dailyCap: 5, lastGrantAt: null, pointsPerAd: 10, earnedPoints: 30 };
    let afterAd = false;
    let readsAfterAd = 0;
    ads.client.show.mockImplementation(async () => {
      afterAd = true;
      return { outcome: "rewarded" as const, grantId: "grant-1" };
    });
    api.get.mockImplementation(async (path: string) => {
      if (path !== STATUS_PATH) throw new Error(`unexpected GET ${path}`);
      if (!afterAd) return api.status;
      readsAfterAd += 1;
      // The first read and the three re-reads see nothing; the card's refresh right after them sees the grant.
      if (readsAfterAd <= 4) return api.status;
      return { ...api.status, lastGrantAt: new Date().toISOString(), remainingToday: 2, earnedPoints: 40 };
    });
    renderQuestTasks();
    const card = await screen.findByLabelText(CARD);
    await act(async () => {});
    fireEvent.click(card);
    const toast = await screen.findByTestId("toast-pill");
    expect(within(toast).getByText("+10 bonus points added")).toBeTruthy();
    expect(screen.queryByText("Still checking your bonus points")).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50_000);
    });
    expect(readsAfterAd).toBe(5);
  });

  it("given the server has not confirmed when the checks end > then the toast says it is still checking, and a later quiet re-check that finds the points says they were added", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    api.status = { remainingToday: 3, dailyCap: 5, lastGrantAt: null, pointsPerAd: 10, earnedPoints: 30 };
    ads.client.show.mockImplementation(async () => ({ outcome: "rewarded" as const, grantId: "grant-1" }));
    renderQuestTasks();
    const card = await screen.findByLabelText(CARD);
    await act(async () => {});
    fireEvent.click(card);
    const pending = await screen.findByTestId("toast-pill");
    expect(within(pending).getByText("Still checking your bonus points")).toBeTruthy();
    expect(within(pending).getByText("Your total updates once the ad is confirmed.")).toBeTruthy();
    expect(screen.queryByText(/added/)).toBeNull();
    // AdMob's callback lands later; the next quiet re-check sees the grant.
    api.status = { ...api.status, lastGrantAt: new Date().toISOString(), remainingToday: 2, earnedPoints: 40 };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    const added = await screen.findByTestId("toast-pill");
    expect(within(added).getByText("+10 bonus points added")).toBeTruthy();
    expect(screen.getByLabelText("Watch ads, get bonus points, 40 bonus points, 2 left today")).toBeTruthy();
  });

  it("given the late re-check finds the points > then it names what the total grew by, not today's rate", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    api.status = { remainingToday: 3, dailyCap: 5, lastGrantAt: null, pointsPerAd: 10, earnedPoints: 30 };
    ads.client.show.mockImplementation(async () => ({ outcome: "rewarded" as const, grantId: "grant-1" }));
    renderQuestTasks();
    const card = await screen.findByLabelText(CARD);
    await act(async () => {});
    fireEvent.click(card);
    expect(await screen.findByText("Still checking your bonus points")).toBeTruthy();
    api.status = { ...api.status, lastGrantAt: new Date().toISOString(), remainingToday: 2, earnedPoints: 31 };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    expect(within(await screen.findByTestId("toast-pill")).getByText("+1 bonus point added")).toBeTruthy();
  });

  it("given a slow quiet re-check that answers after a newer ad's refresh > then its older numbers never replace the newer ones", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    api.status = { remainingToday: 3, dailyCap: 5, lastGrantAt: null, pointsPerAd: 10, earnedPoints: 30 };
    // The first ad's callback never reaches the server; the second ad pays during the ad.
    ads.client.show.mockImplementationOnce(async () => ({ outcome: "rewarded" as const, grantId: "grant-1" }));
    ads.client.show.mockImplementationOnce(async () => {
      api.status = { ...api.status, lastGrantAt: new Date().toISOString(), remainingToday: 2, earnedPoints: 40 };
      return { outcome: "rewarded" as const, grantId: "grant-2" };
    });
    let holdNext = false;
    let release: () => void = () => undefined;
    api.get.mockImplementation(async (path: string) => {
      if (path !== STATUS_PATH) throw new Error(`unexpected GET ${path}`);
      const answer = api.status;
      if (holdNext) {
        holdNext = false;
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      }
      return answer;
    });
    renderQuestTasks();
    const card = await screen.findByLabelText(CARD);
    await act(async () => {});
    fireEvent.click(card);
    expect(await screen.findByText("Still checking your bonus points")).toBeTruthy();
    // The 15 s quiet re-check starts, and its answer is slow.
    holdNext = true;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    expect(holdNext).toBe(false);
    // Another ad pays meanwhile, and the card shows its numbers.
    fireEvent.click(screen.getByLabelText(CARD));
    expect(await screen.findByLabelText("Watch ads, get bonus points, 40 bonus points, 2 left today")).toBeTruthy();
    // The slow re-check answers last, with what the server said before that ad.
    await act(async () => release());
    await act(async () => {});
    expect(screen.getByLabelText("Watch ads, get bonus points, 40 bonus points, 2 left today")).toBeTruthy();
  });

  it("given Home's ad is still unconfirmed > when the member then watches one here > then only this play says points were added, never Home's late re-check too", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    api.status = { remainingToday: 3, dailyCap: 5, lastGrantAt: null, pointsPerAd: 10, earnedPoints: 30 };
    // Home's ad: AdMob's callback never reaches the server.
    ads.client.show.mockImplementationOnce(async () => ({ outcome: "rewarded" as const, grantId: "grant-1" }));
    // This card's ad pays during the ad, and the bonus total grows.
    ads.client.show.mockImplementationOnce(async () => {
      api.status = { ...api.status, lastGrantAt: new Date().toISOString(), remainingToday: 2, earnedPoints: 40 };
      return { outcome: "rewarded" as const, grantId: "grant-2" };
    });
    withProviders(
      createElement(
        "div",
        {},
        createElement(DailyBonusSection, { client: ads.client, enabled: true }),
        createElement(QuestTasksSheet, { onGo: vi.fn(), sample: false, tasks: [] }),
      ),
    );
    const card = await screen.findByLabelText(CARD);
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Watch now" }));
    expect(await screen.findByText("Still checking your bonus points")).toBeTruthy();
    fireEvent.click(card);
    expect(await screen.findByText("+10 bonus points added")).toBeTruthy();
    // That toast goes after 6 s; Home's first quiet re-check runs at 15 s.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(16_000);
    });
    expect(screen.queryByText("+10 bonus points added")).toBeNull();
  });

  it("given a token refresh while an ad is unconfirmed > then the quiet re-check still runs and says when the points land", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    api.status = { remainingToday: 3, dailyCap: 5, lastGrantAt: null, pointsPerAd: 10, earnedPoints: 30 };
    ads.client.show.mockImplementation(async () => ({ outcome: "rewarded" as const, grantId: "grant-1" }));
    const view = renderQuestTasks();
    const card = await screen.findByLabelText(CARD);
    await act(async () => {});
    fireEvent.click(card);
    expect(await screen.findByText("Still checking your bonus points")).toBeTruthy();
    auth.session = { _id: "member-1", access_token: "refreshed-token" };
    view.rerender(
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(ToastProvider, {}, createElement(QuestTasksSheet, { onGo: vi.fn(), sample: false, tasks: [] })),
      ),
    );
    await act(async () => {});
    api.status = { ...api.status, lastGrantAt: new Date().toISOString(), remainingToday: 2, earnedPoints: 40 };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    expect(within(await screen.findByTestId("toast-pill")).getByText("+10 bonus points added")).toBeTruthy();
  });

  it("given another member signs in while an ad is being confirmed > then their card is not left checking, and a press plays their ad", async () => {
    api.status = { remainingToday: 3, dailyCap: 5, lastGrantAt: null, pointsPerAd: 10, earnedPoints: 30 };
    let afterAd = false;
    ads.client.show.mockImplementation(async () => {
      afterAd = true;
      return { outcome: "rewarded" as const, grantId: "grant-1" };
    });
    // The first member's read after the ad never answers.
    api.get.mockImplementation(async (path: string) => {
      if (path !== STATUS_PATH) throw new Error(`unexpected GET ${path}`);
      if (afterAd && auth.session?._id === "member-1") return new Promise(() => undefined);
      return api.status;
    });
    const view = renderQuestTasks();
    const card = await screen.findByLabelText(CARD);
    await act(async () => {});
    fireEvent.click(card);
    expect(await screen.findByText("Checking your points…")).toBeTruthy();
    auth.session = { _id: "member-2", access_token: "member-2-token" };
    view.rerender(
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(ToastProvider, {}, createElement(QuestTasksSheet, { onGo: vi.fn(), sample: false, tasks: [] })),
      ),
    );
    await act(async () => {});
    await waitFor(() => expect(screen.queryByText("Checking your points…")).toBeNull());
    expect(screen.getByLabelText(CARD).getAttribute("aria-disabled")).not.toBe("true");
    // A press starts their ad now, not when the last member's read gives up.
    fireEvent.click(screen.getByLabelText(CARD));
    await waitFor(() => expect(ads.client.show).toHaveBeenCalledTimes(2));
    // Let that play finish, so none of its reads run into the next test.
    await waitFor(() => expect(screen.getByLabelText(CARD).getAttribute("aria-disabled")).not.toBe("true"));
  });

  it("given a member leaves and comes back while their ad is being confirmed > then that older ad never frees the card while their newer ad plays", async () => {
    api.status = { remainingToday: 3, dailyCap: 5, lastGrantAt: null, pointsPerAd: 10, earnedPoints: 30 };
    const rerenderAs = (view: ReturnType<typeof renderQuestTasks>, session: Record<string, unknown>) => {
      auth.session = session;
      view.rerender(
        createElement(
          QueryClientProvider,
          { client: new QueryClient() },
          createElement(ToastProvider, {}, createElement(QuestTasksSheet, { onGo: vi.fn(), sample: false, tasks: [] })),
        ),
      );
    };
    let firstAdClosed = false;
    let answerFirstAdsRead: () => void = () => undefined;
    let endSecondAd: () => void = () => undefined;
    ads.client.show
      .mockImplementationOnce(async () => {
        firstAdClosed = true;
        return { outcome: "rewarded" as const, grantId: "grant-1" };
      })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            endSecondAd = () => resolve({ outcome: "rewarded" as const, grantId: "grant-2" });
          }),
      );
    // The first ad's first read after it closes answers only when the test says so.
    let heldOne = false;
    api.get.mockImplementation(async (path: string) => {
      if (path !== STATUS_PATH) throw new Error(`unexpected GET ${path}`);
      if (firstAdClosed && !heldOne) {
        heldOne = true;
        return new Promise((resolve) => {
          answerFirstAdsRead = () => resolve(api.status);
        });
      }
      return api.status;
    });
    const view = renderQuestTasks();
    fireEvent.click(await screen.findByLabelText(CARD));
    expect(await screen.findByText("Checking your points…")).toBeTruthy();
    rerenderAs(view, { _id: "member-2", access_token: "member-2-token" });
    await waitFor(() => expect(screen.queryByText("Checking your points…")).toBeNull());
    rerenderAs(view, { _id: "member-1", access_token: "test-token" });
    await act(async () => {});
    fireEvent.click(await screen.findByLabelText(CARD));
    await waitFor(() => expect(ads.client.show).toHaveBeenCalledTimes(2));
    expect(screen.getByLabelText(CARD).getAttribute("aria-disabled")).toBe("true");
    // The first ad's read answers, with its points landed, while the second ad still plays.
    api.status = { ...api.status, lastGrantAt: new Date().toISOString(), earnedPoints: 40, remainingToday: 2 };
    await act(async () => answerFirstAdsRead());
    for (let tick = 0; tick < 10; tick += 1) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    }
    expect(screen.getByLabelText(CARD).getAttribute("aria-disabled")).toBe("true");
    // The second ad ends and frees the card itself.
    await act(async () => endSecondAd());
    await waitFor(() => expect(screen.getByLabelText(CARD).getAttribute("aria-disabled")).not.toBe("true"));
  });

  it("given one bonus point > then the pill says it in the singular", async () => {
    api.status = { remainingToday: 3, dailyCap: 5, lastGrantAt: null, pointsPerAd: 1, earnedPoints: 1 };
    renderQuestTasks();
    expect(await screen.findByText("1 bonus point")).toBeTruthy();
  });

  it("given a token refresh for the same member > then the pill keeps the points while the status reloads", async () => {
    api.status = { remainingToday: 3, dailyCap: 5, lastGrantAt: null, pointsPerAd: 10, earnedPoints: 30 };
    const view = renderQuestTasks();
    expect(await screen.findByText("30 bonus points")).toBeTruthy();
    // The next status read never answers, so only the old total can be on screen.
    api.get.mockImplementation(() => new Promise(() => undefined));
    auth.session = { _id: "member-1", access_token: "refreshed-token" };
    view.rerender(
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(ToastProvider, {}, createElement(QuestTasksSheet, { onGo: vi.fn(), sample: false, tasks: [] })),
      ),
    );
    await act(async () => {});
    expect(screen.getByText("30 bonus points")).toBeTruthy();
    expect(screen.queryByText("Daily bonus")).toBeNull();
    // The refresh did read the status again; it just has not answered.
    expect(api.get).toHaveBeenCalledTimes(2);
  });

  it("given another member signs in > then the last member's points never show on their card, even before their status answers", async () => {
    api.status = { remainingToday: 3, dailyCap: 5, lastGrantAt: null, pointsPerAd: 10, earnedPoints: 30 };
    const view = renderQuestTasks();
    expect(await screen.findByText("30 bonus points")).toBeTruthy();
    api.get.mockImplementation(() => new Promise(() => undefined));
    auth.session = { _id: "member-2", access_token: "member-2-token" };
    view.rerender(
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(ToastProvider, {}, createElement(QuestTasksSheet, { onGo: vi.fn(), sample: false, tasks: [] })),
      ),
    );
    await act(async () => {});
    expect(screen.queryByText("30 bonus points")).toBeNull();
    expect(screen.getByText("Daily bonus")).toBeTruthy();
  });

  it("given an older server that sends no total > then the subtitle says how many are left and the pill says Daily bonus, with no invented number", async () => {
    renderQuestTasks();
    expect(await screen.findByText("3 left today")).toBeTruthy();
    const card = screen.getByLabelText(CARD);
    expect(card.textContent).toContain("Daily bonus");
    expect(card.textContent).not.toMatch(/\+\d/);
    expect(card.textContent).not.toMatch(/this month|No limit|Unlimited/);
  });

  it("given none left today > then it says come back tomorrow, is disabled and a press plays nothing", async () => {
    api.status = { remainingToday: 0, dailyCap: 5, lastGrantAt: null };
    renderQuestTasks();
    expect(await screen.findByText("Come back tomorrow")).toBeTruthy();
    const card = screen.getByLabelText(CARD);
    expect(card.getAttribute("aria-disabled")).toBe("true");
    await act(async () => {});
    fireEvent.click(card);
    await act(async () => {});
    expect(api.post).not.toHaveBeenCalled();
    expect(ads.client.show).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
  });

  it("given the build pins rewarded ads off > then there is no card and no status call", async () => {
    process.env.EXPO_PUBLIC_ENABLE_REWARDED_ADS = "0";
    renderQuestTasks();
    expect(await screen.findByText("Invite 1 friend = 50 points")).toBeTruthy();
    await act(async () => {});
    expect(screen.queryByLabelText(CARD)).toBeNull();
    expect(api.get).not.toHaveBeenCalled();
  });

  it("given a platform with no rewarded ads that does not point to the app stores > then there is no card and no status call", async () => {
    ads.client.supportsRewardedAd = false;
    renderQuestTasks();
    expect(await screen.findByText("Invite 1 friend = 50 points")).toBeTruthy();
    await act(async () => {});
    expect(screen.queryByLabelText(CARD)).toBeNull();
    expect(api.get).not.toHaveBeenCalled();
  });

  it("given a signed-out guest > then there is no card", async () => {
    auth.session = null;
    renderQuestTasks();
    expect(await screen.findByText("Invite 1 friend = 50 points")).toBeTruthy();
    await act(async () => {});
    expect(screen.queryByLabelText(CARD)).toBeNull();
    expect(api.get).not.toHaveBeenCalled();
  });

  it("given the server answers 404 (ads off) > then there is no card", async () => {
    api.statusError = new ApiError("Not found", 404);
    renderQuestTasks();
    await settle();
    expect(screen.queryByLabelText(CARD)).toBeNull();
    expect(screen.queryByText("Bonus ads are not available on this build.")).toBeNull();
  });

  it("given the server switches ads off mid-session (404 on press) > then the card goes away", async () => {
    renderQuestTasks();
    const card = await screen.findByLabelText(CARD);
    api.permitError = new ApiError("Not found", 404);
    await act(async () => {});
    fireEvent.click(card);
    await waitFor(() => expect(screen.queryByLabelText(CARD)).toBeNull());
    expect(ads.client.show).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
  });

  it("given the allowance is still loading > then there is no card yet, and it appears once the server answers", async () => {
    let answer: (value: typeof api.status) => void = () => undefined;
    api.get.mockImplementation(
      (path: string) =>
        new Promise((resolve, reject) => {
          if (path !== STATUS_PATH) return reject(new Error(`unexpected GET ${path}`));
          answer = resolve;
        }),
    );
    renderQuestTasks();
    await waitFor(() => expect(api.get).toHaveBeenCalled());
    expect(screen.queryByLabelText(CARD)).toBeNull();
    await act(async () => answer({ remainingToday: 4, dailyCap: 5, lastGrantAt: null }));
    expect(await screen.findByText("4 left today")).toBeTruthy();
  });

  it("given the status cannot load (not a 404) > then there is no card and no toast about an ad nobody saw", async () => {
    api.statusError = new Error("network down");
    renderQuestTasks();
    await settle();
    expect(screen.queryByLabelText(CARD)).toBeNull();
    expect(screen.queryByText("Couldn't play the ad")).toBeNull();
  });

  it("copy > the card's words resolve in Thai and Vietnamese", () => {
    expect(translateCopy("Daily bonus", "th")).toBe("โบนัสรายวัน");
    expect(translateCopy("Daily bonus", "vi")).toBe("Thưởng mỗi ngày");
    expect(translateCopy("Watch ads, get bonus points", "th")).toBe("ดูโฆษณา รับคะแนนโบนัส");
    expect(translateCopy("Watch ads, get bonus points", "vi")).toBe("Xem quảng cáo, nhận điểm thưởng");
    expect(translateCopy("{count} bonus points", "th")).toBe("{count} คะแนนโบนัส");
    expect(translateCopy("{count} bonus points", "vi")).toBe("{count} điểm thưởng");
    expect(translateCopy("1 bonus point", "th")).toBe("1 คะแนนโบนัส");
    expect(translateCopy("1 bonus point", "vi")).toBe("1 điểm thưởng");
    expect(translateCopy("{remaining} left today", "th")).toBe("วันนี้เหลืออีก {remaining} ครั้ง");
    expect(translateCopy("{remaining} left today", "vi")).toBe("Hôm nay còn {remaining} lượt");
    expect(translateCopy("Come back tomorrow", "th")).toBe("กลับมาใหม่พรุ่งนี้");
    expect(translateCopy("Come back tomorrow", "vi")).toBe("Quay lại vào ngày mai");
    expect(translateCopy("Loading ad…", "th")).toBe("กำลังโหลดโฆษณา…");
    expect(translateCopy("Loading ad…", "vi")).toBe("Đang tải quảng cáo…");
    expect(translateCopy("Checking your points…", "th")).toBe("กำลังตรวจสอบคะแนน…");
    expect(translateCopy("Checking your points…", "vi")).toBe("Đang kiểm tra điểm…");
  });
});

/*
 * Web option A (founder, 11 Dec 2026): AdMob plays rewarded ads only in the
 * phone app, so the web build's Watch ads slot says so and links to both app
 * stores. The web build pins EXPO_PUBLIC_ENABLE_REWARDED_ADS to 0, so each test
 * here pins it too: the card must not depend on it. It shows on the phone
 * card's terms otherwise (a signed-in member, the server's numbers), and it
 * plays nothing, asks for no permit and routes nowhere inside the app.
 */
describe("Quest tab > Watch ads on the web build points to the app stores (web option A)", () => {
  const WEB_CARD = "guide-quest-watch-ads-in-app";
  const APP_STORE = "https://apps.apple.com/app/id6795988412";
  const PLAY_STORE = "https://play.google.com/store/apps/details?id=co.gogocash.app";
  let open: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    process.env.EXPO_PUBLIC_ENABLE_REWARDED_ADS = "0";
    ads.client.supportsRewardedAd = false;
    ads.client.storeAppOnly = true;
    api.status = { remainingToday: 3, dailyCap: 5, lastGrantAt: null, pointsPerAd: 10 };
    open = vi.spyOn(window, "open").mockImplementation(() => null);
  });

  afterEach(() => {
    open.mockRestore();
  });

  it("given the server's numbers > then the card says ads play in the app, what one pays and the daily cap, with both stores", async () => {
    renderQuestTasks();
    const card = await screen.findByTestId(WEB_CARD);
    expect(within(card).getByText("Watch ads, get bonus points")).toBeTruthy();
    expect(within(card).getByText("Ads play only in the GoGoCash app. +10 bonus points each time.")).toBeTruthy();
    expect(within(card).getByText("Up to 5 a day")).toBeTruthy();
    expect(within(card).getByRole("link", { name: "Apple Store" })).toBeTruthy();
    expect(within(card).getByRole("link", { name: "Play Store" })).toBeTruthy();
    // Not the phone card: nothing on it plays an ad.
    expect(screen.queryByLabelText(CARD)).toBeNull();
  });

  it("given one bonus point per ad > then the line says it in the singular", async () => {
    api.status = { ...api.status, pointsPerAd: 1 };
    renderQuestTasks();
    const card = await screen.findByTestId(WEB_CARD);
    expect(within(card).getByText("Ads play only in the GoGoCash app. +1 bonus point each time.")).toBeTruthy();
  });

  it("when a store link is pressed > then that store's GoGoCash page opens in a new tab, and no ad, permit or route starts", async () => {
    renderQuestTasks();
    const card = await screen.findByTestId(WEB_CARD);
    fireEvent.click(within(card).getByRole("link", { name: "Apple Store" }));
    expect(open).toHaveBeenLastCalledWith(APP_STORE, "_blank", "noopener,noreferrer");
    fireEvent.click(within(card).getByRole("link", { name: "Play Store" }));
    expect(open).toHaveBeenLastCalledWith(PLAY_STORE, "_blank", "noopener,noreferrer");
    expect(open).toHaveBeenCalledTimes(2);
    expect(api.post).not.toHaveBeenCalled();
    expect(ads.client.configure).not.toHaveBeenCalled();
    expect(ads.client.show).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
  });

  /*
   * #9013 review: a browser opens a focused link on Enter by sending it a
   * click, but only when the link is a real anchor. The pills were divs with
   * role="link", and react-native-web skips onPress on Enter for that role,
   * so Enter did nothing. Each pill is now an anchor to its store's page.
   */
  it("given a keyboard > then each store pill is a real link to its page in a new tab, so Enter opens it, and once", async () => {
    renderQuestTasks();
    const card = await screen.findByTestId(WEB_CARD);
    for (const [name, url] of [
      ["Apple Store", APP_STORE],
      ["Play Store", PLAY_STORE],
    ] as const) {
      const link = within(card).getByRole("link", { name });
      expect(link.tagName).toBe("A");
      expect(link.getAttribute("href")).toBe(url);
      expect(link.getAttribute("target")).toBe("_blank");
      expect(link.getAttribute("rel")).toBe("noopener noreferrer");
      open.mockClear();
      fireEvent.keyDown(link, { key: "Enter" });
      fireEvent.keyUp(link, { key: "Enter" });
      // The key alone opens nothing: the browser's click for it is the one way in.
      expect(open).not.toHaveBeenCalled();
      const click = createEvent.click(link);
      fireEvent(link, click);
      // One tab: ours opens, and the anchor's own navigation is cancelled.
      expect(click.defaultPrevented).toBe(true);
      expect(open).toHaveBeenCalledTimes(1);
      expect(open).toHaveBeenLastCalledWith(url, "_blank", "noopener,noreferrer");
    }
  });

  it("given a signed-out guest > then there is no card and no status call", async () => {
    auth.session = null;
    renderQuestTasks();
    expect(await screen.findByText("Invite 1 friend = 50 points")).toBeTruthy();
    await act(async () => {});
    expect(screen.queryByTestId(WEB_CARD)).toBeNull();
    expect(api.get).not.toHaveBeenCalled();
  });

  it("given the server answers 404 (ads off) > then there is no card", async () => {
    api.statusError = new ApiError("Not found", 404);
    renderQuestTasks();
    await settle();
    expect(screen.queryByTestId(WEB_CARD)).toBeNull();
  });

  it("given the status cannot load (not a 404) > then there is no card", async () => {
    api.statusError = new Error("network down");
    renderQuestTasks();
    await settle();
    expect(screen.queryByTestId(WEB_CARD)).toBeNull();
  });

  it("given an older server that does not say what an ad pays > then there is no card rather than an invented number", async () => {
    api.status = { remainingToday: 3, dailyCap: 5, lastGrantAt: null };
    renderQuestTasks();
    await settle();
    expect(screen.queryByTestId(WEB_CARD)).toBeNull();
  });

  it("copy > the card's words resolve in Thai and Vietnamese", () => {
    expect(translateCopy("Ads play only in the GoGoCash app. +{points} bonus points each time.", "th")).toBe(
      "โฆษณาเล่นได้เฉพาะในแอป GoGoCash +{points} คะแนนโบนัสต่อครั้ง",
    );
    expect(translateCopy("Ads play only in the GoGoCash app. +{points} bonus points each time.", "vi")).toBe(
      "Quảng cáo chỉ phát trong ứng dụng GoGoCash. +{points} điểm thưởng mỗi lần.",
    );
    expect(translateCopy("Ads play only in the GoGoCash app. +1 bonus point each time.", "th")).toBe(
      "โฆษณาเล่นได้เฉพาะในแอป GoGoCash +1 คะแนนโบนัสต่อครั้ง",
    );
    expect(translateCopy("Ads play only in the GoGoCash app. +1 bonus point each time.", "vi")).toBe(
      "Quảng cáo chỉ phát trong ứng dụng GoGoCash. +1 điểm thưởng mỗi lần.",
    );
    expect(translateCopy("Up to {count} a day", "th")).toBe("สูงสุด {count} ครั้งต่อวัน");
    expect(translateCopy("Up to {count} a day", "vi")).toBe("Tối đa {count} lần một ngày");
    expect(translateCopy("Apple Store", "th")).toBe("ไป Apple Store");
    expect(translateCopy("Apple Store", "vi")).toBe("Mở Apple Store");
    expect(translateCopy("Play Store", "th")).toBe("ไป Play Store");
    expect(translateCopy("Play Store", "vi")).toBe("Mở Play Store");
  });
});

describe("Home > Daily Bonus still plays through the shared flow", () => {
  it("given a signed-in member > when Watch now is pressed > then the ad plays, the points are confirmed and the count drops", async () => {
    withProviders(createElement(DailyBonusSection, { client: ads.client, enabled: true }));
    expect(await screen.findByText("3 left today")).toBeTruthy();
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Watch now" }));
    await waitFor(() => expect(ads.client.show).toHaveBeenCalledTimes(1));
    const toast = await screen.findByTestId("toast-pill");
    expect(within(toast).getByText("Bonus points added")).toBeTruthy();
    expect(within(toast).getByText("2 left today")).toBeTruthy();
    expect(within(screen.getByTestId("daily-bonus-card")).getByText("2 left today")).toBeTruthy();
  });

  it("given the status cannot load > then Home still says so in a toast", async () => {
    api.statusError = new Error("network down");
    withProviders(createElement(DailyBonusSection, { client: ads.client, enabled: true }));
    const toast = await screen.findByTestId("toast-pill");
    expect(within(toast).getByText("Couldn't play the ad")).toBeTruthy();
    expect(within(toast).getByText("Please try again in a moment.")).toBeTruthy();
  });

  it("given an unconfirmed ad > then Home's quiet re-checks raise no error toast when they fail, and stop after the last one", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    ads.client.show.mockImplementation(async () => ({ outcome: "rewarded" as const, grantId: "grant-1" }));
    withProviders(createElement(DailyBonusSection, { client: ads.client, enabled: true }));
    expect(await screen.findByText("3 left today")).toBeTruthy();
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Watch now" }));
    expect(await screen.findByText("Still checking your bonus points")).toBeTruthy();
    api.statusError = new Error("network down");
    const readsBefore = api.get.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(45_000);
    });
    expect(api.get.mock.calls.length).toBe(readsBefore + 2);
    expect(screen.queryByText("Couldn't play the ad")).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(api.get.mock.calls.length).toBe(readsBefore + 2);
  });

  it("given the server answers 404 > then Home keeps its card and says ads are not available", async () => {
    api.statusError = new ApiError("Not found", 404);
    withProviders(createElement(DailyBonusSection, { client: ads.client, enabled: true }));
    expect(await screen.findByText("Bonus ads are not available on this build.")).toBeTruthy();
    expect(screen.getByText("Daily Bonus")).toBeTruthy();
  });
});
