import { describe, expect, it } from "vitest";

import {
  QUEST_HISTORY_MONTH_COUNT,
  QUEST_HISTORY_ROUND_PERIOD_ID,
  formatQuestDaysLeft,
  formatQuestPeriodRange,
  questHistoryPeriodOptions,
  questMonthWindow,
} from "@mobile/quest/questHistoryPeriods";

const round = { startPath: "2026-07-01", endPath: "2026-07-31" };

describe("questMonthWindow", () => {
  it("questMonthWindow > given a UTC year/month > then it spans the first to the last day of that month", () => {
    expect(questMonthWindow(2026, 5)).toEqual({
      startPath: "2026-06-01",
      endPath: "2026-06-30",
    });
    // February in a leap year — the last day must be computed, never assumed.
    expect(questMonthWindow(2024, 1)).toEqual({
      startPath: "2024-02-01",
      endPath: "2024-02-29",
    });
    expect(questMonthWindow(2026, 1)).toEqual({
      startPath: "2026-02-01",
      endPath: "2026-02-28",
    });
  });
});

describe("formatQuestDaysLeft", () => {
  it("formatQuestDaysLeft > given days remaining in the round > then it names the count", () => {
    expect(
      formatQuestDaysLeft("2026-03-31", new Date("2026-03-27T12:00:00.000Z")),
    ).toBe("4 days left in this round");
    expect(
      formatQuestDaysLeft("2026-03-28", new Date("2026-03-27T12:00:00.000Z")),
    ).toBe("1 day left in this round");
  });

  it("formatQuestDaysLeft > given an ended or unknown window > then it stays honest", () => {
    expect(
      formatQuestDaysLeft("2026-03-01", new Date("2026-03-27T12:00:00.000Z")),
    ).toBe("This round has ended");
    expect(formatQuestDaysLeft("nope", new Date())).toBeNull();
  });
});

describe("formatQuestPeriodRange", () => {
  it("formatQuestPeriodRange > given a single-month window > then it reads 'March 1 – March 31, 2026'", () => {
    expect(
      formatQuestPeriodRange({ startPath: "2026-03-01", endPath: "2026-03-31" }),
    ).toBe("March 1 – March 31, 2026");
  });

  it("formatQuestPeriodRange > given a window crossing months > then both months are named", () => {
    expect(
      formatQuestPeriodRange({ startPath: "2026-03-28", endPath: "2026-04-04" }),
    ).toBe("March 28 – April 4, 2026");
  });

  it("formatQuestPeriodRange > given a window crossing years > then each side carries its own year", () => {
    expect(
      formatQuestPeriodRange({ startPath: "2025-12-28", endPath: "2026-01-03" }),
    ).toBe("December 28, 2025 – January 3, 2026");
  });

  it("formatQuestPeriodRange > given an unparseable window > then it returns an empty string", () => {
    expect(formatQuestPeriodRange({ startPath: "nope", endPath: "" })).toBe("");
  });
});

describe("questHistoryPeriodOptions", () => {
  it("questHistoryPeriodOptions > given the live round window > then the round comes first with that window", () => {
    const [first] = questHistoryPeriodOptions(round, new Date("2026-07-25"));
    expect(first).toEqual({
      id: QUEST_HISTORY_ROUND_PERIOD_ID,
      label: "This round",
      rangeLabel: "July 1 – July 31, 2026",
      window: round,
    });
  });

  it("questHistoryPeriodOptions > given the live round window > then the month options are the calendar months before the round, each with its own window", () => {
    const options = questHistoryPeriodOptions(round, new Date("2026-07-25"));
    expect(options).toHaveLength(QUEST_HISTORY_MONTH_COUNT + 1);
    expect(options.slice(1)).toEqual([
      {
        id: "2026-06",
        label: "June 2026",
        rangeLabel: "June 1 – June 30, 2026",
        window: { startPath: "2026-06-01", endPath: "2026-06-30" },
      },
      {
        id: "2026-05",
        label: "May 2026",
        rangeLabel: "May 1 – May 31, 2026",
        window: { startPath: "2026-05-01", endPath: "2026-05-31" },
      },
      {
        id: "2026-04",
        label: "April 2026",
        rangeLabel: "April 1 – April 30, 2026",
        window: { startPath: "2026-04-01", endPath: "2026-04-30" },
      },
    ]);
  });

  it("questHistoryPeriodOptions > given a round in January > then the month options roll back across the year boundary", () => {
    const options = questHistoryPeriodOptions(
      { startPath: "2026-01-05", endPath: "2026-01-31" },
      new Date("2026-01-10"),
    );
    expect(options.slice(1).map((option) => option.id)).toEqual([
      "2025-12",
      "2025-11",
      "2025-10",
    ]);
  });

  it("questHistoryPeriodOptions > given no round window yet > then the round option carries a null window and no invented range", () => {
    const [first, ...months] = questHistoryPeriodOptions(
      null,
      new Date("2026-07-25"),
    );
    expect(first).toEqual({
      id: QUEST_HISTORY_ROUND_PERIOD_ID,
      label: "This round",
      rangeLabel: "",
      window: null,
    });
    // Months still fall back to the caller's clock so the picker stays usable.
    expect(months.map((option) => option.id)).toEqual([
      "2026-06",
      "2026-05",
      "2026-04",
    ]);
  });

  it("questHistoryPeriodOptions > given any reference > then every option window is distinct", () => {
    const windows = questHistoryPeriodOptions(round, new Date("2026-07-25")).map(
      (option) =>
        option.window
          ? `${option.window.startPath}..${option.window.endPath}`
          : "none",
    );
    expect(windows).toHaveLength(QUEST_HISTORY_MONTH_COUNT + 1);
    expect(new Set(windows).size).toBe(windows.length);
  });
});
