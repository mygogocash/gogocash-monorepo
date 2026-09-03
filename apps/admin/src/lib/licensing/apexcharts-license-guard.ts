/**
 * ApexCharts v7 Revenue-Based Licensing Monitor & Migration Guard
 *
 * ApexCharts 7+ uses a revenue-based license:
 * - Free for individuals and organizations with < $2,000,000 USD in annual gross revenue.
 * - Commercial license required for organizations >= $2,000,000 USD annual gross revenue.
 *
 * When GoGoCash's annualized gross revenue (ARR) approaches or exceeds this ceiling,
 * this guard alerts operations to initiate migration to an open-source alternative
 * (such as TanStack Charts: @tanstack/react-charts) or license upgrade.
 */

export const APEXCHARTS_MAX_FREE_ARR_USD = 2_000_000;
export const DEFAULT_THB_PER_USD = 35.0;

export const APEXCHARTS_MAX_FREE_ARR_THB =
  APEXCHARTS_MAX_FREE_ARR_USD * DEFAULT_THB_PER_USD; // 70,000,000 THB

export const APEXCHARTS_WARNING_THRESHOLD_RATIO = 0.75; // $1.5M USD / 52.5M THB
export const APEXCHARTS_CRITICAL_THRESHOLD_RATIO = 0.9; // $1.8M USD / 63.0M THB

export type ApexChartsLicenseStatus =
  | "COMPLIANT"
  | "WARNING_APPROACHING_LIMIT"
  | "LIMIT_EXCEEDED_MIGRATION_REQUIRED";

export interface ApexChartsLicenseReport {
  status: ApexChartsLicenseStatus;
  annualGrossRevenueThb: number;
  annualGrossRevenueUsd: number;
  freeLimitUsd: number;
  percentOfLimit: number;
  message: string;
  recommendation: string | null;
}

/**
 * Evaluates annual gross revenue (in THB) against the ApexCharts $2M USD threshold.
 */
export function checkApexChartsLicenseCompliance(
  annualGrossRevenueThb: number,
  thbPerUsd = DEFAULT_THB_PER_USD,
): ApexChartsLicenseReport {
  const annualGrossRevenueUsd = Math.max(0, annualGrossRevenueThb) / thbPerUsd;
  const percentOfLimit =
    (annualGrossRevenueUsd / APEXCHARTS_MAX_FREE_ARR_USD) * 100;

  if (annualGrossRevenueUsd >= APEXCHARTS_MAX_FREE_ARR_USD) {
    return {
      status: "LIMIT_EXCEEDED_MIGRATION_REQUIRED",
      annualGrossRevenueThb,
      annualGrossRevenueUsd,
      freeLimitUsd: APEXCHARTS_MAX_FREE_ARR_USD,
      percentOfLimit: Math.round(percentOfLimit * 10) / 10,
      message: `Annual revenue of $${Math.round(annualGrossRevenueUsd).toLocaleString()} USD exceeds ApexCharts free license limit ($2,000,000 USD).`,
      recommendation:
        "Action required: Migrate dashboard charts to TanStack Charts (@tanstack/react-charts) or purchase an ApexCharts commercial enterprise license.",
    };
  }

  if (
    annualGrossRevenueUsd >=
    APEXCHARTS_MAX_FREE_ARR_USD * APEXCHARTS_WARNING_THRESHOLD_RATIO
  ) {
    return {
      status: "WARNING_APPROACHING_LIMIT",
      annualGrossRevenueThb,
      annualGrossRevenueUsd,
      freeLimitUsd: APEXCHARTS_MAX_FREE_ARR_USD,
      percentOfLimit: Math.round(percentOfLimit * 10) / 10,
      message: `Annual revenue of $${Math.round(annualGrossRevenueUsd).toLocaleString()} USD is approaching ApexCharts free license limit ($2,000,000 USD, ${Math.round(percentOfLimit)}% reached).`,
      recommendation:
        "Prepare migration plan to TanStack Charts (@tanstack/react-charts) before ARR exceeds $2M USD.",
    };
  }

  return {
    status: "COMPLIANT",
    annualGrossRevenueThb,
    annualGrossRevenueUsd,
    freeLimitUsd: APEXCHARTS_MAX_FREE_ARR_USD,
    percentOfLimit: Math.round(percentOfLimit * 10) / 10,
    message: `Compliant: Annual revenue ($${Math.round(annualGrossRevenueUsd).toLocaleString()} USD) is well within the $2M ApexCharts free tier (${Math.round(percentOfLimit)}%).`,
    recommendation: null,
  };
}

/**
 * Annualizes gross revenue from an observed period into an estimated ARR.
 */
export function estimateArrFromPeriod(
  revenueInPeriodThb: number,
  daysInPeriod: number,
): number {
  if (daysInPeriod <= 0 || revenueInPeriodThb <= 0) return 0;
  return (revenueInPeriodThb / daysInPeriod) * 365;
}
