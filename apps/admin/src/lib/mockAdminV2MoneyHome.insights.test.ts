import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cutMoneyToMinor } from "@gogocash/contracts";
import type { AdminV2DashboardInsightsAnswer } from "@/lib/api/adminV2MoneyHomeApi";
import { buildDashboardInsights } from "@/lib/dashboardInsightsBuilder";
import type { MockApiResult } from "@/lib/mockApiCore";
import { tryMockAdminV2MoneyHomeRequest } from "@/lib/mockAdminV2MoneyHome";

/** Noon in Bangkok on 30 Oct 2026: every fixture is dated back from it. */
const NOW = new Date("2026-10-30T05:00:00.000Z");
/**
 * #5540: 7d and 30d at NOW run from 00:00 Bangkok on their first day, 24/10
 * and 01/10, up to NOW.
 */
const FROM_7D = "2026-10-23T17:00:00.000Z";
const FROM_30D = "2026-09-30T17:00:00.000Z";
const INSIGHTS = "admin/dashboard/insights";
const FORBIDDEN =
  "You don't have permission for this action. Ask an administrator if you need access.";
const OUT_OF_SCOPE = "This record is outside your assigned markets.";
const INTERNAL = "Internal server error";
const MARKET_MESSAGE = "market must be a two-letter ISO 3166-1 alpha-2 code";
const INCLUDE_MESSAGE = "include must be share";
/** The query page 10 sends for GoGoCash's share (#4366). */
const SHARE = { include: "share" } as const;

/** One money line, in the API's key order. */
const line = (
  currency: string,
  conversions: number,
  gmv: number,
  payout: number,
) => ({ currency, conversions, gmv, payout });

/** A period line with GoGoCash's share (#4366), in the API's key order. */
const periodLine = (
  currency: string,
  conversions: number,
  gmv: number,
  payout: number,
  memberCashback: number,
  gogocashShare: number,
) => ({ currency, conversions, gmv, payout, memberCashback, gogocashShare });

const MONEY_KEYS = ["currency", "conversions", "gmv", "payout"];
const PERIOD_KEYS = [...MONEY_KEYS, "memberCashback", "gogocashShare"];

/** A Top brands or By partner row: `gmv` and `payout` are the THB line, or 0. */
function expectThbOnlyRow(
  row: {
    currency: string;
    gmv: number;
    payout: number;
    moneyByCurrency: { currency: string; gmv: number; payout: number }[];
  },
  label: string,
) {
  expect(row.currency, label).toBe("THB");
  const thb = row.moneyByCurrency.find((entry) => entry.currency === "THB");
  expect(row.gmv, label).toBe(thb?.gmv ?? 0);
  expect(row.payout, label).toBe(thb?.payout ?? 0);
}

/** The API's error envelope: four keys, no `error`. */
function apiError(statusCode: number, message: string, path: string) {
  return { statusCode, message, timestamp: expect.any(String), path };
}

/** Calls the hook the way `handleMockApiRequest` does; `path` has slashes. */
function call(
  query: Record<string, string> = {},
  role = "super_admin",
  method = "GET",
  path = INSIGHTS,
): MockApiResult | null {
  return tryMockAdminV2MoneyHomeRequest({
    method,
    path: path.split("/"),
    searchParams: new URLSearchParams(query),
    body: undefined,
    role,
  });
}

function answer(result: MockApiResult | null): MockApiResult {
  expect(result, "the mock owns this route").not.toBeNull();
  return result!;
}

/** A 200 answer, typed as the client types it. */
function insights(
  query: Record<string, string> = {},
): AdminV2DashboardInsightsAnswer {
  const result = answer(call(query));
  expect(result.status, JSON.stringify(query)).toBe(200);
  return result.body as AdminV2DashboardInsightsAnswer;
}

