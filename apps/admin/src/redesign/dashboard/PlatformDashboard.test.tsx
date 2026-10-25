// @vitest-environment happy-dom
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DashboardInsightsResponse } from "@/types/api";

const api = vi.hoisted(() => ({
  getDashboardInsights: vi.fn(),
  getWithdraws: vi.fn(),
  getMissingOrderStats: vi.fn(),
  listHeldConversions: vi.fn(),
}));

const permissions = vi.hoisted(() => ({
  countrySet: "all" as "all" | readonly string[],
  denied: new Set<string>(),
}));

vi.mock("@/lib/api", () => ({
  apiClient: {
    getDashboardInsights: api.getDashboardInsights,
    getWithdraws: api.getWithdraws,
  },
}));

vi.mock("@/lib/api/adminModulesApi", () => ({
  getMissingOrderStats: api.getMissingOrderStats,
}));

vi.mock("@/lib/api/moneyOperationsApi", () => ({
  listHeldConversions: api.listHeldConversions,
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    countrySet: permissions.countrySet,
    can: (permission: string) => !permissions.denied.has(permission),
  }),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: React.ComponentProps<"a">) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

import PlatformDashboard from "./PlatformDashboard";

/** Sample numbers shaped like the API's answer (board 1A). */
function insights(
  overrides: Partial<DashboardInsightsResponse> = {},
): DashboardInsightsResponse {
  return {
    lastUpdated: "2026-10-15T02:30:00.000Z",
    range: "30d",
    currency: "THB",
    period: {
      from: "2026-09-15T17:00:00.000Z",
      to: "2026-10-15T16:59:59.999Z",
    },
    kpis: {
      current: {
        gogocashUsers: 5000,
        mycashbackUsers: 900,
        conversionCount: 1284,
        conversionTotalPayout: 96412.5,
        conversionTotalSaleAmount: 2480320,
      },
      prior: {
        gogocashUsers: 4700,
        mycashbackUsers: 880,
        conversionCount: 1102,
        conversionTotalPayout: 86858.1,
        conversionTotalSaleAmount: 2292348,
      },
      newUsersInPeriod: 312,
      priorNewUsersInPeriod: 341,
    },
    withdrawByStatus: {
      pending: { count: 3, total: 7300, oldestAt: "2026-10-12T14:33:00.000Z" },
      approved: { count: 10, total: 20000 },
      rejected: { count: 1, total: 0 },
    },
    withdrawMetrics: {
      approvalRatePct: 90,
      pendingOver48hCount: 1,
      rejectedSharePct: 5,
    },
    withdrawQueue: {
      pendingAgeBuckets: { under24h: 1, from24To48h: 1, over48h: 1 },
      oldestPendingAt: "2026-10-12T14:33:00.000Z",
      pendingGross: 7300,
      pendingNet: 7095,
      approvedGross: 20000,
      approvedNet: 19500,
      feesCollected: 500,
    },
    currencyBreakdown: [
      { currency: "THB", conversions: 1284, gmv: 2480320, payout: 96412.5 },
    ],
    topOffers: [
      {
        offerId: 1,
        offerName: "Shopee TH",
        merchantId: 1,
        networkId: "involve",
        providerAccount: "a",
        conversions: 412,
        gmv: 900000,
        payout: 30580,
        currency: "THB",
        logoUrl: "https://media.gogocash.co/brands/shopee.webp",
      },
      {
        offerId: 2,
        offerName: "Lazada TH",
        merchantId: 2,
        networkId: "involve",
        providerAccount: "a",
        conversions: 268,
        gmv: 500000,
        payout: 19940,
        currency: "THB",
        logoUrl: null,
      },
    ],
    networkBreakdown: [
      {
        networkId: "involve",
        networkName: "Involve Asia",
        offersCount: 40,
        conversions: 702,
        gmv: 1300000,
        payout: 51860,
        currency: "THB",
      },
    ],
    statistics: {
      day: {
        categories: ["2026-10-14", "2026-10-15"],
        series: [
          { name: "Clicks", data: [100, 120] },
          { name: "Conversions", data: [42, 39] },
          { name: "Sale Amount", data: [1, 1] },
          { name: "Estimated Earnings", data: [1, 1] },
        ],
        description: "",
      },
    },
    ...overrides,
  } as DashboardInsightsResponse;
}

