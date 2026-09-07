// @vitest-environment happy-dom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  DashboardDataAvailability,
  DashboardInsightsResponse,
} from "@/types/api";

const queryState = vi.hoisted(() => ({
  value: {} as {
    data?: DashboardInsightsResponse;
    isLoading: boolean;
    isError: boolean;
    error?: unknown;
  },
}));

const permissionMocks = vi.hoisted(() => ({
  countrySet: "all" as "all" | readonly string[],
}));

const chartRenderState = vi.hoisted(() => ({
  options: undefined as
    | {
        colors?: string[];
        yaxis?: Array<{
          seriesName?: string;
          show?: boolean;
          opposite?: boolean;
        }>;
      }
    | undefined,
}));

vi.mock("@tanstack/react-query", () => ({
  useQuery: () => queryState.value,
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    countrySet: permissionMocks.countrySet,
    can: () => true,
    isHq: permissionMocks.countrySet === "all",
  }),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: React.ComponentProps<"a">) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

vi.mock("next/dynamic", () => ({
  default: () =>
    function MockChart({
      series,
      options,
    }: {
      series: Array<{ name: string }>;
      options: NonNullable<typeof chartRenderState.options>;
    }) {
      chartRenderState.options = options;
      return (
        <div data-testid="chart-series">
          {series.map((row) => row.name).join(",")}
        </div>
      );
    },
}));

vi.mock("@/hooks/useHtmlDarkClass", () => ({
  useHtmlDarkClass: () => false,
}));

import { unpairedLightTokens } from "../../../scripts/dark-pairing.mjs";
import { DASHBOARD_INSIGHTS_EMPTY_MESSAGE } from "@/lib/query/dashboardQueries";
import { DashboardInsightDetails } from "./DashboardInsightDetails";
import { DashboardActionCenter } from "./DashboardActionCenter";
import { DashboardQuestAnalyticsSection } from "./DashboardQuestAnalyticsSection";
import { ExecutiveSummary } from "./ExecutiveSummary";
import StatisticsChart from "./StatisticsChart";

const unavailable: DashboardDataAvailability = {
  available: false,
  reason: "This analytics source is not connected.",
};

