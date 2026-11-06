// @vitest-environment happy-dom
import fs from "node:fs";
import path from "node:path";
import React from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DashboardInsightsResponse } from "@/types/api";

const queryState = vi.hoisted(() => ({
  value: {} as {
    data?: DashboardInsightsResponse;
    isLoading: boolean;
    isError: boolean;
    error?: unknown;
  },
}));

// Mocked at the module seam, matching NotificationDropdown.test.tsx: the page's
// only data dependency is this hook, so driving it directly exercises every
// availability branch without a QueryClient or a fetch stub.
vi.mock("@tanstack/react-query", () => ({
  useQuery: () => queryState.value,
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    countrySet: "all",
    can: () => true,
    isHq: true,
  }),
}));

// `toCsv` stays REAL — the CSV contents are the thing under test. Only the
// download side effect is stubbed, since happy-dom has no URL.createObjectURL.
const downloadCsvSpy = vi.hoisted(() => vi.fn());
vi.mock("@/lib/csvExport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/csvExport")>()),
  downloadCsv: downloadCsvSpy,
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: React.ComponentProps<"a">) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

// Recharts needs a themed context and a laid-out container; neither exists in
// happy-dom and neither is what these assertions are about.
vi.mock("@/context/ThemeContext", () => ({
  useTheme: () => ({
    theme: "light",
    hasExplicitPreference: false,
    toggleTheme: vi.fn(),
  }),
}));

import ExecutiveDashboardPageClient from "./ExecutiveDashboardPageClient";
import { EXECUTIVE_KPI_DEFINITIONS } from "@/data/executive/kpiDefinitions";

const PAGE_SOURCE_PATH = path.join(
  __dirname,
  "ExecutiveDashboardPageClient.tsx",
);

/**
 * Zones a day either side of Bangkok. The API cuts the window on Bangkok
 * days, so the dates this page names must not move with the viewer's clock.
 */
const VIEWER_ZONES = [
  "UTC",
  "Asia/Bangkok",
  "America/Los_Angeles",
  "Pacific/Auckland",
] as const;

function inZone<T>(zone: string, run: () => T): T {
  const saved = process.env.TZ;
  process.env.TZ = zone;
  try {
    return run();
  } finally {
    if (saved === undefined) delete process.env.TZ;
    else process.env.TZ = saved;
  }
}

/**
 * 30d as the API cuts it at 19:30 on 15/08/2026 in Bangkok (#5540): from
 * 00:00 on 17/07. UTC and Los Angeles read the start as 16/07; Auckland reads
 * the end as 16/08.
 */
