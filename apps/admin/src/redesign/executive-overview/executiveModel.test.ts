import { describe, expect, it, vi } from "vitest";

import { DASHBOARD_ANSWER_INCOMPLETE } from "../dashboard/dashboardAnswer";
import { readExecutiveAnswer } from "./executiveAnswer";
import {
  CARD_LABELS,
  EXEC_PERIODS,
  NOT_YET,
  WAITING,
  asksForShare,
  bangkokDateTime,
  buildBrands,
  buildCards,
  buildChart,
  buildExportCsv,
  buildPartners,
  buildRisks,
  brandsSentence,
  chartTitle,
  chartsByMonth,
  exportFileName,
  loadingSentence,
  monthsRange,
  periodRange,
  periodSentence,
  readsSixMonths,
  scorecardSentence,
  type ScoreCard,
} from "./executiveModel";
import {
  THB_BEFORE,
  THB_NOW,
  USD_BEFORE,
  USD_NOW,
  customAnswer,
  executiveAnswer,
  monthsAnswer,
  noSalesAnswer,
} from "./executiveSample";

/**
 * Runs `run` on a machine set to `zone`, then puts the zone back. The API
 * cuts every window on Bangkok days, so what the page says of them must not
 * move with the viewer's clock: these zones are a day either side of it.
 */
const VIEWER_ZONES = [
  "UTC",
  "Asia/Shanghai",
  "America/Los_Angeles",
  "Pacific/Kiritimati",
] as const;

function inZone<T>(zone: string, run: () => T): T {
  const saved = process.env.TZ;
  process.env.TZ = zone;
  try {
    return run();
  } finally {
    if (saved === undefined) delete process.env.TZ;
    else process.env.TZ = saved;
  }
}

/**
 * The sample's 30 days, as the API cuts 30D at noon on 15/10/2026 (#5540):
 * 00:00 on 16/09 to 12:00 on 15/10 in Bangkok.
 */
const SAMPLE_SPAN = "16/09 to 15/10/2026";

/**
 * A trend line over the sample's 30 Bangkok days (16/09 to 15/10/2026): 0 on
 * every day but the ones given, by their place in the window.
 */
function windowLine(points: Record<number, number>): number[] {
  return Array.from({ length: 30 }, (_, index) => points[index] ?? 0);
}

/** "2,480,320.00 THB Up 8.2%" for each line of a card. */
function read(card: ScoreCard | undefined): string[] {
  if (!card) throw new Error("no such card");
  return card.lines.map((line) =>
    [line.value, line.unit, line.delta?.text ?? card.note ?? ""]
      .filter(Boolean)
      .join(" "),
  );
}

function card(cards: ScoreCard[], key: ScoreCard["key"]) {
  return cards.find((c) => c.key === key);
}

/**
 * A card with a figure and no trend line to draw: the server sends no series
 * for it (and it is not a window of one day). The page draws nothing there,
 * no "Waiting on the server" line (#5705, ux-audit P3-21).
 */
function noLine(c: ScoreCard | undefined): boolean {
  return Boolean(c && c.lines.length > 0 && c.trend === null && !c.trendOneDay);
}

describe("periodRange", () => {
  // 12:00 in Bangkok on 15/10/2026.
  const now = new Date("2026-10-15T05:00:00.000Z");

  it("sends the four windows as the API names them", () => {
    expect(periodRange("7D", now)).toBe("7d");
    expect(periodRange("30D", now)).toBe("30d");
    expect(periodRange("90D", now)).toBe("90d");
    expect(periodRange("All", now)).toBe("all");
  });

  it("sends This month and Last month as calendar windows the API reads", () => {
    expect(periodRange("This month", now)).toBe("custom:2026-10-01:2026-10-15");
    expect(periodRange("Last month", now)).toBe("custom:2026-09-01:2026-09-30");
    // Over a year's end, and a leap February.
    expect(
      periodRange("Last month", new Date("2027-01-10T05:00:00.000Z")),
    ).toBe("custom:2026-12-01:2026-12-31");
    expect(
      periodRange("Last month", new Date("2028-03-05T05:00:00.000Z")),
    ).toBe("custom:2028-02-01:2028-02-29");
  });

  it("asks for the month chart's last six months on their own: five whole months and this one so far", () => {
    expect(monthsRange(now)).toBe("custom:2026-05-01:2026-10-15");
    expect(monthsRange(new Date("2026-02-10T05:00:00.000Z"))).toBe(
      "custom:2025-09-01:2026-02-10",
    );
  });

  it("asks for Bangkok's month, whatever the viewer's clock says", () => {
    // 01:00 on 01/11 in Bangkok: still 31/10 in UTC and in Los Angeles.
    const justAfter = new Date("2026-10-31T18:00:00.000Z");
    // 23:30 on 31/10 in Bangkok: already 01/11 in Kiritimati (UTC+14).
    const justBefore = new Date("2026-10-31T16:30:00.000Z");
    for (const zone of VIEWER_ZONES) {
      inZone(zone, () => {
        expect([zone, periodRange("This month", justAfter)]).toEqual([
          zone,
          "custom:2026-11-01:2026-11-01",
        ]);
        expect([zone, periodRange("Last month", justAfter)]).toEqual([
          zone,
          "custom:2026-10-01:2026-10-31",
        ]);
        expect([zone, monthsRange(justAfter)]).toEqual([
          zone,
          "custom:2026-06-01:2026-11-01",
        ]);
        expect([zone, periodRange("This month", justBefore)]).toEqual([
          zone,
          "custom:2026-10-01:2026-10-31",
        ]);
        expect([zone, monthsRange(justBefore)]).toEqual([
          zone,
          "custom:2026-05-01:2026-10-31",
        ]);
      });
    }
  });

  it("charts 30D, 90D and All by month, and the windows of a month or less by day", () => {
    expect(
      (["7D", "30D", "90D", "All", "This month", "Last month"] as const).map(
        (period) => chartsByMonth(period),
      ),
    ).toEqual([false, true, true, true, false, false]);
  });
});

describe("the scorecard sentence", () => {
  it("names the window and the window before", () => {
    // 30D at noon on 15/10/2026, as the API cuts it (#5540).
    const answer = executiveAnswer({
      period: {
        from: "2026-09-15T17:00:00.000Z",
        to: "2026-10-15T05:00:00.000Z",
      },
    });
    expect(scorecardSentence("30D", answer)).toBe(
      "16/09 to 15/10/2026, against the same dates one period earlier. Pick a number to chart it.",
    );
  });

  it("names 7D, 30D and 90D by their dates at 00:00, 00:01, 12:00 and 23:59 in Bangkok, never by a count of days before, in every viewer's zone (#5540)", () => {
    // 15/10/2026 in Bangkok. Before noon a 30D window is 29 days and some
    // hours long, which a count of days would call "the 29 days before".
    const ends = [
      "2026-10-14T17:00:00.000Z",
      "2026-10-14T17:01:00.000Z",
      "2026-10-15T05:00:00.000Z",
      "2026-10-15T16:59:00.000Z",
    ];
    const windows = [
      ["7D", "2026-10-08T17:00:00.000Z", "09/10"],
      ["30D", "2026-09-15T17:00:00.000Z", "16/09"],
      ["90D", "2026-07-17T17:00:00.000Z", "18/07"],
    ] as const;
    for (const zone of VIEWER_ZONES) {
      inZone(zone, () => {
        for (const [period, from, first] of windows) {
          for (const to of ends) {
            const answer = executiveAnswer({ period: { from, to } });
            expect([
              zone,
              period,
              to,
              scorecardSentence(period, answer),
            ]).toEqual([
              zone,
              period,
              to,
              `${first} to 15/10/2026, against the same dates one period earlier. Pick a number to chart it.`,
            ]);
          }
        }
      });
    }
  });

  it("names the same Bangkok dates in the export as in the sentence (#5540)", () => {
    // 30D at 00:01 on 15/10/2026 in Bangkok; UTC still reads 14/10.
    const period = {
      from: "2026-09-15T17:00:00.000Z",
      to: "2026-10-14T17:01:00.000Z",
    };
    const answer = executiveAnswer({ period });
    for (const zone of VIEWER_ZONES) {
      inZone(zone, () => {
        expect([zone, exportFileName("30D", period)]).toEqual([
          zone,
          "executive-overview-16-09-2026-to-15-10-2026.csv",
        ]);
        const csv = buildExportCsv({
          range: "30D",
          period,
          cards: buildCards(answer, "30D"),
          partners: buildPartners(answer),
          brands: buildBrands(answer),
          brandsSentence: brandsSentence(answer.topOffers.length),
        });
        expect([zone, csv.split("\r\n")[1]]).toEqual([
          zone,
          "Period,16/09/2026 to 15/10/2026,,,",
        ]);
      });
    }
  });

  it("names the window on Bangkok days, the days the API cut, whatever the viewer's clock says", () => {
    const october = executiveAnswer({
      period: {
        from: "2026-09-30T17:00:00.000Z",
        to: "2026-10-31T16:59:59.999Z",
      },
    });
    const all = executiveAnswer({
      range: "all",
      period: {
        from: "1970-01-01T00:00:00.000Z",
        to: "2026-11-01T18:00:00.000Z",
      },
    });
    for (const zone of VIEWER_ZONES) {
      inZone(zone, () => {
        expect([zone, scorecardSentence("Last month", october)]).toEqual([
          zone,
          "01/10 to 31/10/2026, against the 31 days before. Pick a number to chart it.",
        ]);
        expect([zone, scorecardSentence("All", all)]).toEqual([
          zone,
          "All time, to 02/11/2026. Pick a number to chart it.",
        ]);
      });
    }
  });

  it("says a one-day window is against the day before", () => {
    const answer = executiveAnswer({
      period: {
        from: "2026-10-31T17:00:00.000Z",
        to: "2026-11-01T16:59:59.999Z",
      },
    });
    expect(scorecardSentence("This month", answer)).toBe(
      "01/11/2026, against the day before. Pick a number to chart it.",
    );
  });

  it("names a one-day window's day once: in the sentence, the chart, its empty state and the report", () => {
    // This month on the 1st: one Bangkok day, never "01/11 to 01/11/2026".
    const period = {
      from: "2026-10-31T17:00:00.000Z",
      to: "2026-11-01T16:59:59.999Z",
    };
    const answer = { ...executiveAnswer(), period };
    const noSales = {
      ...noSalesAnswer(),
      lastUpdated: "2026-11-01T05:00:00.000Z",
      period,
    };
    for (const zone of VIEWER_ZONES) {
      inZone(zone, () => {
        expect([zone, scorecardSentence("This month", answer)]).toEqual([
          zone,
          "01/11/2026, against the day before. Pick a number to chart it.",
        ]);
        expect([
          zone,
          buildChart(answer, "This month", "sales").sentence,
        ]).toEqual([zone, "01/11/2026. Amounts in THB."]);
        expect([
          zone,
          buildChart(noSales, "This month", "sales").empty?.text,
          buildChart(noSales, "This month", "newMembers").empty?.text,
        ]).toEqual([
          zone,
          "No partner sent a sale on 01/11/2026.",
          "No one joined on 01/11/2026.",
        ]);
        expect([zone, exportFileName("This month", period)]).toEqual([
          zone,
          "executive-overview-01-11-2026.csv",
        ]);
        const csv = buildExportCsv({
          range: "This month",
          period,
          cards: buildCards(answer, "This month"),
          partners: buildPartners(answer),
          brands: buildBrands(answer),
          brandsSentence: brandsSentence(answer.topOffers.length),
        });
        expect([zone, csv.split("\r\n")[1]]).toEqual([
          zone,
          "Period,01/11/2026,,,",
        ]);
      });
    }
    // Sales in another currency only: the THB chart says so on its one day.
    const otherMoney = {
      ...noSales,
      kpis: {
        ...noSales.kpis,
        current: { ...noSales.kpis.current, conversionCount: 3 },
      },
    };
    expect(buildChart(otherMoney, "This month", "sales").empty?.text).toBe(
      "No sale in THB on 01/11/2026.",
    );
  });

  it("says a calendar month is against as many days before as it has", () => {
    const october = executiveAnswer({
      period: {
        from: "2026-09-30T17:00:00.000Z",
        to: "2026-10-31T16:59:59.999Z",
      },
    });
    expect(scorecardSentence("Last month", october)).toBe(
      "01/10 to 31/10/2026, against the 31 days before. Pick a number to chart it.",
    );
    const february = executiveAnswer({
      period: {
        from: "2026-01-31T17:00:00.000Z",
        to: "2026-02-28T16:59:59.999Z",
      },
    });
    expect(scorecardSentence("Last month", february)).toBe(
      "01/02 to 28/02/2026, against the 28 days before. Pick a number to chart it.",
    );
  });

  it("names both years of a window that crosses a year's end, in the sentence and in the empty chart", () => {
    // 30D on 10/01/2027 and 7D on 05/01/2027: every January (90D to March).
    // Each runs from 00:00 Bangkok on its first day (#5540).
    const january = executiveAnswer({
      lastUpdated: "2027-01-10T05:00:00.000Z",
      period: {
        from: "2026-12-11T17:00:00.000Z",
        to: "2027-01-10T05:00:00.000Z",
      },
    });
    const noSales = {
      ...noSalesAnswer(),
      lastUpdated: "2027-01-05T05:00:00.000Z",
      period: {
        from: "2026-12-29T17:00:00.000Z",
        to: "2027-01-05T05:00:00.000Z",
      },
    };
    for (const zone of VIEWER_ZONES) {
      inZone(zone, () => {
        expect([zone, scorecardSentence("30D", january)]).toEqual([
          zone,
          "12/12/2026 to 10/01/2027, against the same dates one period earlier. Pick a number to chart it.",
        ]);
        expect([zone, buildChart(noSales, "7D", "sales").empty?.text]).toEqual([
          zone,
          "No partner sent a sale between 30/12/2026 and 05/01/2027.",
        ]);
      });
    }
  });

  it("names no window before when the server sends none", () => {
    const answer = executiveAnswer();
    expect(
      scorecardSentence("30D", {
        ...answer,
        kpis: { ...answer.kpis, prior: null },
      }),
    ).toBe(`${SAMPLE_SPAN}. Pick a number to chart it.`);
    // A window with no length has no "days before" to name.
    const instant = executiveAnswer({
      period: {
        from: "2026-10-15T05:00:00.000Z",
        to: "2026-10-15T05:00:00.000Z",
      },
    });
    expect(scorecardSentence("30D", instant)).toBe(
      "15/10/2026. Pick a number to chart it.",
    );
  });

  it("says All has no period before", () => {
    const answer = executiveAnswer({ range: "all" });
    expect(scorecardSentence("All", answer)).toBe(
      "All time, to 15/10/2026. Pick a number to chart it.",
    );
  });

  it("says what is loading before the dates are known", () => {
    expect(loadingSentence("30D")).toBe(
      "Loading the numbers for the last 30 days.",
    );
    expect(loadingSentence("Last month")).toBe(
      "Loading the numbers for last month.",
    );
  });
});

