import { createElement, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * PR #5850 review, round 1 (M1 and L2). The Quest board said "empty" or "failed"
 * only when the BOARD read answered. With no quest id the board's address is the
 * open quest's window, and when that read failed (offline, an API outage) or found
 * no open quest, the board reported "loading" for ever: the 8 Nov blank page again,
 * with no Try again. These run the real window, board and rank hooks against a fake
 * API, so the status mapping itself is under test, not a stand-in for it.
 */

vi.hoisted(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "appTextRules,guideQuest";
});

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
vi.mock("expo-constants", () => ({
  default: { expoConfig: { android: { versionCode: 1 }, ios: { buildNumber: "1" }, version: "1.0.0" } },
}));
vi.mock("@mobile/api/questTaskAnalytics", () => ({ recordQuestTaskActivity: vi.fn(async () => false) }));
vi.mock("@mobile/lib/clipboard", () => ({ copyToClipboard: vi.fn(async () => true) }));
vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return { ...actual, useWindowDimensions: () => ({ fontScale: 1, height: 812, scale: 2, width: 375 }) };
});

/** The fake API: each read answers what the test set. */
const api = vi.hoisted(() => ({
  get: vi.fn(),
  questOpen: (() => Promise.resolve([])) as () => Promise<unknown>,
}));
vi.mock("@mobile/api/sharedClient", () => ({
  getSharedMobileApiClient: vi.fn(async () => ({
    get: api.get,
    patch: vi.fn(async () => ({})),
    post: vi.fn(async () => ({})),
  })),
}));

/** The sign-in guard's answer; the session snapshot itself stays real. */
const auth = vi.hoisted(() => ({ isAuthed: false, ready: true }));
vi.mock("@mobile/auth/useAuthGuardSession", () => ({ useAuthGuardSession: () => auth }));

vi.mock("@mobile/config/env", async () => {
  const actual = await vi.importActual<typeof import("@mobile/config/env")>("@mobile/config/env");
  return {
    ...actual,
    getMobileEnv: () => ({ ...actual.getMobileEnv(), accountDataSource: "backend", apiUrl: "https://api.test" }),
  };
});

const { ToastProvider } = await import("@mobile/components/Toast");
const { QuestGuidePage } = await import("@mobile/screens/guide/quest/QuestGuide");
const { translateCopy } = await import("@mobile/i18n/messages");
const { useMyQuestRank, useQuestLeaderboard } = await import("@mobile/quest/questRankResource");
const { mobileSessionStorageKey } = await import("@mobile/auth/session");
const { resetMobileSessionSnapshotCacheForTests } = await import("@mobile/auth/mobileSessionSnapshotCache");

const QUEST_ID = "6a43f952106c296bf96389be";
const MEMBER_ID = "68701fc66e498fea442c9e10";
// November 2026, as /point/get-quest-open answers it.
const NOVEMBER = { _id: QUEST_ID, end_date: "2026-11-30T00:00:00.000Z", start_date: "2026-11-01T00:00:00.000Z" };
// The same quest on tracked-pending live scoring: a signed-in member reads the board through the private bundle.
const NOVEMBER_LIVE = {
  ...NOVEMBER,
  scoring: {
    arrival_grace_end_at: "2026-12-07T17:00:00.000Z",
    frozen_at: null,
    policy: "tracked_pending_v1",
    projection_version: 1,
    state: "live",
    window_end_exclusive_at: "2026-11-30T17:00:00.000Z",
    window_start_at: "2026-10-31T17:00:00.000Z",
  },
};
const BOARD = [{ point: 1590, user_id: "69701fc66e498fea442c9e17", username: "Layla Lai" }];

const FAILED = "We couldn’t load the live Quest ranking.";
const EMPTY = "No points recorded in this Quest yet.";
const NO_QUEST = "No quest is running right now";

const paths = () => api.get.mock.calls.map((call) => String(call[0]));
const questOpenReads = () => paths().filter((path) => path === "/point/get-quest-open").length;

function openQuest() {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0, retry: false } } });
  render(
    createElement(
      QueryClientProvider,
      { client },
      createElement(ToastProvider, {}, createElement(QuestGuidePage, { liveRefreshActive: false })),
    ),
  );
}

function storeSession(session: Record<string, string> | null) {
  if (session) window.localStorage.setItem(mobileSessionStorageKey, JSON.stringify(session));
  else window.localStorage.removeItem(mobileSessionStorageKey);
}

beforeEach(() => {
  api.get.mockReset();
  api.get.mockImplementation((path: string) => {
    if (path === "/point/get-quest-open") return api.questOpen();
    if (path === `/point/quest-leaderboard/${QUEST_ID}`) return Promise.resolve(BOARD);
    if (path === `/point/quest-rank/${QUEST_ID}`) return Promise.resolve({ leaderboard: BOARD, my_rank: { rank: 0 } });
    return Promise.resolve([]);
  });
  api.questOpen = () => Promise.resolve([NOVEMBER]);
  auth.isAuthed = false;
  storeSession(null);
  resetMobileSessionSnapshotCacheForTests();
});