const fixture: DashboardInsightsResponse = {
  lastUpdated: "2026-07-18T12:00:00.000Z",
  range: "30d",
  currency: "THB",
  availability: {
    clicks: unavailable,
    commissionHealth: unavailable,
    quests: unavailable,
  },
  period: {
    from: "2026-06-18T12:00:00.000Z",
    to: "2026-07-18T12:00:00.000Z",
  },
  kpis: {
    current: {
      gogocashUsers: 1,
      mycashbackUsers: 1,
      conversionCount: 1,
      conversionTotalPayout: 10,
      conversionTotalSaleAmount: 100,
    },
    prior: null,
    newUsersInPeriod: 1,
  },
  withdrawByStatus: {
    pending: { count: 0, total: 0, oldestAt: null },
    approved: { count: 0, total: 0 },
    rejected: { count: 0, total: 0 },
  },
  withdrawMetrics: {
    approvalRatePct: null,
    pendingOver48hCount: 0,
    rejectedSharePct: null,
  },
  growth: {
    newGoGoCashUsers: 1,
    newMyCashbackReach: 0,
    registrations: [{ date: "2026-07-18", users: 1 }],
    providerMix: [{ provider: "google", users: 1 }],
    countryMix: [{ country: "Thailand", users: 1 }],
  },
  conversionHealth: {
    approvedRatePct: 100,
    pendingRatePct: 0,
    rejectedRatePct: 0,
    latestConversionAt: "2026-07-18T10:00:00.000Z",
    attributedConversions: 0,
    attributionCoveragePct: 0,
  },
  currencyBreakdown: [
    { currency: "THB", conversions: 1, gmv: 100, payout: 10 },
  ],
  intent: {
    clicks: 4,
    uniqueClickers: 2,
    latestClickAt: "2026-07-18T11:00:00.000Z",
    topClickedOffers: [
      {
        offerId: 1,
        merchantId: 1,
        networkId: "involve",
        offerName: "Example",
        clicks: 4,
      },
    ],
    topFavoritedOffers: [
      { offerId: "offer-1", offerName: "Example", favorites: 2 },
    ],
  },
  rewards: {
    events: 1,
    pointsIssued: 10,
    uniqueEarners: 1,
    revokedEvents: 0,
    pointsRevoked: 0,
    byCategory: [{ category: "purchase", events: 1, pointsIssued: 10 }],
  },
  catalogHealth: {
    totalOffers: 2,
    liveOffers: 1,
    disabledOffers: 1,
    missingLogo: 0,
    missingBanner: 1,
    missingTrackingLink: 0,
    missingCommission: 0,
    sources: [{ source: "involve", total: 2, live: 1 }],
    categories: [{ category: "Shopping", total: 2, live: 1 }],
  },
  withdrawQueue: {
    pendingAgeBuckets: { under24h: 0, from24To48h: 0, over48h: 0 },
    oldestPendingAt: null,
    pendingGross: 0,
    pendingNet: 0,
    approvedGross: 0,
    approvedNet: 0,
    feesCollected: 0,
  },
  dataQuality: {
    level: "limited",
    notices: ["0% of conversions have a parsed user reference."],
    latestConversionAt: "2026-07-18T10:00:00.000Z",
    latestClickAt: "2026-07-18T11:00:00.000Z",
    attributedConversions: 0,
    attributionCoveragePct: 0,
    unknownConversionStatuses: 0,
    unknownWithdrawalStatuses: 0,
  },
  conversionsByStatus: { approved: 1 },
  payoutRatio: 0.1,
  topOffers: [],
  networkBreakdown: [],
  commissionHealth: {
    missingAdminCap: 0,
    missingPartnerCap: 0,
    adminOverPartner: 0,
  },
  alerts: [],
  insightSummary: "One conversion.",
  statistics: Object.fromEntries(
    ["day", "week", "month", "quarter", "year"].map((key) => [
      key,
      {
        categories: ["2026-07-18"],
        series: [
          { name: "Clicks", data: [0] },
          { name: "Conversions", data: [1] },
          { name: "Sale Amount", data: [100] },
          { name: "Estimated Earnings", data: [10] },
        ],
        description: `${key} activity`,
      },
    ]),
  ) as DashboardInsightsResponse["statistics"],
  quests: {
    totalQuests: 11,
    liveNow: 4,
    scheduled: 2,
    ended: 5,
    overlappingSelectedRange: 6,
    totalParticipantsInOverlapping: 0,
    rows: [],
    engagement: {
      enrolledInOverlapping: 0,
      activeInOverlapping: 0,
      fullCompletesInOverlapping: 0,
      pointsIssuedInOverlapping: 0,
    },
    attribution: {
      attributedConversionsInPeriod: 0,
      attributedGmvInPeriod: 0,
      attributedPayoutInPeriod: 0,
      shareOfPeriodConversionsPct: null,
    },
    funnelTotals: { viewed: 0, joined: 0, tasksStarted: 0, fullyCompleted: 0 },
    taskMix: { offerTasks: 0, merchantTasks: 0, conditionalTasks: 0 },
    channels: {
      questsWithFacebook: 0,
      questsWithLine: 0,
      questsWithBanner: 0,
    },
    timeline: [],
    leaderboardPreview: null,
  },
};

afterEach(() => {
  cleanup();
  chartRenderState.options = undefined;
  permissionMocks.countrySet = "all";
});

