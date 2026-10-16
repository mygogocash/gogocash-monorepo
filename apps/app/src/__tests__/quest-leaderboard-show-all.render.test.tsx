import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Device locale is not under test — mock the native seam (same pattern as the other quest
// render tests) so happy-dom doesn't trip on the expo native global.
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

// Both CustomerQuestScreen AND AccountPageShell read useWindowDimensions to decide the
// mobile/desktop branch (isDesktop = width >= 1024). Mock that ONE react-native export
// (keep everything else -> react-native-web) and mutate `viewport.width` per test.
const viewport = { width: 375, height: 812, scale: 2, fontScale: 1 };
vi.mock("react-native", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("react-native");
  return { ...actual, useWindowDimensions: () => viewport };
});

// The Tasks panels need the task hooks; this suite is about the LEADERBOARD, so stub the
// task resource to empty-but-ready so the screen mounts on any tab without throwing.
vi.mock("@mobile/quest/questTaskResource", () => ({
  mergeQuestTaskCatalogProgress: (rows: unknown[]) => rows,
  useQuestTaskCatalog: () => ({
    error: null,
    questId: "507f1f77bcf86cd799439011",
    retry: vi.fn(),
    rows: [],
    status: "ready",
  }),
  useQuestTaskRows: () => ({
    error: null,
    retry: vi.fn(),
    rows: [],
    status: "ready",
  }),
}));

// Drive the leaderboard with a controllable, larger-than-top-5 set. This isolates the
// PANEL behavior (how many of the hook's rows it renders); the hook's own "return ALL
// ranked rows" mapping is covered by quest-rank-mapper.test.ts.
const SEVEN_ROWS = [
  { key: "r1", name: "Racer-1", points: "56,477" },
  { key: "r2", name: "Racer-2", points: "54,912" },
  { key: "r3", name: "Racer-3", points: "53,005" },
  { key: "r4", name: "Racer-4", points: "42,575" },
  { key: "r5", name: "Racer-5", points: "32,159" },
  { key: "r6", name: "Racer-6", points: "21,004" },
  { key: "r7", name: "Racer-7", points: "12,880" },
];

type ScoringLike = {
  policy: "tracked_pending_v1";
  state: "shadow" | "live" | "frozen";
  projectionVersion: number;
  windowStartAt: string;
  windowEndExclusiveAt: string;
  arrivalGraceEndAt: string;
  frozenAt: string | null;
};

const liveUi = vi.hoisted(() => ({
  leaderboardRetry: vi.fn(async () => undefined),
  leaderboardStatus: "ready" as "error" | "loading" | "ready",
  myRankRetry: vi.fn(async () => undefined),
  myRankStatus: "ready" as "error" | "loading" | "ready" | "signed-out",
  refreshing: false,
  rows: null as typeof SEVEN_ROWS | null,
  scoring: null as ScoringLike | null,
  updateDelayed: false,
}));

vi.mock("@mobile/quest/questRankResource", () => ({
  useQuestWindow: () => ({
    status: "ready",
    window: {
      startPath: "2026-07-01",
      endPath: "2026-07-31",
      scoring: liveUi.scoring,
    },
  }),
  useQuestLeaderboard: () => ({
    lastSuccessfulAt: Date.now(),
    refreshing: liveUi.refreshing,
    retry: liveUi.leaderboardRetry,
    rows: liveUi.rows ?? SEVEN_ROWS,
    status: liveUi.leaderboardStatus,
    updateDelayed: liveUi.updateDelayed,
    usesFixture: false,
  }),
  useMyQuestRank: () => ({
    data: {
      rankValue: "12th",
      pointsValue: "1,250",
      spendingValue: "950",
      specialTasksValue: "300",
    },
    lastSuccessfulAt: Date.now(),
    refreshing: liveUi.refreshing,
    retry: liveUi.myRankRetry,
    scoring: liveUi.scoring,
    status: liveUi.myRankStatus,
    updateDelayed: liveUi.updateDelayed,
  }),
}));

import { CustomerQuestScreen } from "@mobile/screens/CustomerQuestScreen";

function renderQuest() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(CustomerQuestScreen, {}),
    ),
  );
}

beforeEach(() => {
  viewport.width = 375;
  liveUi.leaderboardRetry.mockClear();
  liveUi.leaderboardStatus = "ready";
  liveUi.myRankRetry.mockClear();
  liveUi.myRankStatus = "ready";
  liveUi.refreshing = false;
  liveUi.rows = null;
  liveUi.scoring = null;
  liveUi.updateDelayed = false;
});

