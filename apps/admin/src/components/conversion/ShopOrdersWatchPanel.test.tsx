// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ getShopOrdersWatchRuns: vi.fn() }));
const permissions = vi.hoisted(() => ({ isHq: true }));

vi.mock("@/lib/api/shopOrdersWatchApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/shopOrdersWatchApi")>()),
  ...api,
}));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({ isHq: permissions.isHq }),
}));

import ShopOrdersWatchPanel from "./ShopOrdersWatchPanel";

const RUN_29 = {
  day: "2026-10-29",
  ranAt: "2026-10-28T17:30:00.000Z",
  mode: "dry-run",
  status: "dry_run",
  tapReadReason: null,
  programmes: 3,
  judged: 3,
  flagged: 1,
  nearMisses: 1,
};

const RUN_28 = {
  day: "2026-10-28",
  ranAt: "2026-10-27T17:30:00.000Z",
  mode: "dry-run",
  status: "taps_unreadable",
  tapReadReason: "missing_index",
  programmes: 0,
  judged: 0,
  flagged: 0,
  nearMisses: 0,
};

const SHOPS = [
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
  {
    partner: "Involve Asia",
    offerId: 1002,
    shop: "Lazada",
    verdict: "near_miss",
    recentTaps: 1000,
    recentOrders: 700,
    baselineRate: "83%",
    recentRate: "70%",
    expected: 830,
    drop: 0.16,
    z: 3.68,
  },
  {
    partner: "Involve Asia",
    offerId: 1003,
    shop: "Agoda",
    verdict: "ok",
    recentTaps: 1000,
    recentOrders: 820,
    baselineRate: "83%",
    recentRate: "82%",
    expected: 830,
    drop: 0.01,
    z: 0.28,
  },
];

const DETAIL_29 = {
  ...RUN_29,
  period: "20-10-2026 to 26-10-2026",
  shops: SHOPS,
  shopsLeftOut: 0,
};
const DETAIL_28 = {
  ...RUN_28,
  period: "19-10-2026 to 25-10-2026",
  shops: [],
  shopsLeftOut: 0,
};

const TAP_INDEX_MISSING =
  "Tap records could not be read: the tap index is missing (run migrate:tracking-tap-indexes).";

/**
 * #3133 F2 — Conversion management → Shop orders watch. Read only: the saved
 * daily runs, the newest by default, each run's judged shops, for head office.
 */
