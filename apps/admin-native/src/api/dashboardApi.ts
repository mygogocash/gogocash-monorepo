/**
 * Dashboard stats and summary.
 *
 * Two endpoints, deliberately kept separate rather than merged into one screen
 * query: /admin/dashboard/stats is a cheap pair of counts, while
 * /admin/dashboard/summary aggregates conversions and withdrawals. Failing the
 * expensive one must not blank the cheap one.
 */
import type { AdminApiClient } from "./client";
import {
  applyClampedMarket,
  type AdminCountrySet,
} from "@admin/auth/adminGeoScope";

function withMarket(path: string, countrySet?: AdminCountrySet): string | null {
  const params = new URLSearchParams();
  if (!applyClampedMarket(params, countrySet)) return null;
  const qs = params.toString();
  if (!qs) return path;
  return `${path}${path.includes("?") ? "&" : "?"}${qs}`;
}

export type DashboardStats = {
  gogocashUsers: number;
  mycashbackUsers: number;
};

export type WithdrawBucket = { count: number; total: number };

export type DashboardSummary = {
  currency: string;
  conversionCount: number;
  conversionTotalPayout: number;
  /** Sale amount of tracked conversions — the closest real figure to GMV. */
  conversionTotalSaleAmount: number;
  lastUpdated: string;
  withdrawByStatus: {
    pending: WithdrawBucket;
    approved: WithdrawBucket;
    rejected: WithdrawBucket;
  };
};

/**
 * The subset of GET /admin/dashboard/insights this app renders. The endpoint
 * returns far more (alerts, catalog health, intent, data quality); project
 * only what the executive screen shows so its type states what is actually
 * consumed.
 */
export type StatisticsGranularity =
  "day" | "week" | "month" | "quarter" | "year";

/**
 * One bucket of the statistics series.
 *
 * `null` means the API sent no value for that date. It is never coerced to 0,
 * because "0 THB" and "no data" are different claims and only one of them is safe
 * to draw on a money chart.
 *
 * WHY THE MONEY FIELDS AND `conversions` CAN DISAGREE, legitimately: the server
 * sums `saleAmount` and `payout` through `financiallyEligibleAmount()`, which
 * contributes a value only when the conversion's currency is THB **and** its
 * status is financially included. `conversions` is an ungated `$sum: 1`. So a day
 * with conversions > 0 and `saleAmount: 0` is correct — it means non-THB or
 * excluded-status activity — not a bug. Anything rendering these together has to
 * say so, or it reads as broken arithmetic.
 */
export type StatisticsPoint = {
  date: string;
  clicks: number | null;
  conversions: number | null;
  /** GMV. THB and settled statuses only — see the note above. */
  saleAmount: number | null;
  /** Payout. THB and settled statuses only — see the note above. */
  payout: number | null;
};

export type DashboardInsights = {
  currency: string;
  lastUpdated: string;
  range: string;
  /** kpis.current.conversionTotalSaleAmount — GMV proxy over the period. */
  saleAmount: number;
  /** rewards.pointsIssued — cashback issued proxy over the period. */
  pointsIssued: number;
  registrations: { date: string; users: number }[];
  /**
   * The dated series, one row per bucket per granularity.
   *
   * All five granularities are projected even though only one is rendered today.
   * The endpoint already computes and sends every one of them, and dropping data
   * the server had already produced is exactly why this series stayed invisible:
   * the client projected `growth.registrations` and silently discarded the rest,
   * so the dashboard looked as though it had no time-series data to draw.
   */
  statistics: Record<StatisticsGranularity, StatisticsPoint[]>;
  topOffers: {
    offerName: string;
    conversions: number;
    gmv: number;
    payout: number;
  }[];
};

/**
 * The server names its series for display, so these strings are a real contract
 * between the two sides rather than incidental labels. Renaming one server-side
 * silently empties a chart line here, which is what the parser test pins.
 */
const SERIES_NAMES = {
  clicks: "Clicks",
  conversions: "Conversions",
  saleAmount: "Sale Amount",
  payout: "Estimated Earnings",
} as const;

const GRANULARITIES: readonly StatisticsGranularity[] = [
  "day",
  "week",
  "month",
  "quarter",
  "year",
];

