import { createElement, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  QUEST_LIVE_REFRESH_INTERVAL_MS,
  useMyQuestRank,
  useQuestLeaderboard,
  type QuestScoring,
  type QuestWindow,
} from "@mobile/quest/questRankResource";

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  session: null as {
    _id?: string;
    access_token?: string;
  } | null,
}));

vi.mock("@mobile/api/sharedClient", () => ({
  getSharedMobileApiClient: vi.fn(async () => ({ get: mocks.get })),
}));

vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => ({ isAuthed: true, ready: true }),
}));

vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => mocks.session,
}));

vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({
    accountDataSource: "backend",
    apiUrl: "https://api.test",
  }),
}));

const scoring: QuestScoring = {
  policy: "tracked_pending_v1",
  state: "live",
  projectionVersion: 1,
  windowStartAt: "2026-06-30T17:00:00.000Z",
  windowEndExclusiveAt: "2026-07-31T17:00:00.000Z",
  arrivalGraceEndAt: "2026-08-07T17:00:00.000Z",
  frozenAt: null,
};

const window: QuestWindow = {
  startPath: "2026-07-01",
  endPath: "2026-07-31",
  scoring,
};

const bundle = {
  leaderboard: [
    {
      _id: "69701fc66e498fea442c9e17",
      user_id: "69701fc66e498fea442c9e17",
      username: "me",
      point: 100,
    },
  ],
  my_rank: {
    _id: "69701fc66e498fea442c9e17",
    user_id: "69701fc66e498fea442c9e17",
    username: "me",
    point: 100,
    rank: 1,
  },
};

describe("Quest live rank request budget", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-28T05:00:00.000Z"));
    mocks.get.mockReset();
    mocks.session = {
      _id: "69701fc66e498fea442c9e17",
      access_token: "test-token",
    };
    mocks.get.mockResolvedValue(bundle);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("shares one request for leaderboard and My Rank across polling and foreground refresh", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: queryClient }, children);
    const hook = renderHook(
      ({ active }: { active: boolean }) => ({
        leaderboard: useQuestLeaderboard(window, { active, scoring }),
        myRank: useMyQuestRank(window, { active, scoring }),
      }),
      { initialProps: { active: true }, wrapper },
    );

    try {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(mocks.get).toHaveBeenCalledTimes(1);
      expect(mocks.get).toHaveBeenLastCalledWith(
        "/point/quest-live-rank/2026-07-01/2026-07-31",
        {
          expectedSessionIdentity: {
            accessToken: "test-token",
            accountId: "69701fc66e498fea442c9e17",
          },
        },
      );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(QUEST_LIVE_REFRESH_INTERVAL_MS);
      });
      expect(mocks.get).toHaveBeenCalledTimes(2);

      hook.rerender({ active: false });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_000);
      });
      hook.rerender({ active: true });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(mocks.get).toHaveBeenCalledTimes(3);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(
          QUEST_LIVE_REFRESH_INTERVAL_MS - 2_001,
        );
      });
      expect(mocks.get).toHaveBeenCalledTimes(3);
    } finally {
      hook.unmount();
      queryClient.clear();
    }
  });

  it("waits for session hydration and never shares private rank data through an anonymous key", async () => {
    mocks.session = null;
    mocks.get.mockImplementation(async () => {
      const userId = mocks.session?._id ?? "unexpected";
      return {
        leaderboard: [
          {
            _id: userId,
            user_id: userId,
            username: userId,
            point: userId === "user-b" ? 200 : 100,
          },
        ],
        my_rank: {
          _id: userId,
          user_id: userId,
          username: userId,
          point: userId === "user-b" ? 200 : 100,
          rank: 1,
        },
      };
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: queryClient }, children);
    const hook = renderHook(
      ({ active }: { active: boolean }) => ({
        leaderboard: useQuestLeaderboard(window, { active, scoring }),
        myRank: useMyQuestRank(window, { active, scoring }),
      }),
      { initialProps: { active: true }, wrapper },
    );

    try {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(mocks.get).not.toHaveBeenCalled();
      expect(hook.result.current.leaderboard.status).toBe("loading");
      expect(hook.result.current.myRank.status).toBe("loading");

      mocks.session = { _id: "user-a", access_token: "token-a" };
      hook.rerender({ active: true });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(mocks.get).toHaveBeenCalledTimes(1);
      expect(hook.result.current.myRank.data.pointsValue).toBe("100");

      mocks.session = null;
      hook.rerender({ active: true });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(mocks.get).toHaveBeenCalledTimes(1);
      expect(hook.result.current.myRank.status).toBe("loading");

      mocks.session = { _id: "user-b", access_token: "token-b" };
      hook.rerender({ active: true });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(mocks.get).toHaveBeenCalledTimes(2);
      expect(hook.result.current.myRank.data.pointsValue).toBe("200");
      expect(mocks.get).toHaveBeenNthCalledWith(
        1,
        "/point/quest-live-rank/2026-07-01/2026-07-31",
        {
          expectedSessionIdentity: {
            accessToken: "token-a",
            accountId: "user-a",
          },
        },
      );
      expect(mocks.get).toHaveBeenNthCalledWith(
        2,
        "/point/quest-live-rank/2026-07-01/2026-07-31",
        {
          expectedSessionIdentity: {
            accessToken: "token-b",
            accountId: "user-b",
          },
        },
      );

      const liveRankKeys = queryClient
        .getQueryCache()
        .findAll({ queryKey: ["quest-live-rank"] })
        .map((query) => query.queryKey);
      expect(liveRankKeys).toContainEqual([
        "quest-live-rank",
        "https://api.test",
        "2026-07-01",
        "2026-07-31",
        "user-a",
      ]);
      expect(liveRankKeys).toContainEqual([
        "quest-live-rank",
        "https://api.test",
        "2026-07-01",
        "2026-07-31",
        "user-b",
      ]);
      expect(liveRankKeys.some((key) => key.includes("anon"))).toBe(false);
    } finally {
      hook.unmount();
      queryClient.clear();
    }
  });

  it("surfaces an invalid token-only session without fetching or exposing the bearer token", async () => {
    mocks.session = { access_token: "opaque-secret-token" };
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: queryClient }, children);
    const hook = renderHook(
      () => ({
        leaderboard: useQuestLeaderboard(window, { active: true, scoring }),
        myRank: useMyQuestRank(window, { active: true, scoring }),
      }),
      { wrapper },
    );

    try {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(mocks.get).not.toHaveBeenCalled();
      expect(hook.result.current.leaderboard.status).toBe("error");
      expect(hook.result.current.myRank.status).toBe("error");
      const queryKeys = queryClient
        .getQueryCache()
        .findAll()
        .map((query) => query.queryKey);
      expect(JSON.stringify(queryKeys)).not.toContain("opaque-secret-token");
    } finally {
      hook.unmount();
      queryClient.clear();
    }
  });
});
