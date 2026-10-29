import { describe, expect, it, vi } from "vitest";

const mockClient = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@/lib/axios/client", () => ({ default: mockClient }));

import { getShopOrdersWatchRuns } from "./shopOrdersWatchApi";

const SUMMARY = {
  day: "2026-10-29",
  ran_at: "2026-10-28T17:30:00.000Z",
  mode: "dry-run",
  status: "dry_run",
  programmes: 3,
  judged: 3,
  flagged: 1,
  near_misses: 1,
};

const SHOP = {
  partner: "Involve Asia",
  offer_id: 1001,
  shop: "Shopee",
  verdict: "flagged",
  baseline_taps: 2000,
  baseline_orders: 1660,
  recent_taps: 1000,
  recent_orders: 630,
  expected: 830,
  drop: 0.24,
  z: 5.67,
  baseline_rate: "83%",
  recent_rate: "63%",
};

/** A run as the API sends it: one well-formed shop, and malformed rows that must be dropped. */
const BODY = {
  retention_days: 90,
  runs: [
    SUMMARY,
    { day: 7 },
    { ...SUMMARY, day: "2026-10-28", status: "mystery" },
  ],
  run: {
    ...SUMMARY,
    period: "20-10-2026 to 26-10-2026",
    shops: [
      SHOP,
      { ...SHOP, shop: "", offer_id: 1004 },
      { ...SHOP, shop: "Maybe", offer_id: 1005, verdict: "maybe" },
    ],
    shops_left_out: 2,
  },
};

describe("shopOrdersWatchApi (#3133 F2)", () => {
  it("reads the newest run at the plain path when no day is chosen", async () => {
    mockClient.get.mockResolvedValueOnce({ data: BODY });

    await getShopOrdersWatchRuns();

    expect(mockClient.get).toHaveBeenCalledWith(
      "/admin/shop-orders-watch/runs",
    );
  });

  it("sends a chosen day as the day parameter", async () => {
    mockClient.get.mockResolvedValueOnce({ data: { ...BODY, run: null } });

    await getShopOrdersWatchRuns("2026-10-28");

    expect(mockClient.get).toHaveBeenCalledWith(
      "/admin/shop-orders-watch/runs",
      {
        params: { day: "2026-10-28" },
      },
    );
  });

  it("maps the report to camel case, keeping only well-formed runs and shops", async () => {
    mockClient.get.mockResolvedValueOnce({ data: BODY });

    const report = await getShopOrdersWatchRuns();

    expect(report).toEqual({
      retentionDays: 90,
      runs: [
        {
          day: "2026-10-29",
          ranAt: "2026-10-28T17:30:00.000Z",
          mode: "dry-run",
          status: "dry_run",
          tapReadReason: null,
          programmes: 3,
          judged: 3,
          flagged: 1,
          nearMisses: 1,
        },
      ],
      run: {
        day: "2026-10-29",
        ranAt: "2026-10-28T17:30:00.000Z",
        mode: "dry-run",
        status: "dry_run",
        tapReadReason: null,
        programmes: 3,
        judged: 3,
        flagged: 1,
        nearMisses: 1,
        period: "20-10-2026 to 26-10-2026",
        shops: [
          {
            partner: "Involve Asia",
            offerId: 1001,
            shop: "Shopee",
            verdict: "flagged",
            recentTaps: 1000,
            recentOrders: 630,
            baselineRate: "83%",
            recentRate: "63%",
            expected: 830,
            drop: 0.24,
            z: 5.67,
          },
        ],
        shopsLeftOut: 2,
      },
    });
  });

  it("turns a non-finite or negative count into 0", async () => {
    mockClient.get.mockResolvedValueOnce({
      data: {
        retention_days: "many",
        runs: [],
        run: { ...SUMMARY, flagged: "x", judged: -4, shops: [] },
      },
    });

    const report = await getShopOrdersWatchRuns();

    expect(report.retentionDays).toBe(0);
    expect(report.run).toMatchObject({ judged: 0, flagged: 0, shops: [] });
  });

  it("drops a run whose day is not yyyy-mm-dd, so the page shows no run", async () => {
    mockClient.get.mockResolvedValueOnce({
      data: {
        retention_days: 90,
        runs: [],
        run: { ...SUMMARY, day: "not-a-day" },
      },
    });

    await expect(getShopOrdersWatchRuns()).resolves.toMatchObject({
      run: null,
    });
  });

  it("drops a run whose day only contains a yyyy-mm-dd", async () => {
    mockClient.get.mockResolvedValueOnce({
      data: {
        retention_days: 90,
        runs: [{ ...SUMMARY, day: "2026-10-29x" }],
        run: { ...SUMMARY, day: "x2026-10-29" },
      },
    });

    await expect(getShopOrdersWatchRuns()).resolves.toMatchObject({
      runs: [],
      run: null,
    });
  });

  it("reads an empty or unexpected body as no runs, not a crash", async () => {
    mockClient.get.mockResolvedValueOnce({ data: null });

    await expect(getShopOrdersWatchRuns()).resolves.toEqual({
      retentionDays: 0,
      runs: [],
      run: null,
    });
  });
});