describe("a custom range (the kit's Custom range, #4350)", () => {
  /** 15/09 to 31/10/2026: 47 Bangkok days, so it is charted by month. */
  const LONG = { from: "2026-09-15", to: "2026-10-31" };
  /** 06/10 to 15/10/2026: 10 Bangkok days, so it is charted by day. */
  const SHORT = { from: "2026-10-06", to: "2026-10-15" };
  const ONE_DAY = { from: "2026-11-01", to: "2026-11-01" };
  // 09:30 on 10/11/2026 in Bangkok.
  const now = new Date("2026-11-10T02:30:00.000Z");

  /** A month bundle with only the sales series, as the API names it. */
  function salesByMonth(months: string[], sales: number[]) {
    const base = executiveAnswer();
    return {
      ...base.statistics,
      month: {
        description: "",
        categories: months,
        series: [{ name: "Sale Amount", data: sales }],
      },
    } as typeof base.statistics;
  }

  it("asks the API for the Bangkok days applied, whatever the clock says, and for GoGoCash's share", () => {
    expect(periodRange(LONG, now)).toBe("custom:2026-09-15:2026-10-31");
    expect(periodRange(ONE_DAY, now)).toBe("custom:2026-11-01:2026-11-01");
    expect(asksForShare(LONG)).toBe(true);
    expect(asksForShare(ONE_DAY)).toBe(true);
  });

  it("names its days, as the kit's button does, before the numbers come", () => {
    expect(loadingSentence(LONG)).toBe(
      "Loading the numbers for 15/09/2026 to 31/10/2026.",
    );
    expect(periodSentence(LONG)).toBe("15/09/2026 to 31/10/2026.");
    expect(loadingSentence(ONE_DAY)).toBe(
      "Loading the numbers for 01/11/2026.",
    );
    expect(periodSentence(ONE_DAY)).toBe("01/11/2026.");
  });

  it("charts up to 31 days by day and a longer range by month, always from its own read, never the six-month one", () => {
    const cases = [
      [{ from: "2026-10-01", to: "2026-10-31" }, false],
      [{ from: "2026-10-01", to: "2026-11-01" }, true],
      // 31 days over a year's end and over a leap February; 32 over a
      // common February.
      [{ from: "2026-12-15", to: "2027-01-14" }, false],
      [{ from: "2028-02-01", to: "2028-03-02" }, false],
      [{ from: "2026-02-01", to: "2026-03-04" }, true],
      [ONE_DAY, false],
      [SHORT, false],
      [LONG, true],
    ] as const;
    for (const [days, byMonth] of cases) {
      expect([days, chartsByMonth(days)]).toEqual([days, byMonth]);
      expect([days, readsSixMonths(days)]).toEqual([days, false]);
    }
    // 30D, 90D and All chart the last six months from their own read.
    expect(EXEC_PERIODS.map((period) => readsSixMonths(period))).toEqual([
      false,
      true,
      true,
      true,
      false,
      false,
    ]);
    expect(chartTitle(SHORT, "sales")).toBe("Sales through GoGoCash by day");
    expect(chartTitle(LONG, "conversions")).toBe("Conversions by month");
  });

  it("compares with as many days before, on Bangkok days in every viewer's zone", () => {
    for (const zone of VIEWER_ZONES) {
      inZone(zone, () => {
        expect([zone, scorecardSentence(LONG, customAnswer(LONG))]).toEqual([
          zone,
          "15/09 to 31/10/2026, against the 47 days before. Pick a number to chart it.",
        ]);
        expect([
          zone,
          scorecardSentence(ONE_DAY, customAnswer(ONE_DAY)),
        ]).toEqual([
          zone,
          "01/11/2026, against the day before. Pick a number to chart it.",
        ]);
      });
    }
  });

  it("draws a range of a month or less by day, every day of it, named by its days", () => {
    const chart = buildChart(customAnswer(SHORT), SHORT, "sales");
    expect(chart.title).toBe("Sales through GoGoCash by day");
    expect(chart.bars.map((b) => [b.label, b.text])).toEqual([
      ["06/10", "0"],
      ["07/10", "0"],
      ["08/10", "0"],
      ["09/10", "0"],
      ["10/10", "0"],
      ["11/10", "0"],
      ["12/10", "0"],
      ["13/10", "0"],
      ["14/10", "80,000"],
      ["15/10", "76,000"],
    ]);
    expect(chart.sentence).toBe("06/10/2026 to 15/10/2026. Amounts in THB.");
  });

  it("draws a longer range by its own months, each by its name, and names its days: never 'so far' on a range that has closed", () => {
    const days = { from: "2026-08-15", to: "2026-10-20" };
    const chart = buildChart(
      customAnswer(days, {
        statistics: salesByMonth(
          ["2026-08", "2026-09", "2026-10"],
          [100, 200, 300],
        ),
      }),
      days,
      "sales",
    );
    expect(chart.title).toBe("Sales through GoGoCash by month");
    expect(chart.bars.map((b) => [b.label, b.text])).toEqual([
      ["Aug", "100"],
      ["Sep", "200"],
      ["Oct", "300"],
    ]);
    expect(chart.sentence).toBe("15/08/2026 to 20/10/2026. Amounts in THB.");
  });

  it("never says 'so far' on a month a range still running has not reached", () => {
    // 01/09 to 31/12/2026, read at 09:30 on 10/11/2026.
    const days = { from: "2026-09-01", to: "2026-12-31" };
    const chart = buildChart(
      customAnswer(days, {
        statistics: salesByMonth(
          ["2026-09", "2026-10", "2026-11"],
          [100, 200, 300],
        ),
      }),
      days,
      "sales",
    );
    expect(chart.bars.map((b) => [b.label, b.text])).toEqual([
      ["Sep", "100"],
      ["Oct", "200"],
      ["Nov", "300"],
      ["Dec", "0"],
    ]);
    expect(chart.sentence).toBe("01/09/2026 to 31/12/2026. Amounts in THB.");
  });

  it("draws only the last six months of a longer range, and says so", () => {
    const days = { from: "2025-01-01", to: "2026-10-20" };
    const months = Array.from({ length: 22 }, (_, index) => {
      const month = index % 12;
      return `${2025 + Math.floor(index / 12)}-${String(month + 1).padStart(2, "0")}`;
    });
    const chart = buildChart(
      customAnswer(days, {
        statistics: salesByMonth(
          months,
          months.map((_, index) => index + 1),
        ),
      }),
      days,
      "sales",
    );
    expect(chart.bars.map((b) => [b.key, b.label, b.text])).toEqual([
      ["2026-05", "May", "17"],
      ["2026-06", "Jun", "18"],
      ["2026-07", "Jul", "19"],
      ["2026-08", "Aug", "20"],
      ["2026-09", "Sep", "21"],
      ["2026-10", "Oct", "22"],
    ]);
    expect(chart.sentence).toBe(
      "01/01/2025 to 20/10/2026. The chart shows its last 6 months. Amounts in THB.",
    );
  });

  it("splits the commission (it asked for the share), compares with the days before, and counts members as now once the range has closed", () => {
    const cards = buildCards(customAnswer(LONG), LONG);
    expect(
      card(cards, "commission")?.parts.map((part) => [
        part.label,
        part.note,
        part.lines.map((line) => `${line.value} ${line.unit}`),
      ]),
    ).toEqual([
      ["Cashback to members", null, ["67,488.75 THB"]],
      ["GoGoCash's share", null, ["28,923.75 THB"]],
    ]);
    expect(read(card(cards, "sales"))).toEqual(["2,480,320.00 THB Up 8.2%"]);
    // The range closed on 31/10 and its numbers were made on 10/11: the
    // count is today's, never the range's own.
    expect(read(card(cards, "members"))).toEqual(["18,240 Right now"]);
  });

  it("names its days in the export's file name and Period line", () => {
    const answer = customAnswer(LONG);
    expect(exportFileName(LONG, answer.period)).toBe(
      "executive-overview-15-09-2026-to-31-10-2026.csv",
    );
    const csv = buildExportCsv({
      range: LONG,
      period: answer.period,
      cards: buildCards(answer, LONG),
      partners: buildPartners(answer),
      brands: buildBrands(answer),
      brandsSentence: brandsSentence(answer.topOffers.length),
    });
    expect(csv.split("\r\n")[1]).toBe("Period,15/09/2026 to 31/10/2026,,,");
  });
});

