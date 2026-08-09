/**
 * Dashboard stats and summary.
 *
 * Two endpoints, deliberately kept separate rather than merged into one screen
 * query: /admin/dashboard/stats is a cheap pair of counts, while
 * /admin/dashboard/summary aggregates conversions and withdrawals. Failing the
 * expensive one must not blank the cheap one.
 */
import type { AdminApiClient } from "./client";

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
export type DashboardInsights = {
  currency: string;
  lastUpdated: string;
  range: string;
  /** kpis.current.conversionTotalSaleAmount — GMV proxy over the period. */
  saleAmount: number;
  /** rewards.pointsIssued — cashback issued proxy over the period. */
  pointsIssued: number;
  registrations: { date: string; users: number }[];
  topOffers: {
    offerName: string;
    conversions: number;
    gmv: number;
    payout: number;
  }[];
};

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
): Promise<DashboardStats> {
  const body = await client.request<Partial<DashboardStats>>(
    "/admin/dashboard/stats",
  );
  return {
    gogocashUsers:
      typeof body.gogocashUsers === "number" ? body.gogocashUsers : 0,
    mycashbackUsers:
      typeof body.mycashbackUsers === "number" ? body.mycashbackUsers : 0,
  };
}

export async function getDashboardSummary(
  client: AdminApiClient,
): Promise<DashboardSummary> {
  const body = await client.request<Record<string, unknown>>(
    "/admin/dashboard/summary",
  );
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
): Promise<DashboardInsights> {
  const path = range
    ? `/admin/dashboard/insights?range=${encodeURIComponent(range)}`
    : "/admin/dashboard/insights";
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
