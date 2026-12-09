// @vitest-environment happy-dom
import React from "react";
import { QueryClientProvider } from "@tanstack/react-query";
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

import { escapeRegExp } from "@/lib/securityPrimitives";

import {
  ADMIN_V2_OUT_OF_SCOPE_MESSAGE,
  type AdminV2DashboardCurrencyMoney,
} from "@gogocash/contracts";
import { friendlyStatusMessage } from "@/lib/getApiErrorMessage";
import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import {
  PHONE_WIDTH,
  stubViewportWidth,
} from "@/redesign/testing/narrowViewport";
import { cardParts } from "@/redesign/testing/stackedCards";
import type { AdminV2DashboardInsightsAnswer } from "@/lib/api/adminV2MoneyHomeApi";
import { tryMockAdminV2MoneyHomeRequest } from "@/lib/mockAdminV2MoneyHome";
import { roleCan } from "@/lib/rbac/roleStore";
import type { Permission } from "@/lib/rbac/permissions";

const api = vi.hoisted(() => ({
  getDashboardInsights: vi.fn(),
  getWithdraws: vi.fn(),
  getMissingOrderStats: vi.fn(),
  listHeldConversions: vi.fn(),
}));

const permissions = vi.hoisted(() => ({
  countrySet: "all" as "all" | readonly string[],
  denied: new Set<string>(),
  /** Set: the admin's real built-in role decides every permission. */
  role: null as string | null,
}));

vi.mock("@/lib/api", () => ({
  apiClient: { getWithdraws: api.getWithdraws },
}));