describe("buildCards (board 1A)", () => {
  it("keeps the board's eight cards in the board's order", () => {
    const cards = buildCards(executiveAnswer(), "30D");
    expect(cards.map((c) => c.label)).toEqual([
      "Sales through GoGoCash",
      "Commission from partners",
      "Conversions",
      "Approved by partners",
      "Members",
      "New members",
      "Live brands",
      "Withdrawal fees kept",
    ]);
  });

  it("reads each figure against the period before", () => {
    const cards = buildCards(executiveAnswer(), "30D");
    expect(read(card(cards, "sales"))).toEqual(["2,480,320.00 THB Up 8.2%"]);
    expect(read(card(cards, "commission"))).toEqual(["96,412.50 THB Up 11.0%"]);
    expect(read(card(cards, "conversions"))).toEqual(["1,284 Up 16.5%"]);
    expect(read(card(cards, "approved"))).toEqual(["62.4%"]);
    expect(read(card(cards, "members"))).toEqual(["18,240 Up 1.7%"]);
    expect(read(card(cards, "newMembers"))).toEqual(["312 Down 8.5%"]);
    expect(read(card(cards, "liveBrands"))).toEqual(["204 of 633 Right now"]);
    expect(read(card(cards, "fees"))).toEqual(["6,240.00 THB All time"]);
  });

  it("gives the approval rate to one decimal, as drawn (62.4%)", () => {
    const health = executiveAnswer().conversionHealth as NonNullable<
      ReturnType<typeof executiveAnswer>["conversionHealth"]
    >;
    const cards = buildCards(
      executiveAnswer({
        conversionHealth: { ...health, approvedRatePct: 62.456 },
      }),
      "30D",
    );
    expect(read(card(cards, "approved"))).toEqual(["62.5%"]);
  });

  it("1A: a change or a trend line the server has nothing for yet is left out, and the card carries no waiting flag the page would not draw (#5807 review round 1, L5)", () => {
    const lineless = (cards: ScoreCard[]) =>
      cards.map((c) => [c.key, noLine(c)]);
    // The server sends no approval rate before, no daily member count, and
    // no history of the catalogue or the fees: those cards draw no line.
    const month = buildCards(executiveAnswer(), "30D");
    expect(lineless(month)).toEqual([
      ["sales", false],
      ["commission", false],
      ["conversions", false],
      ["approved", true],
      ["members", true],
      ["newMembers", false],
      ["liveBrands", true],
      ["fees", true],
    ]);
    const all = buildCards(executiveAnswer({ range: "all" }), "All");
    expect(lineless(all)).toEqual([
      ["sales", false],
      ["commission", false],
      ["conversions", false],
      ["approved", true],
      ["members", true],
      ["newMembers", false],
      ["liveBrands", true],
      ["fees", true],
    ]);
    // Nothing on a card says it waits: the page draws no "Change" or
    // "Trend line" placeholder, and the report writes none.
    for (const c of [...month, ...all]) {
      expect([c.key, Object.keys(c).filter((k) => /Waiting/.test(k))]).toEqual([
        c.key,
        [],
      ]);
    }
    // Last month: the member count is right now, said as such.
    const lastMonth = card(
      buildCards(executiveAnswer(), "Last month"),
      "members",
    );
    expect(lastMonth?.note).toBe("Right now");
    // No conversion to rate: the note says so, and there is no line.
    const unrated = card(buildCards(noSalesAnswer(), "7D"), "approved");
    expect([unrated?.note, noLine(unrated)]).toEqual([
      "No conversions to rate",
      true,
    ]);
    // A card the server does not send at all is Not available yet (1E).
    const missing = card(
      buildCards(executiveAnswer({ conversionHealth: undefined }), "30D"),
      "approved",
    );
    expect([missing?.lines, noLine(missing)]).toEqual([[], false]);
  });

  it("1E: Live brands with either count missing is Not available yet, never 'of NaN'", () => {
    const catalog = executiveAnswer().catalogHealth as NonNullable<
      ReturnType<typeof executiveAnswer>["catalogHealth"]
    >;
    for (const broken of [
      { ...catalog, totalOffers: undefined },
      { ...catalog, liveOffers: null },
    ]) {
      const cards = buildCards(
        executiveAnswer({
          catalogHealth: broken as unknown as typeof catalog,
        }),
        "30D",
      );
      expect(card(cards, "liveBrands")?.lines).toEqual([]);
    }
  });

  it("labels the partners' payout as commission, split into member cashback and GoGoCash's share", () => {
    const commission = card(buildCards(executiveAnswer(), "30D"), "commission");
    expect(CARD_LABELS.commission).toBe("Commission from partners");
    expect(commission?.parts.map((part) => part.label)).toEqual([
      "Cashback to members",
      "GoGoCash's share",
    ]);
    // Only the commission is split.
    for (const other of buildCards(executiveAnswer(), "30D")) {
      if (other.key !== "commission") expect(other.parts).toEqual([]);
    }
  });

  it("gives each currency its own line and change, never added or converted", () => {
    const cards = buildCards(
      executiveAnswer({
        currencyBreakdown: [THB_NOW, USD_NOW],
        priorCurrencyBreakdown: [USD_BEFORE, { ...THB_NOW, gmv: 2292348 }],
      }),
      "30D",
    );
    expect(read(card(cards, "sales"))).toEqual([
      "2,480,320.00 THB Up 8.2%",
      "1,520.40 USD Up 8.6%",
    ]);
    expect(read(card(cards, "commission"))).toEqual([
      "96,412.50 THB No change",
      "61.25 USD Down 12.5%",
    ]);
  });

  it("1E: a block the server does not send is Not available yet, never 0", () => {
    const cards = buildCards(
      executiveAnswer({
        conversionHealth: undefined,
        catalogHealth: undefined,
        withdrawQueue: undefined,
      }),
      "30D",
    );
    for (const key of ["approved", "liveBrands", "fees"] as const) {
      expect(card(cards, key)?.lines).toEqual([]);
    }
    expect(NOT_YET).toBe("Not available yet");
  });

  it("1E: a member count or an approval rate that is no number is Not available yet, never NaN", () => {
    const base = executiveAnswer();
    const health = base.conversionHealth as NonNullable<
      typeof base.conversionHealth
    >;
    const noMembers = executiveAnswer({
      kpis: {
        ...base.kpis,
        current: {
          ...base.kpis.current,
          gogocashUsers: undefined as unknown as number,
        },
      },
    });
    expect(card(buildCards(noMembers, "30D"), "members")?.lines).toEqual([]);
    // A count sent as text is no number either, never drawn as one.
    for (const count of ["18240", null, Number.NaN]) {
      const odd = executiveAnswer({
        kpis: {
          ...base.kpis,
          current: {
            ...base.kpis.current,
            gogocashUsers: count as unknown as number,
          },
        },
      });
      expect([count, card(buildCards(odd, "30D"), "members")?.lines]).toEqual([
        count,
        [],
      ]);
    }
    const noFees = executiveAnswer({
      withdrawQueue: {
        ...(base.withdrawQueue as NonNullable<typeof base.withdrawQueue>),
        feesCollected: null as unknown as number,
      },
    });
    expect(card(buildCards(noFees, "30D"), "fees")?.lines).toEqual([]);
    // A whole rate keeps its one decimal, as the board draws 62.4%.
    expect(
      read(
        card(
          buildCards(
            executiveAnswer({
              conversionHealth: { ...health, approvedRatePct: 62 },
            }),
            "30D",
          ),
          "approved",
        ),
      ),
    ).toEqual(["62.0%"]);
    for (const rate of [Number.NaN, "62.4"]) {
      const cards = buildCards(
        executiveAnswer({
          conversionHealth: {
            ...health,
            approvedRatePct: rate as unknown as number,
          },
        }),
        "30D",
      );
      expect(card(cards, "approved")?.lines).toEqual([]);
    }
  });

  it("1F: a period with no sales says so, and the approval rate has nothing to rate", () => {
    const cards = buildCards(noSalesAnswer(), "7D");
    expect(read(card(cards, "sales"))).toEqual(["0.00 THB No sales"]);
    expect(read(card(cards, "commission"))).toEqual(["0.00 THB No sales"]);
    expect(read(card(cards, "conversions"))).toEqual(["0 No sales"]);
    expect(read(card(cards, "approved"))).toEqual(["— No conversions to rate"]);
    expect(read(card(cards, "members"))).toEqual(["18,240 Up 1.7%"]);
    expect(read(card(cards, "newMembers"))).toEqual(["4 Down 33.3%"]);
  });

  it("1F: no sales after a period with sales says No sales, never Down 100.0%, in one currency or two", () => {
    const sold = (answer: ReturnType<typeof noSalesAnswer>) => {
      const cards = buildCards(answer, "7D");
      return (["sales", "commission", "conversions"] as const).map((key) => {
        const c = card(cards, key);
        return {
          key,
          read: read(c),
          deltas: c?.lines.map((line) => line.delta),
        };
      });
    };
    // The week before had sales: 0 against them would be a change.
    expect(noSalesAnswer().kpis.prior?.conversionCount).toBeGreaterThan(0);
    expect(sold(noSalesAnswer())).toEqual([
      { key: "sales", read: ["0.00 THB No sales"], deltas: [null] },
      { key: "commission", read: ["0.00 THB No sales"], deltas: [null] },
      { key: "conversions", read: ["0 No sales"], deltas: [null] },
    ]);
    const twoBefore = {
      ...noSalesAnswer(),
      priorCurrencyBreakdown: [THB_BEFORE, USD_BEFORE],
    };
    expect(sold(twoBefore)).toEqual([
      {
        key: "sales",
        read: ["0.00 THB No sales", "0.00 USD No sales"],
        deltas: [null, null],
      },
      {
        key: "commission",
        read: ["0.00 THB No sales", "0.00 USD No sales"],
        deltas: [null, null],
      },
      { key: "conversions", read: ["0 No sales"], deltas: [null] },
    ]);
  });

  it("D22: sales in another currency only are sales: no card says No sales, and each currency keeps its change", () => {
    // 40 conversions, all in MYR: no THB money, and a THB week before.
    const base = executiveAnswer();
    const myrOnly = executiveAnswer({
      kpis: {
        ...base.kpis,
        current: {
          ...base.kpis.current,
          conversionCount: 40,
          conversionTotalSaleAmount: 0,
          conversionTotalPayout: 0,
        },
      },
      currencyBreakdown: [
        { currency: "MYR", conversions: 40, gmv: 5000, payout: 200 },
      ],
    });
    const cards = buildCards(myrOnly, "30D");
    expect(read(card(cards, "sales"))).toEqual([
      "5,000.00 MYR",
      "0.00 THB Down 100.0%",
    ]);
    expect(read(card(cards, "commission"))).toEqual([
      "200.00 MYR",
      "0.00 THB Down 100.0%",
    ]);
    expect(read(card(cards, "conversions"))).toEqual(["40 Down 96.4%"]);
    for (const key of ["sales", "commission", "conversions"] as const) {
      expect([key, card(cards, key)?.note]).toEqual([key, null]);
    }
  });

  it("This month and Last month compare with the same number of days before", () => {
    for (const period of ["This month", "Last month"] as const) {
      const cards = buildCards(executiveAnswer(), period);
      expect(read(card(cards, "sales"))).toEqual(["2,480,320.00 THB Up 8.2%"]);
      expect(read(card(cards, "conversions"))).toEqual(["1,284 Up 16.5%"]);
      expect(read(card(cards, "newMembers"))).toEqual(["312 Down 8.5%"]);
    }
    expect(
      read(card(buildCards(executiveAnswer(), "This month"), "members")),
    ).toEqual(["18,240 Up 1.7%"]);
  });

  it("Last month: the member count is today's, so it says Right now and claims no change for the month", () => {
    // The API counts members as they are now, and the period before up to
    // its end: on 28/11 a change from 30/09 to 28/11 is not October's.
    const october = executiveAnswer({
      lastUpdated: "2026-11-28T03:00:00.000Z",
      period: {
        from: "2026-09-30T17:00:00.000Z",
        to: "2026-10-31T16:59:59.999Z",
      },
    });
    const members = card(buildCards(october, "Last month"), "members");
    expect(read(members)).toEqual(["18,240 Right now"]);
    expect(members?.lines[0].delta).toBeNull();
    // Whatever time the server stamps on it, Last month is over.
    expect(
      read(card(buildCards(executiveAnswer(), "Last month"), "members")),
    ).toEqual(["18,240 Right now"]);
  });

  it("any window that ended before the numbers were made shows members right now", () => {
    const ended = executiveAnswer({ lastUpdated: "2026-10-20T03:00:00.000Z" });
    expect(read(card(buildCards(ended, "30D"), "members"))).toEqual([
      "18,240 Right now",
    ]);
    // A rolling window stamped a few milliseconds after it ends is still open.
    const rolling = executiveAnswer({
      lastUpdated: "2026-10-15T05:00:00.005Z",
    });
    expect(read(card(buildCards(rolling, "30D"), "members"))).toEqual([
      "18,240 Up 1.7%",
    ]);
    // A time that is no date says nothing of when the window closed.
    const unknown = executiveAnswer({ lastUpdated: "not a date" });
    expect(read(card(buildCards(unknown, "30D"), "members"))).toEqual([
      "18,240 Up 1.7%",
    ]);
  });

  it("a currency only the period before had shows 0.00 in it, against what it had", () => {
    const cards = buildCards(
      executiveAnswer({
        currencyBreakdown: [THB_NOW],
        priorCurrencyBreakdown: [{ ...THB_NOW, gmv: 2292348 }, USD_BEFORE],
      }),
      "30D",
    );
    expect(read(card(cards, "sales"))).toEqual([
      "2,480,320.00 THB Up 8.2%",
      "0.00 USD Down 100.0%",
    ]);
  });

  it("draws the window's line from one day of activity, every other day as 0, never no line at all", () => {
    const answer = executiveAnswer();
    const cards = buildCards(
      executiveAnswer({
        statistics: {
          ...answer.statistics,
          day: {
            description: "",
            categories: ["2026-10-15"],
            series: [
              { name: "Conversions", data: [39] },
              { name: "Sale Amount", data: [76000] },
              { name: "Estimated Earnings", data: [2950] },
            ],
          },
        },
        growth: {
          ...(answer.growth as NonNullable<typeof answer.growth>),
          registrations: [{ date: "2026-10-02", users: 150 }],
        },
      }),
      "30D",
    );
    expect(card(cards, "sales")?.trend).toEqual(windowLine({ 29: 76000 }));
    expect(card(cards, "commission")?.trend).toEqual(windowLine({ 29: 2950 }));
    expect(card(cards, "conversions")?.trend).toEqual(windowLine({ 29: 39 }));
    expect(card(cards, "newMembers")?.trend).toEqual(windowLine({ 16: 150 }));
    for (const key of ["sales", "commission", "conversions", "newMembers"]) {
      expect([key, noLine(card(cards, key as ScoreCard["key"]))]).toEqual([
        key,
        false,
      ]);
    }
    // A window with no activity at all is a level line at 0: the server sent
    // the series, and it says nothing happened.
    // The API's 7D: 02/10 to 08/10, seven days (#5540).
    const quiet = buildCards(noSalesAnswer(), "7D");
    expect(card(quiet, "sales")?.trend).toEqual([0, 0, 0, 0, 0, 0, 0]);
  });

  it("a card with a figure and no series draws no trend line, and a window of one day says so (#5705, P3-21)", () => {
    const answer = executiveAnswer();
    // No daily bundle and no growth block: no series to draw a line from.
    const unsent = buildCards(
      executiveAnswer({
        statistics: { ...answer.statistics, day: undefined },
        growth: undefined,
      } as unknown as Partial<typeof answer>),
      "30D",
    );
    for (const key of ["sales", "commission", "conversions", "newMembers"]) {
      const c = card(unsent, key as ScoreCard["key"]);
      expect([key, c?.lines.length, c?.trend, noLine(c)]).toEqual([
        key,
        1,
        null,
        true,
      ]);
    }
    // A window of one day (This month on the 1st) has no line to draw.
    const oneDay = buildCards(
      executiveAnswer({
        lastUpdated: "2026-11-01T03:00:00.000Z",
        period: {
          from: "2026-10-31T17:00:00.000Z",
          to: "2026-11-01T16:59:59.999Z",
        },
        statistics: {
          ...answer.statistics,
          day: {
            description: "",
            categories: ["2026-11-01"],
            series: [{ name: "Sale Amount", data: [500] }],
          },
        },
      }),
      "This month",
    );
    expect([
      card(oneDay, "sales")?.trend,
      noLine(card(oneDay, "sales")),
      card(oneDay, "sales")?.trendOneDay,
    ]).toEqual([null, false, true]);
    // A card draws a line, the one-day note, or nothing: never two. A card
    // with no figure draws neither.
    for (const cards of [unsent, oneDay, buildCards(answer, "30D")]) {
      for (const c of cards) {
        const drawn = [Boolean(c.trend), c.trendOneDay];
        if (c.lines.length > 0) {
          expect([c.key, drawn.filter(Boolean).length <= 1]).toEqual([
            c.key,
            true,
          ]);
        } else {
          expect([c.key, ...drawn]).toEqual([c.key, false, false]);
        }
      }
    }
  });

  it("a window of one day waits on nothing: a card the server sends a series for says it has one day so far, never Waiting on the server", () => {
    const answer = executiveAnswer();
    // This month on the 1st: the server sends every daily series, and one
    // day is a point, not a line.
    const oneDay = buildCards(
      executiveAnswer({
        lastUpdated: "2026-11-01T03:00:00.000Z",
        period: {
          from: "2026-10-31T17:00:00.000Z",
          to: "2026-11-01T16:59:59.999Z",
        },
        statistics: {
          ...answer.statistics,
          day: {
            description: "",
            categories: ["2026-11-01"],
            series: [
              { name: "Conversions", data: [3] },
              { name: "Sale Amount", data: [500] },
              { name: "Estimated Earnings", data: [20] },
            ],
          },
        },
        growth: {
          ...(answer.growth as NonNullable<typeof answer.growth>),
          registrations: [{ date: "2026-11-01", users: 2 }],
        },
      }),
      "This month",
    );
    const gaps = oneDay.map((c) => [c.key, noLine(c), c.trendOneDay]);
    expect(gaps).toEqual([
      ["sales", false, true],
      ["commission", false, true],
      ["conversions", false, true],
      // These have no series on the server at all: no line, no note.
      ["approved", true, false],
      ["members", true, false],
      ["newMembers", false, true],
      ["liveBrands", true, false],
      ["fees", true, false],
    ]);
    // Money in another currency has no series of its own on the server
    // (D22): it waits on the server on a day as on a month.
    const myr = { currency: "MYR", conversions: 2, gmv: 300, payout: 12 };
    const other = buildCards(
      executiveAnswer({
        currencyBreakdown: [myr],
        period: {
          from: "2026-10-31T17:00:00.000Z",
          to: "2026-11-01T16:59:59.999Z",
        },
      }),
      "This month",
    );
    expect(
      ["sales", "commission"].map((key) => {
        const c = card(other, key as ScoreCard["key"]);
        return [key, noLine(c), c?.trendOneDay];
      }),
    ).toEqual([
      ["sales", true, false],
      ["commission", true, false],
    ]);
    // A day the server did not send at all still waits on it.
    const unsent = buildCards(
      executiveAnswer({
        period: {
          from: "2026-10-31T17:00:00.000Z",
          to: "2026-11-01T16:59:59.999Z",
        },
        statistics: { ...answer.statistics, day: undefined },
      } as unknown as Partial<typeof answer>),
      "This month",
    );
    expect(
      [card(unsent, "sales"), card(unsent, "conversions")].map((c) => [
        noLine(c),
        c?.trendOneDay,
      ]),
    ).toEqual([
      [true, false],
      [true, false],
    ]);
  });

  it("D22: a money trend line is drawn only when the window's money is in THB, the daily series' only currency", () => {
    const myr = {
      currency: "MYR",
      conversions: 40,
      gmv: 5000,
      payout: 250,
    };
    const trends = (overrides: Parameters<typeof executiveAnswer>[0]) => {
      const cards = buildCards(executiveAnswer(overrides), "30D");
      return ["sales", "commission", "conversions"].map((key) => {
        const c = card(cards, key as ScoreCard["key"]);
        return [key, c?.trend ? "line" : null, noLine(c)];
      });
    };
    // Sales only in MYR: the THB series is a line of zeros under 5,000.00
    // MYR, so the money lines wait; conversions count every currency.
    expect(
      trends({
        currencyBreakdown: [myr],
        priorCurrencyBreakdown: [{ ...myr, gmv: 4000, payout: 200 }],
      }),
    ).toEqual([
      ["sales", null, true],
      ["commission", null, true],
      ["conversions", "line", false],
    ]);
    // THB and USD: a THB line under both would leave USD out unsaid.
    expect(trends({ currencyBreakdown: [THB_NOW, USD_NOW] })).toEqual([
      ["sales", null, true],
      ["commission", null, true],
      ["conversions", "line", false],
    ]);
    // Each money line on its own figure: USD commission with no USD sales.
    expect(
      trends({
        currencyBreakdown: [
          THB_NOW,
          { currency: "USD", conversions: 1, gmv: 0, payout: 5 },
        ],
      }),
    ).toEqual([
      ["sales", "line", false],
      ["commission", null, true],
      ["conversions", "line", false],
    ]);
    // All THB, whatever its spelling, or another currency with no money in
    // the window (only the period before had it): the line is the window's.
    for (const overrides of [
      { currencyBreakdown: [{ ...THB_NOW, currency: " thb " }] },
      {
        currencyBreakdown: [
          THB_NOW,
          { currency: "USD", conversions: 0, gmv: 0, payout: 0 },
        ],
      },
      { currencyBreakdown: [THB_NOW], priorCurrencyBreakdown: [USD_BEFORE] },
      { currencyBreakdown: undefined, priorCurrencyBreakdown: undefined },
    ]) {
      expect(trends(overrides)).toEqual([
        ["sales", "line", false],
        ["commission", "line", false],
        ["conversions", "line", false],
      ]);
    }
  });

  it("All has no period before, so no card shows a change", () => {
    const cards = buildCards(executiveAnswer({ range: "all" }), "All");
    for (const c of cards) {
      for (const line of c.lines) expect(line.delta).toBeNull();
    }
  });

  it("only the numbers with a series to chart can be picked", () => {
    const cards = buildCards(executiveAnswer(), "30D");
    expect(cards.filter((c) => c.chart).map((c) => c.key)).toEqual([
      "sales",
      "commission",
      "conversions",
      "newMembers",
    ]);
    // 30 Bangkok days, 16/09 to 15/10; the server sent 14/10 and 15/10.
    expect(card(cards, "sales")?.trend).toEqual(
      windowLine({ 28: 80000, 29: 76000 }),
    );
    expect(card(cards, "commission")?.trend).toEqual(
      windowLine({ 28: 3100, 29: 2950 }),
    );
    expect(card(cards, "conversions")?.trend).toEqual(
      windowLine({ 28: 42, 29: 39 }),
    );
    // Registrations on 20/09, 02/10 and 14/10.
    expect(card(cards, "newMembers")?.trend).toEqual(
      windowLine({ 4: 100, 16: 150, 28: 62 }),
    );
    expect(card(cards, "members")?.trend).toBeNull();
  });

  it("draws a card's trend over every day of the window, a day with no activity as 0, so weeks with none are not one step", () => {
    const answer = executiveAnswer({
      growth: {
        ...(executiveAnswer().growth as NonNullable<
          ReturnType<typeof executiveAnswer>["growth"]
        >),
        // A 28-day gap, then two days running (probe P5).
        registrations: [
          { date: "2026-09-16", users: 5 },
          { date: "2026-10-14", users: 7 },
          { date: "2026-10-15", users: 9 },
        ],
      },
    });
    const trend = card(buildCards(answer, "30D"), "newMembers")?.trend;
    expect(trend).toEqual(windowLine({ 0: 5, 28: 7, 29: 9 }));
    // Whatever the viewer's clock says, the days are Bangkok's.
    for (const zone of VIEWER_ZONES) {
      inZone(zone, () => {
        expect([
          zone,
          card(buildCards(answer, "30D"), "newMembers")?.trend,
        ]).toEqual([zone, trend]);
      });
    }
  });

  it("All's trend starts on the first day the server sent, never in 1970, and runs to the window's end", () => {
    const all = executiveAnswer({
      range: "all",
      period: {
        from: "1970-01-01T00:00:00.000Z",
        to: "2026-10-15T05:00:00.000Z",
      },
    });
    const cards = buildCards(all, "All");
    expect(card(cards, "sales")?.trend).toEqual([80000, 76000]);
    // Registrations on 20/09, 02/10 and 14/10; the window ends on 15/10.
    const members = card(cards, "newMembers")?.trend;
    expect(members).toHaveLength(26);
    expect([members?.[0], members?.[12], members?.[24], members?.[25]]).toEqual(
      [100, 150, 62, 0],
    );
  });

  it("a trend line runs over the window's days only, and draws a day it cannot read as 0", () => {
    const answer = executiveAnswer();
    const day = (categories: string[], data: unknown[]) =>
      executiveAnswer({
        statistics: {
          ...answer.statistics,
          day: {
            description: "",
            categories,
            series: [{ name: "Sale Amount", data }],
          },
        } as typeof answer.statistics,
      });
    const sales = (a: ReturnType<typeof executiveAnswer>) =>
      card(buildCards(a, "30D"), "sales")?.trend;
    // One day inside the window, one before it: the one before is not drawn.
    expect(sales(day(["2026-08-01", "2026-10-15"], [5, 6]))).toEqual(
      windowLine({ 29: 6 }),
    );
    // A category that is no date, and a figure that is no number.
    expect(sales(day(["", "2026-10-14", "2026-10-15"], [1, "x", 6]))).toEqual(
      windowLine({ 29: 6 }),
    );
    expect(sales(day(["nope", "2026-10-14", "2026-10-15"], [1, 4, 6]))).toEqual(
      windowLine({ 28: 4, 29: 6 }),
    );
    // All starts on the first day sent: one that is no date is never it.
    const all = {
      ...day(["2026-10-0x", "2026-10-14", "2026-10-15"], [1, 4, 6]),
      range: "all" as const,
    };
    expect(card(buildCards(all, "All"), "sales")?.trend).toEqual([4, 6]);
  });

  it("keeps a trend line to its last ten years", () => {
    const answer = executiveAnswer();
    const all = executiveAnswer({
      range: "all",
      period: {
        from: "1970-01-01T00:00:00.000Z",
        to: "2026-10-15T05:00:00.000Z",
      },
      statistics: {
        ...answer.statistics,
        day: {
          description: "",
          categories: ["2001-01-01", "2026-10-14", "2026-10-15"],
          series: [{ name: "Sale Amount", data: [1, 2, 3] }],
        },
      } as typeof answer.statistics,
    });
    const trend = card(buildCards(all, "All"), "sales")?.trend;
    expect(trend).toHaveLength(3660);
    expect(trend?.slice(-3)).toEqual([0, 2, 3]);
    expect(trend?.[0]).toBe(0);
  });
});

