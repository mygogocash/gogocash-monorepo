import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `fetchDashboardWithdrawSummary` and `fetchDashboardUserStats` were removed
 * once the real-data insights dashboard replaced the surfaces that consumed
 * them, so their cases went with them. The production fail-closed case did not:
 * `assertDashboardApiConfiguration` still guards the one live query here, and
 * this was its only coverage. It is retargeted rather than deleted, because a
 * missing API URL in production must never fall back to fixture numbers.
 */

const apiClientMock = vi.hoisted(() => ({
  getDashboardInsights: vi.fn(),
}));

vi.mock("@/lib/api", () => ({
  apiClient: apiClientMock,
}));

const INSIGHTS = {
  alerts: [],
  range: "30d",
} as const;

describe("fetchDashboardInsights", () => {
  const originalApiUrl = process.env.NEXT_PUBLIC_API_URL;

  beforeEach(() => {
    vi.resetModules();
    apiClientMock.getDashboardInsights.mockReset();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    if (originalApiUrl === undefined) {
      delete process.env.NEXT_PUBLIC_API_URL;
    } else {
      process.env.NEXT_PUBLIC_API_URL = originalApiUrl;
    }
  });

  it("given production without an API URL > then fails closed before any request", async () => {
    vi.stubEnv("NODE_ENV", "production");
    delete process.env.NEXT_PUBLIC_API_URL;
    apiClientMock.getDashboardInsights.mockResolvedValue(INSIGHTS);

    const { fetchDashboardInsights } = await import("./dashboardQueries");

    await expect(fetchDashboardInsights()).rejects.toThrow(
      /Dashboard API is not configured/i,
    );
    expect(apiClientMock.getDashboardInsights).not.toHaveBeenCalled();
  });

  it("given production with a whitespace-only API URL > then still fails closed", async () => {
    vi.stubEnv("NODE_ENV", "production");
    process.env.NEXT_PUBLIC_API_URL = "   ";
    apiClientMock.getDashboardInsights.mockResolvedValue(INSIGHTS);

    const { fetchDashboardInsights } = await import("./dashboardQueries");

    await expect(fetchDashboardInsights()).rejects.toThrow(
      /Dashboard API is not configured/i,
    );
    expect(apiClientMock.getDashboardInsights).not.toHaveBeenCalled();
  });

  it("given a configured API URL > then returns the insights payload", async () => {
    process.env.NEXT_PUBLIC_API_URL = "http://localhost:8080";
    apiClientMock.getDashboardInsights.mockResolvedValue(INSIGHTS);

    const { fetchDashboardInsights } = await import("./dashboardQueries");

    await expect(fetchDashboardInsights("7d")).resolves.toEqual(INSIGHTS);
    expect(apiClientMock.getDashboardInsights).toHaveBeenCalledWith({
      range: "7d",
    });
  });

  it("defaults the range to 30d", async () => {
    process.env.NEXT_PUBLIC_API_URL = "http://localhost:8080";
    apiClientMock.getDashboardInsights.mockResolvedValue(INSIGHTS);

    const { fetchDashboardInsights } = await import("./dashboardQueries");

    await fetchDashboardInsights();

    expect(apiClientMock.getDashboardInsights).toHaveBeenCalledWith({
      range: "30d",
    });
  });

  it("given no API URL outside production > then still queries the API", async () => {
    // The guard is production-only: local and preview builds are allowed to hit
    // whatever the mock route serves.
    delete process.env.NEXT_PUBLIC_API_URL;
    apiClientMock.getDashboardInsights.mockResolvedValue(INSIGHTS);

    const { fetchDashboardInsights } = await import("./dashboardQueries");

    await expect(fetchDashboardInsights()).resolves.toEqual(INSIGHTS);
    expect(apiClientMock.getDashboardInsights).toHaveBeenCalled();
  });

  it("exposes a stable query key for cache invalidation", async () => {
    const { DASHBOARD_INSIGHTS_QUERY_KEY } = await import("./dashboardQueries");

    expect(DASHBOARD_INSIGHTS_QUERY_KEY).toEqual(["dashboard", "insights"]);
  });

  it("centralizes query freshness so dashboard remounts fetch current totals", async () => {
    process.env.NEXT_PUBLIC_API_URL = "http://localhost:8080";
    apiClientMock.getDashboardInsights.mockResolvedValue(INSIGHTS);
    const { dashboardInsightsQueryOptions } =
      await import("./dashboardQueries");

    const options = dashboardInsightsQueryOptions("90d");

    expect(options.queryKey).toEqual(["dashboard", "insights", "90d", "all"]);
    expect(options.enabled).toBe(true);
    expect(options.staleTime).toBe(60_000);
    expect(options.refetchOnMount).toBe("always");
    await expect(options.queryFn()).resolves.toEqual(INSIGHTS);
    expect(apiClientMock.getDashboardInsights).toHaveBeenCalledWith({
      range: "90d",
    });
  });

  it("does not enable the query when the country assignment is empty", async () => {
    const { dashboardInsightsQueryOptions } =
      await import("./dashboardQueries");

    const options = dashboardInsightsQueryOptions("30d", []);

    expect(options.enabled).toBe(false);
    expect(options.queryKey).toEqual(["dashboard", "insights", "30d", []]);
  });

  it("given a picked market > then keys the cache by it and sends it (#3678)", async () => {
    process.env.NEXT_PUBLIC_API_URL = "http://localhost:8080";
    apiClientMock.getDashboardInsights.mockResolvedValue(INSIGHTS);
    const { dashboardInsightsQueryOptions } =
      await import("./dashboardQueries");

    const options = dashboardInsightsQueryOptions("30d", "all", "VN");

    expect(options.queryKey).toEqual([
      "dashboard",
      "insights",
      "30d",
      "all",
      "VN",
    ]);
    await expect(options.queryFn()).resolves.toEqual(INSIGHTS);
    expect(apiClientMock.getDashboardInsights).toHaveBeenCalledWith({
      range: "30d",
      market: "VN",
    });
  });

  it("given an empty market > then it is the same query as no market", async () => {
    const { dashboardInsightsQueryOptions } =
      await import("./dashboardQueries");

    expect(dashboardInsightsQueryOptions("30d", "all", "").queryKey).toEqual(
      dashboardInsightsQueryOptions("30d", "all").queryKey,
    );
  });

  it("still enables the query for a country assignment without inventing market", async () => {
    process.env.NEXT_PUBLIC_API_URL = "http://localhost:8080";
    apiClientMock.getDashboardInsights.mockResolvedValue(INSIGHTS);
    const { dashboardInsightsQueryOptions } =
      await import("./dashboardQueries");

    const options = dashboardInsightsQueryOptions("7d", ["TH"]);

    expect(options.enabled).toBe(true);
    await expect(options.queryFn()).resolves.toEqual(INSIGHTS);
    expect(apiClientMock.getDashboardInsights).toHaveBeenCalledWith({
      range: "7d",
    });
    expect(
      apiClientMock.getDashboardInsights.mock.calls[0]?.[0],
    ).not.toHaveProperty("market");
  });
});