/** Thailand money only; the country picked has VND conversions. */
const VIETNAM = insights({
  kpis: {
    current: {
      gogocashUsers: 300,
      mycashbackUsers: 0,
      conversionCount: 57,
      conversionTotalPayout: 0,
      conversionTotalSaleAmount: 0,
    },
    prior: null,
    newUsersInPeriod: 20,
    priorNewUsersInPeriod: null,
  },
  currencyBreakdown: [{ currency: "VND", conversions: 57, gmv: 0, payout: 0 }],
});

const MISSING = {
  byStatus: { pending: 7 },
  oldestPendingAt: "2026-10-12T14:33:00.000Z",
};
const HELD = {
  rows: [{ held_since: "2026-10-13T01:15:00.000Z" }],
  total: 4,
  truncated: false,
  payout_by_currency: { THB: "412.60" },
};
const AWAITING = {
  data: [{ amount_total: 800, currency: "THB" }],
  pagination: { page: 1, limit: 100, total: 1, totalPages: 1 },
};

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <PlatformDashboard />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  permissions.countrySet = "all";
  permissions.denied = new Set();
  api.getDashboardInsights.mockImplementation(
    async (params: { market?: string }) =>
      params.market === "VN" ? VIETNAM : insights(),
  );
  api.getMissingOrderStats.mockResolvedValue(MISSING);
  api.listHeldConversions.mockResolvedValue(HELD);
  api.getWithdraws.mockResolvedValue(AWAITING);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