afterEach(() => {
  cleanup();
  storeSession(null);
});

describe("Quest board without a quest id: the window read decides what the board says (#5850 review M1)", () => {
  it("window > given the open-quest read failed > then the board says it did not load and Try again reads the window, then the board", async () => {
    api.questOpen = () => Promise.reject(new Error("Network request failed"));
    openQuest();

    const failed = await screen.findByTestId("guide-quest-board-error");
    expect(failed.textContent).toContain(FAILED);
    expect(screen.queryByTestId("guide-quest-board-empty")).toBeNull();
    expect(questOpenReads()).toBe(1);

    // Back online: the retry asks for the window again, and the board follows it.
    api.questOpen = () => Promise.resolve([NOVEMBER]);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(await screen.findByText("Leading now")).toBeTruthy();
    expect(questOpenReads()).toBe(2);
    expect(paths()).toContain(`/point/quest-leaderboard/${QUEST_ID}`);
    expect(screen.queryByTestId("guide-quest-board-error")).toBeNull();
  });

  it("window > given the read answered with no open quest > then the board says no quest is running, offers no retry and claims no empty board", async () => {
    api.questOpen = () => Promise.resolve([]);
    openQuest();

    const none = await screen.findByTestId("guide-quest-board-no-quest");
    expect(none.textContent).toContain(NO_QUEST);
    expect(screen.queryByText(EMPTY)).toBeNull();
    expect(screen.queryByText(FAILED)).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("window > given the read is still on its way > then the board claims nothing yet", async () => {
    api.questOpen = () => new Promise(() => undefined);
    openQuest();

    await screen.findByTestId("guide-quest-my-card");
    await waitFor(() => expect(questOpenReads()).toBe(1));
    expect(screen.queryByTestId("guide-quest-board-error")).toBeNull();
    expect(screen.queryByTestId("guide-quest-board-no-quest")).toBeNull();
    expect(screen.queryByTestId("guide-quest-board-empty")).toBeNull();
  });

  it("copy > given a Thai or Vietnamese member > then the no-quest line reads in their language (the quest list's reviewed words)", () => {
    expect(translateCopy(NO_QUEST, "th")).toBe("ตอนนี้ยังไม่มีเควสต์ที่เปิดอยู่");
    expect(translateCopy(NO_QUEST, "vi")).toBe("Hiện chưa có nhiệm vụ nào đang diễn ra");
  });
});

describe("Quest board for a signed-in member whose session snapshot has no identity yet (#5850 review L2)", () => {
  it("session > given the board failed because the snapshot had no identity > then Try again reads the stored session again and the board loads", async () => {
    auth.isAuthed = true;
    // A token that names no account: the private reads refuse to run on it.
    storeSession({ access_token: "opaque-token" });
    resetMobileSessionSnapshotCacheForTests();
    api.questOpen = () => Promise.resolve([NOVEMBER_LIVE]);
    openQuest();

    await screen.findByTestId("guide-quest-board-error");
    expect(paths().some((path) => path.startsWith("/point/quest-rank/"))).toBe(false);

    // The stored session now carries the member (a sign-in finished writing it).
    storeSession({ _id: MEMBER_ID, access_token: "member-token" });
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(await screen.findByText("Leading now")).toBeTruthy();
    expect(paths()).toContain(`/point/quest-rank/${QUEST_ID}`);
  });
});

describe("Quest rank and board hooks: no window is not 'loading for ever' (#5850 review M1, the class)", () => {
  function wrapper({ children }: { children: ReactNode }) {
    const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0, retry: false } } });
    return createElement(QueryClientProvider, { client }, children);
  }

  beforeEach(() => {
    auth.isAuthed = true;
    storeSession({ _id: MEMBER_ID, access_token: "member-token" });
    resetMobileSessionSnapshotCacheForTests();
  });

  it.each([
    ["error", "error"],
    ["ready", "no-quest"],
    ["loading", "loading"],
  ] as const)("hooks > given the window read is %s and no quest id > then My rank and the board both report %s", (windowStatus, expected) => {
    const retryWindow = vi.fn(async () => undefined);
    const windowRead = { retry: retryWindow, status: windowStatus };
    const { result } = renderHook(
      () => ({ board: useQuestLeaderboard(null, { windowRead }), rank: useMyQuestRank(null, { windowRead }) }),
      { wrapper },
    );

    expect(result.current.board.status).toBe(expected);
    expect(result.current.rank.status).toBe(expected);
    void result.current.board.retry();
    void result.current.rank.retry();
    expect(retryWindow).toHaveBeenCalledTimes(2);
    expect(api.get).not.toHaveBeenCalled();
  });

  it("hooks > given a caller that passes no window read > then a missing window still reads as loading, exactly as before", () => {
    const { result } = renderHook(() => ({ board: useQuestLeaderboard(null), rank: useMyQuestRank(null) }), { wrapper });

    expect(result.current.board.status).toBe("loading");
    expect(result.current.rank.status).toBe("loading");
  });
});
