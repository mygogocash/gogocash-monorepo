import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// The Quest page shows the quest's own prize list (`rewards`), which is what the payout pays.
// Production, Oct 2026: 1,200 / 800 / 500 / 300 / 200 baht for ranks 1-5, nothing from rank 6.
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
vi.mock("expo-router", () => ({
  useRouter: () => ({ back: vi.fn(), navigate: vi.fn(), push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("@mobile/design/guide/GuideShops", () => ({
  GuideLogoRow: () => null,
  useGuideTopBrands: () => [],
}));

const { QuestRankingBand, QuestRankingSheet } = await import("@mobile/screens/guide/quest/QuestGuideRanking");
const { QuestHowSheet } = await import("@mobile/screens/guide/quest/QuestGuideHow");

const LIVE_PRIZES = [
  { rank: 1, reward: 1200 },
  { rank: 2, reward: 800 },
  { rank: 3, reward: 500 },
  { rank: 4, reward: 300 },
  { rank: 5, reward: 200 },
];
const ROWS = [
  { key: "a", name: "Lay...Lai", points: "67,955", pointsAmount: 67955 },
  { key: "b", name: "Pholch...vate T", points: "38,610", pointsAmount: 38610 },
];
const MINE = { pointsValue: "0", rankValue: "-", spendingValue: "0", specialTasksValue: "0" };

function mount(node: ReturnType<typeof createElement>) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(createElement(QueryClientProvider, { client }, node));
}

afterEach(cleanup);

describe("Quest prizes come from the quest, never from the drawing", () => {
  it("leader > given the quest's prizes > then first place shows the quest's 1,200 baht, and 2nd its 800", () => {
    mount(createElement(QuestRankingBand, { memoryKey: "k", mine: MINE, onRetry: vi.fn(), onSeeAll: vi.fn(), prizes: LIVE_PRIZES, rows: ROWS, status: "ready" }));
    expect(screen.getByText("67,955 points · reward 1,200 baht")).toBeTruthy();
    expect(screen.getByText("800 baht")).toBeTruthy();
    expect(screen.queryByText(/1,500/)).toBeNull();
  });

  it("leader > given a quest with no prizes > then no prize is shown at all", () => {
    mount(createElement(QuestRankingBand, { memoryKey: "k", mine: MINE, onRetry: vi.fn(), onSeeAll: vi.fn(), prizes: [], rows: ROWS, status: "ready" }));
    expect(screen.getByText("67,955 points")).toBeTruthy();
    expect(screen.queryByText(/baht/)).toBeNull();
  });

  it("rewards by rank > given the quest's prizes > then one medal per paid rank, with the quest's amounts", () => {
    mount(createElement(QuestRankingSheet, { prizes: LIVE_PRIZES }));
    const row = screen.getByTestId("guide-quest-prize-row");
    expect(within(row).getByText("1,200 baht")).toBeTruthy();
    expect(within(row).getByText("Rank 5")).toBeTruthy();
    expect(within(row).queryByText("Rank 6–10")).toBeNull();
  });

  it("rewards by rank > given a prize label > then it spans the medal's full width, so Android never wraps 'baht' out of view", () => {
    // Device review 2026-10-23: a shrink-wrapped "700 baht" was measured one line wide and drawn
    // wider in bold, so "baht" wrapped onto a clipped second line ("700", "400").
    mount(createElement(QuestRankingSheet, { prizes: LIVE_PRIZES }));
    for (const label of ["1,200 baht", "500 baht", "Rank 3"]) {
      expect(getComputedStyle(screen.getByText(label)).alignSelf).toBe("stretch");
    }
  });

  it("rewards by rank > given a quest with no prizes > then the section is not shown", () => {
    mount(createElement(QuestRankingSheet, { prizes: [] }));
    expect(screen.queryByText("Rewards by rank")).toBeNull();
  });

  it("how to earn > given the quest's prizes > then it promises the top 5 and lists their amounts", () => {
    mount(createElement(QuestHowSheet, { prizes: LIVE_PRIZES }));
    expect(screen.getByText("Finish in the top 5 to win cash")).toBeTruthy();
    expect(screen.getByText("Rank 5")).toBeTruthy();
    expect(screen.queryByText("Finish in the top 10 to win cash")).toBeNull();
  });

  it("how to earn > given a quest with no prizes > then it promises no cash", () => {
    mount(createElement(QuestHowSheet, { prizes: [] }));
    expect(screen.queryByText(/to win cash/)).toBeNull();
    // No prize amount anywhere ("1 point per 1 baht" is the points rule, not a prize).
    expect(screen.queryAllByText(/^[\d,]+ baht$/)).toEqual([]);
  });
});
