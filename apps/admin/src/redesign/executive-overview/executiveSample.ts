/**
 * Sample answers of `GET /admin/dashboard/insights` for the Executive
 * overview's tests, shaped like the API's (board 1A's numbers). Only the
 * blocks page 10 reads are filled in.
 */
import type {
  AdminV2DashboardCurrencyMoney,
  AdminV2DashboardPeriodMoney,
} from "@gogocash/contracts";

import type { AdminV2DashboardInsightsAnswer } from "@/lib/api/adminV2MoneyHomeApi";

type Answer = AdminV2DashboardInsightsAnswer;

/**
 * The period's lines as the API answers `include=share` (#4366): each with
 * its member cashback and GoGoCash's share, which add up to the commission
 * to the satang (67,488.75 + 28,923.75 = 96,412.50 THB).
 */
export const THB_NOW: AdminV2DashboardPeriodMoney = {
  currency: "THB",
  conversions: 1284,
  gmv: 2480320,
  payout: 96412.5,
  memberCashback: 67488.75,
  gogocashShare: 28923.75,
};
export const THB_BEFORE: AdminV2DashboardCurrencyMoney = {
  currency: "THB",
  conversions: 1102,
  gmv: 2292348,
  payout: 86858.1,
};
export const USD_NOW: AdminV2DashboardPeriodMoney = {
  currency: "USD",
  conversions: 57,
  gmv: 1520.4,
  payout: 61.25,
  memberCashback: 42.87,
  gogocashShare: 18.38,
};
export const USD_BEFORE: AdminV2DashboardCurrencyMoney = {
  currency: "USD",
  conversions: 40,
  gmv: 1400,
  payout: 70,
};

function offer(
  offerId: number,
  offerName: string,
  conversions: number,
  gmv: number,
  payout: number,
) {
  return {
    offerId,
    offerName,
    merchantId: offerId,
    networkId: "involve",
    providerAccount: "default",
    logoUrl: null,
    conversions,
    gmv,
    payout,
    currency: "THB" as const,
    moneyByCurrency: [{ currency: "THB", conversions, gmv, payout }],
  };
}

function network(
  networkId: string,
  networkName: string,
  conversions: number,
  gmv: number,
  payout: number,
) {
  return {
    networkId,
    networkName,
    offersCount: 10,
    conversions,
    gmv,
    payout,
    currency: "THB" as const,
    moneyByCurrency: [{ currency: "THB", conversions, gmv, payout }],
  };
}

function bundle(
  categories: string[],
  conversions: number[],
  sales: number[],
  payout: number[],
) {
  return {
    description: "",
    categories,
    series: [
      { name: "Clicks", data: conversions.map((n) => n * 4) },
      { name: "Conversions", data: conversions },
      { name: "Sale Amount", data: sales },
      { name: "Estimated Earnings", data: payout },
    ],
  };
}

/**
 * 30D at noon on 15/10/2026, as the API cuts it (#5540): 30 Bangkok days from
 * 00:00 on 16/09, against the same dates one period earlier (board 1A).
 */