function insights(
  overrides: Partial<DashboardInsightsResponse> = {},
): DashboardInsightsResponse {
  return {
    lastUpdated: "2026-08-15T12:30:00.000Z",
    range: "30d",
    currency: "THB",
    availability: {
      clicks: { available: true, reason: "" },
      commissionHealth: { available: true, reason: "" },
      quests: { available: true, reason: "" },
    },
    period: {
      from: "2026-07-16T17:00:00.000Z",
      to: "2026-08-15T12:30:00.000Z",
    },
    kpis: {
      current: {
        gogocashUsers: 41237,
        mycashbackUsers: 118904,
        conversionCount: 733,
        conversionTotalPayout: 51230.75,
        conversionTotalSaleAmount: 918442.5,
      },
      prior: {
        gogocashUsers: 39012,
        mycashbackUsers: 118500,
        conversionCount: 690,
        conversionTotalPayout: 47110.25,
        conversionTotalSaleAmount: 870112,
      },
      newUsersInPeriod: 2225,
    },
    withdrawByStatus: {
      pending: { count: 17, total: 8420 },
      approved: { count: 233, total: 194320 },
      rejected: { count: 4, total: 1180 },
    },
    withdrawMetrics: {
      approvalRatePct: 98.3,
      pendingOver48hCount: 3,
      rejectedSharePct: 1.7,
    },
    growth: {
      newGoGoCashUsers: 2225,
      newMyCashbackReach: 404,
      registrations: [
        { date: "2026-08-13", users: 71 },
        { date: "2026-08-14", users: 84 },
      ],
      providerMix: [],
      countryMix: [],
    },
    conversionHealth: {
      approvedRatePct: 6.4,
      pendingRatePct: 91.2,
      rejectedRatePct: 2.4,
      latestConversionAt: "2026-08-15T06:12:00.000Z",
      attributedConversions: 701,
      attributionCoveragePct: 95.6,
    },
    catalogHealth: {
      totalOffers: 412,
      liveOffers: 187,
      disabledOffers: 225,
      missingLogo: 12,
      missingBanner: 30,
      missingTrackingLink: 2,
      missingCommission: 5,
      sources: [],
      categories: [],
    },
    withdrawQueue: {
      pendingAgeBuckets: { under24h: 9, from24To48h: 5, over48h: 3 },
      oldestPendingAt: "2026-08-11T02:00:00.000Z",
      pendingGross: 8420,
      pendingNet: 8180,
      approvedGross: 194320,
      approvedNet: 190100,
      feesCollected: 4220,
    },
    conversionsByStatus: { pending: 668, approved: 47, rejected: 18 },
    payoutRatio: 0.0558,
    topOffers: [
      {
        offerId: 991,
        offerName: "Lazada TH",
        merchantId: 44,
        networkId: "involve",
        providerAccount: "gogocash-main",
        conversions: 210,
        gmv: 402100,
        payout: 21300,
        currency: "THB",
      },
    ],
    networkBreakdown: [
      {
        networkId: "involve",
        networkName: "Involve Asia",
        offersCount: 120,
        conversions: 500,
        gmv: 700000,
        payout: 39000,
        currency: "THB",
      },
    ],
    commissionHealth: {
      missingAdminCap: 0,
      missingPartnerCap: 1,
      adminOverPartner: 0,
    },
    alerts: [
      {
        id: "alert-1",
        severity: "high",
        category: "withdrawals",
        title: "Withdrawals pending over 48h",
        body: "Three requests have waited more than two days.",
        href: "/withdraw",
        evidence: "3 requests",
      },
    ],
    insightSummary: "Summary from the API.",
    statistics: {
      day: bundle(),
      week: bundle(),
      month: bundle(),
      quarter: bundle(),
      year: bundle(),
    },
    quests: {
      totalQuests: 0,
      liveNow: 0,
      scheduled: 0,
      ended: 0,
      overlappingSelectedRange: 0,
      rows: [],
      engagement: {
        enrolledInOverlapping: 0,
        activeInOverlapping: 0,
        fullCompletesInOverlapping: 0,
        pointsIssuedInOverlapping: 0,
      },
      attribution: {
        attributedConversionsInPeriod: 0,
        shareOfPeriodConversionsPct: null,
        attributedGmvInPeriod: 0,
        attributedPayoutInPeriod: 0,
      },
      funnelTotals: {
        viewed: 0,
        joined: 0,
        tasksStarted: 0,
        fullyCompleted: 0,
      },
      taskMix: { offerTasks: 0, merchantTasks: 0, conditionalTasks: 0 },
      channels: {
        questsWithFacebook: 0,
        questsWithLine: 0,
        questsWithBanner: 0,
      },
      timeline: [],
      leaderboardPreview: null,
    },
    ...overrides,
  } as DashboardInsightsResponse;
}

function bundle(): DashboardInsightsResponse["statistics"]["month"] {
  return {
    categories: ["Jun", "Jul", "Aug"],
    series: [
      { name: "Clicks", data: [10, 20, 30] },
      { name: "Conversions", data: [1, 2, 3] },
      { name: "Sale Amount", data: [100, 200, 300] },
      { name: "Estimated Earnings", data: [5, 10, 15] },
    ],
    description: "Monthly commercial performance.",
  };
}

function renderWith(data: DashboardInsightsResponse) {
  queryState.value = { data, isLoading: false, isError: false };
  return render(<ExecutiveDashboardPageClient />);
}

/** The KPI strip cell for `label`, located via the card's own label element. */
function kpiCell(label: string): HTMLElement {
  const labelNode = screen.getAllByText(label)[0];
  const card = labelNode.parentElement;
  if (!card) throw new Error(`No KPI card found for "${label}"`);
  return card;
}

afterEach(() => {
  cleanup();
  downloadCsvSpy.mockReset();
});