describe("ShopOrdersWatchPanel", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    permissions.isHq = true;
  });

  function renderPanel() {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    return render(
      <QueryClientProvider client={client}>
        <ShopOrdersWatchPanel />
      </QueryClientProvider>,
    );
  }

  it("asks for the newest run first, then lists each judged shop with its verdict, rates, drop and score", async () => {
    api.getShopOrdersWatchRuns.mockResolvedValue({
      retentionDays: 90,
      runs: [RUN_29, RUN_28],
      run: DETAIL_29,
    });
    renderPanel();

    const shops = await screen.findByRole("table", { name: "Judged shops" });
    expect(api.getShopOrdersWatchRuns).toHaveBeenCalledWith(undefined);
    const shopee = within(shops).getByText("Shopee").closest("tr")!;
    expect(within(shopee).getByText("Flagged")).toBeTruthy();
    expect(within(shopee).getByText("83% → 63%")).toBeTruthy();
    expect(within(shopee).getByText("24%")).toBeTruthy();
    expect(within(shopee).getByText("5.67")).toBeTruthy();
    const lazada = within(shops).getByText("Lazada").closest("tr")!;
    expect(within(lazada).getByText("Near miss")).toBeTruthy();
    const agoda = within(shops).getByText("Agoda").closest("tr")!;
    expect(within(agoda).getByText("OK")).toBeTruthy();

    expect(screen.getByText(/Runs are kept for 90 days\./)).toBeTruthy();
    expect(
      screen.getAllByText(
        "Dry run: 1 shop would have been emailed. Nothing was sent.",
      ).length,
    ).toBeGreaterThan(0);
    expect(
      screen
        .getByRole("button", { name: "29/10/2026" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("choosing another day loads that day's run, and drops the shops table when the run has none", async () => {
    api.getShopOrdersWatchRuns
      .mockResolvedValueOnce({
        retentionDays: 90,
        runs: [RUN_29, RUN_28],
        run: DETAIL_29,
      })
      .mockResolvedValueOnce({
        retentionDays: 90,
        runs: [RUN_29, RUN_28],
        run: DETAIL_28,
      });
    renderPanel();
    await screen.findByRole("table", { name: "Judged shops" });

    fireEvent.click(screen.getByRole("button", { name: "28/10/2026" }));

    expect(await screen.findByText(/^Run of 28\/10\/2026/)).toBeTruthy();
    expect(api.getShopOrdersWatchRuns).toHaveBeenLastCalledWith("2026-10-28");
    expect(screen.queryByRole("table", { name: "Judged shops" })).toBeNull();
    expect(screen.getAllByText(TAP_INDEX_MISSING).length).toBeGreaterThan(0);
  });

  it("says so when no run has been recorded yet", async () => {
    api.getShopOrdersWatchRuns.mockResolvedValue({
      retentionDays: 90,
      runs: [],
      run: null,
    });
    renderPanel();

    expect(await screen.findByText("No run recorded yet.")).toBeTruthy();
  });

  it("tells a country admin the page is head office only, without reading", async () => {
    permissions.isHq = false;
    renderPanel();

    expect(
      await screen.findByText(
        "The shop orders watch is for head-office admins only.",
      ),
    ).toBeTruthy();
    expect(api.getShopOrdersWatchRuns).not.toHaveBeenCalled();
  });

  it("shows the API's reason when the read fails, and loads again on Try again", async () => {
    api.getShopOrdersWatchRuns
      .mockRejectedValueOnce({
        isAxiosError: true,
        response: { status: 500, data: { message: "Database unavailable" } },
      })
      .mockResolvedValueOnce({
        retentionDays: 90,
        runs: [RUN_29],
        run: DETAIL_29,
      });
    renderPanel();

    expect(await screen.findByRole("alert")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByRole("table", { name: "Judged shops" }),
    ).toBeTruthy();
  });

  it("says how many judged shops are not shown when the run kept only some", async () => {
    api.getShopOrdersWatchRuns.mockResolvedValue({
      retentionDays: 90,
      runs: [RUN_29],
      run: { ...DETAIL_29, shopsLeftOut: 5 },
    });
    renderPanel();

    expect(
      await screen.findByText("5 more judged shops are not shown."),
    ).toBeTruthy();
  });

  it.each([
    ["sent", { status: "sent", flagged: 1 }, "Emailed: 1 shop flagged."],
    [
      "skipped",
      { status: "skipped" },
      "Not emailed: today's email was already sent, or no recipient is set.",
    ],
    ["noop", { status: "noop" }, "No shop fell far enough to flag."],
    [
      "nothing_judged",
      { status: "nothing_judged" },
      "No shop had enough taps and orders to judge. Check that taps are still recorded.",
    ],
    [
      "not_enough_history",
      { status: "not_enough_history" },
      "Tap records do not reach back 23 days yet.",
    ],
    [
      "failed",
      { status: "failed" },
      "The run failed. The worker log has the reason.",
    ],
    [
      "taps_unreadable, timeout",
      { status: "taps_unreadable", tapReadReason: "timeout" },
      "Tap records could not be read: the read ran out of time.",
    ],
  ])(
    "gives the %s outcome its own sentence",
    async (_label, outcome, sentence) => {
      const run = { ...DETAIL_29, ...outcome, shops: [] };
      api.getShopOrdersWatchRuns.mockResolvedValue({
        retentionDays: 90,
        runs: [run],
        run,
      });
      renderPanel();

      expect((await screen.findAllByText(sentence)).length).toBeGreaterThan(0);
    },
  );
});