export function executiveAnswer(overrides: Partial<Answer> = {}): Answer {
  return {
    lastUpdated: "2026-10-15T02:30:00.000Z",
    range: "30d",
    currency: "THB",
    period: {
      from: "2026-09-15T17:00:00.000Z",
      to: "2026-10-15T05:00:00.000Z",
    },
    kpis: {
      current: {
        gogocashUsers: 18240,
        mycashbackUsers: 900,
        conversionCount: 1284,
        conversionTotalPayout: 96412.5,
        conversionTotalSaleAmount: 2480320,
      },
      prior: {
        gogocashUsers: 17935,
        mycashbackUsers: 880,
        conversionCount: 1102,
        conversionTotalPayout: 86858.1,
        conversionTotalSaleAmount: 2292348,
      },
      newUsersInPeriod: 312,
      priorNewUsersInPeriod: 341,
    },
    withdrawByStatus: {
      pending: { count: 2, total: 1800, oldestAt: "2026-10-12T18:05:00.000Z" },
      approved: { count: 40, total: 120000 },
      rejected: { count: 1, total: 0 },
    },
    withdrawMetrics: {
      approvalRatePct: 97.6,
      pendingOver48hCount: 2,
      rejectedSharePct: 2.4,
    },
    withdrawQueue: {
      pendingAgeBuckets: { under24h: 0, from24To48h: 0, over48h: 2 },
      oldestPendingAt: "2026-10-12T18:05:00.000Z",
      pendingGross: 1800,
      pendingNet: 1750,
      approvedGross: 120000,
      approvedNet: 113760,
      feesCollected: 6240,
    },
    conversionHealth: {
      approvedRatePct: 62.4,
      pendingRatePct: 30.1,
      rejectedRatePct: 7.5,
      latestConversionAt: "2026-10-15T01:00:00.000Z",
      attributedConversions: 1000,
      attributionCoveragePct: 77.9,
    },
    catalogHealth: {
      totalOffers: 633,
      liveOffers: 204,
      disabledOffers: 429,
      missingLogo: 0,
      missingBanner: 65,
      missingTrackingLink: 0,
      missingCommission: 0,
      sources: [],
      categories: [],
    },
    growth: {
      newGoGoCashUsers: 312,
      newMyCashbackReach: null,
      registrations: [
        { date: "2026-09-20", users: 100 },
        { date: "2026-10-02", users: 150 },
        { date: "2026-10-14", users: 62 },
      ],
      providerMix: [],
      countryMix: [],
    },
    currencyBreakdown: [THB_NOW],
    priorCurrencyBreakdown: [THB_BEFORE],
    // The server's order: most conversions first. Tops has more
    // conversions than Agoda but the least sales.
    topOffers: [
      offer(1, "Shopee TH", 412, 806104, 30580),
      offer(6, "Tops Online", 300, 100000, 4000),
      offer(2, "Lazada TH", 268, 498544.32, 19940),
      offer(3, "Agoda", 96, 372048, 14210),
      offer(4, "Klook", 88, 186024, 6120),
      offer(5, "Central Online", 74, 148819.2, 5330),
    ],
    networkBreakdown: [
      network("involve", "Involve Asia", 700, 1364176, 53000),
      network("accesstrade", "AccessTrade", 320, 620080, 24100),
      network("optimise", "Optimise", 150, 272835.2, 10600),
      network("impact", "Impact", 114, 223228.8, 8712.5),
    ],
    alerts: [
      {
        id: "aged",
        severity: "high",
        category: "withdrawals",
        title: "Aged withdrawals require review",
        body: "2 pending request(s) are older than 48 hours.",
        href: "/withdraw?status=pending",
      },
      {
        id: "unknown-status",
        severity: "high",
        category: "data-quality",
        title: "Unknown conversion statuses require review",
        body: "1 conversion(s) have an unrecognized status. Their money is excluded until normalized.",
        href: "/conversion",
      },
      {
        id: "awaiting",
        severity: "medium",
        category: "withdrawals",
        title: "Withdrawals waiting on member bank details",
        body: "2 request(s) are reserved until the member corrects payout details.",
        href: "/withdraw?status=awaiting_payout_details",
      },
      {
        id: "media",
        severity: "low",
        category: "catalog",
        title: "Live brand media is incomplete",
        body: "0 live offer(s) lack a usable public logo and 65 lack a banner.",
        href: "/brands",
      },
    ],
    statistics: {
      day: bundle(
        ["2026-10-14", "2026-10-15"],
        [42, 39],
        [80000, 76000],
        [3100, 2950],
      ),
      month: bundle(
        ["2026-09", "2026-10"],
        [650, 634],
        [1240160.4, 1240159.6],
        [48206.25, 48206.25],
      ),
    },
    ...overrides,
  } as Answer;
}