vi.mock("@/lib/api/adminV2MoneyHomeApi", () => ({
  getDashboardInsights: api.getDashboardInsights,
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
    can: (permission: string) =>
      permissions.role
        ? roleCan(permissions.role, permission as Permission)
        : !permissions.denied.has(permission),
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
import { DASHBOARD_ANSWER_INCOMPLETE } from "./dashboardAnswer";
import { currencyUnit } from "./dashboardModel";

type Answer = AdminV2DashboardInsightsAnswer;

const THB_NOW: AdminV2DashboardCurrencyMoney = {
  currency: "THB",
  conversions: 1284,
  gmv: 2480320,
  payout: 96412.5,
};
const THB_BEFORE: AdminV2DashboardCurrencyMoney = {
  currency: "THB",
  conversions: 1102,
  gmv: 2292348,
  payout: 86858.1,
};

/** Sample numbers shaped like the API's answer (board 1A). */
function insights(overrides: Partial<Answer> = {}): Answer {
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
    currencyBreakdown: [THB_NOW],
    priorCurrencyBreakdown: [THB_BEFORE],
    // #4965: the requests waiting on member bank details, from the server.
    awaitingPayoutDetailsByCurrency: [
      { currency: "THB", count: 1, total: 800 },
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
        moneyByCurrency: [
          { currency: "THB", conversions: 412, gmv: 900000, payout: 30580 },
        ],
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
        moneyByCurrency: [
          { currency: "THB", conversions: 268, gmv: 500000, payout: 19940 },
        ],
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
        moneyByCurrency: [
          { currency: "THB", conversions: 702, gmv: 1300000, payout: 51860 },
        ],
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
  } as Answer;
}

const USD_NOW: AdminV2DashboardCurrencyMoney = {
  currency: "USD",
  conversions: 57,
  gmv: 1520.4,
  payout: 61.25,
};
const USD_BEFORE: AdminV2DashboardCurrencyMoney = {
  currency: "USD",
  conversions: 40,
  gmv: 1400,
  payout: 70,
};

/** Vietnam: its money is USD only, so every THB figure the server sends is 0. */
const VIETNAM = insights({
  kpis: {
    current: {
      gogocashUsers: 300,
      mycashbackUsers: 0,
      conversionCount: 57,
      conversionTotalPayout: 0,
      conversionTotalSaleAmount: 0,
    },
    prior: {
      gogocashUsers: 280,
      mycashbackUsers: 0,
      conversionCount: 40,
      conversionTotalPayout: 0,
      conversionTotalSaleAmount: 0,
    },
    newUsersInPeriod: 20,
    priorNewUsersInPeriod: 16,
  },
  currencyBreakdown: [USD_NOW],
  priorCurrencyBreakdown: [USD_BEFORE],
  topOffers: [
    {
      offerId: 9,
      offerName: "Agoda",
      merchantId: 9,
      networkId: "optimise",
      providerAccount: "a",
      conversions: 57,
      gmv: 0,
      payout: 0,
      currency: "THB",
      logoUrl: null,
      moneyByCurrency: [USD_NOW],
    },
  ],
  networkBreakdown: [
    {
      networkId: "optimise",
      networkName: "Optimise",
      offersCount: 1,
      conversions: 57,
      gmv: 0,
      payout: 0,
      currency: "THB",
      moneyByCurrency: [USD_NOW],
    },
  ],
});

/** Every country: THB and USD, the period before sent in another order. */
const EVERY_COUNTRY_MIXED = insights({
  kpis: {
    ...insights().kpis,
    current: { ...insights().kpis.current, conversionCount: 1341 },
  },
  currencyBreakdown: [THB_NOW, USD_NOW],
  priorCurrencyBreakdown: [USD_BEFORE, THB_BEFORE],
  topOffers: [
    {
      ...insights().topOffers[0],
      offerName: "Klook",
      conversions: 14,
      gmv: 1000,
      payout: 100,
      moneyByCurrency: [
        { currency: "THB", conversions: 8, gmv: 1000, payout: 100 },
        { currency: "USD", conversions: 6, gmv: 40, payout: 1.5 },
      ],
    },
  ],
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
/**
 * The waiting withdrawals the page downloaded before #4965 to add them up. It
 * reads the server's figure now, so a test fails if it asks for these again.
 */
const AWAITING = {
  data: [{ amount_total: 800, currency: "THB" }],
  pagination: { page: 1, limit: 100, total: 1, totalPages: 1 },
};

/** The "Needs you today" rows, once the list is open. */
function taskRows(): string[] {
  const list = document.getElementById("dashboard-todo-list");
  if (!list) return [];
  return within(list)
    .getAllByRole("listitem")
    .map((item) => item.textContent ?? "");
}

/** The "Needs you today" section, which says `aria-busy` while it reads. */
function todoSection(): HTMLElement {
  return screen.getByRole("region", { name: "Needs you today" });
}

/** Opens the task list from its folded line, which names `count` tasks. */
async function openTasks(count: number) {
  const toggle = await screen.findByRole("button", {
    name: new RegExp(`${count} tasks? needs? your action`),
  });
  await act(async () => {});
  // A panel with tasks waiting opens by itself (#5705, P2-20); only click a
  // folded one.
  if (toggle.getAttribute("aria-expanded") !== "true") fireEvent.click(toggle);
}

/**
 * The Phase 4 admin mock's answer (#4378, key `dashboard-insights`), as the
 * typed client hands it over: the body, or what the axios client rejects with.
 */
async function fromMock(query: {
  range?: string;
  market?: string;
}): Promise<Answer> {
  const result = tryMockAdminV2MoneyHomeRequest({
    method: "GET",
    path: ["admin", "dashboard", "insights"],
    searchParams: new URLSearchParams(query),
    body: undefined,
    role: "viewer",
  });
  if (!result) throw new Error("The mock does not answer the dashboard read.");
  if (result.status >= 400) {
    return Promise.reject({ status: result.status, data: result.body });
  }
  return result.body as Answer;
}

function renderPage() {
  const client = makeTestQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <PlatformDashboard />
    </QueryClientProvider>,
  );
}

/** A KPI frame's lines, as read: "2,480,320.00THBUp 8.2%". */
function frameLines(label: string): string[] {
  // "Total payout" is also a table column; the frame's label is not in a table.
  const frame = screen
    .getAllByText(label)
    .find((node) => !node.closest("table, [role='table']"))
    ?.parentElement as HTMLElement;
  const list = within(frame).queryByRole("list");
  if (!list) {
    return [
      Array.from(frame.children)
        .slice(1)
        .map((node) => node.textContent)
        .join(""),
    ];
  }
  return within(list)
    .getAllByRole("listitem")
    .map((item) => item.textContent ?? "");
}

/** "2,480,320.00THB": a money line as a frame reads it, before its change. */
function moneyText(amount: number, currency: string): string {
  const value = new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount);
  return `${value}${currencyUnit(currency)}`;
}

beforeEach(() => {
  window.localStorage.clear();
  permissions.countrySet = "all";
  permissions.denied = new Set();
  permissions.role = null;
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

  it("1A: shows the four frames with the change against the period before", async () => {
    renderPage();

    expect(await screen.findByText("1,284")).toBeTruthy();
    expect(frameLines("Sales through GoGoCash")).toEqual([
      "2,480,320.00THBUp 8.2%",
    ]);
    expect(frameLines("Total payout")).toEqual(["96,412.50THBUp 11.0%"]);
    expect(screen.getByText("312")).toBeTruthy();
    expect(screen.getByText("Up 16.5%")).toBeTruthy();
    // 312 against the 341 who joined the 30 days before (#3680).
    expect(screen.getByText("Down 8.5%")).toBeTruthy();
    // Thirty days with no country picked: one request feeds the tasks and
    // the numbers.
    expect(api.getDashboardInsights).toHaveBeenCalledTimes(1);
    expect(api.getDashboardInsights).toHaveBeenCalledWith({ range: "30d" });
  });

  it("1A: All countries shows one line per currency, each against the same currency before, never added", async () => {
    api.getDashboardInsights.mockResolvedValue(EVERY_COUNTRY_MIXED);
    renderPage();
    await screen.findByText("1,341");

    // The THB line is today's THB totals; USD is compared with USD.
    expect(frameLines("Sales through GoGoCash")).toEqual([
      "2,480,320.00THBUp 8.2%",
      "1,520.40USDUp 8.6%",
    ]);
    expect(frameLines("Total payout")).toEqual([
      "96,412.50THBUp 11.0%",
      "61.25USDDown 12.5%",
    ]);
    // Never one total across currencies.
    expect(screen.queryByText(/2,481,840\.40/)).toBeNull();
    expect(screen.queryByText(/96,473\.75/)).toBeNull();

    const brands = screen.getByRole("table", { name: "Top brands" });
    expect(within(brands).getByText("100.00 THB")).toBeTruthy();
    expect(within(brands).getByText("1.50 USD")).toBeTruthy();
  });

  it("1B: opens by itself when tasks wait, lists each with its link, and Hide folds it to one line", async () => {
    renderPage();

    const toggle = await screen.findByRole("button", {
      name: /5 tasks need your action/,
    });
    await act(async () => {});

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
    // #4965: the money comes with the insights answer; no withdrawal is
    // downloaded to add it up.
    expect(api.getWithdraws).not.toHaveBeenCalled();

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

  it("asks for the range picked, and compares nothing for All", async () => {
    renderPage();
    await screen.findByText("1,284");

    api.getDashboardInsights.mockResolvedValue(
      insights({
        range: "all",
        kpis: { ...insights().kpis, prior: null, priorNewUsersInPeriod: null },
        currencyBreakdown: [THB_NOW, USD_NOW],
        priorCurrencyBreakdown: null,
      }),
    );
    await act(async () => {});
    fireEvent.click(screen.getByRole("radio", { name: "All" }));

    await waitFor(() =>
      expect(api.getDashboardInsights).toHaveBeenCalledWith({ range: "all" }),
    );
    await waitFor(() =>
      expect(frameLines("Sales through GoGoCash")).toEqual([
        "2,480,320.00THB",
        "1,520.40USD",
      ]),
    );
    expect(screen.queryByText(/^(Up|Down) /)).toBeNull();
  });

  it("1C: the country menu lists every country, and a country shows its own currency, never 0.00 THB", async () => {
    renderPage();
    await screen.findByText("1,284");

    await act(async () => {});
    const opener = screen.getByRole("button", { name: /Country/ });
    fireEvent.click(opener);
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
    expect(await screen.findByText(/^Vietnam · Last 30 days/)).toBeTruthy();
    expect(frameLines("Conversions")).toEqual(["57conversionsUp 42.5%"]);
    // D22: Vietnam's money is USD, compared with USD the 30 days before.
    expect(frameLines("Sales through GoGoCash")).toEqual([
      "1,520.40USDUp 8.6%",
    ]);
    expect(frameLines("Total payout")).toEqual(["61.25USDDown 12.5%"]);
    const brands = screen.getByRole("table", { name: "Top brands" });
    expect(within(brands).getByText("61.25 USD")).toBeTruthy();
    expect(within(brands).queryByText(/THB$/)).toBeNull();
    expect(screen.queryByText("0.00")).toBeNull();
    expect(screen.queryByText("Not available")).toBeNull();
    // The tasks still read every country.
    expect(
      screen.getByRole("button", { name: /5 tasks need your action/ }),
    ).toBeTruthy();
  });

  it("1C: Escape closes the country menu and focus returns to its button", async () => {
    renderPage();
    await screen.findByText("1,284");

    await act(async () => {});
    const opener = screen.getByRole("button", { name: /Country/ });
    fireEvent.click(opener);
    const menu = screen.getByRole("listbox", { name: "Country" });
    fireEvent.keyDown(within(menu).getAllByRole("option")[0], {
      key: "Escape",
    });

    expect(screen.queryByRole("listbox", { name: "Country" })).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("before the promote (#4416) the page still works: THB compared with the KPI totals, no row money in another currency", async () => {
    const old = EVERY_COUNTRY_MIXED as Partial<Answer>;
    const {
      priorCurrencyBreakdown: _prior,
      topOffers,
      networkBreakdown,
      ...rest
    } = old;
    api.getDashboardInsights.mockResolvedValue({
      ...rest,
      topOffers: topOffers?.map(({ moneyByCurrency: _lines, ...row }) => row),
      networkBreakdown: networkBreakdown?.map(
        ({ moneyByCurrency: _lines, ...row }) => row,
      ),
    });
    renderPage();
    await screen.findByText("1,341");

    expect(frameLines("Sales through GoGoCash")).toEqual([
      "2,480,320.00THBUp 8.2%",
      "1,520.40USD",
    ]);
    // The rows' money is THB only on that server, so with USD in view it
    // is not shown rather than shown short.
    const brands = screen.getByRole("table", { name: "Top brands" });
    expect(within(brands).getByText("Not available")).toBeTruthy();
    expect(within(brands).queryByText(/THB$/)).toBeNull();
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

  it("shows the error state for an answer with money that is not a number, never NaN", async () => {
    api.getDashboardInsights.mockResolvedValue(
      insights({
        currencyBreakdown: [
          { currency: "USD", conversions: 1 } as AdminV2DashboardCurrencyMoney,
        ],
      }),
    );
    renderPage();

    const alerts = await screen.findAllByRole("alert");
    expect(
      alerts.some((node) =>
        node.textContent?.includes(DASHBOARD_ANSWER_INCOMPLETE),
      ),
    ).toBe(true);
    expect(screen.queryByText(/NaN/)).toBeNull();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("shows the error state for an answer missing a block, never a broken page", async () => {
    const { kpis: _kpis, ...noKpis } = insights();
    api.getDashboardInsights.mockResolvedValue(noKpis);
    renderPage();

    const alerts = await screen.findAllByRole("alert");
    expect(
      alerts.some((node) =>
        node.textContent?.includes(DASHBOARD_ANSWER_INCOMPLETE),
      ),
    ).toBe(true);
    expect(screen.getByText("Platform dashboard")).toBeTruthy();
  });

  it("asks again when the admin's countries change, never showing one set's numbers for another", async () => {
    const client = makeTestQueryClient();
    // A new element each time, so React renders the page again.
    const page = () => (
      <QueryClientProvider client={client}>
        <PlatformDashboard />
      </QueryClientProvider>
    );
    const { rerender } = render(page());
    await screen.findByText("1,284");
    expect(api.getDashboardInsights).toHaveBeenCalledTimes(1);

    permissions.countrySet = ["VN"];
    api.getDashboardInsights.mockResolvedValue(VIETNAM);
    rerender(page());

    await waitFor(() =>
      expect(api.getDashboardInsights).toHaveBeenCalledTimes(2),
    );
    await waitFor(() =>
      expect(frameLines("Conversions")).toEqual(["57conversionsUp 42.5%"]),
    );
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

  describe("the Needs you today pill (#5705, P1-2)", () => {
    const TRY_AGAIN = "Try again: Needs you today";
    const WARNING = "bg-ggc-warning-soft text-ggc-warning";
    const GREEN = "bg-ggc-accent-soft text-ggc-accent-strong";
    const noTasks = () => {
      api.getDashboardInsights.mockResolvedValue(
        insights({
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
          awaitingPayoutDetailsByCurrency: [],
        }),
      );
      api.getMissingOrderStats.mockResolvedValue({ byStatus: {} });
      api.listHeldConversions.mockResolvedValue({
        ...HELD,
        rows: [],
        total: 0,
      });
    };

    it("all sources fail: no green Nothing to do, a warning Could not check 3 of 3, and Try again asks all three again", async () => {
      api.getDashboardInsights.mockRejectedValue(new Error("Insights down."));
      api.getMissingOrderStats.mockRejectedValue(new Error("Claims down."));
      api.listHeldConversions.mockRejectedValue(new Error("Held down."));
      renderPage();

      const pill = await screen.findByText("Could not check 3 of 3");
      expect(pill.className).toContain(WARNING);
      expect(screen.queryByText("Nothing to do")).toBeNull();
      expect(
        screen.getAllByText(/^Could not check (with|miss|held)/),
      ).toHaveLength(3);

      api.getDashboardInsights.mockClear();
      api.getMissingOrderStats.mockClear();
      api.listHeldConversions.mockClear();
      fireEvent.click(screen.getByRole("button", { name: TRY_AGAIN }));
      await waitFor(() => {
        expect(api.getDashboardInsights).toHaveBeenCalled();
        expect(api.getMissingOrderStats).toHaveBeenCalledTimes(1);
        expect(api.listHeldConversions).toHaveBeenCalledTimes(1);
      });
    });

    it("some sources fail and the rest answer zero: still warning, Could not check 1 of 3, never green", async () => {
      noTasks();
      api.listHeldConversions.mockRejectedValue(new Error("Held down."));
      renderPage();

      const pill = await screen.findByText("Could not check 1 of 3");
      expect(pill.className).toContain(WARNING);
      expect(screen.queryByText("Nothing to do")).toBeNull();
      expect(screen.getByRole("button", { name: TRY_AGAIN })).toBeTruthy();
    });

    it("Try again asks only the sources that failed", async () => {
      noTasks();
      api.listHeldConversions.mockRejectedValue(new Error("Held down."));
      renderPage();
      await screen.findByText("Could not check 1 of 3");
      api.getMissingOrderStats.mockClear();
      api.getDashboardInsights.mockClear();
      api.listHeldConversions.mockClear();
      api.listHeldConversions.mockResolvedValue({
        ...HELD,
        rows: [],
        total: 0,
      });

      fireEvent.click(screen.getByRole("button", { name: TRY_AGAIN }));

      expect(await screen.findByText("Nothing to do")).toBeTruthy();
      expect(api.listHeldConversions).toHaveBeenCalledTimes(1);
      expect(api.getMissingOrderStats).not.toHaveBeenCalled();
      expect(api.getDashboardInsights).not.toHaveBeenCalled();
      expect(screen.queryByRole("button", { name: TRY_AGAIN })).toBeNull();
    });

    it("a missing bank-details figure counts the withdrawals source as not checked", async () => {
      const answer = insights();
      answer.awaitingPayoutDetailsByCurrency = null;
      api.getDashboardInsights.mockResolvedValue(answer);
      renderPage();

      expect(await screen.findByText("Could not check 1 of 3")).toBeTruthy();
      expect(screen.getByRole("button", { name: TRY_AGAIN })).toBeTruthy();
    });

    it("every source answers zero: green Nothing to do, and no Try again", async () => {
      noTasks();
      renderPage();

      const pill = await screen.findByText("Nothing to do");
      expect(pill.className).toContain(GREEN);
      expect(screen.queryByText(/Could not check/)).toBeNull();
      expect(screen.queryByRole("button", { name: TRY_AGAIN })).toBeNull();
      expect(todoSection().getAttribute("aria-busy")).toBeNull();
    });

    it("a source still being read: Checking shows, the section says it is busy, and no Could not check pill yet", async () => {
      api.listHeldConversions.mockRejectedValue(new Error("Held down."));
      api.getMissingOrderStats.mockReturnValue(new Promise(() => {}));
      renderPage();

      expect(await screen.findByText("Checking")).toBeTruthy();
      await screen.findByText(/Could not check held conversions/);
      expect(screen.queryByText(/Could not check \d of \d/)).toBeNull();
      // #5798 review round 2, L3 (mutant R25): a reader hears it is still read.
      expect(todoSection().getAttribute("aria-busy")).toBe("true");
    });

    it("tasks wait and one source failed: both the task count and the warning show", async () => {
      api.listHeldConversions.mockRejectedValue(new Error("Held down."));
      renderPage();

      expect(await screen.findByText("Could not check 1 of 3")).toBeTruthy();
      expect(screen.getByText("4 tasks need your action")).toBeTruthy();
      expect(screen.queryByText("Nothing to do")).toBeNull();
    });
  });

  describe("the Needs you today panel opens by itself (#5705, P2-20)", () => {
    const KEY = "ggc-admin-needs-you-today";
    const waiting = (toggle: HTMLElement) =>
      toggle.getAttribute("aria-expanded");

    it("tasks wait and nothing is saved: the panel opens by itself", async () => {
      renderPage();
      const toggle = await screen.findByRole("button", {
        name: /5 tasks need your action/,
      });
      expect(waiting(toggle)).toBe("true");
      expect(document.getElementById("dashboard-todo-list")).not.toBeNull();
    });

    it("Hide is remembered in this browser: the next visit stays folded", async () => {
      const first = renderPage();
      fireEvent.click(await screen.findByRole("button", { name: /Hide/ }));
      expect(window.localStorage.getItem(KEY)).toBe("closed");
      first.unmount();

      renderPage();
      const toggle = await screen.findByRole("button", {
        name: /5 tasks need your action/,
      });
      expect(waiting(toggle)).toBe("false");
      expect(document.getElementById("dashboard-todo-list")).toBeNull();
    });

    it("a saved open choice keeps it open, and Show saves it", async () => {
      window.localStorage.setItem(KEY, "closed");
      const first = renderPage();
      fireEvent.click(await screen.findByRole("button", { name: /Show/ }));
      expect(window.localStorage.getItem(KEY)).toBe("open");
      first.unmount();

      renderPage();
      const toggle = await screen.findByRole("button", {
        name: /5 tasks need your action/,
      });
      expect(waiting(toggle)).toBe("true");
    });

    it("an unreadable saved value is ignored, and blocked site data does not break the panel", async () => {
      window.localStorage.setItem(KEY, "banana");
      const first = renderPage();
      expect(
        (await screen.findByRole("button", { name: /Hide/ })).getAttribute(
          "aria-expanded",
        ),
      ).toBe("true");
      first.unmount();
      cleanup();

      const original = Object.getOwnPropertyDescriptor(window, "localStorage");
      Object.defineProperty(window, "localStorage", {
        configurable: true,
        get() {
          throw new Error("blocked");
        },
      });
      renderPage();
      fireEvent.click(await screen.findByRole("button", { name: /Hide/ }));
      expect(
        screen
          .getByRole("button", { name: /5 tasks need your action/ })
          .getAttribute("aria-expanded"),
      ).toBe("false");
      if (original) Object.defineProperty(window, "localStorage", original);
    });

    it("no tasks waiting: nothing to open, and a saved choice does not matter", async () => {
      window.localStorage.setItem(KEY, "open");
      api.getMissingOrderStats.mockResolvedValue({ byStatus: {} });
      api.listHeldConversions.mockResolvedValue({
        ...HELD,
        rows: [],
        total: 0,
      });
      api.getDashboardInsights.mockResolvedValue(
        insights({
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
          awaitingPayoutDetailsByCurrency: [],
        }),
      );
      renderPage();

      expect(await screen.findByText("Nothing to do")).toBeTruthy();
      expect(document.getElementById("dashboard-todo-list")).toBeNull();
    });
  });

  describe("Waiting on member bank details (#4965)", () => {
    it("150 waiting requests in two currencies: counts every request and shows one amount per currency, as the server totals them, never added together", async () => {
      api.getDashboardInsights.mockResolvedValue(
        insights({
          awaitingPayoutDetailsByCurrency: [
            { currency: "THB", count: 100, total: 1055 },
            { currency: "USD", count: 50, total: 99.5 },
          ],
        }),
      );
      renderPage();
      await openTasks(5);

      expect(taskRows().at(-1)).toBe(
        "Waiting on member bank details150 requests1,055.00 THB · 99.50 USDView",
      );
      expect(screen.queryByText(/1,154\.50/)).toBeNull();
      expect(api.getWithdraws).not.toHaveBeenCalled();
    });

    it.each([
      [
        "failed or ran out of time (null)",
        null,
        "The server could not total them just now.",
      ],
      [
        "is not sent by an older server",
        undefined,
        "This server does not total them yet.",
      ],
    ])(
      "when the bank-details figure %s: no count and no amount, the page says so, and the other tasks stay",
      async (_label, figure, message) => {
        const answer = insights();
        if (figure === undefined) {
          delete (answer as Partial<Answer>).awaitingPayoutDetailsByCurrency;
        } else {
          answer.awaitingPayoutDetailsByCurrency = figure;
        }
        api.getDashboardInsights.mockResolvedValue(answer);
        renderPage();

        expect(
          await screen.findByText(
            `Could not check bank details requests: ${message}`,
          ),
        ).toBeTruthy();
        await openTasks(4);
        expect(screen.queryByText("Waiting on member bank details")).toBeNull();
        expect(screen.queryByText("800.00 THB")).toBeNull();
        expect(screen.getByText("Withdrawals waiting for review")).toBeTruthy();
        expect(api.getWithdraws).not.toHaveBeenCalled();
      },
    );

    it("when the insights read fails on a later visit: the amount read before is not shown again, and no withdrawal is downloaded instead", async () => {
      const client = makeTestQueryClient();
      const page = () => (
        <QueryClientProvider client={client}>
          <PlatformDashboard />
        </QueryClientProvider>
      );
      const first = render(page());
      await openTasks(5);
      expect(screen.getByText("800.00 THB")).toBeTruthy();
      first.unmount();

      api.getDashboardInsights.mockRejectedValue(
        new Error("The dashboard is down."),
      );
      render(page());

      expect(
        await screen.findByText(
          "Could not check withdrawals: The dashboard is down.",
        ),
      ).toBeTruthy();
      // Only the claims and the held conversions are left.
      await openTasks(2);
      expect(screen.queryByText("Waiting on member bank details")).toBeNull();
      expect(screen.queryByText("800.00 THB")).toBeNull();
      expect(screen.queryByText("Withdrawals waiting for review")).toBeNull();
      expect(api.getWithdraws).not.toHaveBeenCalled();
    });

    it("an admin who may not open withdrawals gets no bank-details task, though the answer carries the figure", async () => {
      permissions.denied = new Set(["withdraw:view"]);
      renderPage();
      await openTasks(2);

      expect(screen.queryByText("Waiting on member bank details")).toBeNull();
      expect(screen.queryByText(/bank details requests/)).toBeNull();
    });
  });

  it("drops a source's rows once its read fails again, keeping only its failure line, never the old amount", async () => {
    const client = makeTestQueryClient();
    render(
      <QueryClientProvider client={client}>
        <PlatformDashboard />
      </QueryClientProvider>,
    );
    await openTasks(5);
    expect(screen.getByText("412.60 THB")).toBeTruthy();

    api.listHeldConversions.mockRejectedValue(new Error("Held list is down."));
    await act(() =>
      client.invalidateQueries({
        queryKey: ["redesign-dashboard", "held-conversions"],
      }),
    );

    expect(
      await screen.findByText(
        "Could not check held conversions: Held list is down.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("412.60 THB")).toBeNull();
    expect(
      screen.queryByText("Held conversions waiting for a decision"),
    ).toBeNull();
  });

  it("drops the missing claims once their read fails again, keeping only the failure line, never the old count", async () => {
    const client = makeTestQueryClient();
    render(
      <QueryClientProvider client={client}>
        <PlatformDashboard />
      </QueryClientProvider>,
    );
    await openTasks(5);
    expect(screen.getByText("7 to send")).toBeTruthy();

    api.getMissingOrderStats.mockRejectedValue(
      new Error("Missing claims are down."),
    );
    await act(() =>
      client.invalidateQueries({
        queryKey: ["redesign-dashboard", "missing-orders-stats"],
      }),
    );

    expect(
      await screen.findByText(
        "Could not check missing conversion claims: Missing claims are down.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("7 to send")).toBeNull();
    expect(
      screen.queryByText("Missing conversion claims not sent to the partner"),
    ).toBeNull();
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
        priorCurrencyBreakdown: [],
        awaitingPayoutDetailsByCurrency: [],
        topOffers: [],
        networkBreakdown: [],
        statistics: {
          day: { categories: [], series: [], description: "" },
        } as unknown as Answer["statistics"],
      }),
    );
    api.getMissingOrderStats.mockResolvedValue({ byStatus: {} });
    api.listHeldConversions.mockResolvedValue({
      ...HELD,
      rows: [],
      total: 0,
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
    // Nothing converted is a real 0.00, not "Not available".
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

  it("never shows sample numbers on a production build with no API", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NEXT_PUBLIC_API_URL", "");
    renderPage();

    const alerts = await screen.findAllByRole("alert");
    expect(
      alerts.some((node) =>
        node.textContent?.includes(
          "Dashboard API is not configured for this production deployment.",
        ),
      ),
    ).toBe(true);
    expect(api.getDashboardInsights).not.toHaveBeenCalled();
  });
});

describe("PlatformDashboard: Needs you today after a refusal or a retry (#5798 review round 1)", () => {
  const TRY_AGAIN = "Try again: Needs you today";
  const PILL = /Could not check \d of \d/;
  const REFUSED = {
    status: 403,
    data: {
      statusCode: 403,
      message: ADMIN_V2_OUT_OF_SCOPE_MESSAGE,
      timestamp: "2026-11-01T00:00:00.000Z",
      path: "/admin/dashboard/insights?range=REDACTED",
    },
  };
  const HELD_REFUSED = {
    status: 403,
    data: { statusCode: 403, message: "Held conversions are HQ only." },
  };

  type Outcome<T> = { ok: true; value: T } | { ok: false; error: unknown };

  /** A read held until the test answers or fails it. */
  function hold<T>() {
    let settle!: (outcome: Outcome<T>) => void;
    const outcome = new Promise<Outcome<T>>((resolve) => {
      settle = resolve;
    });
    return {
      read: async () => {
        const done = await outcome;
        if (!done.ok) throw done.error;
        return done.value;
      },
      answer: (value: T) => act(async () => settle({ ok: true, value })),
      fail: (error: unknown) => act(async () => settle({ ok: false, error })),
    };
  }

  const heading = () =>
    screen.getByRole("heading", { name: /Needs you today/ });

  /**
   * Whether a real browser lets `focus()` land on the element. happy-dom
   * focuses an `h2` with no tabindex and a browser does not, so a heading
   * that takes focus when Try again leaves needs its `tabindex` pinned, or
   * focus falls to `<body>` in the browser while every test stays green
   * (#5798 review round 2, L1, mutant R20).
   */
  function focusableInABrowser(element: HTMLElement): boolean {
    const tabindex = element.getAttribute("tabindex");
    if (tabindex !== null && /^-?\d+$/.test(tabindex.trim())) return true;
    return element.matches(
      "a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled])",
    );
  }

  /**
   * One macrotask: TanStack hands its updates to React on a timer, so a read
   * that starts on a click draws its pending state only after one.
   */
  const tick = () =>
    act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));

  describe("M1: a refusal and a missing figure offer no Try again", () => {
    it("a 403 on the withdrawals source shows the server's words in grey, is left out of the count, and no Try again shows anywhere", async () => {
      api.getDashboardInsights.mockRejectedValue(REFUSED);
      renderPage();

      const line = await screen.findByText(
        `Withdrawals: ${ADMIN_V2_OUT_OF_SCOPE_MESSAGE}`,
      );
      expect(line.className).toContain("text-ggc-ink-muted");
      expect(line.className).not.toContain("text-ggc-danger");
      await screen.findByRole("button", { name: /2 tasks need your action/ });
      expect(screen.queryByText(/^Could not check withdrawals/)).toBeNull();
      expect(screen.queryByText(PILL)).toBeNull();
      // The numbers panel's sibling: the same refusal, in its own words.
      expect(screen.getByText(ADMIN_V2_OUT_OF_SCOPE_MESSAGE)).toBeTruthy();
      expect(screen.queryAllByRole("button", { name: /Try again/ })).toEqual(
        [],
      );
    });

    it("refused sources and nothing else to do: never the green Nothing to do, and no warning that can never clear", async () => {
      api.getDashboardInsights.mockRejectedValue(REFUSED);
      api.getMissingOrderStats.mockResolvedValue({ byStatus: {} });
      api.listHeldConversions.mockRejectedValue(HELD_REFUSED);
      renderPage();

      expect(
        await screen.findByText(
          "Held conversions: Held conversions are HQ only.",
        ),
      ).toBeTruthy();
      await screen.findByText(`Withdrawals: ${ADMIN_V2_OUT_OF_SCOPE_MESSAGE}`);
      expect(screen.queryByText("Checking")).toBeNull();
      expect(screen.queryByText("Nothing to do")).toBeNull();
      expect(screen.queryByText(PILL)).toBeNull();
      expect(screen.queryByRole("button", { name: TRY_AGAIN })).toBeNull();
    });

    it("a 403 beside a failure: the count leaves the refusal out, and Try again asks only the source that can answer differently", async () => {
      api.listHeldConversions.mockRejectedValue(HELD_REFUSED);
      api.getMissingOrderStats.mockRejectedValue(new Error("Claims down."));
      renderPage();

      expect(await screen.findByText("Could not check 1 of 2")).toBeTruthy();
      api.getMissingOrderStats.mockClear();
      api.listHeldConversions.mockClear();
      api.getDashboardInsights.mockClear();
      api.getMissingOrderStats.mockResolvedValue(MISSING);
      fireEvent.click(screen.getByRole("button", { name: TRY_AGAIN }));

      await waitFor(() =>
        expect(api.getMissingOrderStats).toHaveBeenCalledTimes(1),
      );
      await waitFor(() => expect(screen.queryByText(PILL)).toBeNull());
      expect(api.listHeldConversions).not.toHaveBeenCalled();
      expect(api.getDashboardInsights).not.toHaveBeenCalled();
      expect(screen.queryByRole("button", { name: TRY_AGAIN })).toBeNull();
    });

    it("a server that does not send the bank-details figure: still counted as not checked, but no Try again, which cannot make it appear", async () => {
      const answer = insights();
      delete (answer as Partial<Answer>).awaitingPayoutDetailsByCurrency;
      api.getDashboardInsights.mockResolvedValue(answer);
      renderPage();

      expect(await screen.findByText("Could not check 1 of 3")).toBeTruthy();
      const line = screen.getByText(
        "Could not check bank details requests: This server does not total them yet.",
      );
      // #5798 review round 2, L3 (mutant R14): grey, never the danger red
      // that goes with Try again.
      expect(line.className).toContain("text-ggc-ink-muted");
      expect(line.className).not.toContain("text-ggc-danger");
      expect(screen.queryByRole("button", { name: TRY_AGAIN })).toBeNull();
    });

    it.each([
      ["a proxy's HTML page", "<html><body>Forbidden</body></html>"],
      ["an empty body", ""],
    ])(
      "a 403 that carries no words of its own (%s): the plain no-permission line, never It did not answer (#5798 review round 2, L2)",
      async (_label, body) => {
        api.getDashboardInsights.mockRejectedValue({ status: 403, data: body });
        api.listHeldConversions.mockRejectedValue({ status: 403, data: body });
        renderPage();

        const noPermission = friendlyStatusMessage(403);
        expect(
          await screen.findByText(`Held conversions: ${noPermission}`),
        ).toBeTruthy();
        expect(
          await screen.findByText(`Withdrawals: ${noPermission}`),
        ).toBeTruthy();
        // The numbers panel's refusal says the same.
        expect(screen.getByText(noPermission)).toBeTruthy();
        expect(screen.queryByText(/did not answer/)).toBeNull();
        expect(screen.queryByText(/Forbidden|<html/)).toBeNull();
        expect(screen.queryByText(PILL)).toBeNull();
        expect(screen.queryAllByRole("button", { name: /Try again/ })).toEqual(
          [],
        );
      },
    );

    it("the missing figure beside a failure: Try again asks only the failed source, never insights for a figure it does not send", async () => {
      const answer = insights();
      delete (answer as Partial<Answer>).awaitingPayoutDetailsByCurrency;
      api.getDashboardInsights.mockResolvedValue(answer);
      api.listHeldConversions.mockRejectedValue(new Error("Held down."));
      renderPage();

      expect(await screen.findByText("Could not check 2 of 3")).toBeTruthy();
      api.getDashboardInsights.mockClear();
      api.listHeldConversions.mockClear();
      api.listHeldConversions.mockResolvedValue(HELD);
      fireEvent.click(screen.getByRole("button", { name: TRY_AGAIN }));

      await waitFor(() =>
        expect(api.listHeldConversions).toHaveBeenCalledTimes(1),
      );
      await screen.findByText("Could not check 1 of 3");
      expect(api.getDashboardInsights).not.toHaveBeenCalled();
    });
  });

  describe("M2: focus stays off <body> after Try again", () => {
    it("the retry fails again with nothing cached: focus stays on the same Try again during the read and after it, and a second press sends nothing", async () => {
      api.getDashboardInsights.mockRejectedValue(new Error("Insights down."));
      api.getMissingOrderStats.mockRejectedValue(new Error("Claims down."));
      api.listHeldConversions.mockRejectedValue(new Error("Held down."));
      renderPage();
      await screen.findByText("Could not check 3 of 3");
      const button = screen.getByRole("button", { name: TRY_AGAIN });
      button.focus();

      const insightsRead = hold<Answer>();
      const missingRead = hold<typeof MISSING>();
      const heldRead = hold<typeof HELD>();
      api.getDashboardInsights.mockImplementation(insightsRead.read);
      api.getMissingOrderStats.mockImplementation(missingRead.read);
      api.listHeldConversions.mockImplementation(heldRead.read);
      api.getDashboardInsights.mockClear();
      api.getMissingOrderStats.mockClear();
      api.listHeldConversions.mockClear();
      fireEvent.click(button);
      await tick();

      // During the read: the same button, busy, still holding focus, and no
      // count until every source has answered again.
      expect(button.isConnected).toBe(true);
      expect(document.activeElement).toBe(button);
      expect(button.getAttribute("aria-disabled")).toBe("true");
      expect(todoSection().getAttribute("aria-busy")).toBe("true");
      expect(screen.getByText("Checking")).toBeTruthy();
      expect(screen.queryByText(PILL)).toBeNull();
      const calls = () => [
        api.getDashboardInsights.mock.calls.length,
        api.getMissingOrderStats.mock.calls.length,
        api.listHeldConversions.mock.calls.length,
      ];
      const sent = calls();
      expect(sent).toEqual([1, 1, 1]);
      fireEvent.click(button);
      await tick();
      expect(calls()).toEqual(sent);

      await insightsRead.fail(new Error("Insights down again."));
      await missingRead.fail(new Error("Claims down again."));
      await heldRead.fail(new Error("Held down again."));

      expect(await screen.findByText("Could not check 3 of 3")).toBeTruthy();
      expect(document.activeElement).not.toBe(document.body);
      expect(document.activeElement).toBe(button);
      expect(button.getAttribute("aria-disabled")).toBeNull();
      expect(todoSection().getAttribute("aria-busy")).toBeNull();
    });

    it("the retry succeeds: Try again leaves and focus moves to the Needs you today heading, never <body>", async () => {
      api.listHeldConversions.mockRejectedValue(new Error("Held down."));
      renderPage();
      await screen.findByText("Could not check 1 of 3");
      const button = screen.getByRole("button", { name: TRY_AGAIN });
      button.focus();

      const heldRead = hold<typeof HELD>();
      api.listHeldConversions.mockImplementation(heldRead.read);
      fireEvent.click(button);
      await tick();
      expect(document.activeElement).toBe(button);

      await heldRead.answer(HELD);
      await screen.findByRole("button", { name: /5 tasks need your action/ });
      expect(screen.queryByRole("button", { name: TRY_AGAIN })).toBeNull();
      expect(document.activeElement).not.toBe(document.body);
      expect(document.activeElement).toBe(heading());
      expect(focusableInABrowser(heading())).toBe(true);
    });

    it("the retry comes back refused: Try again leaves, focus moves to the heading, and the line turns into the server's words", async () => {
      api.listHeldConversions.mockRejectedValue(new Error("Held down."));
      renderPage();
      await screen.findByText("Could not check 1 of 3");
      const button = screen.getByRole("button", { name: TRY_AGAIN });
      button.focus();

      const heldRead = hold<typeof HELD>();
      api.listHeldConversions.mockImplementation(heldRead.read);
      fireEvent.click(button);
      await tick();
      await heldRead.fail(HELD_REFUSED);

      expect(
        await screen.findByText(
          "Held conversions: Held conversions are HQ only.",
        ),
      ).toBeTruthy();
      expect(screen.queryByRole("button", { name: TRY_AGAIN })).toBeNull();
      expect(document.activeElement).not.toBe(document.body);
      expect(document.activeElement).toBe(heading());
      expect(focusableInABrowser(heading())).toBe(true);
    });

    it.each([
      ["fails again", false],
      ["succeeds", true],
    ])(
      "the numbers panel's Try again (a sibling) %s: focus never falls to <body>, during the read or after it",
      async (_label, succeeds) => {
        api.getDashboardInsights.mockRejectedValue(
          new Error("Dashboard data is temporarily unavailable."),
        );
        renderPage();
        const button = await screen.findByRole("button", { name: "Try again" });
        button.focus();

        const read = hold<Answer>();
        api.getDashboardInsights.mockImplementation(read.read);
        fireEvent.click(button);
        await tick();
        expect(document.activeElement).not.toBe(document.body);

        if (succeeds) {
          await read.answer(insights());
          await screen.findByText("1,284");
        } else {
          await read.fail(new Error("Still unavailable."));
          await screen.findByRole("button", { name: "Try again" });
        }
        const title = screen.getByRole("heading", {
          name: "How the platform did",
        });
        expect(document.activeElement).not.toBe(document.body);
        expect(document.activeElement).toBe(title);
        expect(focusableInABrowser(title)).toBe(true);
      },
    );
  });

  it("L1: the open task list stays while Try again reads a failed source again", async () => {
    api.listHeldConversions.mockRejectedValue(new Error("Held down."));
    renderPage();
    const toggle = await screen.findByRole("button", {
      name: /4 tasks need your action/,
    });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");

    const heldRead = hold<typeof HELD>();
    api.listHeldConversions.mockImplementation(heldRead.read);
    fireEvent.click(screen.getByRole("button", { name: TRY_AGAIN }));
    await tick();

    expect(document.getElementById("dashboard-todo-list")).not.toBeNull();
    expect(
      screen
        .getByRole("button", { name: /4 tasks need your action/ })
        .getAttribute("aria-expanded"),
    ).toBe("true");
    expect(screen.queryByText("Checking")).toBeNull();

    await heldRead.answer(HELD);
    await screen.findByRole("button", { name: /5 tasks need your action/ });
  });

  describe("L2: the guards no test pinned", () => {
    it("M01: Try again reads insights again after the bank-details figure came back null, busy while it reads, and the line goes once it comes", async () => {
      const answer = insights();
      answer.awaitingPayoutDetailsByCurrency = null;
      api.getDashboardInsights.mockResolvedValue(answer);
      renderPage();
      await screen.findByText("Could not check 1 of 3");
      api.getDashboardInsights.mockClear();
      const read = hold<Answer>();
      api.getDashboardInsights.mockImplementation(read.read);
      const button = screen.getByRole("button", { name: TRY_AGAIN });
      button.focus();

      fireEvent.click(button);
      await tick();

      expect(api.getDashboardInsights).toHaveBeenCalledTimes(1);
      expect(button.getAttribute("aria-disabled")).toBe("true");
      expect(screen.queryByText(PILL)).toBeNull();
      fireEvent.click(button);
      await tick();
      expect(api.getDashboardInsights).toHaveBeenCalledTimes(1);

      await read.answer(insights());
      await waitFor(() => expect(screen.queryByText(PILL)).toBeNull());
      expect(screen.queryByText(/bank details requests/)).toBeNull();
      expect(screen.queryByRole("button", { name: TRY_AGAIN })).toBeNull();
      expect(document.activeElement).toBe(heading());
    });

    it("M02: an admin who may not read held conversions counts only the sources they may read: Could not check 1 of 2", async () => {
      permissions.denied = new Set(["conversion:view"]);
      api.getDashboardInsights.mockRejectedValue(new Error("Insights down."));
      renderPage();

      expect(await screen.findByText("Could not check 1 of 2")).toBeTruthy();
      expect(api.listHeldConversions).not.toHaveBeenCalled();
    });

    it("M04: an admin who may not open withdrawals gets no warning when the insights read fails, though the page still asks it for the numbers", async () => {
      permissions.denied = new Set(["withdraw:view"]);
      api.getDashboardInsights.mockRejectedValue(new Error("Insights down."));
      renderPage();

      await screen.findByRole("button", { name: /2 tasks need your action/ });
      await screen.findByText("Insights down.");
      expect(api.getDashboardInsights).toHaveBeenCalled();
      expect(screen.queryByText(PILL)).toBeNull();
      expect(screen.queryByText(/Could not check withdrawals/)).toBeNull();
      expect(screen.queryByRole("button", { name: TRY_AGAIN })).toBeNull();
    });
  });

  // TanStack puts a source with no rows back to pending when it is read
  // again, but keeps one that still holds rows from an earlier read in error
  // while it fetches. The tests above pin the first; these pin the second,
  // the normal revisit path for withdrawals (`refetchOnMount: "always"`, a
  // 30-minute cache).
  describe("review round 2, M1: a retry of a source that still holds rows from an earlier read", () => {
    /** The dashboard on one client, so a second render finds the first's rows. */
    function pageOn(client = makeTestQueryClient()) {
      return () => (
        <QueryClientProvider client={client}>
          <PlatformDashboard />
        </QueryClientProvider>
      );
    }

    it("withdrawals read on an earlier visit, failed on this one: Try again is busy while it reads, no pill, a second press sends nothing, and a retry that fails again is a new alert", async () => {
      const page = pageOn();
      const first = render(page());
      await openTasks(5);
      first.unmount();

      api.getDashboardInsights.mockRejectedValue(
        new Error("The dashboard is down."),
      );
      render(page());
      const line = await screen.findByText(
        "Could not check withdrawals: The dashboard is down.",
      );
      expect(screen.getByText("Could not check 1 of 3")).toBeTruthy();
      const button = screen.getByRole("button", { name: TRY_AGAIN });
      button.focus();

      const read = hold<Answer>();
      api.getDashboardInsights.mockClear();
      api.getDashboardInsights.mockImplementation(read.read);
      fireEvent.click(button);
      await tick();

      expect(api.getDashboardInsights).toHaveBeenCalledTimes(1);
      expect(button.isConnected).toBe(true);
      expect(document.activeElement).toBe(button);
      expect(button.getAttribute("aria-disabled")).toBe("true");
      expect(todoSection().getAttribute("aria-busy")).toBe("true");
      expect(screen.queryByText(PILL)).toBeNull();
      expect(line.isConnected).toBe(false);
      // The rows the earlier visit read never come back while it reads.
      expect(screen.queryByText("800.00 THB")).toBeNull();
      fireEvent.click(button);
      await tick();
      expect(api.getDashboardInsights).toHaveBeenCalledTimes(1);

      await read.fail(new Error("The dashboard is down."));
      const again = await screen.findByText(
        "Could not check withdrawals: The dashboard is down.",
      );
      // A new alert node, so a screen reader hears that it failed again.
      expect(again).not.toBe(line);
      expect(again.getAttribute("role")).toBe("alert");
      expect(screen.getByText("Could not check 1 of 3")).toBeTruthy();
      expect(document.activeElement).toBe(button);
      expect(button.getAttribute("aria-disabled")).toBeNull();
      expect(todoSection().getAttribute("aria-busy")).toBeNull();
    });

    it("held conversions failed after an invalidation: Try again is busy while it reads, one request, and focus moves to the heading once it answers", async () => {
      const client = makeTestQueryClient();
      render(pageOn(client)());
      await openTasks(5);
      api.listHeldConversions.mockRejectedValue(
        new Error("Held list is down."),
      );
      await act(() =>
        client.invalidateQueries({
          queryKey: ["redesign-dashboard", "held-conversions"],
        }),
      );
      await screen.findByText(
        "Could not check held conversions: Held list is down.",
      );
      expect(screen.getByText("Could not check 1 of 3")).toBeTruthy();
      const button = screen.getByRole("button", { name: TRY_AGAIN });
      button.focus();

      const read = hold<typeof HELD>();
      api.listHeldConversions.mockClear();
      api.listHeldConversions.mockImplementation(read.read);
      fireEvent.click(button);
      await tick();

      expect(button.getAttribute("aria-disabled")).toBe("true");
      expect(todoSection().getAttribute("aria-busy")).toBe("true");
      expect(screen.queryByText(PILL)).toBeNull();
      expect(screen.queryByText("412.60 THB")).toBeNull();
      fireEvent.click(button);
      await tick();
      expect(api.listHeldConversions).toHaveBeenCalledTimes(1);

      await read.answer(HELD);
      await screen.findByRole("button", { name: /5 tasks need your action/ });
      expect(screen.queryByRole("button", { name: TRY_AGAIN })).toBeNull();
      expect(screen.queryByText(PILL)).toBeNull();
      expect(document.activeElement).toBe(heading());
    });

    it("the bank-details figure still missing after Try again: the line goes while insights is read and comes back as a new alert", async () => {
      const answer = insights();
      answer.awaitingPayoutDetailsByCurrency = null;
      api.getDashboardInsights.mockResolvedValue(answer);
      renderPage();
      const words = /^Could not check bank details requests: /;
      const line = await screen.findByText(words);
      const button = screen.getByRole("button", { name: TRY_AGAIN });
      button.focus();

      const read = hold<Answer>();
      api.getDashboardInsights.mockImplementation(read.read);
      fireEvent.click(button);
      await tick();
      expect(button.getAttribute("aria-disabled")).toBe("true");
      expect(line.isConnected).toBe(false);

      const stillNull = insights();
      stillNull.awaitingPayoutDetailsByCurrency = null;
      await read.answer(stillNull);
      const again = await screen.findByText(words);
      expect(again).not.toBe(line);
      expect(again.getAttribute("role")).toBe("alert");
      expect(screen.getByText("Could not check 1 of 3")).toBeTruthy();
      expect(document.activeElement).toBe(button);
      expect(button.getAttribute("aria-disabled")).toBeNull();
    });

    it("the numbers panel (a sibling) read on an earlier visit, failed on this one: Try again gives way to the loading frames, never the old numbers, and a retry that fails again is a new alert", async () => {
      const page = pageOn();
      const first = render(page());
      await openTasks(5);
      first.unmount();

      const down = "Dashboard data is temporarily unavailable.";
      api.getDashboardInsights.mockRejectedValue(new Error(down));
      render(page());
      const button = await screen.findByRole("button", { name: "Try again" });
      const alert = screen.getByText(down);
      button.focus();

      const read = hold<Answer>();
      api.getDashboardInsights.mockClear();
      api.getDashboardInsights.mockImplementation(read.read);
      fireEvent.click(button);
      await tick();

      expect(api.getDashboardInsights).toHaveBeenCalledTimes(1);
      // Nothing left to press twice, and focus on the title, never <body>.
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
      expect(screen.getByText("Loading the platform numbers")).toBeTruthy();
      expect(screen.queryByText("1,284")).toBeNull();
      const title = screen.getByRole("heading", {
        name: "How the platform did",
      });
      expect(document.activeElement).toBe(title);
      expect(focusableInABrowser(title)).toBe(true);

      await read.fail(new Error(down));
      const again = await screen.findByText(down);
      expect(again).not.toBe(alert);
      expect(again.getAttribute("role")).toBe("alert");
      expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
      expect(document.activeElement).toBe(title);
    });
  });
});

// The share grid's phone width is pinned by the `ui/autoFitGridTracks.test.ts`
// sweep on main (review round 1, L4), so only the cards are pinned here.
describe("PlatformDashboard at 390px (#5707 S12)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("tells two offers with one shop name, and two partners with one name, apart on their cards (review round 1, L1)", async () => {
    stubViewportWidth(PHONE_WIDTH);
    const base = insights();
    const [shopee] = base.topOffers;
    const [involve] = base.networkBreakdown;
    api.getDashboardInsights.mockResolvedValue({
      ...base,
      topOffers: [shopee, { ...shopee, offerId: 9, merchantId: 9 }],
      networkBreakdown: [involve, { ...involve, networkId: "involve2" }],
    });
    renderPage();
    const brands = await screen.findByRole("list", { name: "Top brands" });
    expect(
      within(brands)
        .getAllByRole("listitem")
        .map((item) => cardParts(item).heading.textContent),
    ).toEqual([
      "Brand Shopee TH, involve offer 1",
      "Brand Shopee TH, involve offer 9",
    ]);
    const partners = screen.getByRole("list", { name: "By partner" });
    expect(
      within(partners)
        .getAllByRole("listitem")
        .map((item) => cardParts(item).heading.textContent),
    ).toEqual([
      "Partner Involve Asia, involve",
      "Partner Involve Asia, involve2",
    ]);
  });
});

describe("PlatformDashboard: permissions", () => {
  it("viewer analyst@gogocash.co: the page loads and has no edit or decision control", async () => {
    permissions.role = "viewer";
    renderPage();
    await screen.findByText("1,284");
    await act(async () => {});

    expect(frameLines("Sales through GoGoCash")).toEqual([
      "2,480,320.00THBUp 8.2%",
    ]);
    const decide =
      /approve|reject|decline|edit|delete|remove|save|hold|release|pay|send|mark/i;
    expect(screen.queryAllByRole("button", { name: decide })).toEqual([]);
    expect(screen.queryAllByRole("textbox")).toEqual([]);
    expect(screen.queryAllByRole("checkbox")).toEqual([]);
  });

  it("a server refusal shows its own words", async () => {
    api.getDashboardInsights.mockRejectedValue({
      status: 403,
      data: {
        statusCode: 403,
        message: ADMIN_V2_OUT_OF_SCOPE_MESSAGE,
        timestamp: "2026-11-01T00:00:00.000Z",
        path: "/admin/dashboard/insights?range=REDACTED",
      },
    });
    renderPage();

    const alerts = await screen.findAllByRole("alert");
    expect(
      alerts.some((node) =>
        node.textContent?.includes(ADMIN_V2_OUT_OF_SCOPE_MESSAGE),
      ),
    ).toBe(true);
  });
});

describe("PlatformDashboard against the Phase 4 mock (#4378)", () => {
  beforeEach(() => {
    api.getDashboardInsights.mockImplementation(fromMock);
  });

  it("every country: one line per currency the mock sends, the THB line equal to its KPI totals", async () => {
    const answer = await fromMock({ range: "30d" });
    const currencies = answer.currencyBreakdown.map((line) => line.currency);
    expect(currencies).toContain("THB");
    expect(currencies).toContain("USD");
    const thb = answer.currencyBreakdown.find((l) => l.currency === "THB");
    expect(thb?.gmv).toBe(answer.kpis.current.conversionTotalSaleAmount);
    expect(thb?.payout).toBe(answer.kpis.current.conversionTotalPayout);

    renderPage();
    await waitFor(() =>
      expect(frameLines("Sales through GoGoCash")).toHaveLength(
        answer.currencyBreakdown.length,
      ),
    );
    frameLines("Sales through GoGoCash").forEach((line, i) => {
      const money = answer.currencyBreakdown[i];
      expect(line.startsWith(moneyText(money.gmv, money.currency))).toBe(true);
    });
    frameLines("Total payout").forEach((line, i) => {
      const money = answer.currencyBreakdown[i];
      expect(line.startsWith(moneyText(money.payout, money.currency))).toBe(
        true,
      );
    });
  });

  it("Vietnam: its USD money only, never 0.00 THB", async () => {
    const answer = await fromMock({ range: "30d", market: "VN" });
    expect(answer.currencyBreakdown.map((line) => line.currency)).toEqual([
      "USD",
    ]);
    expect(answer.kpis.current.conversionTotalSaleAmount).toBe(0);

    renderPage();
    await screen.findByText("Platform dashboard");
    await act(async () => {});
    fireEvent.click(await screen.findByRole("button", { name: /Country/ }));
    fireEvent.click(
      within(screen.getByRole("listbox", { name: "Country" })).getByRole(
        "option",
        { name: /Vietnam/ },
      ),
    );

    const [usd] = answer.currencyBreakdown;
    await waitFor(() =>
      expect(frameLines("Sales through GoGoCash")).toEqual([
        expect.stringMatching(
          new RegExp(`^${escapeRegExp(moneyText(usd.gmv, "USD"))}`),
        ),
      ]),
    );
    expect(frameLines("Total payout")[0]).toMatch(/USD/);
    expect(screen.queryByText("0.00")).toBeNull();
  });

  /** Picks a range, then a country (empty: every country), and waits for it. */
  async function show(range: string, country: string) {
    renderPage();
    await screen.findByText("Platform dashboard");
    await act(async () => {});
    fireEvent.click(screen.getByRole("radio", { name: range }));
    if (country) {
      fireEvent.click(await screen.findByRole("button", { name: /Country/ }));
      fireEvent.click(
        within(screen.getByRole("listbox", { name: "Country" })).getByRole(
          "option",
          { name: new RegExp(country) },
        ),
      );
      await screen.findByText(new RegExp(`^${country} · Last`));
    } else {
      await screen.findByText(/^Last 7 days/);
    }
  }

  it("Philippines 7D: the USD it had before reads 0.00 USD, down 100%, never 0.00 THB", async () => {
    const answer = await fromMock({ range: "7d", market: "PH" });
    expect(answer.currencyBreakdown).toEqual([]);
    expect(answer.priorCurrencyBreakdown?.map((l) => l.currency)).toEqual([
      "USD",
    ]);

    await show("7D", "Philippines");
    await waitFor(() =>
      expect(frameLines("Sales through GoGoCash")).toEqual([
        "0.00USDDown 100.0%",
      ]),
    );
    expect(frameLines("Total payout")).toEqual(["0.00USDDown 100.0%"]);
    expect(screen.queryByText("THB")).toBeNull();
  });

  it("Laos 7D: no money in either period reads none in this range, in no currency", async () => {
    await show("7D", "Laos");
    await waitFor(() =>
      expect(frameLines("Sales through GoGoCash")).toEqual([
        "Nonein this range",
      ]),
    );
    expect(frameLines("Total payout")).toEqual(["Nonein this range"]);
    expect(screen.queryByText("THB")).toBeNull();
    expect(screen.queryByText("0.00")).toBeNull();
  });

  it("every country 7D: money with no currency only before is shown going to 0.00", async () => {
    const answer = await fromMock({ range: "7d" });
    const now = answer.currencyBreakdown.map((line) => line.currency);
    expect(now).not.toContain("UNKNOWN");
    expect(answer.priorCurrencyBreakdown?.map((l) => l.currency)).toContain(
      "UNKNOWN",
    );

    await show("7D", "");
    await waitFor(() =>
      expect(frameLines("Sales through GoGoCash")).toHaveLength(now.length + 1),
    );
    expect(frameLines("Sales through GoGoCash").at(-1)).toBe(
      "0.00currency unknownDown 100.0%",
    );
    expect(frameLines("Total payout").at(-1)).toBe(
      "0.00currency unknownDown 100.0%",
    );
  });

  it("shows the mock's bank-details lines on the task, one amount per currency (#4965)", async () => {
    const answer = await fromMock({ range: "30d" });
    const lines = answer.awaitingPayoutDetailsByCurrency ?? [];
    expect(lines.map((line) => line.currency)).toEqual(["THB", "USD"]);

    renderPage();
    const toggle = await screen.findByRole("button", {
      name: /tasks? needs? your action/,
    });
    await act(async () => {});
    expect(toggle.getAttribute("aria-expanded")).toBe("true");

    const row = taskRows().find((text) =>
      text.startsWith("Waiting on member bank details"),
    );
    expect(row).toBe(
      "Waiting on member bank details4 requests1,650.67 THB · 22.34 USDView",
    );
  });

  it("the refused state shows the API's words", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "dashboard-insights:refused");
    renderPage();

    const alerts = await screen.findAllByRole("alert");
    expect(
      alerts.some((node) =>
        node.textContent?.includes(ADMIN_V2_OUT_OF_SCOPE_MESSAGE),
      ),
    ).toBe(true);
  });
});
