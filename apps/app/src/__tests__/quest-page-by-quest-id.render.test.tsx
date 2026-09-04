import { createElement, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  useMyQuestRank,
  useQuestLeaderboard,
  useQuestWindow,
} from "@mobile/quest/questRankResource";
import { useQuestTaskCatalog } from "@mobile/quest/questTaskResource";

/**
 * The quest page, told which quest it is showing.
 *
 * Every quest shares this page. Without the id it asks for "the quest that is
 * open", which the server pins to GoGoQuest — so a sponsor quest opened from
 * the chooser would render the monthly campaign's window, tasks and board under
 * its own banner, and look entirely convincing doing it. These prove each read
 * changes address when a quest is named.
 */
const mocks = vi.hoisted(() => ({
  get: vi.fn(),
}));

vi.mock("@mobile/api/sharedClient", () => ({
  getSharedMobileApiClient: vi.fn(async () => ({ get: mocks.get })),
}));

vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => ({ isAuthed: true, ready: true }),
}));

vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => ({
    _id: "68701fc66e498fea442c9e10",
    access_token: "token",
  }),
}));

vi.mock("@mobile/i18n/LocaleProvider", () => ({
  useLocale: () => ({ locale: "en" }),
}));

vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({
    accountDataSource: "backend",
    apiUrl: "https://api.test",
  }),
}));

const QUEST_ID = "69701fc66e498fea442c9e99";

const liveQuests = [
  {
    _id: "6a78a0fa0b79a708a080111b",
    start_date: "2026-08-16T00:00:00.000Z",
    end_date: "2026-09-15T00:00:00.000Z",
    banner_en: "ggq-en.png",
  },
  {
    _id: QUEST_ID,
    quest_type: "sponsor",
    start_date: "2026-09-02T00:00:00.000Z",
    end_date: "2026-09-12T00:00:00.000Z",
    banner_en: "sponsor-en.png",
  },
];

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return createElement(QueryClientProvider, { client }, children);
}

const paths = () => mocks.get.mock.calls.map((call) => String(call[0]));

beforeEach(() => {
  mocks.get.mockReset();
});

describe("the quest page, addressed by quest id", () => {
  it("given a quest id > then the window comes from the live list, not from the pinned open quest", async () => {
    mocks.get.mockResolvedValue(liveQuests);

    const { result } = renderHook(() => useQuestWindow({ questId: QUEST_ID }), {
      wrapper,
    });

    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current.window?.startPath).toBe("2026-09-02");
    expect(result.current.window?.bannerEn).toBe("sponsor-en.png");
    expect(paths()).toEqual(["/point/quests-live"]);
    expect(paths().join()).not.toContain("get-quest-open");
  });

  it("given no quest id > then the window still comes from the open quest, exactly as before", async () => {
    // Every entry point that predates the chooser depends on this staying put.
    mocks.get.mockResolvedValue([liveQuests[0]]);

    const { result } = renderHook(() => useQuestWindow(), { wrapper });

    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(paths()).toEqual(["/point/get-quest-open"]);
  });

  it("given a quest id > then the leaderboard is that quest's own", async () => {
    mocks.get.mockResolvedValue({ leaderboard: [], my_rank: { rank: 0 } });

    renderHook(() => useQuestLeaderboard(null, { questId: QUEST_ID }), {
      wrapper,
    });

    await waitFor(() => expect(mocks.get).toHaveBeenCalled());
    expect(paths()[0]).toBe(`/point/quest-leaderboard/${QUEST_ID}`);
  });

  it("given the reserved leaderboard path segment > then the board is the live quest, never /point/quest-leaderboard/leaderboard", async () => {
    const liveQuestId = "6007b9532f1833859a76be24";
    mocks.get.mockResolvedValue([]);

    renderHook(
      () =>
        useQuestLeaderboard(
          {
            startPath: "2026-09-01",
            endPath: "2026-09-30",
            questId: liveQuestId,
          },
          { questId: "leaderboard" },
        ),
      { wrapper },
    );

    await waitFor(() => expect(mocks.get).toHaveBeenCalled());
    expect(paths()[0]).toBe(`/point/quest-leaderboard/${liveQuestId}`);
    expect(paths().join("\n")).not.toContain(
      "/point/quest-leaderboard/leaderboard",
    );
  });

  it("given the reserved leaderboard path segment > then the window is the open quest, not a named miss", async () => {
    const liveQuestId = "6007b9532f1833859a76be24";
    mocks.get.mockResolvedValue({
      _id: liveQuestId,
      start_date: "2026-08-31T18:09:00.000Z",
      end_date: "2026-09-30T16:59:00.000Z",
    });

    const { result } = renderHook(
      () => useQuestWindow({ questId: "leaderboard" }),
      { wrapper },
    );

    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(paths()).toEqual(["/point/get-quest-open"]);
    expect(result.current.window?.questId).toBe(liveQuestId);
  });

  it("given a quest id > then my place comes from that quest's board", async () => {
    mocks.get.mockResolvedValue({
      leaderboard: [],
      my_rank: { rank: 4, point: 120 },
    });

    const { result } = renderHook(
      () => useMyQuestRank(null, { questId: QUEST_ID }),
      { wrapper },
    );

    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(paths()[0]).toBe(`/point/quest-rank/${QUEST_ID}`);
    expect(result.current.data.rankValue).toBe("4th");
  });

  it("given a quest id > then the task list is that quest's own", async () => {
    mocks.get.mockResolvedValue({
      quest_id: QUEST_ID,
      config_revision: 1,
      catalog_source: "canonical",
      tasks: [],
    });

    renderHook(() => useQuestTaskCatalog(QUEST_ID), { wrapper });

    await waitFor(() => expect(mocks.get).toHaveBeenCalled());
    expect(paths()[0]).toBe(`/point/quest-task-catalog/${QUEST_ID}`);
  });

  it("given no quest id > then the task list is still the open quest's", async () => {
    mocks.get.mockResolvedValue({
      quest_id: "any",
      config_revision: 1,
      catalog_source: "canonical",
      tasks: [],
    });

    renderHook(() => useQuestTaskCatalog(), { wrapper });

    await waitFor(() => expect(mocks.get).toHaveBeenCalled());
    expect(paths()[0]).toBe("/point/quest-task-catalog");
  });
});