/** "Cashback to members: 67,488.75 THB" for each part of the commission. */
function parts(cards: ScoreCard[]): string[][] {
  const commission = card(cards, "commission");
  if (!commission) throw new Error("no commission card");
  return commission.parts.map((part) => [
    part.label,
    ...(part.note
      ? [part.note]
      : part.lines.map((line) =>
          line.sent ? `${line.value} ${line.unit}` : `${NOT_YET} ${line.unit}`,
        )),
  ]);
}

describe("the commission's parts: member cashback and GoGoCash's share (#4366)", () => {
  it("asks the server for the share on every period but All, where the share read runs out of its 3 s bound", () => {
    expect(
      (["7D", "30D", "90D", "All", "This month", "Last month"] as const).map(
        (period) => [period, asksForShare(period)],
      ),
    ).toEqual([
      ["7D", true],
      ["30D", true],
      ["90D", true],
      ["All", false],
      ["This month", true],
      ["Last month", true],
    ]);
  });

  it("draws member cashback and GoGoCash's share from the period's lines, one per currency, in the server's order, never added or converted", () => {
    const cards = buildCards(
      executiveAnswer({ currencyBreakdown: [THB_NOW, USD_NOW] }),
      "30D",
    );
    expect(parts(cards)).toEqual([
      ["Cashback to members", "67,488.75 THB", "42.87 USD"],
      ["GoGoCash's share", "28,923.75 THB", "18.38 USD"],
    ]);
  });

  it("cuts each figure to 2 decimals, never rounds it, and keeps a share below 0 as the server sends it", () => {
    const cards = buildCards(
      executiveAnswer({
        currencyBreakdown: [
          { ...THB_NOW, memberCashback: 1.13, gogocashShare: 0.299 },
          {
            ...USD_NOW,
            payout: 10,
            memberCashback: 12.5,
            gogocashShare: -2.5,
          },
          {
            currency: "MYR",
            conversions: 1,
            gmv: 100,
            payout: 0.29,
            memberCashback: 0.2,
            gogocashShare: 0.09,
          },
          // A figure below 0 that cuts to nothing is 0.00, never -0.00.
          {
            currency: "SGD",
            conversions: 1,
            gmv: 10,
            payout: 0.29,
            memberCashback: 0.294,
            gogocashShare: -0.004,
          },
        ],
      }),
      "30D",
    );
    expect(parts(cards)).toEqual([
      ["Cashback to members", "1.13 THB", "12.50 USD", "0.20 MYR", "0.29 SGD"],
      ["GoGoCash's share", "0.29 THB", "-2.50 USD", "0.09 MYR", "0.00 SGD"],
    ]);
  });

  it("names a currency the server stored without one as the other figures do", () => {
    const cards = buildCards(
      executiveAnswer({
        currencyBreakdown: [{ ...USD_NOW, currency: "UNKNOWN" }],
      }),
      "30D",
    );
    expect(parts(cards)).toEqual([
      ["Cashback to members", "42.87 currency unknown"],
      ["GoGoCash's share", "18.38 currency unknown"],
    ]);
  });

  it("on All both parts wait on the server: the page does not ask for the share there", () => {
    // Even a line that carries the share is not drawn on All: the page did
    // not ask for it there, so it is never a figure of some other read.
    const cards = buildCards(
      executiveAnswer({ range: "all", currencyBreakdown: [THB_NOW] }),
      "All",
    );
    expect(parts(cards)).toEqual([
      ["Cashback to members", WAITING],
      ["GoGoCash's share", WAITING],
    ]);
  });

  it("1E: a share the server answers as unavailable is Not available yet, never 0", () => {
    const { memberCashback, gogocashShare, ...thb } = THB_NOW;
    expect([memberCashback, gogocashShare]).toEqual([67488.75, 28923.75]);
    // The Fee Structure could not be read, or the share read ran out of
    // its bound: no line carries the share.
    expect(
      parts(buildCards(executiveAnswer({ currencyBreakdown: [thb] }), "30D")),
    ).toEqual([
      ["Cashback to members", NOT_YET],
      ["GoGoCash's share", NOT_YET],
    ]);
    // A server from before #4416 sends no lines at all.
    expect(
      parts(
        buildCards(
          executiveAnswer({ currencyBreakdown: undefined } as never),
          "30D",
        ),
      ),
    ).toEqual([
      ["Cashback to members", NOT_YET],
      ["GoGoCash's share", NOT_YET],
    ]);
    expect(NOT_YET).toBe("Not available yet");
  });

  it("1E: a line whose sums did not add up is Not available yet in its own currency, and the others keep their figures", () => {
    const { memberCashback: _c, gogocashShare: _s, ...usd } = USD_NOW;
    const cards = buildCards(
      executiveAnswer({ currencyBreakdown: [THB_NOW, usd] }),
      "30D",
    );
    expect(parts(cards)).toEqual([
      ["Cashback to members", "67,488.75 THB", `${NOT_YET} USD`],
      ["GoGoCash's share", "28,923.75 THB", `${NOT_YET} USD`],
    ]);
  });

  it("1E: the two come together or not at all: one without the other, or one that is no number, is Not available yet", () => {
    for (const broken of [
      { ...THB_NOW, gogocashShare: undefined },
      { ...THB_NOW, memberCashback: undefined },
      { ...THB_NOW, memberCashback: null },
      { ...THB_NOW, gogocashShare: "28923.75" },
      { ...THB_NOW, memberCashback: Number.NaN },
      { ...THB_NOW, gogocashShare: Number.POSITIVE_INFINITY },
    ]) {
      const cards = buildCards(
        executiveAnswer({ currencyBreakdown: [broken as typeof THB_NOW] }),
        "30D",
      );
      expect(parts(cards)).toEqual([
        ["Cashback to members", NOT_YET],
        ["GoGoCash's share", NOT_YET],
      ]);
    }
  });

  it("1E: beside a line that carries the share, a line with one of the two is Not available yet in its own currency in both parts, never half a split", () => {
    for (const broken of [
      { ...USD_NOW, gogocashShare: undefined },
      { ...USD_NOW, memberCashback: undefined },
      { ...USD_NOW, gogocashShare: null },
      { ...USD_NOW, memberCashback: "42.87" },
      { ...USD_NOW, gogocashShare: Number.NaN },
    ]) {
      const cards = buildCards(
        executiveAnswer({
          currencyBreakdown: [THB_NOW, broken as typeof USD_NOW],
        }),
        "30D",
      );
      expect(parts(cards)).toEqual([
        ["Cashback to members", "67,488.75 THB", `${NOT_YET} USD`],
        ["GoGoCash's share", "28,923.75 THB", `${NOT_YET} USD`],
      ]);
    }
  });

  it("a period whose money the server sends as 0 is 0 in each part: the server worked it out", () => {
    const cards = buildCards(
      executiveAnswer({
        currencyBreakdown: [
          {
            currency: "THB",
            conversions: 4,
            gmv: 0,
            payout: 0,
            memberCashback: 0,
            gogocashShare: 0,
          },
        ],
      }),
      "30D",
    );
    expect(parts(cards)).toEqual([
      ["Cashback to members", "0.00 THB"],
      ["GoGoCash's share", "0.00 THB"],
    ]);
  });

  it("1F: a period with no sales says so in each part, never 0", () => {
    expect(parts(buildCards(noSalesAnswer(), "7D"))).toEqual([
      ["Cashback to members", "No sales"],
      ["GoGoCash's share", "No sales"],
    ]);
  });
});