function setState(state: string) {
  vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", `dashboard-insights:${state}`);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("BE-28 and BE-27 dashboard insights (#4378)", () => {
  it("answers only GET admin/dashboard/insights; the classic mock path and the other dashboard reads stay with older handlers", () => {
    expect(answer(call()).status).toBe(200);
    const others: [string, string][] = [
      ["GET", "dashboard/insights"],
      ["GET", "admin/dashboard/summary"],
      ["GET", "admin/dashboard/stats"],
      ["GET", `${INSIGHTS}/export`],
      ["POST", INSIGHTS],
    ];
    for (const [method, path] of others) {
      expect(
        call({}, "super_admin", method, path),
        `${method} ${path}`,
      ).toBeNull();
    }
  });

  it("gives one money line per currency for the last 30 days, each conversion cut before the sum, never rounded", () => {
    const body = insights();
    expect(body.range).toBe("30d");
    expect(body.currency).toBe("THB");
    expect(body.period).toEqual({ from: FROM_30D, to: NOW.toISOString() });
    // THB payout: 50.009 -> 50.00 and 12.346 -> 12.34 (never 50.01 or
    // 12.35), plus 0.10, 0.20 and 1.50. The raw amounts' sum would cut to
    // 64.15. USD payout: 2.019 -> 2.01, 0.019 -> 0.01 twice, plus 1.00.
    expect(body.currencyBreakdown).toMatchObject([
      line("THB", 8, 1275.85, 64.14),
      line("USD", 4, 81.01, 3.03),
      line("UNKNOWN", 1, 75, 3.5),
    ]);
  });

  it("gives GoGoCash's share on each period line when asked (include=share): the commission less what members' wallets show, each order cut before the sum (#4366)", () => {
    const body = insights(SHARE);
    // THB cashback at the 30% fee: 50.009 -> 35.0063 -> 35.00, 12.346 ->
    // 8.6422 -> 8.64, 0.10 -> 0.07, 0.20 -> 0.14, 1.50 -> 1.05. That is 44.90
    // of the 64.14 commission, so 19.24 is GoGoCash's. USD: Agoda's wallet
    // shows its Max cap of 1.00, 0.019 -> 0.0133 -> 0.01 twice, 1.00 -> 0.70.
    // UNKNOWN: a guest's order, in no member's wallet, so all 3.50 is
    // GoGoCash's.
    expect(body.currencyBreakdown).toEqual([
      periodLine("THB", 8, 1275.85, 64.14, 44.9, 19.24),
      periodLine("USD", 4, 81.01, 3.03, 1.72, 1.31),
      periodLine("UNKNOWN", 1, 75, 3.5, 0, 3.5),
    ]);
    expect(body.priorCurrencyBreakdown).toEqual([
      periodLine("THB", 2, 800, 40, 28, 12),
      periodLine("USD", 1, 30, 1.5, 1.05, 0.45),
    ]);
    expect(insights({ ...SHARE, market: "VN" }).currencyBreakdown).toEqual([
      periodLine("USD", 3, 61.01, 2.03, 1.02, 1.01),
    ]);
  });

  it("answers the period lines without the share when the request does not ask for it, as the API does for page 7 (#4366 review round 2)", () => {
    const queries: Record<string, string>[] = [
      {},
      { range: "all" },
      { range: "7d", market: "VN" },
    ];
    for (const query of queries) {
      const body = insights(query);
      const label = JSON.stringify(query);
      const lines = [
        ...body.currencyBreakdown,
        ...(body.priorCurrencyBreakdown ?? []),
      ];
      expect(lines.length, label).toBeGreaterThan(0);
      for (const row of lines) {
        expect(Object.keys(row), label).toEqual(MONEY_KEYS);
      }
      // Only the share goes: the money is the asked-for answer's.
      const asked = insights({ ...query, ...SHARE });
      expect(body.currencyBreakdown, label).toEqual(
        asked.currencyBreakdown.map(({ currency, conversions, gmv, payout }) =>
          line(currency, conversions, gmv, payout),
        ),
      );
      expect(body.topOffers, label).toEqual(asked.topOffers);
      expect(body.kpis, label).toEqual(asked.kpis);
    }
  });

  it("refuses an include that is not share with the DTO's words", () => {
    for (const include of ["Share", "SHARE", "shares", " share", "", "all"]) {
      expect(answer(call({ include })).body, include).toEqual(
        apiError(
          400,
          INCLUDE_MESSAGE,
          "/admin/dashboard/insights?include=[redacted]",
        ),
      );
    }
    const twice = tryMockAdminV2MoneyHomeRequest({
      method: "GET",
      path: INSIGHTS.split("/"),
      searchParams: new URLSearchParams([
        ["include", "share"],
        ["include", "share"],
      ]),
      body: undefined,
      role: "super_admin",
    });
    expect(twice?.status).toBe(400);
  });

  it("answers the period lines without the share in the no-share state, as the API does when it cannot work the share out (#4274's Not available yet)", () => {
    setState("no-share");
    const queries: Record<string, string>[] = [
      SHARE,
      { ...SHARE, range: "all" },
      { ...SHARE, market: "VN" },
    ];
    for (const query of queries) {
      const body = insights(query);
      const label = JSON.stringify(query);
      const lines = [
        ...body.currencyBreakdown,
        ...(body.priorCurrencyBreakdown ?? []),
      ];
      expect(lines.length, label).toBeGreaterThan(0);
      for (const row of lines) {
        expect(Object.keys(row), label).toEqual(MONEY_KEYS);
      }
    }
    // Only the share goes: the money is the success answer's.
    const without = insights(SHARE);
    vi.unstubAllEnvs();
    const withShare = insights(SHARE);
    expect(without.currencyBreakdown).toEqual(
      withShare.currencyBreakdown.map(
        ({ currency, conversions, gmv, payout }) =>
          line(currency, conversions, gmv, payout),
      ),
    );
    expect(without.topOffers).toEqual(withShare.topOffers);
    expect(without.kpis).toEqual(withShare.kpis);
  });

  it("answers success for every other key in the no-share state", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "*:no-share");
    expect(insights(SHARE).currencyBreakdown[0]).not.toHaveProperty(
      "gogocashShare",
    );
    for (const path of [
      "admin/transactions",
      "admin/referral-unpaid",
      "admin/money-operations/mycashback/stranded",
    ]) {
      expect(call({}, "super_admin", "GET", path)?.status, path).toBe(200);
    }
  });

  it("keeps payout = member cashback + GoGoCash's share to the satang on every period line, and never puts the share on a Top brands or By partner line", () => {
    const queries: Record<string, string>[] = [
      {},
      { market: "TH" },
      { market: "VN" },
      { market: "PH" },
      { range: "7d" },
      { range: "90d" },
      { range: "all" },
      { range: "custom:2026-08-01:2026-10-30" },
    ];
    let lines = 0;
    for (const query of queries) {
      const body = insights({ ...query, ...SHARE });
      const label = JSON.stringify(query);
      for (const row of [
        ...body.currencyBreakdown,
        ...(body.priorCurrencyBreakdown ?? []),
      ]) {
        lines += 1;
        expect(Object.keys(row), label).toEqual(PERIOD_KEYS);
        expect(cutMoneyToMinor(row.payout), `${label} ${row.currency}`).toBe(
          cutMoneyToMinor(row.memberCashback!) +
            cutMoneyToMinor(row.gogocashShare!),
        );
      }
      for (const row of [...body.topOffers, ...body.networkBreakdown]) {
        for (const money of row.moneyByCurrency) {
          expect(Object.keys(money), label).toEqual(MONEY_KEYS);
        }
      }
    }
    expect(lines).toBeGreaterThan(10);
  });

  it("keeps the period before for the change lines, and none for all", () => {
    expect(insights().priorCurrencyBreakdown).toMatchObject([
      line("THB", 2, 800, 40),
      line("USD", 1, 30, 1.5),
    ]);
    const all = insights({ range: "all" });
    expect(all.range).toBe("all");
    expect(all.period).toEqual({
      from: "1970-01-01T00:00:00.000Z",
      to: NOW.toISOString(),
    });
    expect(all.priorCurrencyBreakdown).toBeNull();
    expect(all.kpis.prior).toBeNull();
  });

  it("lists Top brands by partner offer: THB-only money beside the offer's lines per currency", () => {
    const { topOffers } = insights();
    expect(topOffers.map((row) => row.offerId)).toEqual([
      101, 404, 202, 303, 710, 505,
    ]);
    expect(topOffers[0]).toEqual({
      offerId: 101,
      offerName: "Shopee Thailand",
      merchantId: 9101,
      networkId: "involve",
      providerAccount: "default",
      logoUrl: "/images/brand/brand-01.svg",
      conversions: 5,
      gmv: 1250.55,
      payout: 62.34,
      currency: "THB",
      moneyByCurrency: [
        line("THB", 4, 1250.55, 62.34),
        line("UNKNOWN", 1, 75, 3.5),
      ],
    });
    expect(topOffers[1]).toMatchObject({
      offerId: 404,
      offerName: "Agoda",
      networkId: "optimise",
      providerAccount: "opt-vn",
      logoUrl: "/images/brand/brand-02.svg",
      conversions: 3,
      gmv: 0,
      payout: 0,
      moneyByCurrency: [line("USD", 3, 61.01, 2.03)],
    });
    expect(topOffers[4]).toMatchObject({
      offerId: 710,
      offerName: "Boundary Shop",
      merchantId: 9710,
      networkId: "involve",
      providerAccount: "default",
      logoUrl: null,
      conversions: 1,
      gmv: 25,
      payout: 1.5,
      moneyByCurrency: [line("THB", 1, 25, 1.5)],
    });
    expect(topOffers[5]).toMatchObject({
      offerId: 505,
      offerName: "Klook",
      networkId: "involve",
      providerAccount: "net-ph",
      logoUrl: null,
      gmv: 0,
      payout: 0,
      moneyByCurrency: [line("USD", 1, 20, 1)],
    });
  });

  it("adds whole satang, so lines of 0.10 (a legacy PAID) and 0.20 make 0.30", () => {
    const lazada = insights().topOffers.find((row) => row.offerId === 202);
    expect(lazada).toMatchObject({
      offerName: "Lazada TH",
      networkId: "accesstrade",
      providerAccount: "acc-th",
      logoUrl: "/images/brand/brand-03.svg",
      conversions: 2,
    });
    // A binary float sum would give 0.30000000000000004.
    expect(lazada?.gmv).toBe(0.3);
    expect(lazada?.payout).toBe(0.3);
    expect(lazada?.moneyByCurrency).toEqual([line("THB", 2, 0.3, 0.3)]);
  });

  it("lists By partner rows with the API's names, distinct offers and lines per currency", () => {
    expect(insights().networkBreakdown).toEqual([
      {
        networkId: "involve",
        networkName: "Involve Asia",
        offersCount: 4,
        conversions: 8,
        gmv: 1275.55,
        payout: 63.84,
        currency: "THB",
        moneyByCurrency: [
          line("THB", 6, 1275.55, 63.84),
          line("UNKNOWN", 1, 75, 3.5),
          line("USD", 1, 20, 1),
        ],
      },
      {
        networkId: "optimise",
        networkName: "Optimise",
        offersCount: 1,
        conversions: 3,
        gmv: 0,
        payout: 0,
        currency: "THB",
        moneyByCurrency: [line("USD", 3, 61.01, 2.03)],
      },
      {
        networkId: "accesstrade",
        networkName: "AccessTrade",
        offersCount: 1,
        conversions: 2,
        gmv: 0.3,
        payout: 0.3,
        currency: "THB",
        moneyByCurrency: [line("THB", 2, 0.3, 0.3)],
      },
    ]);
  });

  it("sorts the period's lines by the stored code (a missing one first) but a row's lines by the label, as the API does", () => {
    // 18 Oct 2026 in Bangkok holds one THB and one currency-less conversion.
    const body = insights({ range: "custom:2026-10-18:2026-10-18" });
    expect(body.range).toBe("custom:2026-10-18:2026-10-18");
    expect(body.period).toEqual({
      from: "2026-10-17T17:00:00.000Z",
      to: "2026-10-18T16:59:59.999Z",
    });
    expect(body.currencyBreakdown).toMatchObject([
      line("UNKNOWN", 1, 75, 3.5),
      line("THB", 1, 0, 0),
    ]);
    expect(body.priorCurrencyBreakdown).toEqual([]);
    expect(body.topOffers).toHaveLength(1);
    expect(body.topOffers[0].moneyByCurrency).toEqual([
      line("THB", 1, 0, 0),
      line("UNKNOWN", 1, 75, 3.5),
    ]);
    expect(body.networkBreakdown[0].moneyByCurrency).toEqual([
      line("THB", 1, 0, 0),
      line("UNKNOWN", 1, 75, 3.5),
    ]);
  });

  it("reads a custom range as Bangkok days, with a period before of the same length", () => {
    const week = insights({ range: "custom:2026-10-24:2026-10-30" });
    expect(week.range).toBe("custom:2026-10-24:2026-10-30");
    expect(week.period).toEqual({
      from: "2026-10-23T17:00:00.000Z",
      to: "2026-10-30T16:59:59.999Z",
    });
    expect(week.currencyBreakdown).toMatchObject([
      line("THB", 4, 1250.85, 62.64),
      line("USD", 2, 50.51, 2.02),
    ]);
    expect(week.priorCurrencyBreakdown).toMatchObject([
      line("THB", 4, 25, 1.5),
      line("USD", 2, 30.5, 1.01),
      line("UNKNOWN", 1, 75, 3.5),
    ]);
  });

  it("reads 7d, 90d and a padded preset as the API does", () => {
    const week = insights({ range: " 7d " });
    expect(week.range).toBe("7d");
    expect(week.period).toEqual({ from: FROM_7D, to: NOW.toISOString() });
    expect(week.currencyBreakdown).toMatchObject([
      line("THB", 4, 1250.85, 62.64),
      line("USD", 2, 50.51, 2.02),
    ]);
    expect(week.priorCurrencyBreakdown).toMatchObject([
      line("THB", 4, 25, 1.5),
      line("USD", 2, 30.5, 1.01),
      line("UNKNOWN", 1, 75, 3.5),
    ]);
    const quarter = insights({ range: "90d" });
    expect(quarter.currencyBreakdown).toMatchObject([
      line("THB", 20, 2945.85, 147.79),
      line("USD", 5, 111.01, 4.53),
      line("UNKNOWN", 1, 75, 3.5),
      line("US D", 1, 40, 2),
    ]);
    expect(quarter.priorCurrencyBreakdown).toMatchObject([
      line("THB", 3, 210, 10.5),
    ]);
  });

  it("reads anything else as 30d, as the API does (it never lowercases)", () => {
    for (const range of [
      "7D",
      "",
      "1y",
      "custom:2026-10-18:2026-10-17",
      "custom:2026-02-30:2026-03-01",
      "custom:2026-10-1:2026-10-18",
    ]) {
      const body = insights({ range });
      expect(body.range, range).toBe("30d");
      expect(body.period, range).toEqual({
        from: FROM_30D,
        to: NOW.toISOString(),
      });
    }
  });

  it("keeps every other block of the classic builder, built for the range the API read", () => {
    const body = insights({ range: "7D" });
    const classic = buildDashboardInsights(
      new URLSearchParams({ range: "30d" }),
    );
    expect(body.statistics).toEqual(classic.statistics);
    expect(body.statistics.day.description).toBe("Daily activity for 30d");
    expect(body.withdrawByStatus).toEqual(classic.withdrawByStatus);
    expect(body.quests).toEqual(classic.quests);
    expect(body.kpis.current.gogocashUsers).toBe(
      classic.kpis.current.gogocashUsers,
    );
    expect(body).not.toHaveProperty("growth_truth");
  });

  it("keeps the API's invariants: the lines add up to the KPI count, and the THB line is the KPI money", () => {
    const queries: Record<string, string>[] = [
      {},
      { market: "TH" },
      { market: "VN" },
      { range: "7d" },
      { range: "all" },
    ];
    for (const query of queries) {
      const body = insights(query);
      const label = JSON.stringify(query);
      const count = (lines: { conversions: number }[]) =>
        lines.reduce((sum, row) => sum + row.conversions, 0);
      const thb = body.currencyBreakdown.find((row) => row.currency === "THB");
      expect(body.kpis.current.conversionCount, label).toBe(
        count(body.currencyBreakdown),
      );
      expect(body.kpis.current.conversionTotalSaleAmount, label).toBe(
        thb?.gmv ?? 0,
      );
      expect(body.kpis.current.conversionTotalPayout, label).toBe(
        thb?.payout ?? 0,
      );
      body.topOffers.forEach((row, index) =>
        expectThbOnlyRow(row, `${label} topOffers[${index}]`),
      );
      body.networkBreakdown.forEach((row, index) =>
        expectThbOnlyRow(row, `${label} networkBreakdown[${index}]`),
      );
      if (query.range === "all") {
        expect(body.priorCurrencyBreakdown, label).toBeNull();
        expect(body.kpis.prior, label).toBeNull();
      } else {
        expect(body.priorCurrencyBreakdown, label).not.toBeNull();
        const priorLines = body.priorCurrencyBreakdown!;
        const priorThb = priorLines.find((row) => row.currency === "THB");
        expect(body.kpis.prior?.conversionCount, label).toBe(count(priorLines));
        expect(body.kpis.prior?.conversionTotalSaleAmount, label).toBe(
          priorThb?.gmv ?? 0,
        );
        expect(body.kpis.prior?.conversionTotalPayout, label).toBe(
          priorThb?.payout ?? 0,
        );
      }
    }
    const body = insights();
    expect(body.kpis.current).toMatchObject({
      conversionCount: 13,
      conversionTotalSaleAmount: 1275.85,
      conversionTotalPayout: 64.14,
    });
    expect(body.kpis.prior).toMatchObject({
      conversionCount: 3,
      conversionTotalSaleAmount: 800,
      conversionTotalPayout: 40,
    });
    // Math.round(64.14 / 1275.85 * 100000) / 100000, as the API.
    expect(body.payoutRatio).toBe(0.05027);
    expect(insights({ market: "VN" }).payoutRatio).toBeNull();
  });

  it("narrows to one market in any case; TH also counts conversions stored without a market", () => {
    const vn = insights({ market: "VN" });
    expect(vn.currencyBreakdown).toMatchObject([line("USD", 3, 61.01, 2.03)]);
    expect(vn.priorCurrencyBreakdown).toMatchObject([line("USD", 1, 30, 1.5)]);
    expect(vn.topOffers.map((row) => row.offerId)).toEqual([404]);
    expect(vn.networkBreakdown.map((row) => row.networkId)).toEqual([
      "optimise",
    ]);
    expect(vn.kpis.current).toMatchObject({
      conversionCount: 3,
      conversionTotalSaleAmount: 0,
      conversionTotalPayout: 0,
    });
    expect(insights({ market: "vn" }).currencyBreakdown).toEqual(
      vn.currencyBreakdown,
    );
    const th = insights({ market: "TH" });
    expect(th.currencyBreakdown).toMatchObject([
      line("THB", 8, 1275.85, 64.14),
      line("UNKNOWN", 1, 75, 3.5),
    ]);
    expect(th.topOffers.map((row) => row.offerId)).toEqual([
      101, 202, 303, 710,
    ]);
    expect(insights({ market: "PH" }).currencyBreakdown).toMatchObject([
      line("USD", 1, 20, 1),
    ]);
    expect(insights({ market: "" }).currencyBreakdown).toEqual(
      insights().currencyBreakdown,
    );
  });

  it("answers a market with no conversions with no money, never a refusal (head office may pick any country)", () => {
    const sg = insights({ market: "SG" });
    expect(sg).toMatchObject({
      currencyBreakdown: [],
      priorCurrencyBreakdown: [],
      topOffers: [],
      networkBreakdown: [],
      payoutRatio: null,
    });
    expect(sg.kpis.current).toMatchObject({
      conversionCount: 0,
      conversionTotalSaleAmount: 0,
      conversionTotalPayout: 0,
    });
  });

  it("refuses a market that is not two letters with the DTO's words", () => {
    for (const market of ["VNM", "V1", " VN", "Viet Nam"]) {
      const result = answer(call({ market }));
      expect(result.status, market).toBe(400);
      expect(result.body, market).toEqual(
        apiError(
          400,
          MARKET_MESSAGE,
          "/admin/dashboard/insights?market=[redacted]",
        ),
      );
    }
  });

  it("never counts quest rewards written as conversions", () => {
    const body = insights({ range: "7d" });
    expect(body.kpis.current.conversionCount).toBe(6);
    expect(body.currencyBreakdown[0]).toMatchObject(
      line("THB", 4, 1250.85, 62.64),
    );
    expect(body.topOffers.map((row) => row.offerId)).not.toContain(0);
  });

  it("keeps the first eight Top brands: fewest conversions last, then partner, account and offer id", () => {
    const { topOffers } = insights({ range: "all" });
    expect(topOffers.map((row) => row.offerId)).toEqual([
      101, 404, 202, 640, 620, 670, 650, 650,
    ]);
    expect(topOffers.map((row) => row.conversions)).toEqual([
      6, 5, 3, 2, 1, 1, 1, 1,
    ]);
    expect(
      topOffers.map((row) => [row.networkId, row.providerAccount]),
    ).toEqual([
      ["involve", "default"],
      ["optimise", "opt-vn"],
      ["accesstrade", "acc-th"],
      ["involve", "default"],
      ["", "default"],
      ["accesstrade", "bbb"],
      ["involve", "acct-1"],
      ["involve", "acct-2"],
    ]);
  });

  it("orders one Bangkok day as the API does: ties, blank and two-account partners, the newest name, a spaced currency", () => {
    // 11 Aug 2026 in Bangkok (80 days back) holds nine conversions and no others.
    const day = insights({ range: "custom:2026-08-11:2026-08-11" });
    expect(day.period).toEqual({
      from: "2026-08-10T17:00:00.000Z",
      to: "2026-08-11T16:59:59.999Z",
    });
    expect(day.currencyBreakdown).toMatchObject([
      line("THB", 8, 230, 11.25),
      line("US D", 1, 40, 2),
    ]);
    expect(day.priorCurrencyBreakdown).toEqual([]);
    expect(day.kpis.current).toMatchObject({
      conversionCount: 9,
      conversionTotalSaleAmount: 230,
      conversionTotalPayout: 11.25,
    });
    expect(day.payoutRatio).toBe(0.04891);
    // Top brands: most conversions first, then partner, account and offer id.
    // The two conversions on offer 640 name it by the newer `_id`.
    expect(
      day.topOffers.map((row) => ({
        offerId: row.offerId,
        networkId: row.networkId,
        providerAccount: row.providerAccount,
        offerName: row.offerName,
        conversions: row.conversions,
        gmv: row.gmv,
        payout: row.payout,
        money: row.moneyByCurrency,
      })),
    ).toEqual([
      {
        offerId: 640,
        networkId: "involve",
        providerAccount: "default",
        offerName: "Larger Id Name",
        conversions: 2,
        gmv: 20,
        payout: 1,
        money: [line("THB", 2, 20, 1)],
      },
      {
        offerId: 620,
        networkId: "",
        providerAccount: "default",
        offerName: "Blank Partner Shop",
        conversions: 1,
        gmv: 50,
        payout: 2.5,
        money: [line("THB", 1, 50, 2.5)],
      },
      {
        offerId: 670,
        networkId: "accesstrade",
        providerAccount: "bbb",
        offerName: "Odd Currency Shop",
        conversions: 1,
        gmv: 0,
        payout: 0,
        money: [line("US D", 1, 40, 2)],
      },
      {
        offerId: 650,
        networkId: "involve",
        providerAccount: "acct-1",
        offerName: "Account One Shop",
        conversions: 1,
        gmv: 5,
        payout: 0.25,
        money: [line("THB", 1, 5, 0.25)],
      },
      {
        offerId: 650,
        networkId: "involve",
        providerAccount: "acct-2",
        offerName: "Account Two Shop",
        conversions: 1,
        gmv: 5,
        payout: 0.25,
        money: [line("THB", 1, 5, 0.25)],
      },
      {
        offerId: 610,
        networkId: "involve",
        providerAccount: "default",
        offerName: "Involve Shop",
        conversions: 1,
        gmv: 100,
        payout: 4.5,
        money: [line("THB", 1, 100, 4.5)],
      },
      {
        offerId: 630,
        networkId: "involve",
        providerAccount: "prov-acc",
        offerName: "Two Accounts Shop",
        conversions: 1,
        gmv: 20,
        payout: 1.25,
        money: [line("THB", 1, 20, 1.25)],
      },
      {
        offerId: 660,
        networkId: "zeta",
        providerAccount: "aaa",
        offerName: "Zeta Shop",
        conversions: 1,
        gmv: 30,
        payout: 1.5,
        money: [line("THB", 1, 30, 1.5)],
      },
    ]);
    // By partner: most conversions first, then by partner id. A blank partner
    // reads "Unknown"; an unlisted one names itself.
    expect(
      day.networkBreakdown.map((row) => ({
        networkId: row.networkId,
        networkName: row.networkName,
        offersCount: row.offersCount,
        conversions: row.conversions,
        gmv: row.gmv,
        payout: row.payout,
        money: row.moneyByCurrency,
      })),
    ).toEqual([
      {
        networkId: "involve",
        networkName: "Involve Asia",
        offersCount: 5,
        conversions: 6,
        gmv: 150,
        payout: 7.25,
        money: [line("THB", 6, 150, 7.25)],
      },
      {
        networkId: "",
        networkName: "Unknown",
        offersCount: 1,
        conversions: 1,
        gmv: 50,
        payout: 2.5,
        money: [line("THB", 1, 50, 2.5)],
      },
      {
        networkId: "accesstrade",
        networkName: "AccessTrade",
        offersCount: 1,
        conversions: 1,
        gmv: 0,
        payout: 0,
        money: [line("US D", 1, 40, 2)],
      },
      {
        networkId: "zeta",
        networkName: "zeta",
        offersCount: 1,
        conversions: 1,
        gmv: 30,
        payout: 1.5,
        money: [line("THB", 1, 30, 1.5)],
      },
    ]);
  });

  it("counts a conversion from noon seven days back in the period before, not in 7d: 7d runs from 00:00 Bangkok six days back (#5540)", () => {
    const week = insights({ range: "7d" });
    expect(week.period).toEqual({ from: FROM_7D, to: NOW.toISOString() });
    expect(week.kpis.current.conversionCount).toBe(6);
    expect(week.topOffers.find((row) => row.offerId === 710)).toBeUndefined();
    // The period before runs from 00:00 on 17/10 to noon on 23/10, the same
    // minute a week back, so the Boundary Shop's sale at noon on 23/10 is in
    // it, both edges included.
    expect(week.priorCurrencyBreakdown?.[0]).toMatchObject(
      line("THB", 4, 25, 1.5),
    );
  });

  it("counts a sale between 30d's period before and its start in neither window, and in 90d, as the API does (#5540)", () => {
    // Gap Shop's sale is at 18:00 on 30/09: the period before ends at noon on
    // 30/09, the same minute 30 days back, and 30d starts at 00:00 on 01/10.
    const month = insights();
    expect(month.currencyBreakdown[0]).toMatchObject(
      line("THB", 8, 1275.85, 64.14),
    );
    expect(month.priorCurrencyBreakdown?.[0]).toMatchObject(
      line("THB", 2, 800, 40),
    );
    // It is a real sale: 90d, which runs past both edges, counts it.
    expect(insights({ range: "90d" }).currencyBreakdown[0]).toMatchObject(
      line("THB", 20, 2945.85, 147.79),
    );
  });

  it("cuts 7d on whole Bangkok days at 00:00 too: six days back and today, against 17/10 to 00:00 on 23/10, both edges included (#5540)", () => {
    // 00:00 on 30/10/2026 in Bangkok: every fixture sits on a day's start.
    vi.setSystemTime(new Date("2026-10-29T17:00:00.000Z"));
    const week = insights({ range: "7d" });
    expect(week.period).toEqual({
      from: "2026-10-23T17:00:00.000Z",
      to: "2026-10-29T17:00:00.000Z",
    });
    expect(week.kpis.current.conversionCount).toBe(6);
    expect(week.currencyBreakdown[0]).toMatchObject(
      line("THB", 4, 1250.85, 62.64),
    );
    expect(week.priorCurrencyBreakdown?.[0]).toMatchObject(
      line("THB", 4, 25, 1.5),
    );
  });

  it("admits every built-in role and refuses a custom role", () => {
    for (const role of ["viewer", "accountant", "editor"]) {
      expect(answer(call({}, role)).status, role).toBe(200);
    }
    expect(answer(call({}, "ops_custom")).body).toEqual(
      apiError(403, FORBIDDEN, `/${INSIGHTS}`),
    );
  });

  it("answers each drawn state: empty (no money), refused with the market words, error", () => {
    setState("empty");
    const empty = insights();
    expect(empty).toMatchObject({
      currencyBreakdown: [],
      priorCurrencyBreakdown: [],
      topOffers: [],
      networkBreakdown: [],
      payoutRatio: null,
    });
    expect(empty.kpis.current).toMatchObject({
      conversionCount: 0,
      conversionTotalSaleAmount: 0,
      conversionTotalPayout: 0,
    });
    const emptyAll = insights({ range: "all" });
    expect(emptyAll.priorCurrencyBreakdown).toBeNull();
    expect(emptyAll.kpis.prior).toBeNull();
    expect(answer(call({ market: "VNM" })).status).toBe(400);
    setState("refused");
    expect(answer(call({ market: "VN" })).body).toEqual(
      apiError(
        403,
        OUT_OF_SCOPE,
        "/admin/dashboard/insights?market=[redacted]",
      ),
    );
    setState("error");
    expect(answer(call()).body).toEqual(
      apiError(500, INTERNAL, `/${INSIGHTS}`),
    );
  });
});

