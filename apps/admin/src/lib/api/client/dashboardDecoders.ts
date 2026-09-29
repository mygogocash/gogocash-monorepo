import {
  DashboardStatsResponse,
  DashboardSummaryResponse,
  DashboardInsightsResponse,
} from "@/types/api";
import {
  isRecord,
  isFiniteNumber,
  hasFiniteNumbers,
  isNullableFiniteNumber,
  isPeriod,
  isWithdrawByStatus,
  isDashboardAvailability,
  isKpiBlock,
  isStatisticsByTab,
  isNumberRecord,
  isDashboardAlert,
  isDashboardTopOffer,
  isDashboardNetwork,
  isOptionalDashboardBlock,
  isDashboardGrowth,
  isDashboardConversionHealth,
  isDashboardCurrencyBreakdown,
  isDashboardIntent,
  isDashboardRewards,
  isDashboardCatalogHealth,
  isDashboardWithdrawQueue,
  isDashboardDataQuality,
  isQuestMetrics,
} from "@/lib/api/client/dashboardGuards";

type DashboardEndpoint = "stats" | "summary" | "insights";

const DASHBOARD_UPGRADE_MESSAGE =
  "Dashboard data is temporarily unavailable during an API upgrade. Please retry after the API deployment completes.";

/**
 * Raised when Admin and API dashboard contracts do not belong to the same
 * release. Keeping this distinct from transport errors lets the UI fail closed
 * instead of presenting legacy fields as zero-valued business data.
 *
 * @public Re-exported unchanged by the `@/lib/api` barrel.
 */
export class DashboardResponseCompatibilityError extends Error {
  readonly code = "DASHBOARD_API_INCOMPATIBLE";

  constructor(readonly endpoint: DashboardEndpoint) {
    super(DASHBOARD_UPGRADE_MESSAGE);
    this.name = "DashboardResponseCompatibilityError";
  }
}

export function decodeDashboardStats(value: unknown): DashboardStatsResponse {
  if (!hasFiniteNumbers(value, ["gogocashUsers", "mycashbackUsers"])) {
    throw new DashboardResponseCompatibilityError("stats");
  }
  return value as unknown as DashboardStatsResponse;
}

export function decodeDashboardSummary(
  value: unknown,
): DashboardSummaryResponse {
  const valid =
    isRecord(value) &&
    value.currency === "THB" &&
    hasFiniteNumbers(value, ["conversionCount", "conversionTotalPayout"]) &&
    (value.conversionTotalSaleAmount === undefined ||
      isFiniteNumber(value.conversionTotalSaleAmount)) &&
    isWithdrawByStatus(value.withdrawByStatus) &&
    (value.period === undefined || isPeriod(value.period)) &&
    (value.lastUpdated === undefined ||
      typeof value.lastUpdated === "string") &&
    (value.priorPeriod === undefined ||
      (isRecord(value.priorPeriod) &&
        hasFiniteNumbers(value.priorPeriod, [
          "conversionCount",
          "conversionTotalPayout",
        ]) &&
        (value.priorPeriod.conversionTotalSaleAmount === undefined ||
          isFiniteNumber(value.priorPeriod.conversionTotalSaleAmount))));
  if (!valid) throw new DashboardResponseCompatibilityError("summary");
  return value as unknown as DashboardSummaryResponse;
}

export function decodeDashboardInsights(
  value: unknown,
): DashboardInsightsResponse {
  const valid =
    isRecord(value) &&
    typeof value.lastUpdated === "string" &&
    typeof value.range === "string" &&
    value.currency === "THB" &&
    isDashboardAvailability(value.availability) &&
    isPeriod(value.period) &&
    isKpiBlock(value.kpis) &&
    isWithdrawByStatus(value.withdrawByStatus) &&
    isRecord(value.withdrawMetrics) &&
    isNullableFiniteNumber(value.withdrawMetrics.approvalRatePct) &&
    isFiniteNumber(value.withdrawMetrics.pendingOver48hCount) &&
    isNullableFiniteNumber(value.withdrawMetrics.rejectedSharePct) &&
    isOptionalDashboardBlock(value.growth, isDashboardGrowth) &&
    isOptionalDashboardBlock(
      value.conversionHealth,
      isDashboardConversionHealth,
    ) &&
    isOptionalDashboardBlock(
      value.currencyBreakdown,
      isDashboardCurrencyBreakdown,
    ) &&
    isOptionalDashboardBlock(value.intent, isDashboardIntent) &&
    isOptionalDashboardBlock(value.rewards, isDashboardRewards) &&
    isOptionalDashboardBlock(value.catalogHealth, isDashboardCatalogHealth) &&
    isOptionalDashboardBlock(value.withdrawQueue, isDashboardWithdrawQueue) &&
    isOptionalDashboardBlock(value.dataQuality, isDashboardDataQuality) &&
    isNumberRecord(value.conversionsByStatus) &&
    isNullableFiniteNumber(value.payoutRatio) &&
    Array.isArray(value.topOffers) &&
    value.topOffers.every(isDashboardTopOffer) &&
    Array.isArray(value.networkBreakdown) &&
    value.networkBreakdown.every(isDashboardNetwork) &&
    hasFiniteNumbers(value.commissionHealth, [
      "missingAdminCap",
      "missingPartnerCap",
      "adminOverPartner",
    ]) &&
    Array.isArray(value.alerts) &&
    value.alerts.every(isDashboardAlert) &&
    typeof value.insightSummary === "string" &&
    isStatisticsByTab(value.statistics) &&
    isQuestMetrics(value.quests);
  if (!valid) throw new DashboardResponseCompatibilityError("insights");
  return value as unknown as DashboardInsightsResponse;
}