describe("dashboard unavailable analytics", () => {
  it("labels quest analytics unavailable instead of rendering operational zeroes", () => {
    render(
      <DashboardQuestAnalyticsSection
        quests={fixture.quests}
        rangeLabel="Last 30 days"
        availability={unavailable}
      />,
    );

    expect(screen.getByText("Quest analytics unavailable")).toBeTruthy();
    expect(screen.queryByText("0 in catalog")).toBeNull();
  });

  it("shows honest loading states without rendering mock statistics", () => {
    queryState.value = {
      data: undefined,
      isLoading: true,
      isError: false,
    };

    render(<StatisticsChart insightRange="30d" />);

    expect(screen.getByText("Loading dashboard statistics…")).toBeTruthy();
    expect(screen.queryByTestId("chart-series")).toBeNull();
    expect(screen.queryByText("Summary")).toBeNull();
  });

  it("shows the compatibility failure instead of mock statistics or a perpetual skeleton", () => {
    const compatibilityError = new Error(
      "Dashboard data is temporarily unavailable during an API upgrade.",
    );
    queryState.value = {
      data: undefined,
      isLoading: false,
      isError: true,
      error: compatibilityError,
    };

    const { rerender } = render(<StatisticsChart insightRange="30d" />);
    expect(screen.getByText(compatibilityError.message)).toBeTruthy();
    expect(screen.queryByTestId("chart-series")).toBeNull();

    rerender(<DashboardInsightDetails range="30d" />);
    expect(screen.getByText(compatibilityError.message)).toBeTruthy();
    expect(document.querySelector(".animate-pulse")).toBeNull();

    rerender(<ExecutiveSummary range="30d" />);
    expect(screen.getByText(compatibilityError.message)).toBeTruthy();
  });

  it("labels commission health unavailable instead of healthy zeroes", () => {
    queryState.value = { data: fixture, isLoading: false, isError: false };
    render(<DashboardInsightDetails range="30d" />);

    expect(screen.getByText("Commission analytics unavailable")).toBeTruthy();
    expect(screen.queryByText("Missing admin max cap")).toBeNull();
  });

  it("shows the live quest count and the click card as unavailable and omits click chart series", () => {
    queryState.value = { data: fixture, isLoading: false, isError: false };
    const { rerender } = render(<ExecutiveSummary range="30d" />);

    // Live quest count is a campaign-schedule fact and is always shown; only
    // the engagement/attribution analytics stay gated (deep section).
    const questsCard = screen.getByText("Quests live").parentElement;
    expect(questsCard?.textContent).toContain("4");
    expect(questsCard?.textContent).not.toContain("Unavailable");

    rerender(<StatisticsChart insightRange="30d" />);
    expect(screen.getByText("Clicks").parentElement?.textContent).toContain(
      "Unavailable",
    );
    expect(screen.getByTestId("chart-series").textContent).toBe(
      "Conversions,Sale Amount,Estimated Earnings",
    );
    expect(chartRenderState.options?.colors).toHaveLength(3);
    expect(chartRenderState.options?.yaxis).toEqual([
      expect.objectContaining({ seriesName: "Conversions", show: true }),
      expect.objectContaining({
        seriesName: "Sale Amount",
        show: true,
        opposite: true,
      }),
      expect.objectContaining({
        seriesName: "Estimated Earnings",
        show: false,
      }),
    ]);
  });

  it("keeps legacy reach separate and labels confidence and intent honestly", () => {
    queryState.value = { data: fixture, isLoading: false, isError: false };
    const { rerender } = render(<ExecutiveSummary range="30d" />);

    expect(screen.getByText("MyCashback legacy reach")).toBeTruthy();
    expect(
      screen.getByText("Separate legacy audience; not active GoGoCash users"),
    ).toBeTruthy();
    expect(screen.getByText("Data confidence: limited")).toBeTruthy();

    rerender(<DashboardInsightDetails range="30d" />);
    expect(
      screen.getByText(
        "Clicks and favorites are directional demand signals, not an attributed conversion funnel.",
      ),
    ).toBeTruthy();
  });

  it("renders GoGoCash user total separately from selected-period new users", () => {
    queryState.value = {
      data: {
        ...fixture,
        kpis: {
          ...fixture.kpis,
          current: {
            ...fixture.kpis.current,
            gogocashUsers: 790,
          },
          newUsersInPeriod: 48,
        },
      },
      isLoading: false,
      isError: false,
    };

    render(<ExecutiveSummary range="30d" />);

    expect(screen.getByText("GoGoCash users")).toBeTruthy();
    expect(screen.getByText("790")).toBeTruthy();
    expect(screen.getByText("48 new in selected period")).toBeTruthy();
  });

  it("keeps data confidence visible when the payout ratio is unavailable", () => {
    queryState.value = {
      data: { ...fixture, payoutRatio: null },
      isLoading: false,
      isError: false,
    };

    render(<ExecutiveSummary range="30d" />);

    expect(screen.getByText("Data confidence: limited")).toBeTruthy();
    expect(screen.queryByText(/Payout \/ GMV:/)).toBeNull();
  });

  it("renders action evidence and links operators to the affected workflow", () => {
    queryState.value = {
      data: {
        ...fixture,
        alerts: [
          {
            id: "catalog-media-gap",
            category: "catalog",
            severity: "low",
            title: "Catalog media needs attention",
            body: "One live offer is missing a banner.",
            evidence: "1 missing banner",
            href: "/brands",
          },
        ],
      },
      isLoading: false,
      isError: false,
    };

    render(<DashboardActionCenter range="30d" />);

    expect(screen.getByText("Catalog media needs attention")).toBeTruthy();
    expect(screen.getByText("Evidence: 1 missing banner")).toBeTruthy();
    expect(
      screen.getByText("Catalog media needs attention").closest("a"),
    ).toHaveAttribute("href", "/brands");
  });

  it("does not render worldwide insights when the country assignment is empty", () => {
    permissionMocks.countrySet = [];
    queryState.value = { data: fixture, isLoading: false, isError: false };

    render(<ExecutiveSummary range="30d" />);

    expect(screen.getByText(DASHBOARD_INSIGHTS_EMPTY_MESSAGE)).toBeTruthy();
    expect(screen.queryByText("GoGoCash users")).toBeNull();
  });
});

