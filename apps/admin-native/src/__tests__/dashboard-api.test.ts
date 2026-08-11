import { describe, expect, it, vi } from "vitest";

import type { AdminApiClient } from "@admin/api/client";
import {
  getDashboardInsights,
  getDashboardStats,
  getDashboardSummary,
} from "@admin/api/dashboardApi";

function clientReturning(body: unknown) {
  const request = vi.fn().mockResolvedValue(body);
  return {
    request,
    login: vi.fn(),
    logout: vi.fn(),
  } as unknown as AdminApiClient & {
    request: ReturnType<typeof vi.fn>;
  };
}

describe("getDashboardStats", () => {
  it("hits /admin/dashboard/stats", async () => {
    const client = clientReturning({ gogocashUsers: 5, mycashbackUsers: 7 });
    await getDashboardStats(client);
    expect(client.request).toHaveBeenCalledWith("/admin/dashboard/stats");
  });

  it("defaults missing counts to 0 rather than undefined", async () => {
    // undefined would render as a blank tile that reads like a loading state.
    await expect(getDashboardStats(clientReturning({}))).resolves.toEqual({
      gogocashUsers: 0,
      mycashbackUsers: 0,
    });
  });

  it("rejects a non-numeric count", async () => {
    await expect(
      getDashboardStats(clientReturning({ gogocashUsers: "12" })),
    ).resolves.toMatchObject({ gogocashUsers: 0 });
  });
});

describe("getDashboardSummary", () => {
  const full = {
    currency: "THB",
    conversionCount: 42,
    conversionTotalPayout: 1234.5,
    conversionTotalSaleAmount: 9876.5,
    lastUpdated: "2026-08-09T12:00:00.000Z",
    withdrawByStatus: {
      pending: { count: 3, total: 900 },
      approved: { count: 10, total: 5000 },
      rejected: { count: 1, total: 100 },
    },
  };

  it("hits /admin/dashboard/summary and maps every bucket", async () => {
    const client = clientReturning(full);
    await expect(getDashboardSummary(client)).resolves.toEqual(full);
    expect(client.request).toHaveBeenCalledWith("/admin/dashboard/summary");
  });

  it("never hardcodes THB — an absent currency is empty, not assumed", async () => {
    // The API declares the currency every scalar is denominated in. Defaulting
    // to THB would mislabel real money if that ever changes.
    const result = await getDashboardSummary(
      clientReturning({ conversionCount: 1 }),
    );
    expect(result.currency).toBe("");
    expect(result.currency).not.toBe("THB");
  });

  it("fills every withdraw bucket even when the API omits them", async () => {
    // A missing bucket must chart as zero, not crash on `.count` of undefined.
    const result = await getDashboardSummary(clientReturning({}));
    expect(result.withdrawByStatus).toEqual({
      pending: { count: 0, total: 0 },
      approved: { count: 0, total: 0 },
      rejected: { count: 0, total: 0 },
    });
  });

  it("survives a partially-shaped bucket", async () => {
    const result = await getDashboardSummary(
      clientReturning({ withdrawByStatus: { pending: { count: 4 } } }),
    );
    expect(result.withdrawByStatus.pending).toEqual({ count: 4, total: 0 });
  });

  it("propagates auth failure", async () => {
    const client = {
      request: vi.fn().mockRejectedValue(new Error("Not signed in.")),
      login: vi.fn(),
      logout: vi.fn(),
    } as unknown as AdminApiClient;
    await expect(getDashboardSummary(client)).rejects.toThrow(/not signed in/i);
  });
});

/** Every granularity present and empty — the shape an absent `statistics` yields. */
const EMPTY_STATISTICS = {
  day: [],
  week: [],
  month: [],
  quarter: [],
  year: [],
};