describe("ExecutiveDashboardPageClient", () => {
  it("contains no hardcoded metric literal in its own source", () => {
    const source = fs.readFileSync(PAGE_SOURCE_PATH, "utf8");
    // The values the deleted fixture rendered. If any reappears, a number on
    // this page stopped coming from the API.
    for (const fabricated of [
      "2_040_000",
      "2040000",
      "6_200_000",
      "812_000",
      "2.04M",
      "6.2M",
    ]) {
      expect(source).not.toContain(fabricated);
    }
    // And nothing imports the deleted fixture module either.
    expect(source).not.toContain("mockExecutiveData");
    expect(source).not.toContain("applyExecutiveFilters");
  });

  it("renders every KPI from the fetched aggregate", () => {
    renderWith(insights());

    expect(within(kpiCell("Total users")).getByText("41,237")).toBeVisible();
    expect(
      within(kpiCell("MyCashback users")).getByText("118,904"),
    ).toBeVisible();
    expect(
      within(kpiCell("New users in period")).getByText("2,225"),
    ).toBeVisible();
    expect(within(kpiCell("Conversions")).getByText("733")).toBeVisible();
    expect(within(kpiCell("GMV")).getByText("918,442.5 THB")).toBeVisible();
    expect(
      within(kpiCell("Cashback issued")).getByText("51,230.75 THB"),
    ).toBeVisible();
    expect(within(kpiCell("Payout ratio")).getByText("5.58%")).toBeVisible();
    expect(within(kpiCell("Live offers")).getByText("187")).toBeVisible();
    expect(within(kpiCell("Total offers")).getByText("412")).toBeVisible();
    expect(within(kpiCell("Approved rate")).getByText("6.4%")).toBeVisible();
    expect(within(kpiCell("Pending rate")).getByText("91.2%")).toBeVisible();
    expect(within(kpiCell("Rejected rate")).getByText("2.4%")).toBeVisible();
    expect(
      within(kpiCell("Attribution coverage")).getByText("95.6%"),
    ).toBeVisible();

    // Money is THB, from `currency`. No USD anywhere.
    expect(screen.queryByText(/USD/)).toBeNull();
  });

  it("renders a nullable field as unavailable rather than zero", () => {
    renderWith(insights({ payoutRatio: null }));

    const cell = kpiCell("Payout ratio");
    expect(within(cell).getByText("Unavailable")).toBeVisible();
    expect(within(cell).queryByText("0")).toBeNull();
    expect(within(cell).queryByText("0%")).toBeNull();
    expect(within(cell).queryByText("0.00%")).toBeNull();
    expect(within(cell).queryByText("—")).toBeNull();
    expect(
      within(cell).getByText(/payout \/ GMV has no denominator/),
    ).toBeVisible();
  });

  it("renders an absent optional block as unavailable, not as zeroes", () => {
    renderWith(
      insights({ catalogHealth: undefined, conversionHealth: undefined }),
    );

    for (const label of [
      "Live offers",
      "Total offers",
      "Approved rate",
      "Pending rate",
      "Rejected rate",
      "Attribution coverage",
    ]) {
      const cell = kpiCell(label);
      expect(within(cell).getByText("Unavailable")).toBeVisible();
      expect(within(cell).queryByText("0")).toBeNull();
    }

    expect(screen.getByText("Conversion health unavailable")).toBeVisible();
  });

  it("exports one CSV row per KPI, each carrying its API field path", async () => {
    const { default: userEvent } = await import("@testing-library/user-event");
    const user = userEvent.setup();
    renderWith(insights({ payoutRatio: null }));

    await user.click(screen.getByRole("button", { name: /export kpis/i }));

    expect(downloadCsvSpy).toHaveBeenCalledTimes(1);
    const [filename, csv] = downloadCsvSpy.mock.calls[0] as [string, string];
    expect(filename).toBe("executive-kpis-17-07-2026-to-15-08-2026.csv");

    const lines = csv.split("\r\n");
    expect(lines[0]).toBe("KPI,Value,API field,Note");
    expect(lines).toHaveLength(EXECUTIVE_KPI_DEFINITIONS.length + 1);

    // Each definition contributes exactly one row, naming its own field path.
    for (const def of EXECUTIVE_KPI_DEFINITIONS) {
      const row = lines.find((line) => line.startsWith(`${def.name},`));
      expect(row, `no CSV row for ${def.name}`).toBeDefined();
      expect(row).toContain(def.apiField);
    }

    // The nulled KPI exports as Unavailable, never as a number.
    const payoutRow = lines.find((line) => line.startsWith("Payout ratio,"));
    expect(payoutRow).toContain("Unavailable");
  });

  it("names the window on Bangkok days in its Period line and its CSV name, on every viewer's clock (#5540)", () => {
    for (const zone of VIEWER_ZONES) {
      inZone(zone, () => {
        renderWith(insights());
        expect([
          zone,
          screen.getByText(/^Period /).textContent?.split(" · ")[0],
        ]).toEqual([zone, "Period 17/07/2026 to 15/08/2026"]);
        fireEvent.click(screen.getByRole("button", { name: /export kpis/i }));
        expect([zone, downloadCsvSpy.mock.calls.at(-1)?.[0]]).toEqual([
          zone,
          "executive-kpis-17-07-2026-to-15-08-2026.csv",
        ]);
        cleanup();
      });
    }
  });

  it("names All's file all-time, to the last Bangkok day (#5540)", () => {
    renderWith(
      insights({
        range: "all",
        period: {
          from: "1970-01-01T00:00:00.000Z",
          to: "2026-08-15T12:30:00.000Z",
        },
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "All" }));
    fireEvent.click(screen.getByRole("button", { name: /export kpis/i }));
    expect(downloadCsvSpy.mock.calls.at(-1)?.[0]).toBe(
      "executive-kpis-all-time-to-15-08-2026.csv",
    );
  });

  it("shows the loading and error states without inventing numbers", () => {
    queryState.value = { isLoading: true, isError: false };
    const { unmount } = render(<ExecutiveDashboardPageClient />);
    expect(screen.queryByText("Total users")).toBeNull();
    unmount();

    queryState.value = {
      isLoading: false,
      isError: true,
      error: new Error("boom"),
    };
    render(<ExecutiveDashboardPageClient />);
    expect(screen.getByRole("alert")).toBeVisible();
    expect(screen.queryByText("Total users")).toBeNull();
  });
});
