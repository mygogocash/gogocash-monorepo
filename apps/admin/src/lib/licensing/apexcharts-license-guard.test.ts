import { describe, expect, it } from "vitest";
import {
  checkApexChartsLicenseCompliance,
  estimateArrFromPeriod,
  APEXCHARTS_MAX_FREE_ARR_USD,
  DEFAULT_THB_PER_USD,
} from "./apexcharts-license-guard";

describe("ApexCharts license guard", () => {
  it("exports standard threshold constants", () => {
    expect(APEXCHARTS_MAX_FREE_ARR_USD).toBe(2_000_000);
    expect(DEFAULT_THB_PER_USD).toBe(35.0);
  });

  it("reports COMPLIANT when revenue is safely below 75% of $2M limit", () => {
    // 10M THB ≈ $285K USD (~14.3% of $2M)
    const report = checkApexChartsLicenseCompliance(10_000_000);
    expect(report.status).toBe("COMPLIANT");
    expect(report.percentOfLimit).toBeLessThan(75);
    expect(report.recommendation).toBeNull();
  });

  it("reports WARNING_APPROACHING_LIMIT when revenue is between 75% and 100% of $2M limit", () => {
    // 56M THB ≈ $1.6M USD (80% of $2M)
    const report = checkApexChartsLicenseCompliance(56_000_000);
    expect(report.status).toBe("WARNING_APPROACHING_LIMIT");
    expect(report.percentOfLimit).toBeGreaterThanOrEqual(75);
    expect(report.percentOfLimit).toBeLessThan(100);
    expect(report.recommendation).toContain(
      "Prepare migration plan to TanStack Charts",
    );
  });

  it("reports LIMIT_EXCEEDED_MIGRATION_REQUIRED when revenue exceeds $2M USD ceiling", () => {
    // 75M THB ≈ $2.14M USD (> 100% of $2M)
    const report = checkApexChartsLicenseCompliance(75_000_000);
    expect(report.status).toBe("LIMIT_EXCEEDED_MIGRATION_REQUIRED");
    expect(report.percentOfLimit).toBeGreaterThanOrEqual(100);
    expect(report.recommendation).toContain(
      "Action required: Migrate dashboard charts to TanStack Charts",
    );
  });

  it("handles custom exchange rates accurately", () => {
    // $1.9M at 30 THB/USD = 57M THB
    const report = checkApexChartsLicenseCompliance(57_000_000, 30.0);
    expect(report.status).toBe("WARNING_APPROACHING_LIMIT");
    expect(report.annualGrossRevenueUsd).toBe(1_900_000);
  });

  it("annualizes period revenue accurately", () => {
    // 100,000 THB in 10 days => 3,650,000 THB ARR
    const arr = estimateArrFromPeriod(100_000, 10);
    expect(arr).toBe(3_650_000);

    expect(estimateArrFromPeriod(0, 30)).toBe(0);
    expect(estimateArrFromPeriod(100_000, 0)).toBe(0);
  });
});
