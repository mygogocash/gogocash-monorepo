import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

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

const useUiFlag = vi.fn();

vi.mock("@mobile/analytics/uiFlags", () => ({
  useUiFlag: (...args: unknown[]) => useUiFlag(...args),
}));

vi.mock("@mobile/quest/questRankResource", () => ({
  QUEST_LEADERBOARD_TOP_N: 5,
  useQuestWindow: () => ({
    status: "ready",
    window: { startPath: "2026-07-01", endPath: "2026-07-31" },
  }),
  useQuestLeaderboard: () => ({
    rows: [],
    status: "ready",
    usesFixture: false,
  }),
  useMyQuestRank: () => ({
    data: {
      rankValue: "-",
      pointsValue: "0",
      spendingValue: "0",
      specialTasksValue: "0",
    },
    status: "ready",
  }),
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

describe("CustomerQuestScreen history > quest-history-empty-state-v1", () => {
  beforeEach(() => {
    useUiFlag.mockReset();
  });

  it("given control > then keeps the honest empty rewards copy without Open Quest CTA", () => {
    useUiFlag.mockReturnValue(false);
    renderHistory();
    expect(useUiFlag).toHaveBeenCalledWith(
      "quest-history-empty-state-v1",
      false,
      [false, true],
    );
    expect(
      screen.getByText(
        "No bonuses yet—complete quest tasks during a round to unlock extra points and perks.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("Open Quest")).toBeNull();
  });

  it("given test > then nudges empty states with Open Quest CTA", () => {
    useUiFlag.mockReturnValue(true);
    renderHistory();
    expect(
      screen.getByText(
        "Bonuses unlock when you finish quest tasks—head to Quest and start one now.",
      ),
    ).toBeTruthy();
    expect(screen.getAllByText("Open Quest").length).toBeGreaterThan(0);
  });
});