describe("buildChart", () => {
  it("1A: sales by month: the last six months in THB, the last one so far", () => {
    const chart = buildChart(monthsAnswer(), "30D", "sales");
    expect(chart.title).toBe("Sales through GoGoCash by month");
    expect(chart.bars.map((b) => [b.label, b.text])).toEqual([
      ["May", "1,620,400"],
      ["Jun", "1,845,200"],
      ["Jul", "2,010,800"],
      ["Aug", "2,154,300"],
      ["Sep", "2,388,900"],
      ["Oct so far", "1,240,160"],
    ]);
    expect(chart.sentence).toBe(
      "Last 6 months. October runs to 15/10/2026. Amounts in THB.",
    );
    expect(chart.showValues).toBe(true);
    expect(chart.empty).toBeNull();
    expect(chart.notYet).toBe(false);
  });

  it("names the months on the server's calendar, whatever zone the viewer's machine had when the page loaded", async () => {
    // The month names come from formatters made when the model loads, so a
    // zone switched inside a test never reaches them: load the model again
    // in a zone west of UTC, where 1 May at 00:00 UTC is still 30 April.
    const saved = process.env.TZ;
    process.env.TZ = "America/Los_Angeles";
    try {
      vi.resetModules();
      const fresh = await import("./executiveModel");
      const chart = fresh.buildChart(monthsAnswer(), "30D", "sales");
      expect(chart.bars.map((b) => b.label)).toEqual([
        "May",
        "Jun",
        "Jul",
        "Aug",
        "Sep",
        "Oct so far",
      ]);
      expect(chart.sentence).toBe(
        "Last 6 months. October runs to 15/10/2026. Amounts in THB.",
      );
    } finally {
      if (saved === undefined) delete process.env.TZ;
      else process.env.TZ = saved;
      vi.resetModules();
    }
  });

  it("keeps the last six of the months the server sent, in order, when the window's dates cannot be read", () => {
    const answer = monthsAnswer();
    const months = [
      "2026-03",
      "2026-10",
      "2026-04",
      "2026-05",
      "2026-06",
      "2026-07",
      "2026-08",
      "2026-09",
    ];
    const chart = buildChart(
      monthsAnswer({
        period: { from: "not a date", to: "nor this" },
        statistics: {
          ...answer.statistics,
          month: {
            description: "",
            categories: months,
            series: [{ name: "Sale Amount", data: [3, 10, 4, 5, 6, 7, 8, 9] }],
          },
        } as typeof answer.statistics,
      }),
      "90D",
      "sales",
    );
    expect(chart.bars.map((b) => [b.key, b.value])).toEqual([
      ["2026-05", 5],
      ["2026-06", 6],
      ["2026-07", 7],
      ["2026-08", 8],
      ["2026-09", 9],
      ["2026-10", 10],
    ]);
  });

  it("draws a bar whose figure is no number as 0, never NaN", () => {
    const answer = monthsAnswer();
    const month = answer.statistics?.month;
    if (!month) throw new Error("the sample has no month bundle");
    const chart = buildChart(
      monthsAnswer({
        statistics: {
          ...answer.statistics,
          month: {
            ...month,
            series: [
              {
                name: "Sale Amount",
                data: [1620400, "x", null, Number.NaN, 2388900, 1240160],
              },
            ],
          },
        } as unknown as typeof answer.statistics,
      }),
      "30D",
      "sales",
    );
    expect(chart.bars.map((b) => [b.value, b.text])).toEqual([
      [1620400, "1,620,400"],
      [0, "0"],
      [0, "0"],
      [0, "0"],
      [2388900, "2,388,900"],
      [1240160, "1,240,160"],
    ]);
    expect(chart.summary).not.toContain("NaN");
  });

  it("30D, 90D and All draw the same six months: no part month under a whole month's name", () => {
    for (const period of ["30D", "90D", "All"] as const) {
      const chart = buildChart(monthsAnswer(), period, "sales");
      expect(chart.bars.map((b) => b.label)).toEqual([
        "May",
        "Jun",
        "Jul",
        "Aug",
        "Sep",
        "Oct so far",
      ]);
      expect(chart.sentence).toMatch(/^Last 6 months\. October runs to /);
    }
  });

  it("cuts the money over a bar to whole units, never rounds it up", () => {
    const base = monthsAnswer();
    const stats = base.statistics as NonNullable<typeof base.statistics>;
    const chart = buildChart(
      monthsAnswer({
        statistics: {
          ...stats,
          month: {
            ...stats.month,
            series: stats.month.series.map((s) =>
              s.name === "Sale Amount"
                ? { ...s, data: [1620400.75, 0, 0, 0, 0, 999.99] }
                : s,
            ),
          },
        },
      }),
      "30D",
      "sales",
    );
    expect([chart.bars[0].text, chart.bars[5].text]).toEqual([
      "1,620,400",
      "999",
    ]);
    expect(chart.summary).toContain("May 1,620,400,");
  });

  it("scales each bar by its value against the tallest", () => {
    const chart = buildChart(monthsAnswer(), "30D", "sales");
    const heights = chart.bars.map((b) => Math.round(b.heightPct * 10) / 10);
    // Sep 2,388,900 is the tallest; May 1,620,400 is 67.8% of it.
    expect(heights).toEqual([67.8, 77.2, 84.2, 90.2, 100, 51.9]);
    // A month whose reversals outweigh its sales is drawn flat, never below.
    const reversed = buildChart(
      monthsAnswer({
        statistics: {
          ...monthsAnswer().statistics,
          month: {
            description: "",
            categories: ["2026-09", "2026-10"],
            series: [{ name: "Sale Amount", data: [-500, 1000] }],
          },
        } as ReturnType<typeof monthsAnswer>["statistics"],
      }),
      "30D",
      "sales",
    );
    expect(reversed.bars.slice(-2).map((b) => b.heightPct)).toEqual([0, 100]);
  });

  it("draws the days the server sent in order when the window's dates cannot be read", () => {
    const answer = executiveAnswer();
    const chart = buildChart(
      executiveAnswer({
        period: { from: "not a date", to: "nor this" },
        statistics: {
          ...answer.statistics,
          day: {
            description: "",
            categories: ["2026-10-15", "2026-10-14"],
            series: [{ name: "Sale Amount", data: [76000, 80000] }],
          },
        } as typeof answer.statistics,
      }),
      "7D",
      "sales",
    );
    expect(chart.bars.map((b) => [b.label, b.value])).toEqual([
      ["14/10", 80000],
      ["15/10", 76000],
    ]);
    // A window that ends before it starts is no window either.
    const reversed = buildChart(
      executiveAnswer({
        period: {
          from: "2026-10-15T05:00:00.000Z",
          to: "2026-10-08T05:00:00.000Z",
        },
        statistics: {
          ...answer.statistics,
          day: {
            description: "",
            categories: ["2026-10-15", "2026-10-14"],
            series: [{ name: "Sale Amount", data: [76000, 80000] }],
          },
        } as typeof answer.statistics,
      }),
      "7D",
      "sales",
    );
    expect(reversed.bars.map((b) => [b.label, b.value])).toEqual([
      ["14/10", 80000],
      ["15/10", 76000],
    ]);
  });

  it("a registration whose count is no number is left out of New members, never NaN", () => {
    const answer = executiveAnswer({
      period: {
        from: "2026-10-08T17:00:00.000Z",
        to: "2026-10-15T05:00:00.000Z",
      },
      growth: {
        ...(executiveAnswer().growth as NonNullable<
          ReturnType<typeof executiveAnswer>["growth"]
        >),
        registrations: [
          { date: "2026-10-14", users: "x" as unknown as number },
          { date: "2026-10-14", users: 5 },
          { date: "2026-10-15", users: 7 },
        ],
      },
    });
    const chart = buildChart(answer, "7D", "newMembers");
    expect(chart.bars.slice(-2).map((b) => b.value)).toEqual([5, 7]);
    expect(card(buildCards(answer, "7D"), "newMembers")?.trend).toEqual([
      0, 0, 0, 0, 0, 5, 7,
    ]);
  });

  it("1B: the chart follows the picked card", () => {
    const chart = buildChart(monthsAnswer(), "30D", "conversions");
    expect(chart.title).toBe("Conversions by month");
    expect(chart.bars.map((b) => b.text)).toEqual([
      "812",
      "934",
      "1,021",
      "1,096",
      "1,190",
      "642",
    ]);
    // Only money says its currency.
    for (const key of ["conversions", "newMembers"] as const) {
      expect([key, buildChart(monthsAnswer(), "30D", key).sentence]).toEqual([
        key,
        "Last 6 months. October runs to 15/10/2026.",
      ]);
    }
  });

  it("1B: the Commission chart charts the partners' commission, never the sales, by month and by day", () => {
    const byMonth = buildChart(monthsAnswer(), "30D", "commission");
    expect(byMonth.title).toBe("Commission from partners by month");
    expect(byMonth.bars.map((b) => [b.label, b.text])).toEqual([
      ["May", "63,200"],
      ["Jun", "71,900"],
      ["Jul", "78,400"],
      ["Aug", "84,000"],
      ["Sep", "93,100"],
      ["Oct so far", "48,206"],
    ]);
    const byDay = buildChart(
      executiveAnswer({
        period: {
          from: "2026-10-08T17:00:00.000Z",
          to: "2026-10-15T05:00:00.000Z",
        },
      }),
      "7D",
      "commission",
    );
    expect(byDay.title).toBe("Commission from partners by day");
    expect(byDay.bars.slice(-2).map((b) => [b.label, b.text])).toEqual([
      ["14/10", "3,100"],
      ["15/10", "2,950"],
    ]);
  });

  it("draws a month with no activity as 0, so the six months run on", () => {
    const chart = buildChart(
      monthsAnswer({
        statistics: {
          ...monthsAnswer().statistics,
          month: {
            description: "",
            categories: ["2026-07", "2026-09"],
            series: [{ name: "Sale Amount", data: [5000, 7000] }],
          },
        } as ReturnType<typeof monthsAnswer>["statistics"],
      }),
      "All",
      "sales",
    );
    expect(chart.bars.map((b) => [b.label, b.value])).toEqual([
      ["May", 0],
      ["Jun", 0],
      ["Jul", 5000],
      ["Aug", 0],
      ["Sep", 7000],
      ["Oct so far", 0],
    ]);
    expect(chart.sentence).toMatch(/^Last 6 months\./);
  });

  it("keeps the last six months of a longer answer", () => {
    const answer = monthsAnswer({
      period: {
        from: "2025-12-31T17:00:00.000Z",
        to: "2026-08-31T16:59:59.999Z",
      },
    });
    const chart = buildChart(answer, "All", "sales");
    expect(chart.bars.map((b) => b.label)).toEqual([
      "Mar",
      "Apr",
      "May",
      "Jun",
      "Jul",
      "Aug",
    ]);
  });

  it("This month is drawn by day, a bar for every day so far", () => {
    const answer = executiveAnswer({
      period: {
        from: "2026-09-30T17:00:00.000Z",
        to: "2026-10-15T16:59:59.999Z",
      },
    });
    const chart = buildChart(answer, "This month", "sales");
    expect(chart.title).toBe("Sales through GoGoCash by day");
    expect(chart.bars).toHaveLength(15);
    expect(chart.bars.slice(-2).map((b) => [b.label, b.text])).toEqual([
      ["14/10", "80,000"],
      ["15/10", "76,000"],
    ]);
  });

  it("1C: the loading chart keeps the title it will have, by day or by month", () => {
    expect(chartTitle("7D", "sales")).toBe("Sales through GoGoCash by day");
    expect(chartTitle("Last month", "conversions")).toBe("Conversions by day");
    expect(chartTitle("90D", "newMembers")).toBe("New members by month");
  });

  it("says when other currencies are not in a THB chart", () => {
    const chart = buildChart(
      monthsAnswer({ currencyBreakdown: [THB_NOW, USD_NOW] }),
      "30D",
      "commission",
    );
    expect(chart.sentence).toMatch(
      /Amounts in THB; other currencies are not in this chart\.$/,
    );
    // A currency with commission and no sales (its sales reversed) still has
    // money the THB Commission chart leaves out.
    const commissionOnly = buildChart(
      monthsAnswer({
        currencyBreakdown: [
          THB_NOW,
          { currency: "USD", conversions: 2, gmv: 0, payout: 12.5 },
        ],
      }),
      "30D",
      "commission",
    );
    expect(commissionOnly.sentence).toMatch(
      /Amounts in THB; other currencies are not in this chart\.$/,
    );
  });

  it("leaves out the other-currencies note when another currency has no money", () => {
    const chart = buildChart(
      executiveAnswer({
        currencyBreakdown: [
          THB_NOW,
          { currency: "USD", conversions: 2, gmv: 0, payout: 0 },
        ],
      }),
      "30D",
      "sales",
    );
    expect(chart.sentence).toMatch(/ Amounts in THB\.$/);
    // A THB line in another case or with spaces is THB, never "other".
    const lower = buildChart(
      monthsAnswer({
        currencyBreakdown: [{ ...THB_NOW, currency: " thb " }],
      }),
      "30D",
      "sales",
    );
    expect(lower.sentence).toBe(
      "Last 6 months. October runs to 15/10/2026. Amounts in THB.",
    );
  });

  it("draws a short window by day, a bar for every day", () => {
    const answer = executiveAnswer({
      period: {
        from: "2026-10-08T17:00:00.000Z",
        to: "2026-10-15T05:00:00.000Z",
      },
    });
    const chart = buildChart(answer, "7D", "conversions");
    expect(chart.title).toBe("Conversions by day");
    // 09/10 to 15/10: the API's 7D at noon on 15/10 (#5540).
    expect(chart.bars).toHaveLength(7);
    expect(chart.bars.slice(-2).map((b) => [b.label, b.value])).toEqual([
      ["14/10", 42],
      ["15/10", 39],
    ]);
    expect(chart.bars[0].value).toBe(0);
  });

  it("draws every day of a calendar month: 31, 30 or 28 bars, with no figures over them", () => {
    const months = [
      ["2026-09-30T17:00:00.000Z", "2026-10-31T16:59:59.999Z", 31, "31/10"],
      ["2026-08-31T17:00:00.000Z", "2026-09-30T16:59:59.999Z", 30, "30/09"],
      ["2026-01-31T17:00:00.000Z", "2026-02-28T16:59:59.999Z", 28, "28/02"],
    ] as const;
    for (const [from, to, days, last] of months) {
      const chart = buildChart(
        executiveAnswer({ period: { from, to } }),
        "Last month",
        "sales",
      );
      expect(chart.bars).toHaveLength(days);
      expect(chart.bars[chart.bars.length - 1].label).toBe(last);
      expect(chart.showValues).toBe(false);
    }
  });

  it("draws the figures over the bars up to twelve bars, and none over more", () => {
    // 7D draws 8 bars; This month draws a bar for each day so far.
    const thisMonth = (to: string) =>
      buildChart(
        executiveAnswer({ period: { from: "2026-09-30T17:00:00.000Z", to } }),
        "This month",
        "sales",
      );
    const week = buildChart(
      executiveAnswer({
        period: {
          from: "2026-10-08T17:00:00.000Z",
          to: "2026-10-15T05:00:00.000Z",
        },
      }),
      "7D",
      "sales",
    );
    const twelfth = thisMonth("2026-10-12T16:59:59.999Z");
    const thirteenth = thisMonth("2026-10-13T16:59:59.999Z");
    expect([
      [week.bars.length, week.showValues],
      [twelfth.bars.length, twelfth.showValues],
      [thirteenth.bars.length, thirteenth.showValues],
    ]).toEqual([
      [7, true],
      [12, true],
      [13, false],
    ]);
  });

  it("says so far only of a month the window stops inside", () => {
    const answer = monthsAnswer({
      // Made on 02/11: October is over.
      lastUpdated: "2026-11-02T03:00:00.000Z",
      period: {
        from: "2026-04-30T17:00:00.000Z",
        to: "2026-10-31T16:59:59.999Z",
      },
    });
    const chart = buildChart(answer, "90D", "sales");
    expect(chart.bars.map((b) => b.label)).toEqual([
      "May",
      "Jun",
      "Jul",
      "Aug",
      "Sep",
      "Oct",
    ]);
    expect(chart.sentence).toBe("Last 6 months. Amounts in THB.");
  });

  it("on a month's last day, the month is still so far: the read ends at the end of today", () => {
    const answer = monthsAnswer({
      // 10:00 on 31/10 in Bangkok; the read runs to 23:59 that day.
      lastUpdated: "2026-10-31T03:00:00.000Z",
      period: {
        from: "2026-04-30T17:00:00.000Z",
        to: "2026-10-31T16:59:59.999Z",
      },
    });
    const chart = buildChart(answer, "30D", "sales");
    expect(chart.bars.map((b) => b.label).slice(-2)).toEqual([
      "Sep",
      "Oct so far",
    ]);
    expect(chart.sentence).toBe(
      "Last 6 months. October runs to 31/10/2026. Amounts in THB.",
    );
  });

  it("a month read made after its window ended still says so far of the month the window stops inside", () => {
    // The tab stayed open past midnight: the read to 15/10 was made on 16/10.
    const answer = monthsAnswer({ lastUpdated: "2026-10-16T01:00:00.000Z" });
    const chart = buildChart(answer, "30D", "sales");
    expect(chart.bars.map((b) => b.label).slice(-2)).toEqual([
      "Sep",
      "Oct so far",
    ]);
    expect(chart.sentence).toBe(
      "Last 6 months. October runs to 15/10/2026. Amounts in THB.",
    );
  });

  it("dates the chart on Bangkok days, whatever the viewer's clock says", () => {
    const october = executiveAnswer({
      lastUpdated: "2026-11-02T03:00:00.000Z",
      period: {
        from: "2026-09-30T17:00:00.000Z",
        to: "2026-10-31T16:59:59.999Z",
      },
    });
    for (const zone of VIEWER_ZONES) {
      inZone(zone, () => {
        const byDay = buildChart(october, "Last month", "sales");
        expect([zone, byDay.sentence]).toEqual([
          zone,
          "01/10/2026 to 31/10/2026. Amounts in THB.",
        ]);
        expect([zone, byDay.bars[0].label, byDay.bars.at(-1)?.label]).toEqual([
          zone,
          "01/10",
          "31/10",
        ]);
        const byMonth = buildChart(monthsAnswer(), "30D", "sales");
        expect([zone, byMonth.sentence]).toEqual([
          zone,
          "Last 6 months. October runs to 15/10/2026. Amounts in THB.",
        ]);
        const none = buildChart(noSalesAnswer(), "7D", "sales");
        expect([zone, none.empty?.text]).toEqual([
          zone,
          "No partner sent a sale between 02/10 and 08/10/2026.",
        ]);
      });
    }
  });

  it("1F: sales in another currency only: the THB chart says no THB sales, never that no partner sent a sale", () => {
    const answer = executiveAnswer();
    const stats = answer.statistics as NonNullable<typeof answer.statistics>;
    const zero = (bundle: typeof stats.day) => ({
      ...bundle,
      series: bundle.series.map((s) => ({ ...s, data: s.data.map(() => 0) })),
    });
    const myrOnly = executiveAnswer({
      kpis: {
        ...answer.kpis,
        current: {
          ...answer.kpis.current,
          conversionCount: 10,
          conversionTotalSaleAmount: 0,
          conversionTotalPayout: 0,
        },
      },
      currencyBreakdown: [
        { currency: "MYR", conversions: 10, gmv: 12000, payout: 300 },
      ],
      statistics: { ...stats, day: zero(stats.day), month: zero(stats.month) },
    });
    for (const key of ["sales", "commission"] as const) {
      const chart = buildChart(myrOnly, "30D", key);
      expect(chart.empty?.title).toBe("No THB sales in this period");
      expect(chart.empty?.text).not.toMatch(/No partner sent a sale/);
      expect(chart.empty?.text).toMatch(
        /other currencies are not in this chart/i,
      );
    }
  });

  it("1F: conversions with no THB money and no other currency: the THB chart says no THB sales, never that no partner sent a sale", () => {
    // Every conversion of the period was rejected or not eligible: counted,
    // with no money in THB and none in any other currency.
    const answer = executiveAnswer();
    const stats = answer.statistics as NonNullable<typeof answer.statistics>;
    const zero = (bundle: typeof stats.day) => ({
      ...bundle,
      series: bundle.series.map((s) => ({ ...s, data: s.data.map(() => 0) })),
    });
    const noThbMoney = executiveAnswer({
      kpis: {
        ...answer.kpis,
        current: {
          ...answer.kpis.current,
          conversionCount: 10,
          conversionTotalSaleAmount: 0,
          conversionTotalPayout: 0,
        },
      },
      currencyBreakdown: [
        { currency: "THB", conversions: 10, gmv: 0, payout: 0 },
      ],
      statistics: { ...stats, day: zero(stats.day), month: zero(stats.month) },
    });
    for (const key of ["sales", "commission"] as const) {
      expect([key, buildChart(noThbMoney, "30D", key).empty]).toEqual([
        key,
        {
          title: "No THB sales in this period",
          text: "No sale in THB between 16/09 and 15/10/2026.",
        },
      ]);
    }
  });

  it("counts new members from the registrations, by month", () => {
    const chart = buildChart(monthsAnswer(), "90D", "newMembers");
    expect(chart.title).toBe("New members by month");
    expect(chart.bars.map((b) => b.value)).toEqual([
      280, 301, 296, 330, 341, 150,
    ]);
  });

  it("1F: each empty chart names what is missing", () => {
    const answer = noSalesAnswer();
    const between = "02/10 and 08/10/2026";
    expect(buildChart(answer, "7D", "conversions").empty).toEqual({
      title: "No conversions in this period",
      text: `No partner sent a sale between ${between}.`,
    });
    const noOne = {
      ...answer,
      growth: {
        ...(answer.growth as NonNullable<typeof answer.growth>),
        registrations: [],
      },
    };
    expect(buildChart(noOne, "7D", "newMembers").empty).toEqual({
      title: "No new members in this period",
      text: `No one joined between ${between}.`,
    });
  });

  it("1F: a period with no sales draws no bars and says why", () => {
    const answer = noSalesAnswer();
    const chart = buildChart(answer, "7D", "sales");
    expect(chart.title).toBe("Sales through GoGoCash by day");
    expect(chart.empty).toEqual({
      title: "No sales in this period",
      text: "No partner sent a sale between 02/10 and 08/10/2026.",
    });
  });

  it("1E: a chart whose series the server does not send is Not available yet", () => {
    const chart = buildChart(
      executiveAnswer({ growth: undefined }),
      "30D",
      "newMembers",
    );
    expect(chart.notYet).toBe(true);
    expect(chart.bars).toEqual([]);
  });

  it("1E: a money bundle sent without its series is Not available yet, never a chart of zeros", () => {
    const withoutSales = (
      bundle: NonNullable<ReturnType<typeof monthsAnswer>["statistics"]>["day"],
    ) => ({
      ...bundle,
      series: bundle.series.filter((s) => s.name !== "Sale Amount"),
    });
    const months = monthsAnswer();
    const byMonth = buildChart(
      monthsAnswer({
        statistics: {
          ...months.statistics,
          month: withoutSales(months.statistics!.month),
        } as typeof months.statistics,
      }),
      "30D",
      "sales",
    );
    const days = executiveAnswer();
    const byDay = buildChart(
      executiveAnswer({
        statistics: {
          ...days.statistics,
          day: withoutSales(days.statistics!.day),
        } as typeof days.statistics,
      }),
      "7D",
      "sales",
    );
    for (const chart of [byMonth, byDay]) {
      expect(chart.notYet).toBe(true);
      expect(chart.bars).toEqual([]);
      expect(chart.empty).toBeNull();
    }
    // The bundle's other series still chart.
    expect(
      buildChart(
        monthsAnswer({
          statistics: {
            ...months.statistics,
            month: withoutSales(months.statistics!.month),
          } as typeof months.statistics,
        }),
        "30D",
        "conversions",
      ).notYet,
    ).toBe(false);
  });
});