function seriesValue(data: readonly unknown[] | undefined, index: number) {
  if (!data) return null;
  const value = data[index];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function statisticsPoints(raw: unknown): StatisticsPoint[] {
  const bundle = (raw ?? {}) as Record<string, unknown>;
  const categories = Array.isArray(bundle.categories) ? bundle.categories : [];
  const byName = new Map<string, readonly unknown[]>();
  for (const entry of Array.isArray(bundle.series) ? bundle.series : []) {
    const row = (entry ?? {}) as Record<string, unknown>;
    if (typeof row.name === "string" && Array.isArray(row.data)) {
      byName.set(row.name, row.data);
    }
  }
  return categories.map((date, index) => ({
    date: typeof date === "string" ? date : "",
    clicks: seriesValue(byName.get(SERIES_NAMES.clicks), index),
    conversions: seriesValue(byName.get(SERIES_NAMES.conversions), index),
    saleAmount: seriesValue(byName.get(SERIES_NAMES.saleAmount), index),
    payout: seriesValue(byName.get(SERIES_NAMES.payout), index),
  }));
}

function statisticsRecord(
  raw: unknown,
): Record<StatisticsGranularity, StatisticsPoint[]> {
  return GRANULARITIES.reduce(
    (acc, granularity) => {
      acc[granularity] = statisticsPoints(
        ((raw ?? {}) as Record<string, unknown>)[granularity],
      );
      return acc;
    },
    {} as Record<StatisticsGranularity, StatisticsPoint[]>,
  );
}

const EMPTY_BUCKET: WithdrawBucket = { count: 0, total: 0 };

function bucket(value: unknown): WithdrawBucket {
  if (!value || typeof value !== "object") return EMPTY_BUCKET;
  const b = value as Partial<WithdrawBucket>;
  return {
    count: typeof b.count === "number" ? b.count : 0,
    total: typeof b.total === "number" ? b.total : 0,
  };
}

export async function getDashboardStats(
  client: AdminApiClient,
  countrySet?: AdminCountrySet,
): Promise<DashboardStats> {
  const path = withMarket("/admin/dashboard/stats", countrySet);
  if (!path) {
    return { gogocashUsers: 0, mycashbackUsers: 0 };
  }
  const body = await client.request<Partial<DashboardStats>>(path);
  return {
    gogocashUsers:
      typeof body.gogocashUsers === "number" ? body.gogocashUsers : 0,
    mycashbackUsers:
      typeof body.mycashbackUsers === "number" ? body.mycashbackUsers : 0,
  };
}

export async function getDashboardSummary(
  client: AdminApiClient,
  countrySet?: AdminCountrySet,
): Promise<DashboardSummary> {
  const path = withMarket("/admin/dashboard/summary", countrySet);
  if (!path) {
    return {
      currency: "",
      conversionCount: 0,
      conversionTotalPayout: 0,
      conversionTotalSaleAmount: 0,
      lastUpdated: "",
      withdrawByStatus: {
        pending: EMPTY_BUCKET,
        approved: EMPTY_BUCKET,
        rejected: EMPTY_BUCKET,
      },
    };
  }
  const body = await client.request<Record<string, unknown>>(path);
  const byStatus = (body.withdrawByStatus ?? {}) as Record<string, unknown>;
  return {
    // Never assume THB. The field exists precisely because the API declares
    // which currency every scalar in the response is denominated in, and
    // hardcoding it would mislabel real money if that ever changes.
    currency: typeof body.currency === "string" ? body.currency : "",
    conversionCount:
      typeof body.conversionCount === "number" ? body.conversionCount : 0,
    conversionTotalPayout:
      typeof body.conversionTotalPayout === "number"
        ? body.conversionTotalPayout
        : 0,
    conversionTotalSaleAmount:
      typeof body.conversionTotalSaleAmount === "number"
        ? body.conversionTotalSaleAmount
        : 0,
    lastUpdated: typeof body.lastUpdated === "string" ? body.lastUpdated : "",
    withdrawByStatus: {
      pending: bucket(byStatus.pending),
      approved: bucket(byStatus.approved),
      rejected: bucket(byStatus.rejected),
    },
  };
}

function num(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

export async function getDashboardInsights(
  client: AdminApiClient,
  range?: string,
  countrySet?: AdminCountrySet,
): Promise<DashboardInsights> {
  const base = range
    ? `/admin/dashboard/insights?range=${encodeURIComponent(range)}`
    : "/admin/dashboard/insights";
  const path = withMarket(base, countrySet);
  if (!path) {
    return {
      currency: "",
      lastUpdated: "",
      range: "",
      saleAmount: 0,
      pointsIssued: 0,
      registrations: [],
      statistics: statisticsRecord({}),
      topOffers: [],
    };
  }
  const body = await client.request<Record<string, unknown>>(path);

  const kpis = (body.kpis ?? {}) as Record<string, unknown>;
  const current = (kpis.current ?? {}) as Record<string, unknown>;
  const rewards = (body.rewards ?? {}) as Record<string, unknown>;
  const growth = (body.growth ?? {}) as Record<string, unknown>;

  return {
    currency: typeof body.currency === "string" ? body.currency : "",
    lastUpdated: typeof body.lastUpdated === "string" ? body.lastUpdated : "",
    range: typeof body.range === "string" ? body.range : "",
    saleAmount: num(current.conversionTotalSaleAmount),
    pointsIssued: num(rewards.pointsIssued),
    registrations: (Array.isArray(growth.registrations)
      ? growth.registrations
      : []
    ).map((raw) => {
      const row = (raw ?? {}) as Record<string, unknown>;
      return {
        date: typeof row.date === "string" ? row.date : "",
        users: num(row.users),
      };
    }),
    statistics: statisticsRecord(body.statistics),
    topOffers: (Array.isArray(body.topOffers) ? body.topOffers : []).map(
      (raw) => {
        const row = (raw ?? {}) as Record<string, unknown>;
        return {
          offerName:
            typeof row.offerName === "string" && row.offerName
              ? row.offerName
              : "Unknown offer",
          conversions: num(row.conversions),
          gmv: num(row.gmv),
          payout: num(row.payout),
        };
      },
    ),
  };
}