describe("#4965 waiting on member bank details", () => {
  it("gives one line per currency, each request cut before the sum, a request and its MyCashback half counted once, never added across currencies", () => {
    // THB: 1,000.55 + its 200 half (its rejected 60 half adds nothing), and
    // a legacy 450.12 with no market (its approved 25 half already left).
    // USD: 12.34 (its voided and returned halves add nothing), and 8.50 +
    // its 1.50 half (no market, a padded pending status: still held).
    expect(insights().awaitingPayoutDetailsByCurrency).toEqual([
      { currency: "THB", count: 2, total: 1650.67 },
      { currency: "USD", count: 2, total: 22.34 },
    ]);
  });

  it("answers the same lines for every range: they are the requests waiting now", () => {
    for (const range of ["7d", "90d", "all"]) {
      expect(
        insights({ range }).awaitingPayoutDetailsByCurrency,
        range,
      ).toEqual(insights().awaitingPayoutDetailsByCurrency);
    }
  });

  it("narrows to one market; TH also counts the requests stored without a market", () => {
    expect(insights({ market: "th" }).awaitingPayoutDetailsByCurrency).toEqual([
      { currency: "THB", count: 2, total: 1650.67 },
    ]);
    expect(insights({ market: "VN" }).awaitingPayoutDetailsByCurrency).toEqual([
      { currency: "USD", count: 1, total: 12.34 },
    ]);
    // The Philippine request's half has no market and still counts with it.
    expect(insights({ market: "PH" }).awaitingPayoutDetailsByCurrency).toEqual([
      { currency: "USD", count: 1, total: 10 },
    ]);
    expect(insights({ market: "LA" }).awaitingPayoutDetailsByCurrency).toEqual(
      [],
    );
  });

  it("answers no lines in the empty state, and null in the no-bank-details state, as the API when its read fails", () => {
    setState("empty");
    expect(insights().awaitingPayoutDetailsByCurrency).toEqual([]);
    setState("no-bank-details");
    const failed = insights();
    expect(failed.awaitingPayoutDetailsByCurrency).toBeNull();
    // Only that figure: the money blocks still answer.
    expect(failed.currencyBreakdown.length).toBeGreaterThan(0);
  });

  it("answers success for every other key in the no-bank-details state", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "*:no-bank-details");
    expect(insights().awaitingPayoutDetailsByCurrency).toBeNull();
    for (const path of [
      "admin/transactions",
      "admin/referral-unpaid",
      "admin/money-operations/mycashback/stranded",
    ]) {
      expect(call({}, "super_admin", "GET", path)?.status, path).toBe(200);
    }
  });
});
