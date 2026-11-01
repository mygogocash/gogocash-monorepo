import { SEEDED_COUNTRIES } from "@gogocash/contracts";
import { describe, expect, it } from "vitest";

import type { DashboardKpiBlock } from "@/types/api";

import {
  buildDailyConversions,
  buildKpiFrames,
  buildLineChart,
  buildShareRows,
  buildTasks,
  countryOptions,
  deltaLabel,
  moneyCoverage,
  pageSubtitle,
  rangeSentence,
  taskCountLabel,
  toInsightRange,
} from "./dashboardModel";

const COUNTED = { kind: "counted" } as const;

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
});

describe("moneyCoverage (#3679)", () => {
  const base = { market: "", conversions: 10, sale: 100, payout: 5 };

  it("counts the money when every conversion is THB, or there are none", () => {
    expect(
      moneyCoverage({
        ...base,
        currencyBreakdown: [
          { currency: "THB", conversions: 10, gmv: 100, payout: 5 },
        ],
      }),
    ).toEqual(COUNTED);
    expect(moneyCoverage({ ...base, currencyBreakdown: [] })).toEqual(COUNTED);
  });

  it("keeps the THB totals and counts what they leave out when currencies mix", () => {
    const coverage = moneyCoverage({
      ...base,
      currencyBreakdown: [
        { currency: "thb ", conversions: 7, gmv: 100, payout: 5 },
        { currency: "VND", conversions: 3, gmv: 0, payout: 0 },
      ],
    });
    expect(coverage).toEqual({ kind: "thbOnly", otherConversions: 3 });
  });

  it("marks the money not available when no conversion in view is THB", () => {
    expect(
      moneyCoverage({
        ...base,
        market: "VN",
        sale: 0,
        payout: 0,
        currencyBreakdown: [
          { currency: "VND", conversions: 10, gmv: 0, payout: 0 },
        ],
      }),
    ).toEqual({ kind: "notCounted" });
  });

  it("without the breakdown, reads a non-Thai country with no money as not counted", () => {
    const zero = { ...base, sale: 0, payout: 0 };
    expect(moneyCoverage({ ...zero, market: "VN" })).toEqual({
      kind: "notCounted",
    });
    expect(moneyCoverage({ ...zero, market: "TH" })).toEqual(COUNTED);
    expect(moneyCoverage({ ...zero, market: "" })).toEqual(COUNTED);
    expect(moneyCoverage({ ...zero, market: "VN", conversions: 0 })).toEqual(
      COUNTED,
    );
  });
});

describe("buildKpiFrames", () => {
  const kpis: DashboardKpiBlock = {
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

  it("prints money as two decimals beside THB", () => {
    const frames = buildKpiFrames(kpis, "30D", COUNTED);
    expect(frames.map((f) => [f.label, f.value, f.unit])).toEqual([
      ["Conversions", "1,284", "conversions"],
      ["Sales through GoGoCash", "2,480,320.00", "THB"],
      ["Total payout", "96,412.50", "THB"],
      ["New members", "1", "member"],
    ]);
    expect(frames[3].delta?.text).toBe("Down 50.0%");
    expect(
      buildKpiFrames(
        {
          ...kpis,
          current: { ...kpis.current, conversionCount: 1 },
        },
        "30D",
        COUNTED,
      )[0].unit,
    ).toBe("conversion");
  });

  it("drops money and its change when it is not counted, and every change for All", () => {
    const notCounted = buildKpiFrames(kpis, "30D", { kind: "notCounted" });
    expect(notCounted[1]).toMatchObject({ value: null, delta: null });
    expect(notCounted[2]).toMatchObject({ value: null, delta: null });
    expect(notCounted[0].delta).not.toBeNull();

    expect(
      buildKpiFrames(kpis, "All", COUNTED).every((f) => f.delta === null),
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

  it("shows the insights bank-details total per currency, or no amount when the figure is missing", () => {
    const twoCurrencies = buildTasks({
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
        awaitingPayoutDetailsByCurrency: [
          { currency: "THB", count: 100, total: 1055 },
          { currency: "USD", count: 50, total: 99.5 },
        ],
      },
    });
    expect(twoCurrencies[0]).toMatchObject({
      detail: "150 requests",
      amount: "1,055.00 THB · 99.50 USD",
    });

    const noFigure = buildTasks({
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
      },
    });
    expect(noFigure).toEqual([]);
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
      COUNTED,
    );
    expect(shopee).toMatchObject({
      share: "32%",
      payout: "30,580.00 THB",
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
      { kind: "notCounted" },
    );
    expect(partner).toMatchObject({
      share: "0%",
      payout: null,
      logo: { initials: "AT", tone: "plain", url: null },
    });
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