describe("buildPartners", () => {
  it("lists where the sales came from with its share, and the total", () => {
    const partners = buildPartners(executiveAnswer());
    expect(
      partners.rows.map((row) => [
        row.initials,
        row.name,
        ...row.lines.map((l) => `${l.value} ${l.unit} · ${l.share}`),
      ]),
    ).toEqual([
      ["IA", "Involve Asia", "1,364,176.00 THB · 55% of sales"],
      ["AT", "AccessTrade", "620,080.00 THB · 25% of sales"],
      ["OP", "Optimise", "272,835.20 THB · 11% of sales"],
      ["IM", "Impact", "223,228.80 THB · 9% of sales"],
    ]);
    expect(partners.total.map((l) => `${l.value} ${l.unit}`)).toEqual([
      "2,480,320.00 THB",
    ]);
  });

  it("lists every other currency apart: each share is of the same currency's sales", () => {
    const partners = buildPartners(
      executiveAnswer({
        currencyBreakdown: [THB_NOW, USD_NOW],
        networkBreakdown: [
          {
            ...executiveAnswer().networkBreakdown[0],
            moneyByCurrency: [
              { currency: "THB", conversions: 700, gmv: 1364176, payout: 1 },
              { currency: "USD", conversions: 57, gmv: 760.2, payout: 1 },
            ],
          },
        ],
      }),
    );
    expect(
      partners.rows[0].lines.map((l) => `${l.value} ${l.unit} · ${l.share}`),
    ).toEqual([
      "1,364,176.00 THB · 55% of THB sales",
      "760.20 USD · 50% of USD sales",
    ]);
    expect(partners.total.map((l) => `${l.value} ${l.unit}`)).toEqual([
      "2,480,320.00 THB",
      "1,520.40 USD",
    ]);
  });

  it("a partner with sales never reads 0%, and one with less than all of them never 100%", () => {
    const base = executiveAnswer().networkBreakdown[0];
    const partner = (networkId: string, gmv: number) => ({
      ...base,
      networkId,
      networkName: networkId,
      gmv,
      moneyByCurrency: [{ currency: "THB", conversions: 1, gmv, payout: 0 }],
    });
    const shares = (rows: ReturnType<typeof partner>[], total: number) =>
      buildPartners(
        executiveAnswer({
          currencyBreakdown: [
            { currency: "THB", conversions: 2, gmv: total, payout: 0 },
          ],
          networkBreakdown: rows,
        }),
      ).rows.map((row) => row.lines[0].share);
    expect(
      shares([partner("Big", 99_600), partner("Small", 400)], 100_000),
    ).toEqual([">99% of sales", "<1% of sales"]);
    // Above 99% and under 1% say so, whatever they round to; a partner with
    // no sales is 0%, one with all of them 100%, the rest whole percents.
    expect(shares([partner("A", 99_100), partner("B", 900)], 100_000)).toEqual([
      ">99% of sales",
      "<1% of sales",
    ]);
    expect(
      shares([partner("All", 100_000), partner("None", 0)], 100_000),
    ).toEqual(["100% of sales", "0% of sales"]);
    expect(
      shares([partner("C", 98_600), partner("D", 1_400)], 100_000),
    ).toEqual(["99% of sales", "1% of sales"]);
    // Exactly 99% and exactly 1% are whole shares: no ">" or "<".
    expect(
      shares([partner("E", 99_000), partner("F", 1_000)], 100_000),
    ).toEqual(["99% of sales", "1% of sales"]);
  });

  it("a server from before #4416: rows and totals with no money per currency are THB, and a row with no sales figure has no share", () => {
    const base = executiveAnswer();
    // The contract types the field as sent; an old server leaves it out.
    const notSent = undefined as unknown as NonNullable<
      (typeof base.networkBreakdown)[number]["moneyByCurrency"]
    >;
    const before4416 = (currencyBreakdown: undefined | []) =>
      executiveAnswer({
        currencyBreakdown,
        networkBreakdown: base.networkBreakdown.map((row) => ({
          ...row,
          moneyByCurrency: notSent,
        })),
        topOffers: base.topOffers.map((row) => ({
          ...row,
          moneyByCurrency: notSent,
        })),
      });
    for (const breakdown of [undefined, [] as []]) {
      const answer = before4416(breakdown);
      const partners = buildPartners(answer);
      expect(
        partners.rows[0].lines.map((l) => `${l.value} ${l.unit} · ${l.share}`),
      ).toEqual(["1,364,176.00 THB · 55% of sales"]);
      expect(partners.total.map((l) => `${l.value} ${l.unit}`)).toEqual([
        "2,480,320.00 THB",
      ]);
      const [shopee] = buildBrands(answer);
      expect([
        shopee.sales.map((l) => `${l.value} ${l.unit} · ${l.share}`),
        shopee.commission,
      ]).toEqual([["806,104.00 THB · 32.5%"], ["30,580.00 THB"]]);
    }
    // The shape check asks an old row for no sales figure: no "NaN%".
    const noGmv = executiveAnswer({
      networkBreakdown: [
        {
          ...base.networkBreakdown[0],
          gmv: undefined as unknown as number,
          moneyByCurrency: notSent,
        },
      ],
    });
    expect(buildPartners(noGmv).rows[0].lines[0].share).toBe("");
  });

  it("a partner or brand with a blank name gets a ?, never a broken page", () => {
    const base = executiveAnswer();
    const blank = executiveAnswer({
      networkBreakdown: [{ ...base.networkBreakdown[0], networkName: "  " }],
      topOffers: [{ ...base.topOffers[0], offerName: " " }],
    });
    expect(buildPartners(blank).rows[0].initials).toBe("?");
    expect(buildBrands(blank)[0].initial).toBe("?");
  });

  it("a currency with no money is not counted, so the shares stay of all sales", () => {
    const partners = buildPartners(
      executiveAnswer({
        currencyBreakdown: [
          THB_NOW,
          { currency: "USD", conversions: 3, gmv: 0, payout: 0 },
        ],
      }),
    );
    expect(partners.rows[0].lines.map((l) => l.share)).toEqual([
      "55% of sales",
    ]);
  });
});