describe("getDashboardInsights", () => {
  it("projects only what the executive screen renders, from the real envelope shape", async () => {
    const client = clientReturning({
      currency: "THB",
      lastUpdated: "2026-08-09T12:00:00.000Z",
      range: "30d",
      kpis: { current: { conversionTotalSaleAmount: 5000 } },
      rewards: { pointsIssued: 321, uniqueEarners: 9 },
      growth: {
        registrations: [
          { date: "2026-08-08", users: 4 },
          { date: "2026-08-09", users: 6 },
        ],
      },
      topOffers: [
        { offerName: "Shopee", conversions: 12, gmv: 900, payout: 45 },
      ],
      alerts: [{ id: "ignored" }],
    });

    await expect(getDashboardInsights(client)).resolves.toEqual({
      currency: "THB",
      lastUpdated: "2026-08-09T12:00:00.000Z",
      range: "30d",
      saleAmount: 5000,
      pointsIssued: 321,
      registrations: [
        { date: "2026-08-08", users: 4 },
        { date: "2026-08-09", users: 6 },
      ],
      statistics: EMPTY_STATISTICS,
      topOffers: [
        { offerName: "Shopee", conversions: 12, gmv: 900, payout: 45 },
      ],
    });
    expect(client.request).toHaveBeenCalledWith("/admin/dashboard/insights");
  });

  it("passes range as a query param when given", async () => {
    const client = clientReturning({});
    await getDashboardInsights(client, "7d");
    expect(client.request).toHaveBeenCalledWith(
      "/admin/dashboard/insights?range=7d",
    );
  });

  it("defaults every figure to zero/empty on an unexpected shape", async () => {
    // A KPI rendered as undefined reads like a loading state; a thrown parse
    // would blank the three healthy sources next to it.
    await expect(getDashboardInsights(clientReturning({}))).resolves.toEqual({
      currency: "",
      lastUpdated: "",
      range: "",
      saleAmount: 0,
      pointsIssued: 0,
      registrations: [],
      statistics: EMPTY_STATISTICS,
      topOffers: [],
    });
  });

  it("normalises the statistics bundle into one row per date", async () => {
    // The server sends parallel arrays keyed by display name. A chart wants rows,
    // and the names are a real cross-process contract: rename one server-side and
    // that line silently empties, which is what this pins.
    const result = await getDashboardInsights(
      clientReturning({
        statistics: {
          day: {
            categories: ["2026-08-08", "2026-08-09"],
            series: [
              { name: "Clicks", data: [10, 20] },
              { name: "Conversions", data: [1, 2] },
              { name: "Sale Amount", data: [900, 1800] },
              { name: "Estimated Earnings", data: [45, 90] },
            ],
            description: "ignored",
          },
        },
      }),
    );

    expect(result.statistics.day).toEqual([
      {
        date: "2026-08-08",
        clicks: 10,
        conversions: 1,
        saleAmount: 900,
        payout: 45,
      },
      {
        date: "2026-08-09",
        clicks: 20,
        conversions: 2,
        saleAmount: 1800,
        payout: 90,
      },
    ]);
    // Granularities the payload omitted are present and empty, never undefined —
    // a consumer indexing `.week` must not crash.
    expect(result.statistics.week).toEqual([]);
  });

  it("returns null, NOT zero, for a value the API did not send", async () => {
    // 0 THB and "no data" are different claims. Coercing an absent datum to 0
    // draws a real point at the axis and invents a day of zero revenue.
    const result = await getDashboardInsights(
      clientReturning({
        statistics: {
          day: {
            categories: ["2026-08-08", "2026-08-09"],
            series: [
              { name: "Sale Amount", data: [900] },
              { name: "Estimated Earnings", data: [45, null] },
            ],
          },
        },
      }),
    );

    expect(result.statistics.day[1].saleAmount).toBeNull();
    expect(result.statistics.day[1].payout).toBeNull();
    // A series the server never sent is null throughout, not zero.
    expect(result.statistics.day.map((p) => p.clicks)).toEqual([null, null]);
    // ...and a value that IS present survives.
    expect(result.statistics.day[0].saleAmount).toBe(900);
  });

  it("survives a statistics bundle that is the wrong shape entirely", async () => {
    const result = await getDashboardInsights(
      clientReturning({
        statistics: { day: { categories: "not-an-array", series: 42 } },
      }),
    );
    expect(result.statistics.day).toEqual([]);
  });

  it("keeps conversions ungated while the money series are not — a real divergence", async () => {
    // Server-side, saleAmount/payout only accrue for THB + settled statuses while
    // conversions is a bare count. A day of non-THB activity looks like this, and
    // it is CORRECT. Pinned so nobody "fixes" the parser to reconcile them.
    const result = await getDashboardInsights(
      clientReturning({
        statistics: {
          day: {
            categories: ["2026-08-08"],
            series: [
              { name: "Conversions", data: [7] },
              { name: "Sale Amount", data: [0] },
              { name: "Estimated Earnings", data: [0] },
            ],
          },
        },
      }),
    );
    expect(result.statistics.day[0].conversions).toBe(7);
    expect(result.statistics.day[0].saleAmount).toBe(0);
  });

  it("names an unnamed offer rather than rendering an empty row", async () => {
    const result = await getDashboardInsights(
      clientReturning({ topOffers: [{ conversions: 2 }] }),
    );
    expect(result.topOffers[0].offerName).toBe("Unknown offer");
  });
});
