import { describe, expect, it } from "vitest";

import {
  bangkokYearMonth,
  historyFromScorePoints,
  scoreHistoryQuery,
} from "@/lib/scoreHistoryRange";

describe("scoreHistoryRange (#3480)", () => {
  it("bangkokYearMonth reads the Asia/Bangkok calendar month", () => {
    // 2026-10-31 20:00Z is already 2026-11-01 03:00 in Bangkok.
    expect(bangkokYearMonth(new Date("2026-10-31T20:00:00.000Z"))).toBe(
      "2026-11",
    );
    expect(bangkokYearMonth(new Date("2026-10-31T10:00:00.000Z"))).toBe(
      "2026-10",
    );
  });

  it("each range builds only from/to; All sends neither", () => {
    const now = new Date("2026-11-15T05:00:00.000Z");
    expect(scoreHistoryQuery("3M", now)).toEqual({
      from: "2026-09",
      to: "2026-11",
    });
    expect(scoreHistoryQuery("6M", now)).toEqual({
      from: "2026-06",
      to: "2026-11",
    });
    expect(scoreHistoryQuery("1Y", now)).toEqual({
      from: "2025-12",
      to: "2026-11",
    });
    expect(scoreHistoryQuery("All", now)).toEqual({});
  });

  it("historyFromScorePoints dates each point on the first of its month", () => {
    expect(historyFromScorePoints([{ month: "2026-02", score: 200 }])).toEqual([
      { date: "2026-02-01", score: 200 },
    ]);
  });
});