describe("buildBrands", () => {
  it("says the server picks the brands by conversions, and the page orders them by THB sales", () => {
    expect(brandsSentence(8)).toBe(
      "Ranked by THB sales, among the 8 brands with the most conversions.",
    );
    expect(brandsSentence(1)).toBe(
      "Ranked by THB sales, among the brands with the most conversions.",
    );
  });

  it("orders brands with the same THB sales by their conversions", () => {
    const answer = executiveAnswer();
    const [first] = answer.topOffers;
    const same = (offerId: number, name: string, conversions: number) => ({
      ...first,
      offerId,
      offerName: name,
      conversions,
      moneyByCurrency: [
        { currency: "THB", conversions, gmv: 1000, payout: 10 },
      ],
    });
    const brands = buildBrands({
      ...answer,
      topOffers: [same(1, "Fewer", 3), same(2, "More", 9)],
    });
    expect(brands.map((b) => b.name)).toEqual(["More", "Fewer"]);
  });

  it("ranks by THB sales even when a brand's first money line is in another currency, never by its first line", () => {
    const answer = executiveAnswer();
    const [first] = answer.topOffers;
    const brand = (
      offerId: number,
      name: string,
      money: { currency: string; gmv: number }[],
    ) => ({
      ...first,
      offerId,
      offerName: name,
      conversions: 10,
      moneyByCurrency: money.map((line) => ({
        ...line,
        conversions: 5,
        payout: 1,
      })),
    });
    // The server sorts each brand's lines by conversions, so a brand's
    // first line can be USD: comparing first lines would rank 9,000 USD
    // above 5,000 THB (D22: one currency is never compared with another).
    const brands = buildBrands({
      ...answer,
      topOffers: [
        brand(1, "USD first", [
          { currency: "USD", gmv: 9000 },
          { currency: "THB", gmv: 100 },
        ]),
        brand(2, "THB only", [{ currency: "THB", gmv: 5000 }]),
        brand(3, "USD only", [{ currency: "USD", gmv: 20000 }]),
      ],
    });
    expect(brands.map((b) => b.name)).toEqual([
      "THB only",
      "USD first",
      "USD only",
    ]);
  });

  it("pairs a brand's money with the page's by currency code, whatever its case", () => {
    const answer = executiveAnswer();
    const [first, second] = answer.topOffers;
    const brands = buildBrands({
      ...answer,
      topOffers: [
        second,
        {
          ...first,
          moneyByCurrency: [
            { currency: " thb ", conversions: 412, gmv: 806104, payout: 30580 },
          ],
        },
      ],
    });
    expect(brands[0].name).toBe("Shopee TH");
    expect(brands[0].sales.map((l) => l.share)).toEqual(["32.5%"]);
  });

  it("shows the top five by sales, with commission and conversions", () => {
    const brands = buildBrands(executiveAnswer());
    expect(brands.map((b) => b.name)).toEqual([
      "Shopee TH",
      "Lazada TH",
      "Agoda",
      "Klook",
      "Central Online",
    ]);
    const [shopee] = brands;
    expect(shopee.sales.map((l) => `${l.value} ${l.unit}`)).toEqual([
      "806,104.00 THB",
    ]);
    expect(shopee.sales.map((l) => l.share)).toEqual(["32.5%"]);
    expect(shopee.commission).toEqual(["30,580.00 THB"]);
    expect(shopee.conversions).toBe("412");
    expect(shopee.initial).toBe("S");
  });

  it("draws a brand's initial in capitals and its conversions with thousands commas", () => {
    const [shopee] = executiveAnswer().topOffers;
    const [brand] = buildBrands(
      executiveAnswer({
        topOffers: [{ ...shopee, offerName: "  klook ", conversions: 1284 }],
      }),
    );
    expect([brand.name, brand.initial, brand.conversions]).toEqual([
      "klook",
      "K",
      "1,284",
    ]);
  });

  it("a brand with sales never reads 0.0%, and one with less than all of them never 100.0%", () => {
    const [shopee] = executiveAnswer().topOffers;
    const brand = (offerId: number, offerName: string, gmv: number) => ({
      ...shopee,
      offerId,
      offerName,
      gmv,
      moneyByCurrency: [{ currency: "THB", conversions: 1, gmv, payout: 0 }],
    });
    const shares = (offers: ReturnType<typeof brand>[]) =>
      buildBrands(
        executiveAnswer({
          currencyBreakdown: [
            { currency: "THB", conversions: 2, gmv: 100_000, payout: 0 },
          ],
          topOffers: offers,
        }),
      ).map((row) => row.sales[0].share);
    expect(shares([brand(1, "Big", 99_960), brand(2, "Small", 40)])).toEqual([
      ">99.9%",
      "<0.1%",
    ]);
    expect(shares([brand(1, "All", 100_000), brand(2, "None", 0)])).toEqual([
      "100.0%",
      "0.0%",
    ]);
    expect(shares([brand(1, "A", 99_800), brand(2, "B", 200)])).toEqual([
      "99.8%",
      "0.2%",
    ]);
    // Exactly 99.9% and exactly 0.1% are whole shares: no ">" or "<".
    expect(shares([brand(1, "C", 99_900), brand(2, "D", 100)])).toEqual([
      "99.9%",
      "0.1%",
    ]);
  });

  it("draws a brand's logo only from an https address, else its initial", () => {
    const answer = executiveAnswer();
    const [first, second, third] = answer.topOffers;
    const brands = buildBrands({
      ...answer,
      topOffers: [
        { ...first, logoUrl: "https://cdn.example.com/shopee.png" },
        { ...second, logoUrl: "http://cdn.example.com/lazada.png" },
        { ...third, logoUrl: "javascript:alert(1)" },
      ],
    });
    expect(brands.map((b) => b.logoUrl)).toEqual([
      "https://cdn.example.com/shopee.png",
      null,
      null,
    ]);
  });
});

describe("buildRisks", () => {
  it("names the area and opens the page the risk is about", () => {
    const risks = buildRisks(executiveAnswer().alerts, () => true);
    expect(
      risks.map((r) => [r.severity, r.area, r.title, r.link?.label]),
    ).toEqual([
      [
        "High",
        "Money",
        "Aged withdrawals require review",
        "Open Withdraw requests",
      ],
      [
        "High",
        "Conversions",
        "Unknown conversion statuses require review",
        "Open Conversion lists",
      ],
      [
        "Medium",
        "Money",
        "Withdrawals waiting on member bank details",
        "Open Withdraw requests",
      ],
      ["Low", "Brands", "Live brand media is incomplete", "Open Brands"],
    ]);
    expect(risks[0].link?.href).toBe("/withdraw?status=pending");
    // Each severity in its own tone, as board 1A draws them.
    expect(risks.map((r) => [r.severity, r.tone])).toEqual([
      ["High", "danger"],
      ["High", "danger"],
      ["Medium", "warning"],
      ["Low", "neutral"],
    ]);
  });

  it("tags a risk on no listed page by its category, else Other", () => {
    const risk = (id: string, category?: string) => ({
      id,
      severity: "medium" as const,
      category: category as "catalog" | undefined,
      title: id,
      body: "",
      href: "/settings",
    });
    const risks = buildRisks(
      [
        risk("data", "data-quality"),
        risk("money", "withdrawals"),
        risk("none"),
        risk("odd", "weather"),
      ],
      () => true,
    );
    expect(risks.map((r) => [r.area, r.link])).toEqual([
      ["Data", null],
      ["Money", null],
      ["Other", null],
      ["Other", null],
    ]);
  });

  it("opens a page only on its own path: /withdrawals is not /withdraw", () => {
    const risks = buildRisks(
      ["/withdrawals", "/withdraw-old?x=1", "/brandsX", "/withdraw/123"].map(
        (href) => ({
          id: href,
          severity: "medium" as const,
          category: "catalog" as const,
          title: href,
          body: "",
          href,
        }),
      ),
      () => true,
    );
    expect(risks.map((r) => [r.key, r.area, r.link?.href ?? null])).toEqual([
      ["/withdrawals", "Brands", null],
      ["/withdraw-old?x=1", "Brands", null],
      ["/brandsX", "Brands", null],
      ["/withdraw/123", "Money", "/withdraw/123"],
    ]);
  });

  it("prints the pending withdrawals' total in the guide's money format, in THB, never as the server words it", () => {
    const pending = (body: string, category = "withdrawals") =>
      buildRisks(
        [
          {
            id: "withdraw-pending",
            severity: "medium",
            category: category as "withdrawals",
            title: "Withdrawal queue needs attention",
            body,
            href: "/withdraw?status=pending",
          },
        ],
        () => true,
      )[0].body;
    // The API writes `total.toLocaleString()`: no currency, as few decimals
    // as the figure has. Withdrawals are THB on the server.
    expect(pending("3 pending request(s) (1,234.5 total).")).toBe(
      "3 pending request(s) (1,234.50 THB total).",
    );
    expect(pending("1 pending request(s) (1,200,000 total).")).toBe(
      "1 pending request(s) (1,200,000.00 THB total).",
    );
    // Cut to two decimals, never rounded up.
    expect(pending("1 pending request(s) (12.349 total).")).toBe(
      "1 pending request(s) (12.34 THB total).",
    );
    // Any other words, and any other area's risk, are the server's own.
    expect(pending("2 pending request(s) are older than 48 hours.")).toBe(
      "2 pending request(s) are older than 48 hours.",
    );
    expect(pending("3 offers (5 total).", "catalog")).toBe(
      "3 offers (5 total).",
    );
  });

  it("reads a severity it does not know as Low, never High", () => {
    const [risk] = buildRisks(
      [
        {
          id: "odd",
          severity: "critical" as "high",
          title: "Odd",
          body: "",
          href: "/brands",
        },
      ],
      () => true,
    );
    expect([risk.severity, risk.tone]).toEqual(["Low", "neutral"]);
  });

  it("offers no link to a page the admin may not open, and never one off the admin", () => {
    const risks = buildRisks(
      [
        ...executiveAnswer().alerts,
        {
          id: "x",
          severity: "low",
          title: "Elsewhere",
          body: "",
          href: "https://example.com/withdraw",
        },
      ],
      (path) => path !== "/withdraw",
    );
    expect(risks.map((r) => r.link?.label ?? null)).toEqual([
      null,
      "Open Conversion lists",
      null,
      "Open Brands",
      null,
    ]);
  });
});