describe("GoGoQuest leaderboard — shows all participants", () => {
  it("leaderboard tab lists EVERY participant, not just the top 5", () => {
    renderQuest();
    fireEvent.click(screen.getByText(/Leaderboard/));

    // All seven ranked players render — including ranks 6 and 7 that the old top-5 cap hid.
    for (const row of SEVEN_ROWS) {
      expect(screen.getByText(row.name)).toBeTruthy();
    }
  });

  it("desktop side-rail lists every participant (scrollable), not a top-5 glance", () => {
    // Desktop always shows the leaderboard rail; it must list everyone so the
    // nested scrollable rank list can reveal ranks beyond the first viewport.
    viewport.width = 1440;
    renderQuest();

    for (const row of SEVEN_ROWS) {
      expect(screen.getByText(row.name)).toBeTruthy();
    }
  });

  it("shows the provisional policy only for the exact live tracked-pending contract", () => {
    liveUi.scoring = {
      policy: "tracked_pending_v1",
      state: "live",
      projectionVersion: 1,
      windowStartAt: "2026-07-01T00:00:00.000Z",
      windowEndExclusiveAt: "2026-08-01T00:00:00.000Z",
      arrivalGraceEndAt: "2026-08-08T00:00:00.000Z",
      frozenAt: null,
    };
    renderQuest();
    fireEvent.click(screen.getByText(/Leaderboard/));

    const noticeTitle = screen.getByText("Provisional Quest points");
    const lastLeaderboardRow = screen.getByText("Racer-7");
    expect(noticeTitle).toBeTruthy();
    expect(
      lastLeaderboardRow.compareDocumentPosition(noticeTitle) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Includes tracked purchases while pending. Rejected, reversed, or corrected purchases may change your points. Withdrawable cashback still requires approval.",
      ),
    ).toBeTruthy();
  });

  it("fails closed when scoring metadata is absent", () => {
    renderQuest();
    fireEvent.click(screen.getByText(/Leaderboard/));

    expect(screen.queryByText("Provisional Quest points")).toBeNull();
    expect(screen.queryByText("Recorded Quest points")).toBeNull();
  });

  it("labels a frozen score as recorded without a provisional claim", () => {
    liveUi.scoring = {
      policy: "tracked_pending_v1",
      state: "frozen",
      projectionVersion: 2,
      windowStartAt: "2026-07-01T00:00:00.000Z",
      windowEndExclusiveAt: "2026-08-01T00:00:00.000Z",
      arrivalGraceEndAt: "2026-08-08T00:00:00.000Z",
      frozenAt: "2026-08-08T00:00:00.000Z",
    };
    renderQuest();
    fireEvent.click(screen.getByText(/Leaderboard/));

    expect(screen.getByText("Recorded Quest points")).toBeTruthy();
    expect(screen.queryByText("Provisional Quest points")).toBeNull();
  });

  it("keeps cached rows visible and offers retry when a refresh is delayed", () => {
    liveUi.updateDelayed = true;
    renderQuest();
    fireEvent.click(screen.getByText(/Leaderboard/));

    expect(screen.getByText("Racer-1")).toBeTruthy();
    expect(
      screen.getByText(
        "Live score update is delayed. Your last confirmed view is still shown.",
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByText("Try again"));
    expect(liveUi.leaderboardRetry).toHaveBeenCalledOnce();
    expect(liveUi.myRankRetry).toHaveBeenCalledOnce();
  });

  it("distinguishes loading, empty, fatal error, and signed-out My Rank", () => {
    liveUi.leaderboardStatus = "loading";
    liveUi.myRankStatus = "loading";
    liveUi.rows = [];
    const loading = renderQuest();
    fireEvent.click(screen.getByText(/Leaderboard/));
    expect(screen.getByTestId("quest-my-rank-loading")).toBeTruthy();
    expect(screen.getByLabelText("Loading live Quest ranking")).toBeTruthy();
    loading.unmount();

    liveUi.leaderboardStatus = "ready";
    liveUi.myRankStatus = "signed-out";
    const empty = renderQuest();
    fireEvent.click(screen.getByText(/Leaderboard/));
    expect(
      screen.getByText("No points recorded in this Quest yet."),
    ).toBeTruthy();
    expect(
      screen.getByText("Sign in to see your Quest points and rank."),
    ).toBeTruthy();
    empty.unmount();

    liveUi.leaderboardStatus = "error";
    const failed = renderQuest();
    fireEvent.click(screen.getByText(/Leaderboard/));
    expect(
      screen.getByText("We couldn’t load the live Quest ranking."),
    ).toBeTruthy();
    failed.unmount();
  });
});

// #1864 — the leaderboard's fatal-error and settled-empty answers migrate from a
// bare multiplexed <Text> to the shared CustomerRouteState; the transient
// notices (refresh delayed / updating) stay light because cached rows are still
// on screen and a full state card over them would read as an outage.
describe("GoGoQuest leaderboard — shared route state (#1864)", () => {
  it("fatal error renders the shared error state whose retry re-asks both hooks", () => {
    liveUi.leaderboardStatus = "error";
    liveUi.rows = [];
    renderQuest();
    fireEvent.click(screen.getByText(/Leaderboard/));

    expect(screen.getByTestId("quest-leaderboard-error")).toBeTruthy();
    fireEvent.click(screen.getByText("Try again"));
    expect(liveUi.leaderboardRetry).toHaveBeenCalledOnce();
    expect(liveUi.myRankRetry).toHaveBeenCalledOnce();
  });

  it("settled empty renders the shared empty state, not a bare text line", () => {
    liveUi.rows = [];
    renderQuest();
    fireEvent.click(screen.getByText(/Leaderboard/));

    expect(screen.getByTestId("quest-leaderboard-empty")).toBeTruthy();
    expect(
      screen.getByText("No points recorded in this Quest yet."),
    ).toBeTruthy();
  });
});
