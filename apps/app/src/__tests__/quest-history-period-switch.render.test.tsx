import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Regression suite for the reported bug: on /quest/history the "Which period do you want to
// see?" chips only relabelled the section — the ranking rows and My Rank never changed because
// QuestHistoryLeaderboard read static constants and never asked the API for the selected
// window. These tests mount the history view with the /point resource hooks mocked and assert
// (a) which window each hook is asked for and (b) that the rendered numbers follow it.
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

// bus.ts reads expo-constants for super-properties when quest telemetry mounts.
vi.mock("expo-constants", () => ({
  default: {
    expoConfig: {
      version: "1.0.0-test",
      ios: { buildNumber: "1" },
      android: { versionCode: 1 },
    },
  },
}));

vi.mock("@mobile/api/questTaskAnalytics", () => ({
  recordQuestTaskActivity: vi.fn(async () => false),
}));

type WindowLike = { startPath: string; endPath: string } | null;

const captured = vi.hoisted(() => ({
  leaderboard: [] as WindowLike[],
  myRank: [] as WindowLike[],
}));

// The live round window is mocked, so the derived month chips are deterministic
// (June/May/April 2026) regardless of the machine clock.
const ROUND_WINDOW = { startPath: "2026-07-01", endPath: "2026-07-31" };

const ROWS_BY_START: Record<string, Array<{ key: string; name: string; points: string }>> = {
  "2026-07-01": [{ key: "jul", name: "Jul...ery", points: "777" }],
  "2026-06-01": [{ key: "jun", name: "Jun...ess", points: "666" }],
  "2026-05-01": [],
};

const MY_RANK_BY_START: Record<
  string,
  { rankValue: string; pointsValue: string; spendingValue: string; specialTasksValue: string }
> = {
  "2026-07-01": {
    rankValue: "7th",
    pointsValue: "777",
    spendingValue: "700",
    specialTasksValue: "77",
  },
  "2026-06-01": {
    rankValue: "6th",
    pointsValue: "666",
    spendingValue: "600",
    specialTasksValue: "66",
  },
};

const SIGNED_OUT_MY_RANK = {
  rankValue: "-",
  pointsValue: "0",
  spendingValue: "0",
  specialTasksValue: "0",
};

vi.mock("@mobile/quest/questRankResource", () => ({
  QUEST_LEADERBOARD_TOP_N: 5,
  useQuestWindow: () => ({ status: "ready", window: ROUND_WINDOW }),
  useQuestLeaderboard: (window: WindowLike) => {
    captured.leaderboard.push(window);
    return {
      rows: window ? (ROWS_BY_START[window.startPath] ?? []) : [],
      status: "ready",
      usesFixture: false,
    };
  },
  useMyQuestRank: (window: WindowLike) => {
    captured.myRank.push(window);
    return {
      data: window
        ? (MY_RANK_BY_START[window.startPath] ?? SIGNED_OUT_MY_RANK)
        : SIGNED_OUT_MY_RANK,
      status: "ready",
    };
  },
  useMyQuestPointSumMonths: () => ({
    rows: [],
    status: "ready",
  }),
}));

import { CustomerQuestScreen } from "@mobile/screens/CustomerQuestScreen";

function renderHistory() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(CustomerQuestScreen, { history: true }),
    ),
  );
}

const lastLeaderboardWindow = () =>
  captured.leaderboard[captured.leaderboard.length - 1];
const lastMyRankWindow = () => captured.myRank[captured.myRank.length - 1];

beforeEach(() => {
  captured.leaderboard.length = 0;
  captured.myRank.length = 0;
});

describe("quest history period picker (render)", () => {
  it("history leaderboard > given the default selection > then it asks the API for the live round window", () => {
    renderHistory();

    expect(lastLeaderboardWindow()).toEqual(ROUND_WINDOW);
    expect(lastMyRankWindow()).toEqual(ROUND_WINDOW);
    expect(screen.getByText("You are viewing: July 1 – July 31, 2026")).toBeTruthy();
    // "777" is both the round's row points and the My Rank total for that window.
    expect(screen.getAllByText("777").length).toBeGreaterThan(0);
    expect(screen.getByText("7th")).toBeTruthy();
  });

  it("history leaderboard > given a month chip is picked > then the requested window changes to that month", () => {
    renderHistory();
    fireEvent.click(screen.getByText("June 2026"));

    expect(lastLeaderboardWindow()).toEqual({
      startPath: "2026-06-01",
      endPath: "2026-06-30",
    });
    expect(lastMyRankWindow()).toEqual({
      startPath: "2026-06-01",
      endPath: "2026-06-30",
    });
  });

  it("history leaderboard > given a month chip is picked > then the rows and My Rank show that month, not the round", () => {
    renderHistory();
    fireEvent.click(screen.getByText("June 2026"));

    expect(screen.getAllByText("666").length).toBeGreaterThan(0);
    expect(screen.getByText("6th")).toBeTruthy();
    expect(screen.queryByText("777")).toBeNull();
    expect(screen.queryByText("7th")).toBeNull();
    expect(screen.getByText("You are viewing: June 1 – June 30, 2026")).toBeTruthy();
  });

  it("history leaderboard > given the picked month has no ranking > then it says so instead of showing another period's rows", () => {
    renderHistory();
    fireEvent.click(screen.getByText("May 2026"));

    expect(lastLeaderboardWindow()).toEqual({
      startPath: "2026-05-01",
      endPath: "2026-05-31",
    });
    expect(screen.getByText("No ranking recorded for this period.")).toBeTruthy();
    expect(screen.queryByText("777")).toBeNull();
    expect(screen.queryByText("666")).toBeNull();
    // Unranked in the picked month => honest zeros, never the previous period's placement.
    expect(screen.getByText("-")).toBeTruthy();
    expect(screen.queryByText("7th")).toBeNull();
  });
});

// #1864 — the monthly-points and bonuses sections migrate their bare-Text
// empties to the shared CustomerRouteState (embedded, so the sections keep
// their headings and rhythm).
describe("quest history — shared empty states (#1864)", () => {
  it("monthly points > given no real rows > renders the shared empty state with the honest copy", () => {
    renderHistory();
    expect(screen.getByTestId("quest-monthly-empty")).toBeTruthy();
    expect(
      screen.getByText(
        "Once you earn quest points, you will see each month here with a simple bar so you can compare at a glance.",
      ),
    ).toBeTruthy();
  });

  it("bonuses > given no closed-quest rewards endpoint > renders the shared empty state, never fabricated rows", () => {
    renderHistory();
    expect(screen.getByTestId("quest-rewards-empty")).toBeTruthy();
  });
});
