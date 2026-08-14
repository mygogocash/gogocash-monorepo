import { describe, expect, it } from "vitest";

import {
  formatQuestPeriodRange,
  formatQuestPeriodYearMonth,
} from "@mobile/quest/questHistoryPeriods";
import { mapMyQuestPointSumMonths } from "@mobile/quest/questRankMapper";

/*
 * Founder call 2026-08-14: the "Your points by month" bar labels become [year][month].
 *
 * They were the full range — "May 1 – May 31, 2026" — which is more than a bar axis needs
 * and was truncating to "May 1 – May 31…" in the label column anyway.
 *
 * Two things this must NOT do:
 *
 *  - Change the period picker. `formatQuestPeriodRange` also draws "You are viewing:
 *    August 14 – September 13, 2026", where the exact days are the whole point. The chart
 *    gets its own formatter rather than a shared one bent to two jobs.
 *  - Invent a month for a round it cannot read. An unparseable window returns "" and the
 *    caller drops the row, exactly as before.
 */
describe("formatQuestPeriodYearMonth", () => {
  it("given a round inside one month > then it reads year then month", () => {
    expect(
      formatQuestPeriodYearMonth({
        startPath: "2026-05-01",
        endPath: "2026-05-31",
      }),
    ).toBe("2026 May");
  });

  it("given a round spanning two months > then it takes the month it STARTED in", () => {
    // The live round runs Aug 14 – Sep 13. A single [year][month] label cannot say both,
    // and the round is named by when it opened everywhere else on the page.
    expect(
      formatQuestPeriodYearMonth({
        startPath: "2026-08-14",
        endPath: "2026-09-13",
      }),
    ).toBe("2026 August");
  });

  it("given a round spanning new year > then the START year wins, not the end", () => {
    // Otherwise a round opened in December 2026 is filed under 2027, and the bars stop
    // being in the order the member earned them.
    expect(
      formatQuestPeriodYearMonth({
        startPath: "2026-12-20",
        endPath: "2027-01-19",
      }),
    ).toBe("2026 December");
  });

  it("given an unreadable window > then it returns empty rather than a guess", () => {
    expect(
      formatQuestPeriodYearMonth({ startPath: "nope", endPath: "2026-05-31" }),
    ).toBe("");
  });
});

describe("the period picker is untouched", () => {
  it("still spells out the full range, days included", () => {
    expect(
      formatQuestPeriodRange({
        startPath: "2026-08-14",
        endPath: "2026-09-13",
      }),
    ).toBe("August 14 – September 13, 2026");
  });
});

describe("the bar chart uses the new label", () => {
  it("given the API payload > then each bar is labelled [year][month]", () => {
    const rows = mapMyQuestPointSumMonths({
      point: [
        { start: "2026-05-01", end: "2026-05-31", sumPoint: 240 },
        { start: "2026-08-14", end: "2026-09-13", sumPoint: 245 },
      ],
    });

    expect(rows.map((row) => row.label)).toEqual(["2026 May", "2026 August"]);
    // The points are what the bar height is drawn from — unchanged by a copy edit.
    expect(rows.map((row) => row.points)).toEqual([240, 245]);
  });

  it("given a row with an unreadable window > then it is dropped, not mislabelled", () => {
    const rows = mapMyQuestPointSumMonths({
      point: [
        { start: "2026-05-01", end: "2026-05-31", sumPoint: 240 },
        { start: null, end: null, sumPoint: 999 },
      ],
    });

    expect(rows).toHaveLength(1);
    expect(rows[0].label).toBe("2026 May");
  });
});
