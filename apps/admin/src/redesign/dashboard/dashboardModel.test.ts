import { SEEDED_COUNTRIES } from "@gogocash/contracts";
import { describe, expect, it } from "vitest";

import type { DashboardKpiBlock } from "@/types/api";

import {
  bankDetailsFailure,
  buildDailyConversions,
  buildKpiFrames,
  buildLineChart,
  buildShareRows,
  buildTasks,
  countryOptions,
  currencyUnit,
  dashboardMoney,
  deltaLabel,
  pageSubtitle,
  rangeSentence,
  taskCountLabel,
  toInsightRange,
  type DashboardMoney,
} from "./dashboardModel";

/**
 * Runs `run` on a machine set to `zone`, then puts the zone back. The API cuts
 * every window on Bangkok days, so what the page says of them must not move
 * with the viewer's clock: these zones are a day either side of it.
 */
const VIEWER_ZONES = [
  "UTC",
  "Asia/Bangkok",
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

/** The money of a view whose every conversion is THB. */
const THB_ONLY: DashboardMoney = {
  lines: [{ currency: "THB", gmv: 100, payout: 5 }],
  prior: null,
};

describe("deltaLabel", () => {
  it("says up, down or no change to one decimal", () => {
    expect(deltaLabel(1284, 1102)).toEqual({
      text: "Up 16.5%",
      direction: "up",
    });
    expect(deltaLabel(312, 341)).toEqual({
      text: "Down 8.5%",
      direction: "down",
    });
    expect(deltaLabel(100, 100)).toEqual({
      text: "No change",
      direction: "flat",
    });
  });

  it("has nothing to say without a period before", () => {
    expect(deltaLabel(5, null)).toBeNull();
    expect(deltaLabel(5, undefined)).toBeNull();
    expect(deltaLabel(5, 0)).toBeNull();
  });

  it("has nothing to say about a figure that is not a number, never NaN%", () => {
    expect(deltaLabel(Number.NaN, 5)).toBeNull();
    expect(deltaLabel(5, Number.NaN)).toBeNull();
    expect(deltaLabel(Number.POSITIVE_INFINITY, 5)).toBeNull();
    expect(deltaLabel(undefined as unknown as number, 5)).toBeNull();
  });
});

const KPIS: DashboardKpiBlock = {
  current: {
    gogocashUsers: 0,
    mycashbackUsers: 0,
    conversionCount: 1284,
    conversionTotalPayout: 96412.5,
    conversionTotalSaleAmount: 2480320,
  },
  prior: {
    gogocashUsers: 0,
    mycashbackUsers: 0,
    conversionCount: 1102,
    conversionTotalPayout: 86858.1,
    conversionTotalSaleAmount: 2292348,
  },
  newUsersInPeriod: 1,
  priorNewUsersInPeriod: 2,
};

const THB_LINE = {
  currency: "THB",
  conversions: 1200,
  gmv: 2480320,
  payout: 96412.5,
};
const USD_LINE = {
  currency: "USD",
  conversions: 84,
  gmv: 1520.4,
  payout: 61.25,
};
const PRIOR_THB = {
  currency: "THB",
  conversions: 1062,
  gmv: 2292348,
  payout: 86858.1,
};
const PRIOR_USD = { currency: "USD", conversions: 40, gmv: 1400, payout: 70 };
const ZERO_THB = { currency: "THB", gmv: 0, payout: 0 };

/** A window with no conversion, and none in the period before. */
const NOTHING_KPIS: DashboardKpiBlock = {
  current: {
    gogocashUsers: 0,
    mycashbackUsers: 0,
    conversionCount: 0,
    conversionTotalPayout: 0,
    conversionTotalSaleAmount: 0,
  },
  prior: {
    gogocashUsers: 0,
    mycashbackUsers: 0,
    conversionCount: 0,
    conversionTotalPayout: 0,
    conversionTotalSaleAmount: 0,
  },
  newUsersInPeriod: 0,
  priorNewUsersInPeriod: 0,
};

describe("dashboardMoney (D22: each currency in its own money)", () => {
  const base = { range: "30D" as const, market: "", kpis: KPIS };

  it("takes the server's line per currency, and the period before as it sent it", () => {
    expect(
      dashboardMoney({
        ...base,
        currencyBreakdown: [THB_LINE, USD_LINE],
        priorCurrencyBreakdown: [PRIOR_USD, PRIOR_THB],
      }),
    ).toEqual({
      lines: [THB_LINE, USD_LINE],
      prior: [PRIOR_USD, PRIOR_THB],
    });
  });

  it("has no period before for All", () => {
    expect(
      dashboardMoney({
        ...base,
        range: "All",
        kpis: { ...KPIS, prior: null },
        currencyBreakdown: [THB_LINE],
        priorCurrencyBreakdown: null,
      }),
    ).toEqual({ lines: [THB_LINE], prior: null });
  });

  it("has no period before for All, whatever the server sends with it", () => {
    // The server before the promote sends no lines before: All still
    // compares nothing, not the KPI totals before.
    expect(
      dashboardMoney({ ...base, range: "All", currencyBreakdown: [THB_LINE] }),
    ).toEqual({ lines: [THB_LINE], prior: null });
    // Nor the server with no breakdown, whatever KPI totals before it sends.
    expect(dashboardMoney({ ...base, range: "All" })).toEqual({
      lines: [{ currency: "THB", gmv: 2480320, payout: 96412.5 }],
      prior: null,
    });
    expect(
      dashboardMoney({
        ...base,
        range: "All",
        currencyBreakdown: [THB_LINE],
        priorCurrencyBreakdown: [PRIOR_THB],
      }),
    ).toEqual({ lines: [THB_LINE], prior: null });
  });

  it("nothing in either period: 0.00 THB for every country and Thailand, no currency for any other country", () => {
    const nothing = {
      ...base,
      range: "7D" as const,
      kpis: NOTHING_KPIS,
      currencyBreakdown: [],
      priorCurrencyBreakdown: [],
    };
    const zeroThb = { lines: [ZERO_THB], prior: [] };
    expect(dashboardMoney({ ...nothing, market: "" })).toEqual(zeroThb);
    expect(dashboardMoney({ ...nothing, market: "TH" })).toEqual(zeroThb);
    expect(dashboardMoney({ ...nothing, market: "LA" })).toEqual({
      lines: [],
      prior: [],
    });
    // Money only the period before had is compared, never a 0.00 THB.
    expect(
      dashboardMoney({
        ...nothing,
        market: "PH",
        priorCurrencyBreakdown: [PRIOR_USD],
      }),
    ).toEqual({ lines: [], prior: [PRIOR_USD] });
    expect(
      dashboardMoney({
        ...nothing,
        market: "",
        priorCurrencyBreakdown: [PRIOR_USD],
      }),
    ).toEqual({ lines: [], prior: [PRIOR_USD] });
    // A server without the breakdown: its THB totals say nothing of Laos.
    expect(
      dashboardMoney({ range: "7D", market: "LA", kpis: NOTHING_KPIS }),
    ).toEqual({ lines: [], prior: [ZERO_THB] });
    expect(
      dashboardMoney({ range: "7D", market: "TH", kpis: NOTHING_KPIS }),
    ).toEqual({ lines: [ZERO_THB], prior: [ZERO_THB] });
  });

  it("before the promote (#4416), compares THB with the KPI totals before and no other currency", () => {
    expect(
      dashboardMoney({ ...base, currencyBreakdown: [THB_LINE, USD_LINE] }),
    ).toEqual({
      lines: [THB_LINE, USD_LINE],
      prior: [{ currency: "THB", gmv: 2292348, payout: 86858.1 }],
    });
  });

  it("without the breakdown, shows the THB totals, or nothing for a non-Thai country whose money is elsewhere", () => {
    expect(dashboardMoney(base)).toEqual({
      lines: [{ currency: "THB", gmv: 2480320, payout: 96412.5 }],
      prior: [{ currency: "THB", gmv: 2292348, payout: 86858.1 }],
    });
    const noThb: DashboardKpiBlock = {
      ...KPIS,
      current: {
        ...KPIS.current,
        conversionTotalPayout: 0,
        conversionTotalSaleAmount: 0,
      },
    };
    expect(dashboardMoney({ ...base, market: "VN", kpis: noThb })).toBeNull();
    expect(
      dashboardMoney({ ...base, market: "TH", kpis: noThb }),
    ).not.toBeNull();
    expect(dashboardMoney({ ...base, kpis: noThb })).not.toBeNull();
  });
});

describe("currencyUnit", () => {
  it("prints the server's code, and words for a conversion stored without one", () => {
    expect(currencyUnit("THB")).toBe("THB");
    expect(currencyUnit("US D")).toBe("US D");
    expect(currencyUnit("UNKNOWN")).toBe("currency unknown");
  });
});

describe("buildKpiFrames", () => {
  /** [value, unit, change] of each line of a frame. */
  const linesOf = (frame: {
    lines: readonly {
      value: string;
      unit: string;
      delta: { text: string } | null;
    }[];
  }) =>
    frame.lines.map((line) => [
      line.value,
      line.unit,
      line.delta?.text ?? null,
    ]);

  it("prints money as two decimals beside its currency", () => {
    const frames = buildKpiFrames(KPIS, "30D", {
      lines: [THB_LINE],
      prior: [PRIOR_THB],
    });
    expect(frames.map((f) => [f.label, ...linesOf(f)])).toEqual([
      ["Conversions", ["1,284", "conversions", "Up 16.5%"]],
      ["Sales through GoGoCash", ["2,480,320.00", "THB", "Up 8.2%"]],
      ["Total payout", ["96,412.50", "THB", "Up 11.0%"]],
      ["New members", ["1", "member", "Down 50.0%"]],
    ]);
    expect(
      buildKpiFrames(
        { ...KPIS, current: { ...KPIS.current, conversionCount: 1 } },
        "30D",
        THB_ONLY,
      )[0].lines[0].unit,
    ).toBe("conversion");
  });

  it("gives one line per currency, compared with the same currency before, never added together", () => {
    const [, sales, payout] = buildKpiFrames(KPIS, "30D", {
      lines: [THB_LINE, USD_LINE],
      // The period before in another order: paired by currency, not position.
      prior: [PRIOR_USD, PRIOR_THB],
    });
    expect(linesOf(sales)).toEqual([
      ["2,480,320.00", "THB", "Up 8.2%"],
      ["1,520.40", "USD", "Up 8.6%"],
    ]);
    expect(linesOf(payout)).toEqual([
      ["96,412.50", "THB", "Up 11.0%"],
      ["61.25", "USD", "Down 12.5%"],
    ]);
  });

  it("shows a country's own currency only, with no 0.00 THB", () => {
    const [, sales, payout] = buildKpiFrames(
      {
        ...KPIS,
        current: {
          ...KPIS.current,
          conversionTotalPayout: 0,
          conversionTotalSaleAmount: 0,
        },
      },
      "30D",
      { lines: [USD_LINE], prior: [PRIOR_USD] },
    );
    expect(linesOf(sales)).toEqual([["1,520.40", "USD", "Up 8.6%"]]);
    expect(linesOf(payout)).toEqual([["61.25", "USD", "Down 12.5%"]]);
  });

  it("leaves out the change of a currency the period before did not have", () => {
    const [, sales] = buildKpiFrames(KPIS, "30D", {
      lines: [THB_LINE, USD_LINE],
      prior: [{ currency: "THB", gmv: 2292348, payout: 86858.1 }],
    });
    expect(linesOf(sales)).toEqual([
      ["2,480,320.00", "THB", "Up 8.2%"],
      ["1,520.40", "USD", null],
    ]);
  });

  it("pairs a line with the period before by its currency code, whatever its spacing or case", () => {
    const [, sales, payout] = buildKpiFrames(KPIS, "30D", {
      lines: [USD_LINE],
      prior: [{ ...PRIOR_USD, currency: " usd " }],
    });
    expect(linesOf(sales)).toEqual([["1,520.40", "USD", "Up 8.6%"]]);
    expect(linesOf(payout)).toEqual([["61.25", "USD", "Down 12.5%"]]);
  });

  it("shows a currency only the period before had as 0.00 in that currency, down 100%", () => {
    // Philippines, 7D: USD before, nothing now.
    const [, sales, payout] = buildKpiFrames(KPIS, "7D", {
      lines: [],
      prior: [PRIOR_USD],
    });
    expect(linesOf(sales)).toEqual([["0.00", "USD", "Down 100.0%"]]);
    expect(linesOf(payout)).toEqual([["0.00", "USD", "Down 100.0%"]]);

    // Every country: THB now, and money with no currency only before.
    const [, mixedSales] = buildKpiFrames(KPIS, "7D", {
      lines: [THB_LINE],
      prior: [PRIOR_THB, { currency: "UNKNOWN", gmv: 75, payout: 3.5 }],
    });
    expect(linesOf(mixedSales)).toEqual([
      ["2,480,320.00", "THB", "Up 8.2%"],
      ["0.00", "currency unknown", "Down 100.0%"],
    ]);
  });

  it("says none in this range, in no currency, when neither period had money", () => {
    for (const prior of [[], null, [ZERO_THB]]) {
      const [, sales, payout] = buildKpiFrames(KPIS, "7D", {
        lines: [],
        prior,
      });
      expect(linesOf(sales)).toEqual([["None", "in this range", null]]);
      expect(linesOf(payout)).toEqual([["None", "in this range", null]]);
    }
  });

  it("shows 0.00 THB when nothing converted", () => {
    const [, sales, payout] = buildKpiFrames(KPIS, "30D", {
      lines: [],
      prior: [PRIOR_THB],
    });
    expect(linesOf(sales)).toEqual([["0.00", "THB", "Down 100.0%"]]);
    expect(linesOf(payout)).toEqual([["0.00", "THB", "Down 100.0%"]]);
  });

  it("drops money when it is not available, and every change for All", () => {
    const notAvailable = buildKpiFrames(KPIS, "30D", null);
    expect(notAvailable[1].lines).toEqual([]);
    expect(notAvailable[2].lines).toEqual([]);
    expect(notAvailable[0].lines[0].delta).not.toBeNull();

    expect(
      buildKpiFrames(KPIS, "All", {
        lines: [THB_LINE, USD_LINE],
        prior: [PRIOR_THB, PRIOR_USD],
      }).every((f) => f.lines.every((line) => line.delta === null)),
    ).toBe(true);
  });
});

describe("buildTasks", () => {
  it("leaves out every row with nothing to do", () => {
    expect(
      buildTasks({
        insights: {
          withdrawByStatus: {
            pending: { count: 0, total: 0, oldestAt: null },
            approved: { count: 0, total: 0 },
            rejected: { count: 0, total: 0 },
          },
          withdrawMetrics: {
            approvalRatePct: null,
            pendingOver48hCount: 0,
            rejectedSharePct: null,
          },
          awaitingPayoutDetailsByCurrency: [],
        },
        missingStats: { byStatus: { submitted: 3 } },
        held: { rows: [], total: 0, truncated: false, payout_by_currency: {} },
      }),
    ).toEqual([]);
  });

  it("gives no held-since date for a list the server cut short", () => {
    const [task] = buildTasks({
      held: {
        rows: [{ held_since: "2026-10-13T01:15:00.000Z" }],
        total: 9,
        truncated: true,
        payout_by_currency: { THB: "10.5", USD: "2" },
      },
    });
    expect(task.detail).toBe("9 conversions");
    expect(task.amount).toBe("10.50 THB · 2.00 USD");
  });

  /** The insights withdrawal blocks with nothing pending, and this figure. */
  function waiting(
    awaitingPayoutDetailsByCurrency:
      { currency: string; count: number; total: number }[] | null | undefined,
  ) {
    return {
      withdrawByStatus: {
        pending: { count: 0, total: 0, oldestAt: null },
        approved: { count: 0, total: 0 },
        rejected: { count: 0, total: 0 },
      },
      withdrawMetrics: {
        approvalRatePct: null,
        pendingOver48hCount: 0,
        rejectedSharePct: null,
      },
      ...(awaitingPayoutDetailsByCurrency === undefined
        ? {}
        : { awaitingPayoutDetailsByCurrency }),
    };
  }

  it("shows the server's bank-details figure: every request counted, one amount per currency, never added together (#4965)", () => {
    const [task] = buildTasks({
      insights: waiting([
        { currency: "THB", count: 100, total: 1055 },
        { currency: "USD", count: 50, total: 99.5 },
      ]),
    });
    expect(task).toEqual({
      key: "bank-details",
      tone: "info",
      title: "Waiting on member bank details",
      detail: "150 requests",
      amount: "1,055.00 THB · 99.50 USD",
      action: {
        label: "View",
        href: "/withdraw?status=awaiting_payout_details",
        primary: false,
      },
    });
  });

  it("adds two lines of one currency in whole satang and cuts each amount, never rounding or keeping only the last line", () => {
    const [task] = buildTasks({
      insights: waiting([
        { currency: "THB", count: 1, total: 0.1 },
        { currency: "USD", count: 1, total: 1.239 },
        { currency: " thb ", count: 1, total: 0.2 },
      ]),
    });
    expect(task).toMatchObject({
      detail: "3 requests",
      amount: "0.30 THB · 1.23 USD",
    });
  });

  it("names one request, and prints money with no currency on record with no code, never as THB", () => {
    const [task] = buildTasks({
      insights: waiting([{ currency: "UNKNOWN", count: 1, total: 3.5 }]),
    });
    expect(task).toMatchObject({
      detail: "1 request",
      amount: "3.50 currency unknown",
    });
  });

  it("leaves the task out when no request waits, and when the figure did not come (null or an older server), never 0 requests", () => {
    for (const figure of [[], null, undefined]) {
      expect(
        buildTasks({ insights: waiting(figure) }),
        JSON.stringify(figure),
      ).toEqual([]);
    }
  });

  it("says the bank-details requests could not be checked when the figure did not come, and nothing when it did; only a null figure can come on a retry", () => {
    expect(bankDetailsFailure(waiting(null))).toEqual({
      kind: "failed",
      message: "The server could not total them just now.",
    });
    expect(bankDetailsFailure(waiting(undefined))).toEqual({
      kind: "notYet",
      message: "This server does not total them yet.",
    });
    expect(bankDetailsFailure(waiting([]))).toBeNull();
    expect(
      bankDetailsFailure(waiting([{ currency: "THB", count: 1, total: 800 }])),
    ).toBeNull();
  });

  it("counts the missing claims still to send", () => {
    expect(taskCountLabel(1) + " / " + taskCountLabel(1200)).toBe(
      "1 task needs your action / 1,200 tasks need your action",
    );
    const [task] = buildTasks({ missingStats: { byStatus: { pending: 1 } } });
    expect(task).toMatchObject({
      title: "Missing conversion claims not sent to the partner",
      detail: "1 claim",
      amount: "1 to send",
    });
  });
});

describe("conversions per day", () => {
  it("fills the days the server skipped with none", () => {
    const { points, average } = buildDailyConversions({
      period: {
        from: "2026-10-12T17:00:00.000Z",
        to: "2026-10-15T16:59:59.999Z",
      },
      day: {
        categories: ["2026-10-13", "2026-10-15"],
        series: [{ name: "Conversions", data: [6, 3] }],
      },
    });
    expect(points).toEqual([
      { date: "2026-10-13", count: 6 },
      { date: "2026-10-14", count: 0 },
      { date: "2026-10-15", count: 3 },
    ]);
    expect(average).toBe(3);
  });

  it("steps the axis in 1, 2 or 5 and labels the ends", () => {
    const chart = buildLineChart([
      { date: "2026-10-13", count: 56 },
      { date: "2026-10-14", count: 10 },
    ]);
    expect(chart.yTicks).toEqual([0, 20, 40, 60]);
    expect(chart.xTicks.map((t) => [t.label, t.align])).toEqual([
      ["13/10", "start"],
      ["14/10", "end"],
    ]);
    expect(chart.last?.label).toBe("14/10/2026: 10 conversions");
    expect(buildLineChart([]).last).toBeNull();
  });
});

describe("buildShareRows", () => {
  it("shows the share of all conversions and the right tile", () => {
    const [shopee, insecure] = buildShareRows(
      [
        {
          key: "1",
          name: "Shopee TH",
          conversions: 412,
          payout: 30580,
          logoUrl: "https://media.gogocash.co/s.webp",
        },
        {
          key: "2",
          name: "Lazada",
          conversions: 1,
          payout: 0,
          logoUrl: "http://plain.example.com/l.png",
        },
      ],
      1284,
      "brand",
      THB_ONLY,
    );
    expect(shopee).toMatchObject({
      share: "32%",
      payout: ["30,580.00 THB"],
      logo: {
        initials: "S",
        tone: "warm",
        url: "https://media.gogocash.co/s.webp",
      },
    });
    expect(insecure.logo).toEqual({ initials: "L", tone: "blue", url: null });

    const [partner] = buildShareRows(
      [{ key: "a", name: "AccessTrade", conversions: 5, payout: 1 }],
      0,
      "partner",
      null,
    );
    expect(partner).toMatchObject({
      share: "0%",
      payout: [],
      logo: { initials: "AT", tone: "plain", url: null },
    });
  });

  it("gives a row's payout in each of its currencies, never added together", () => {
    const mixed: DashboardMoney = {
      lines: [THB_LINE, USD_LINE],
      prior: null,
    };
    const [agoda, both, unknown] = buildShareRows(
      [
        {
          key: "agoda",
          name: "Agoda",
          conversions: 3,
          payout: 0,
          moneyByCurrency: [{ currency: "USD", gmv: 60.5, payout: 2.04 }],
        },
        {
          key: "klook",
          name: "Klook",
          conversions: 4,
          payout: 100,
          moneyByCurrency: [
            { currency: "THB", gmv: 1000, payout: 100 },
            { currency: "USD", gmv: 40, payout: 1.5 },
          ],
        },
        {
          key: "odd",
          name: "Odd",
          conversions: 1,
          payout: 0,
          moneyByCurrency: [{ currency: "UNKNOWN", gmv: 10, payout: 0.5 }],
        },
      ],
      8,
      "brand",
      mixed,
    );
    // A USD-only brand never reads 0.00 THB.
    expect(agoda.payout).toEqual(["2.04 USD"]);
    expect(both.payout).toEqual(["100.00 THB", "1.50 USD"]);
    expect(unknown.payout).toEqual(["0.50 currency unknown"]);
  });

  it("before the promote (#4416), shows a row's THB payout only when the view's money is all THB", () => {
    const row = { key: "s", name: "Shopee", conversions: 4, payout: 0 };
    expect(buildShareRows([row], 4, "brand", THB_ONLY)[0].payout).toEqual([
      "0.00 THB",
    ]);
    expect(
      buildShareRows([row], 4, "brand", { lines: [], prior: null })[0].payout,
    ).toEqual(["0.00 THB"]);
    expect(
      buildShareRows([row], 4, "brand", {
        lines: [THB_LINE, USD_LINE],
        prior: null,
      })[0].payout,
    ).toEqual([]);
    expect(
      buildShareRows([{ ...row, moneyByCurrency: [] }], 4, "brand", {
        lines: [USD_LINE],
        prior: null,
      })[0].payout,
    ).toEqual([]);
    // No lines at all is read as absent: the row keeps its THB payout.
    expect(
      buildShareRows(
        [{ ...row, payout: 12.5, moneyByCurrency: [] }],
        4,
        "brand",
        THB_ONLY,
      )[0].payout,
    ).toEqual(["12.50 THB"]);
  });
});

describe("words", () => {
  it("maps the toggle to the API's ranges", () => {
    expect(
      ["7D", "30D", "90D", "All"].map((r) => toInsightRange(r as "7D")),
    ).toEqual(["7d", "30d", "90d", "all"]);
  });

  it("states the window and when the numbers were made", () => {
    expect(
      rangeSentence("All", { from: "", to: "2026-10-15T10:00:00.000Z" }),
    ).toMatch(/^All time, to \d{2}\/10\/2026\.$/);
    expect(pageSubtitle("All", null)).toBe(
      "What needs you today, then how the platform did overall.",
    );
    expect(pageSubtitle("7D", "2026-10-15T02:30:00.000Z")).toMatch(
      /^What needs you today, then how the last 7 days went\. Updated \d{2}\/10\/2026 · \d{2}:\d{2}\.$/,
    );
  });

  it("names 7D, 30D and 90D by their Bangkok days, against the same dates one period earlier, at any minute and in every viewer's zone (#5540)", () => {
    // 30D at 00:00, 00:01, 12:00 and 23:59 on 15/10/2026 in Bangkok: the API
    // cuts it from 00:00 on 16/09.
    const thirty = [
      "2026-10-14T17:00:00.000Z",
      "2026-10-14T17:01:00.000Z",
      "2026-10-15T05:00:00.000Z",
      "2026-10-15T16:59:00.000Z",
    ].map((to) => ({ from: "2026-09-15T17:00:00.000Z", to }));
    for (const zone of VIEWER_ZONES) {
      inZone(zone, () => {
        for (const period of thirty) {
          expect([zone, period.to, rangeSentence("30D", period)]).toEqual([
            zone,
            period.to,
            "Last 30 days, 16/09/2026 to 15/10/2026, against the same dates one period earlier.",
          ]);
        }
        // 7D over a month's end one minute after midnight on 03/11, while
        // UTC still reads 02/11; 90D at noon on 15/10.
        expect([
          zone,
          rangeSentence("7D", {
            from: "2026-10-27T17:00:00.000Z",
            to: "2026-11-02T17:01:00.000Z",
          }),
          rangeSentence("90D", {
            from: "2026-07-17T17:00:00.000Z",
            to: "2026-10-15T05:00:00.000Z",
          }),
          rangeSentence("All", {
            from: "1970-01-01T00:00:00.000Z",
            to: "2026-10-14T17:01:00.000Z",
          }),
        ]).toEqual([
          zone,
          "Last 7 days, 28/10/2026 to 03/11/2026, against the same dates one period earlier.",
          "Last 90 days, 18/07/2026 to 15/10/2026, against the same dates one period earlier.",
          "All time, to 15/10/2026.",
        ]);
      });
    }
  });

  it("lists the seeded countries for HQ, else only the admin's own", () => {
    expect(countryOptions("all", SEEDED_COUNTRIES).map((c) => c.code)).toEqual([
      "TH",
      "VN",
      "PH",
      "LA",
      "ID",
      "SG",
      "MY",
      "MM",
    ]);
    expect(countryOptions(["KH", "VN"], SEEDED_COUNTRIES)).toEqual([
      { code: "VN", name: "Vietnam" },
      { code: "KH", name: expect.any(String) },
    ]);
  });
});