/** A Bangkok day's first instant, as the API's `parseBangkokDate` reads it. */
function bangkokDayStart(day: string): number {
  return Date.parse(`${day}T00:00:00.000+07:00`);
}

/**
 * A custom range (the kit's Custom range, #4350), `custom:<from>:<to>`, as
 * the API cuts it: from 00:00 on `from` to the last millisecond of `to`,
 * both Bangkok days. Its numbers were made at 09:30 on 10/11/2026 in
 * Bangkok. The other blocks are board 1A's.
 */
export function customAnswer(
  days: { from: string; to: string },
  overrides: Partial<Answer> = {},
): Answer {
  return executiveAnswer({
    range: `custom:${days.from}:${days.to}`,
    lastUpdated: "2026-11-10T02:30:00.000Z",
    period: {
      from: new Date(bangkokDayStart(days.from)).toISOString(),
      to: new Date(bangkokDayStart(days.to) + 86_400_000 - 1).toISOString(),
    },
    ...overrides,
  });
}

/**
 * The month chart's own read, `custom:2026-05-01:2026-10-15`: the last six
 * calendar months to 15/10/2026, October so far (board 1A's bars).
 */
export function monthsAnswer(overrides: Partial<Answer> = {}): Answer {
  const base = executiveAnswer();
  return executiveAnswer({
    range: "custom:2026-05-01:2026-10-15",
    period: {
      from: "2026-04-30T17:00:00.000Z",
      to: "2026-10-15T16:59:59.999Z",
    },
    growth: {
      ...(base.growth as NonNullable<Answer["growth"]>),
      registrations: [
        { date: "2026-05-04", users: 280 },
        { date: "2026-06-11", users: 301 },
        { date: "2026-07-20", users: 296 },
        { date: "2026-08-02", users: 330 },
        { date: "2026-09-20", users: 341 },
        { date: "2026-10-02", users: 150 },
      ],
    },
    statistics: {
      day: bundle([], [], [], []),
      month: bundle(
        ["2026-05", "2026-06", "2026-07", "2026-08", "2026-09", "2026-10"],
        [812, 934, 1021, 1096, 1190, 642],
        [1620400, 1845200, 2010800, 2154300, 2388900, 1240160],
        [63200, 71900, 78400, 84000, 93100, 48206.25],
      ),
    } as Answer["statistics"],
    ...overrides,
  });
}

/**
 * A 7-day window with no sale at all (board 1F), after a week that had
 * sales: so a card that compared 0 with them would read "Down 100.0%", and
 * only the No sales rule keeps it to "No sales".
 */
export function noSalesAnswer(): Answer {
  const base = executiveAnswer();
  return executiveAnswer({
    range: "7d",
    // The API's 7D window (#5540): 7 Bangkok days from 00:00 on 02/10, up to
    // when the numbers are made.
    lastUpdated: "2026-10-08T05:00:00.000Z",
    period: {
      from: "2026-10-01T17:00:00.000Z",
      to: "2026-10-08T05:00:00.000Z",
    },
    kpis: {
      ...base.kpis,
      current: {
        ...base.kpis.current,
        conversionCount: 0,
        conversionTotalPayout: 0,
        conversionTotalSaleAmount: 0,
      },
      // The week before had sales (THB_BEFORE in `priorCurrencyBreakdown`).
      prior: base.kpis.prior,
      newUsersInPeriod: 4,
      priorNewUsersInPeriod: 6,
    },
    conversionHealth: {
      approvedRatePct: null,
      pendingRatePct: null,
      rejectedRatePct: null,
      latestConversionAt: null,
      attributedConversions: 0,
      attributionCoveragePct: null,
    },
    currencyBreakdown: [],
    topOffers: [],
    networkBreakdown: [],
    alerts: [],
    statistics: {
      day: bundle([], [], [], []),
      month: bundle([], [], [], []),
    } as Answer["statistics"],
  });
}
