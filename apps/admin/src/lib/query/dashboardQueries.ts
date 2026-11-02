import { apiClient } from "@/lib/api";
import { isAdminApiConfigured } from "@/lib/adminApiMode";
import {
  canFetchForCountrySet,
  type AdminCountrySet,
} from "@/lib/rbac/geoScope";
import type {
  DashboardInsightRangeValue,
  DashboardInsightsResponse,
} from "@/types/api";

const DASHBOARD_API_CONFIGURATION_MESSAGE =
  "Dashboard API is not configured for this production deployment.";

/**
 * Production must fail closed when its API URL was accidentally omitted, rather
 * than quietly serving fixture numbers as if they were real.
 */
export function assertDashboardApiConfiguration(): void {
  if (
    process.env.NODE_ENV === "production" &&
    !isAdminApiConfigured(process.env.NEXT_PUBLIC_API_URL)
  ) {
    throw new Error(DASHBOARD_API_CONFIGURATION_MESSAGE);
  }
}

export const DASHBOARD_INSIGHTS_QUERY_KEY = ["dashboard", "insights"] as const;

export const DASHBOARD_INSIGHTS_EMPTY_MESSAGE = "No dashboard insights.";

export async function fetchDashboardInsights(
  range: DashboardInsightRangeValue = "30d",
  market?: string,
): Promise<DashboardInsightsResponse> {
  assertDashboardApiConfiguration();
  return apiClient.getDashboardInsights(market ? { range, market } : { range });
}

/**
 * JWT already scopes non-empty assignments. Do not invent `?market=` from the
 * first country — that would hide a region lead’s other markets. Empty
 * assignment must not fetch: `mergeMarketScope([])` is a no-op (same as HQ).
 */
export function dashboardInsightsQueryOptions(
  range: DashboardInsightRangeValue = "30d",
  countrySet: AdminCountrySet | undefined = "all",
  /**
   * #3678: one market the admin picked, within their own set. Empty or
   * omitted is the same query, and cache entry, as every market they may see.
   */
  market?: string,
) {
  return {
    queryKey: market
      ? ([...DASHBOARD_INSIGHTS_QUERY_KEY, range, countrySet, market] as const)
      : ([...DASHBOARD_INSIGHTS_QUERY_KEY, range, countrySet] as const),
    queryFn: () => fetchDashboardInsights(range, market || undefined),
    enabled: canFetchForCountrySet(countrySet),
    staleTime: 60_000,
    refetchOnMount: "always" as const,
  };
}
