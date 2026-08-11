import { apiClient } from "@/lib/api";
import { isAdminApiConfigured } from "@/lib/adminApiMode";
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
function assertDashboardApiConfiguration(): void {
  if (
    process.env.NODE_ENV === "production" &&
    !isAdminApiConfigured(process.env.NEXT_PUBLIC_API_URL)
  ) {
    throw new Error(DASHBOARD_API_CONFIGURATION_MESSAGE);
  }
}

export const DASHBOARD_INSIGHTS_QUERY_KEY = ["dashboard", "insights"] as const;

export async function fetchDashboardInsights(
  range: DashboardInsightRangeValue = "30d",
): Promise<DashboardInsightsResponse> {
  assertDashboardApiConfiguration();
  return apiClient.getDashboardInsights({ range });
}

export function dashboardInsightsQueryOptions(
  range: DashboardInsightRangeValue = "30d",
) {
  return {
    queryKey: [...DASHBOARD_INSIGHTS_QUERY_KEY, range] as const,
    queryFn: () => fetchDashboardInsights(range),
    staleTime: 60_000,
    refetchOnMount: "always" as const,
  };
}