describe("export", () => {
  it("names the file after the period", () => {
    const answer = executiveAnswer();
    expect(exportFileName("30D", answer.period)).toBe(
      "executive-overview-16-09-2026-to-15-10-2026.csv",
    );
  });

  it("names All as all time, never as starting on 01/01/1970", () => {
    const answer = executiveAnswer({
      range: "all",
      period: {
        from: "1970-01-01T00:00:00.000Z",
        to: "2026-11-02T05:00:00.000Z",
      },
    });
    expect(exportFileName("All", answer.period)).toBe(
      "executive-overview-all-time-to-02-11-2026.csv",
    );
    const csv = buildExportCsv({
      range: "All",
      period: answer.period,
      cards: buildCards(answer, "All"),
      partners: buildPartners(answer),
      brands: buildBrands(answer),
      brandsSentence: brandsSentence(answer.topOffers.length),
    });
    expect(csv.split("\r\n")[1]).toBe('Period,"All time, to 02/11/2026",,,');
    expect(csv).not.toContain("1970");
  });

  it("writes the scorecard, By partner and Top brands as the page shows them, Not available yet included, one line per currency", () => {
    const answer = executiveAnswer({ currencyBreakdown: [THB_NOW, USD_NOW] });
    const csv = buildExportCsv({
      range: "30D",
      period: answer.period,
      cards: buildCards(answer, "30D"),
      partners: buildPartners(answer),
      brands: buildBrands(answer),
      brandsSentence: brandsSentence(answer.topOffers.length),
    });
    const lines = csv.split("\r\n");
    expect(lines[0]).toBe("Section,Item,Value,Unit,Change or note");
    expect(lines[1]).toBe("Period,16/09/2026 to 15/10/2026,,,");
    // The report says which brands it lists, as the page does.
    expect(lines).toContain(
      'Top brands by sales,"Ranked by THB sales, among the 6 brands with the most conversions.",,,',
    );
    expect(lines).toContain(
      "Scorecard,Sales through GoGoCash,2480320.00,THB,Up 8.2%",
    );
    expect(lines).toContain("Scorecard,Sales through GoGoCash,1520.40,USD,");
    // The commission's parts, one line per currency, as the card draws them.
    expect(lines).toContain("Scorecard,Cashback to members,67488.75,THB,");
    expect(lines).toContain("Scorecard,Cashback to members,42.87,USD,");
    expect(lines).toContain("Scorecard,GoGoCash's share,28923.75,THB,");
    expect(lines).toContain("Scorecard,GoGoCash's share,18.38,USD,");
    expect(lines).toContain(
      "By partner,Involve Asia,1364176.00,THB,55% of THB sales",
    );
    expect(lines).toContain("By partner,Total,1520.40,USD,");
    expect(lines).toContain(
      "Top brands by sales,Shopee TH: sales,806104.00,THB,32.5% of THB sales",
    );
    expect(lines).toContain(
      "Top brands by sales,Shopee TH: commission,30580.00,THB,",
    );
    expect(lines).toContain("Top brands by sales,Shopee TH: conversions,412,,");
  });

  it("writes a brand's commission unit whole, even when it is more than one word", () => {
    const answer = executiveAnswer();
    const [shopee] = answer.topOffers;
    const stored = {
      currency: "UNKNOWN",
      conversions: 3,
      gmv: 1290,
      payout: 1234.5,
    };
    const unknown = executiveAnswer({
      currencyBreakdown: [THB_NOW, stored],
      topOffers: [
        {
          ...shopee,
          offerName: "Mystery Shop",
          conversions: 1284,
          moneyByCurrency: [stored],
        },
      ],
    });
    const lines = buildExportCsv({
      range: "30D",
      period: unknown.period,
      cards: buildCards(unknown, "30D"),
      partners: buildPartners(unknown),
      brands: buildBrands(unknown),
      brandsSentence: brandsSentence(unknown.topOffers.length),
    }).split("\r\n");
    expect(lines).toContain(
      "Top brands by sales,Mystery Shop: commission,1234.50,currency unknown,",
    );
    expect(lines).toContain(
      "Top brands by sales,Mystery Shop: conversions,1284,,",
    );
  });

  it("1E: a card the server does not send is in the report as Not available yet, never left out", () => {
    const answer = executiveAnswer({
      conversionHealth: undefined,
      withdrawQueue: undefined,
    });
    const lines = buildExportCsv({
      range: "30D",
      period: answer.period,
      cards: buildCards(answer, "30D"),
      partners: buildPartners(answer),
      brands: buildBrands(answer),
      brandsSentence: brandsSentence(answer.topOffers.length),
    }).split("\r\n");
    expect(lines).toContain(
      "Scorecard,Approved by partners,Not available yet,,",
    );
    expect(lines).toContain(
      "Scorecard,Withdrawal fees kept,Not available yet,,",
    );
  });

  it("Last month: the report gives the member count as right now, with no change for the month", () => {
    const answer = executiveAnswer({
      lastUpdated: "2026-11-28T03:00:00.000Z",
      period: {
        from: "2026-09-30T17:00:00.000Z",
        to: "2026-10-31T16:59:59.999Z",
      },
    });
    const lines = buildExportCsv({
      range: "Last month",
      period: answer.period,
      cards: buildCards(answer, "Last month"),
      partners: buildPartners(answer),
      brands: buildBrands(answer),
      brandsSentence: brandsSentence(answer.topOffers.length),
    }).split("\r\n");
    expect(lines[1]).toBe("Period,01/10/2026 to 31/10/2026,,,");
    expect(lines).toContain("Scorecard,Members,18240,,Right now");
  });

  it("writes the commission's parts as the card draws them: waiting on All, Not available yet when the server leaves them out, No sales", () => {
    const report = (
      answer: ReturnType<typeof executiveAnswer>,
      range: Parameters<typeof buildCards>[1],
    ) =>
      buildExportCsv({
        range,
        period: answer.period,
        cards: buildCards(answer, range),
        partners: buildPartners(answer),
        brands: buildBrands(answer),
        brandsSentence: brandsSentence(answer.topOffers.length),
      })
        .split("\r\n")
        .filter((line) =>
          /^Scorecard,(Cashback to members|GoGoCash's share),/.test(line),
        );
    expect(report(executiveAnswer({ range: "all" }), "All")).toEqual([
      "Scorecard,Cashback to members,Waiting on the server,,",
      "Scorecard,GoGoCash's share,Waiting on the server,,",
    ]);
    expect(WAITING).toBe("Waiting on the server");
    const { memberCashback: _c, gogocashShare: _s, ...usd } = USD_NOW;
    expect(
      report(executiveAnswer({ currencyBreakdown: [THB_NOW, usd] }), "30D"),
    ).toEqual([
      "Scorecard,Cashback to members,67488.75,THB,",
      "Scorecard,Cashback to members,Not available yet,USD,",
      "Scorecard,GoGoCash's share,28923.75,THB,",
      "Scorecard,GoGoCash's share,Not available yet,USD,",
    ]);
    expect(
      report(executiveAnswer({ currencyBreakdown: [usd] }), "30D"),
    ).toEqual([
      "Scorecard,Cashback to members,Not available yet,,",
      "Scorecard,GoGoCash's share,Not available yet,,",
    ]);
    expect(report(noSalesAnswer(), "7D")).toEqual([
      "Scorecard,Cashback to members,,,No sales",
      "Scorecard,GoGoCash's share,,,No sales",
    ]);
  });

  it("leaves out a change the server has nothing for yet, as the page does (#5807 review round 1, L5)", () => {
    const answer = executiveAnswer();
    const lines = buildExportCsv({
      range: "30D",
      period: answer.period,
      cards: buildCards(answer, "30D"),
      partners: buildPartners(answer),
      brands: buildBrands(answer),
      brandsSentence: brandsSentence(answer.topOffers.length),
    }).split("\r\n");
    expect(lines).toContain("Scorecard,Approved by partners,62.4%,,");
    expect(lines).toContain("Scorecard,Live brands,204,of 633,Right now");
    expect(lines).toContain(
      "Scorecard,Withdrawal fees kept,6240.00,THB,All time",
    );
    expect(lines.join("\n")).not.toContain("Change · Waiting on the server");
    // A change the server sends is written as it is.
    expect(lines).toContain("Scorecard,Members,18240,,Up 1.7%");
  });

  it("names the file and the Period line on Bangkok days, whatever the viewer's clock says", () => {
    const answer = executiveAnswer({
      lastUpdated: "2026-11-02T03:00:00.000Z",
      period: {
        from: "2026-09-30T17:00:00.000Z",
        to: "2026-10-31T16:59:59.999Z",
      },
    });
    for (const zone of VIEWER_ZONES) {
      inZone(zone, () => {
        expect([zone, exportFileName("Last month", answer.period)]).toEqual([
          zone,
          "executive-overview-01-10-2026-to-31-10-2026.csv",
        ]);
        const csv = buildExportCsv({
          range: "Last month",
          period: answer.period,
          cards: buildCards(answer, "Last month"),
          partners: buildPartners(answer),
          brands: buildBrands(answer),
          brandsSentence: brandsSentence(answer.topOffers.length),
        });
        expect([zone, csv.split("\r\n")[1]]).toEqual([
          zone,
          "Period,01/10/2026 to 31/10/2026,,,",
        ]);
      });
    }
  });

  it("1F: a period with no sales writes the empty rate as a blank cell, and no brand line", () => {
    const answer = noSalesAnswer();
    const lines = buildExportCsv({
      range: "7D",
      period: answer.period,
      cards: buildCards(answer, "7D"),
      partners: buildPartners(answer),
      brands: buildBrands(answer),
      brandsSentence: brandsSentence(answer.topOffers.length),
    }).split("\r\n");
    expect(lines).toContain(
      "Scorecard,Approved by partners,,,No conversions to rate",
    );
    expect(lines.join("\n")).not.toContain("—");
    expect(lines.some((line) => line.startsWith("Top brands by sales,"))).toBe(
      false,
    );
  });
});

describe("bangkokDateTime", () => {
  it("prints when the numbers were made in Bangkok, like the window's days, whatever the viewer's clock says", () => {
    for (const zone of VIEWER_ZONES) {
      inZone(zone, () => {
        expect([
          zone,
          bangkokDateTime("2026-11-01T14:00:00.000Z"),
          // Midnight in Bangkok is 00:00 on the new day, never 24:00.
          bangkokDateTime("2026-10-31T17:00:00.000Z"),
          bangkokDateTime("2026-10-31T16:59:00.000Z"),
        ]).toEqual([
          zone,
          "01/11/2026 · 21:00",
          "01/11/2026 · 00:00",
          "31/10/2026 · 23:59",
        ]);
      });
    }
    expect(bangkokDateTime("not a date")).toBe("—");
    expect(bangkokDateTime(null)).toBe("—");
    expect(bangkokDateTime(undefined)).toBe("—");
  });
});

describe("readExecutiveAnswer (the page's own shape check)", () => {
  it("takes a whole answer, and one without the blocks it may leave out", () => {
    expect(readExecutiveAnswer(executiveAnswer())).toBeTruthy();
    expect(readExecutiveAnswer(monthsAnswer())).toBeTruthy();
    expect(
      readExecutiveAnswer({
        ...executiveAnswer(),
        growth: undefined,
        alerts: undefined,
        statistics: undefined,
      }),
    ).toBeTruthy();
    // A month bundle the server sends as null is one it left out.
    const answer = executiveAnswer();
    expect(
      readExecutiveAnswer({
        ...answer,
        statistics: { ...answer.statistics, month: null },
      }),
    ).toBeTruthy();
  });

  it("refuses a block the page reads that came back broken, so the page shows Could not load, never a crash", () => {
    const answer = executiveAnswer();
    const stats = answer.statistics as NonNullable<typeof answer.statistics>;
    const broken: unknown[] = [
      { ...answer, growth: {} },
      { ...answer, growth: { registrations: [null] } },
      {
        ...answer,
        statistics: { ...stats, month: { categories: ["2026-10"] } },
      },
      {
        ...answer,
        statistics: {
          ...stats,
          month: { categories: [], series: [{ name: "Sale Amount" }] },
        },
      },
      {
        ...answer,
        statistics: {
          ...stats,
          month: { categories: [], series: [{ data: [] }] },
        },
      },
      {
        ...answer,
        statistics: {
          ...stats,
          month: { categories: [], series: [{ name: 7, data: [] }] },
        },
      },
      { ...answer, alerts: {} },
      { ...answer, alerts: [null] },
      { ...answer, alerts: [{ ...answer.alerts[0], title: { text: "x" } }] },
      { ...answer, alerts: [{ ...answer.alerts[0], body: { text: "x" } }] },
      { ...answer, alerts: [{ ...answer.alerts[0], id: 7 }] },
      {},
    ];
    for (const value of broken) {
      expect(() => readExecutiveAnswer(value)).toThrow(
        DASHBOARD_ANSWER_INCOMPLETE,
      );
    }
  });
});
