import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Founder's report, 8 Nov 2026 (iPhone, Bangkok): the Quest tab of a new month
 * showed "My rank —", "0 / — points" and an empty bar, then "Rewards by rank",
 * and no leaderboard at all: no line saying the board is empty, nothing saying
 * it failed. A board with no points yet and a board that did not load looked the
 * same as a page that forgot to draw it.
 *
 * The board is empty early in a month while the month's quest is not on
 * tracked-pending scoring (its purchases count only once the shop confirms
 * them). That is a production switch, not this page. What this page owes the
 * member is the honest state: an empty board says so, a failed one says so and
 * offers a retry, and the top list appears as soon as anyone has points.
 */

// designMix.ts reads EXPO_PUBLIC_DESIGN_MIX on use, and only in a dev build.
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
// A phone: the drawn Quest page is the phone layout.
vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return { ...actual, useWindowDimensions: () => ({ fontScale: 1, height: 812, scale: 2, width: 375 }) };
});

type BoardRow = { key: string; name: string; points: string; pointsAmount: number };

/** What the /point resource hooks answer, set per test. */
const board = vi.hoisted(() => ({
  retry: vi.fn(async () => undefined),
  rows: [] as BoardRow[],
  status: "ready" as "error" | "loading" | "ready",
}));

// November 2026 in Bangkok, the quest's own prizes (production: 1,200 / 800 / 500 / 300 / 200).
const NOVEMBER = {
  endPath: "2026-11-30",
  prizes: [
    { rank: 1, reward: 1200 },
    { rank: 2, reward: 800 },
    { rank: 3, reward: 500 },
    { rank: 4, reward: 300 },
    { rank: 5, reward: 200 },
  ],
  questId: "6a43f952106c296bf96389be",
  scoring: null,
  startPath: "2026-11-01",
};
// The member is unranked this month: the API's rank 0 maps to these zeros.
const UNRANKED = { pointsValue: "0", points: 0, rank: 0, rankValue: "-", spendingValue: "0", specialTasksValue: "0" };

vi.mock("@mobile/quest/questRankResource", async () => {
  const actual = await vi.importActual<typeof import("@mobile/quest/questRankResource")>("@mobile/quest/questRankResource");
  const idle = { lastSuccessfulAt: null, refreshing: false, updateDelayed: false };
  return {
    ...actual,
    useQuestWindow: () => ({ status: "ready", window: NOVEMBER }),
    useMyQuestRank: () => ({ ...idle, data: UNRANKED, retry: async () => undefined, scoring: null, status: "ready" }),
    useQuestLeaderboard: () => ({ ...idle, retry: board.retry, rows: board.rows, status: board.status, usesFixture: false }),
    useMyQuestPointSumMonths: () => ({ rows: [], status: "ready" }),
  };
});

const { AccessibilityInfo } = await import("react-native");
const { ToastProvider } = await import("@mobile/components/Toast");
const { CustomerQuestScreen } = await import("@mobile/screens/CustomerQuestScreen");
const { translateCopy } = await import("@mobile/i18n/messages");

const EMPTY = "No points recorded in this Quest yet.";
const FAILED = "We couldn’t load the live Quest ranking.";

async function openLeaderboard() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(createElement(QueryClientProvider, { client }, createElement(ToastProvider, {}, createElement(CustomerQuestScreen, {}))));
  fireEvent.click(await screen.findByRole("tab", { name: "Leaderboard" }));
}

beforeEach(() => {
  board.retry.mockClear();
  board.rows = [];
  board.status = "ready";
});

afterEach(cleanup);

describe("Quest leaderboard tab: an empty or failed board is said, never left blank (founder report, 8 Nov 2026)", () => {
  it("leaderboard > given a new month where nobody has points yet > then the band says the board is empty, beside my unranked card", async () => {
    await openLeaderboard();

    const empty = await screen.findByTestId("guide-quest-board-empty");
    expect(empty.textContent).toContain(EMPTY);
    // My card stays honest: unranked, no leader to measure against.
    expect(screen.getByTestId("guide-quest-my-card").textContent).toContain("My rank —");
    expect(screen.queryByText("Leading now")).toBeNull();
    expect(screen.queryByText(FAILED)).toBeNull();
  });

  it("leaderboard > given the board did not load > then it says so and Try again asks for it again", async () => {
    board.status = "error";
    await openLeaderboard();

    const failed = await screen.findByTestId("guide-quest-board-error");
    expect(failed.textContent).toContain(FAILED);
    // An outage is not an empty month.
    expect(screen.queryByText(EMPTY)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(board.retry).toHaveBeenCalledTimes(1));
  });

  it("leaderboard > given the board is still loading > then it claims neither an empty board nor a failure", async () => {
    board.status = "loading";
    await openLeaderboard();

    await screen.findByTestId("guide-quest-my-card");
    expect(screen.queryByTestId("guide-quest-board-empty")).toBeNull();
    expect(screen.queryByTestId("guide-quest-board-error")).toBeNull();
  });

  it("leaderboard > given anyone has points this month > then the leader and the top list show and the empty line does not", async () => {
    board.rows = [
      { key: "rank-1", name: "Lay...Lai", points: "1,590", pointsAmount: 1590 },
      { key: "rank-2", name: "Pho...e T", points: "320", pointsAmount: 320 },
    ];
    await openLeaderboard();

    expect(await screen.findByText("Leading now")).toBeTruthy();
    expect(screen.getByText("Lay...Lai")).toBeTruthy();
    expect(screen.getByText("Pho...e T")).toBeTruthy();
    expect(screen.queryByTestId("guide-quest-board-empty")).toBeNull();
  });

  it("a11y > given the board did not load > then the failure is an alert and a screen reader is told it once (#5850 review L4)", async () => {
    const announce = vi.spyOn(AccessibilityInfo, "announceForAccessibility");
    try {
      board.status = "error";
      await openLeaderboard();

      const failed = await screen.findByTestId("guide-quest-board-error");
      expect(failed.getAttribute("role")).toBe("alert");
      expect(failed.getAttribute("aria-live")).toBe("polite");
      // A live region that mounts with its words is not read on iOS, so the words are spoken as they appear.
      await waitFor(() => expect(announce).toHaveBeenCalledWith(FAILED));
      expect(announce.mock.calls.filter(([words]) => words === FAILED)).toHaveLength(1);
    } finally {
      announce.mockRestore();
    }
  });

  it("a11y > given an empty board > then it is spoken politely, as a status and not an alert (#5850 review L4)", async () => {
    const announce = vi.spyOn(AccessibilityInfo, "announceForAccessibility");
    try {
      await openLeaderboard();

      const empty = await screen.findByTestId("guide-quest-board-empty");
      expect(empty.getAttribute("role")).not.toBe("alert");
      expect(empty.getAttribute("aria-live")).toBe("polite");
      await waitFor(() => expect(announce).toHaveBeenCalledWith(EMPTY));
    } finally {
      announce.mockRestore();
    }
  });

  it("copy > given a Thai or Vietnamese member > then both board states read in their language", () => {
    for (const english of [EMPTY, FAILED, "Try again"]) {
      expect(translateCopy(english, "th")).not.toBe(english);
      expect(translateCopy(english, "vi")).not.toBe(english);
    }
    expect(translateCopy(EMPTY, "th")).toBe("ยังไม่มีคะแนนในเควสต์นี้");
    expect(translateCopy(EMPTY, "vi")).toBe("Chưa có điểm nào được ghi nhận trong nhiệm vụ này.");
  });
});