describe("PlatformDashboard", () => {
  it("shows the loading state until the numbers arrive", () => {
    api.getDashboardInsights.mockReturnValue(new Promise(() => {}));
    renderPage();

    expect(screen.getByText("Loading the platform numbers")).toBeTruthy();
    expect(screen.getByText("Checking")).toBeTruthy();
  });

  it("shows the four frames with the change against the period before", async () => {
    renderPage();

    expect(await screen.findByText("1,284")).toBeTruthy();
    expect(screen.getByText("2,480,320.00")).toBeTruthy();
    expect(screen.getByText("96,412.50")).toBeTruthy();
    expect(screen.getByText("312")).toBeTruthy();
    expect(screen.getByText("Up 16.5%")).toBeTruthy();
    // 312 against the 341 who joined the 30 days before (#3680).
    expect(screen.getByText("Down 8.5%")).toBeTruthy();
    expect(api.getDashboardInsights).toHaveBeenCalledWith({ range: "30d" });
  });

  it("folds the tasks to one line, and Show lists each with its link", async () => {
    renderPage();

    const toggle = await screen.findByRole("button", {
      name: /5 tasks need your action/,
    });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("Withdrawals waiting for review")).toBeNull();

    await act(async () => {});
    fireEvent.click(toggle);

    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const list = document.getElementById("dashboard-todo-list");
    expect(list).not.toBeNull();
    expect(
      within(list as HTMLElement).getByText(
        "Withdrawal waiting more than 48 hours",
      ),
    ).toBeTruthy();
    expect(screen.getByText("7,095.00 THB to send")).toBeTruthy();
    expect(screen.getByText("7 to send")).toBeTruthy();
    expect(screen.getByText("412.60 THB")).toBeTruthy();
    expect(screen.getByText("800.00 THB")).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "Review: Withdrawals waiting for review" })
        .getAttribute("href"),
    ).toBe("/withdraw?status=pending");
    expect(
      screen
        .getByRole("link", {
          name: "Review: Missing conversion claims not sent to the partner",
        })
        .getAttribute("href"),
    ).toBe("/missing-orders");
    expect(
      screen
        .getByRole("link", {
          name: "Review: Held conversions waiting for a decision",
        })
        .getAttribute("href"),
    ).toBe("/conversion/held");
    expect(
      screen
        .getByRole("link", { name: "View: Waiting on member bank details" })
        .getAttribute("href"),
    ).toBe("/withdraw?status=awaiting_payout_details");
    expect(api.getWithdraws).toHaveBeenCalledWith({
      status: "awaiting_payout_details",
      limit: 100,
    });

    fireEvent.click(screen.getByRole("button", { name: /Hide/ }));
    expect(screen.queryByText("Withdrawals waiting for review")).toBeNull();
  });

  it("lists Top brands with the brand's logo and By partner with letters", async () => {
    renderPage();

    const brands = await screen.findByRole("table", { name: "Top brands" });
    expect(within(brands).getByText("Shopee TH")).toBeTruthy();
    expect(within(brands).getByText("30,580.00 THB")).toBeTruthy();
    expect(within(brands).getByText("32%")).toBeTruthy();
    expect(brands.querySelector("img")?.getAttribute("src")).toBe(
      "https://media.gogocash.co/brands/shopee.webp",
    );
    // No logo in the catalogue: the brand's first letter.
    expect(within(brands).getByText("L")).toBeTruthy();

    const partners = screen.getByRole("table", { name: "By partner" });
    expect(within(partners).getByText("IA")).toBeTruthy();
    expect(within(partners).getByText("51,860.00 THB")).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "View all: Top brands" })
        .getAttribute("href"),
    ).toBe("/conversion");
  });

  it("asks for the range picked", async () => {
    renderPage();
    await screen.findByText("1,284");

    await act(async () => {});
    fireEvent.click(screen.getByRole("radio", { name: "7D" }));

    await waitFor(() =>
      expect(api.getDashboardInsights).toHaveBeenCalledWith({ range: "7d" }),
    );
  });

  it("narrows the numbers to the country picked, never the tasks", async () => {
    renderPage();
    await screen.findByText("1,284");

    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: /Country/ }));
    const menu = screen.getByRole("listbox", { name: "Country" });
    expect(
      within(menu)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual([
      "All countries",
      "ThailandTH",
      "VietnamVN",
      "PhilippinesPH",
      "LaosLA",
      "IndonesiaID",
      "SingaporeSG",
      "MalaysiaMY",
      "MyanmarMM",
    ]);
    fireEvent.click(within(menu).getByRole("option", { name: /Vietnam/ }));

    await waitFor(() =>
      expect(api.getDashboardInsights).toHaveBeenCalledWith({
        range: "30d",
        market: "VN",
      }),
    );
    expect(await screen.findByText("57")).toBeTruthy();
    expect(screen.getByText(/^Vietnam · Last 30 days/)).toBeTruthy();
    // #3679: VND conversions have no THB money; never "0.00 THB".
    // Sales and Total payout, then the payout of each table row (2 + 1).
    expect(screen.getAllByText("Not available")).toHaveLength(5);
    expect(
      within(screen.getByRole("table", { name: "Top brands" })).queryByText(
        /THB$/,
      ),
    ).toBeNull();
    expect(screen.queryByText("0.00")).toBeNull();
    // The board has no money note under the range sentence (owner, 25 Oct
    // 2026: follow the drawing; the THB-only server gap is a ticket).
    expect(
      screen.queryByText(/Sales and payout are not available here/),
    ).toBeNull();
    // The tasks still read every country.
    expect(
      screen.getByRole("button", { name: /5 tasks need your action/ }),
    ).toBeTruthy();
  });

  it("keeps the THB totals and adds no money note when currencies mix, as on the board", async () => {
    api.getDashboardInsights.mockResolvedValue(
      insights({
        currencyBreakdown: [
          { currency: "THB", conversions: 1200, gmv: 1, payout: 1 },
          { currency: "VND", conversions: 84, gmv: 0, payout: 0 },
        ],
      }),
    );
    renderPage();

    expect(await screen.findByText("2,480,320.00")).toBeTruthy();
    expect(
      screen.queryByText(/conversions in other currencies are counted above/),
    ).toBeNull();
  });

  it("lists only the admin's own countries", async () => {
    permissions.countrySet = ["VN", "TH"];
    renderPage();
    await screen.findByText("1,284");

    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: /Country/ }));
    expect(
      within(screen.getByRole("listbox", { name: "Country" }))
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["All your countries", "ThailandTH", "VietnamVN"]);
  });

  it("shows the API's reason when the numbers fail, and tries again", async () => {
    api.getDashboardInsights.mockRejectedValue(
      new Error("Dashboard data is temporarily unavailable."),
    );
    renderPage();

    const alerts = await screen.findAllByRole("alert");
    expect(
      alerts.some((node) =>
        node.textContent?.includes(
          "Dashboard data is temporarily unavailable.",
        ),
      ),
    ).toBe(true);

    api.getDashboardInsights.mockResolvedValue(insights());
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("1,284")).toBeTruthy();
  });

  it("says which task source failed instead of hiding it", async () => {
    api.listHeldConversions.mockRejectedValue(new Error("Held list is down."));
    renderPage();

    expect(
      await screen.findByText(
        "Could not check held conversions: Held list is down.",
      ),
    ).toBeTruthy();
    expect(
      await screen.findByRole("button", { name: /4 tasks need your action/ }),
    ).toBeTruthy();
  });

  it("shows the empty state when nothing needs the admin and nothing converted", async () => {
    api.getDashboardInsights.mockResolvedValue(
      insights({
        kpis: {
          current: {
            gogocashUsers: 0,
            mycashbackUsers: 0,
            conversionCount: 0,
            conversionTotalPayout: 0,
            conversionTotalSaleAmount: 0,
          },
          prior: null,
          newUsersInPeriod: 0,
          priorNewUsersInPeriod: null,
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
        withdrawQueue: undefined,
        currencyBreakdown: [],
        topOffers: [],
        networkBreakdown: [],
        statistics: {
          day: { categories: [], series: [], description: "" },
        } as unknown as DashboardInsightsResponse["statistics"],
      }),
    );
    api.getMissingOrderStats.mockResolvedValue({ byStatus: {} });
    api.listHeldConversions.mockResolvedValue({
      ...HELD,
      rows: [],
      total: 0,
    });
    api.getWithdraws.mockResolvedValue({
      data: [],
      pagination: { page: 1, limit: 100, total: 0, totalPages: 0 },
    });
    renderPage();

    expect(await screen.findByText("Nothing to do")).toBeTruthy();
    expect(screen.getByText("No conversions in this range.")).toBeTruthy();
    expect(
      screen.getByText("No brand had a conversion in this range."),
    ).toBeTruthy();
    expect(
      screen.getByText("No partner had a conversion in this range."),
    ).toBeTruthy();
    // Zero conversions in THB is a real 0.00, not "Not available".
    expect(screen.getAllByText("0.00")).toHaveLength(2);
  });

  it("reads and shows only what the admin may open", async () => {
    permissions.denied = new Set([
      "withdraw:view",
      "brands:view",
      "conversion:view",
    ]);
    renderPage();
    await screen.findByText("1,284");
    await act(async () => {});

    expect(api.getMissingOrderStats).not.toHaveBeenCalled();
    expect(api.listHeldConversions).not.toHaveBeenCalled();
    expect(api.getWithdraws).not.toHaveBeenCalled();
    expect(screen.getByText("Nothing to do")).toBeTruthy();
    expect(screen.queryByRole("link", { name: /View all/ })).toBeNull();
  });

  it("asks nothing when the admin has no countries assigned", async () => {
    permissions.countrySet = [];
    renderPage();
    await act(async () => {});

    expect(
      screen.getByText(
        "You have no countries assigned, so there are no numbers to show.",
      ),
    ).toBeTruthy();
    expect(api.getDashboardInsights).not.toHaveBeenCalled();
  });

  it("marks mock numbers as sample data", async () => {
    vi.stubEnv("NEXT_PUBLIC_API_URL", "");
    renderPage();
    expect(await screen.findByText("Sample data")).toBeTruthy();
    cleanup();

    vi.stubEnv("NEXT_PUBLIC_API_URL", "https://api.example.com");
    renderPage();
    await screen.findByText("1,284");
    expect(screen.queryByText("Sample data")).toBeNull();
  });
});