/**
 * Runtime companion to the static `npm run lint:dark-pairs` gate.
 *
 * The gate reads source literals; this reads the DOM these components actually
 * produce, so it also covers class strings assembled at runtime (the severity
 * map, the confidence pill) which a static pass cannot resolve. Both share one
 * rule via `scripts/dark-pairing.mjs`, so they cannot drift apart.
 *
 * This asserts on `className`, NOT on computed style: Tailwind v4 utilities are
 * generated by PostCSS at build time and never enter the vitest module graph, so
 * happy-dom has no stylesheet and `getComputedStyle().backgroundColor` is "" for
 * every element. A computed-style assertion here would pass with the bug fully
 * present. Real computed colours are checked in a browser instead.
 */
describe("dashboard dark-mode pairing", () => {
  function unpairedInDom(container: HTMLElement): string[] {
    const offences: string[] = [];
    for (const el of container.querySelectorAll<HTMLElement>("[class]")) {
      const missing = unpairedLightTokens(el.getAttribute("class") ?? "");
      if (missing.length > 0) {
        offences.push(`<${el.tagName.toLowerCase()}> ${missing.join(" ")}`);
      }
    }
    return offences;
  }

  it.each([
    ["action center", () => <DashboardActionCenter range="30d" />],
    ["insight details", () => <DashboardInsightDetails range="30d" />],
    ["executive summary", () => <ExecutiveSummary range="30d" />],
  ])("renders %s with a dark twin on every light surface", (_label, node) => {
    queryState.value = { data: fixture, isLoading: false, isError: false };

    const { container } = render(node());

    expect(unpairedInDom(container)).toEqual([]);
  });

  it("pairs every severity tile the action center can emit", () => {
    queryState.value = {
      data: {
        ...fixture,
        alerts: (["high", "medium", "low"] as const).map((severity, i) => ({
          id: `alert-${severity}`,
          severity,
          category: "withdrawals" as const,
          title: `Alert ${i}`,
          body: "Body",
          href: "/withdraw",
        })),
      },
      isLoading: false,
      isError: false,
    };

    const { container } = render(<DashboardActionCenter range="30d" />);

    expect(screen.getAllByText(/^Alert \d$/)).toHaveLength(3);
    expect(unpairedInDom(container)).toEqual([]);
  });

  it("pairs the loading skeletons, which are pure surface and easy to miss", () => {
    queryState.value = { data: undefined, isLoading: true, isError: false };

    const { container, rerender } = render(
      <DashboardActionCenter range="30d" />,
    );
    expect(container.querySelector(".animate-pulse")).not.toBeNull();
    expect(unpairedInDom(container)).toEqual([]);

    rerender(<DashboardInsightDetails range="30d" />);
    expect(unpairedInDom(container)).toEqual([]);
  });

  it("pairs the error state, which renders on a dark page too", () => {
    queryState.value = {
      data: undefined,
      isLoading: false,
      isError: true,
      error: new Error("Could not load operational alerts."),
    };

    const { container, rerender } = render(
      <DashboardActionCenter range="30d" />,
    );
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(unpairedInDom(container)).toEqual([]);

    rerender(<DashboardInsightDetails range="30d" />);
    expect(unpairedInDom(container)).toEqual([]);
  });

  it("does not render ApexCharts license alert when ARR is compliant", () => {
    queryState.value = { data: fixture, isLoading: false, isError: false };
    render(<StatisticsChart insightRange="30d" />);
    expect(
      screen.queryByRole("alert", { name: "ApexCharts License Alert" }),
    ).toBeNull();
  });

  it("renders ApexCharts license alert and TanStack migration recommendation when revenue approaches limit", () => {
    const highRevenueFixture: DashboardInsightsResponse = {
      ...fixture,
      kpis: {
        ...fixture.kpis,
        current: {
          ...fixture.kpis.current,
          conversionTotalPayout: 6_000_000, // 6M THB/month => 72M THB/yr (> $2M USD)
        },
      },
      statistics: {
        ...fixture.statistics,
        year: {
          categories: ["2026"],
          series: [
            { name: "Estimated Earnings", data: [72_000_000] },
            { name: "Clicks", data: [1000] },
            { name: "Conversions", data: [500] },
            { name: "Sale Amount", data: [100_000_000] },
          ],
          description: "Annual statistics",
        },
      },
    };
    queryState.value = {
      data: highRevenueFixture,
      isLoading: false,
      isError: false,
    };
    render(<StatisticsChart insightRange="30d" />);

    const alert = screen.getByRole("alert", {
      name: "ApexCharts License Alert",
    });
    expect(alert).toBeTruthy();
    expect(alert.textContent).toContain("ApexCharts free license limit");
    expect(alert.textContent).toContain("TanStack Charts");
  });
});
