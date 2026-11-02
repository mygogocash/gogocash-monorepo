// @vitest-environment happy-dom
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ADMIN_V2_OUT_OF_SCOPE_MESSAGE } from "@gogocash/contracts";

import { DASHBOARD_ANSWER_INCOMPLETE } from "../dashboard/dashboardAnswer";
import { formatDateTimeLine, formatDateTimeParts } from "../format";
import {
  THB_NOW,
  USD_BEFORE,
  USD_NOW,
  executiveAnswer,
  monthsAnswer,
  noSalesAnswer,
} from "./executiveSample";

const api = vi.hoisted(() => ({
  getDashboardInsights: vi.fn(),
  downloadCsv: vi.fn(),
}));

const permissions = vi.hoisted(() => ({
  countrySet: "all" as "all" | readonly string[],
  /** Granted permissions; the default is the mock viewer's (analyst@gogocash.co). */
  can: (permission: string) => permission.endsWith(":view"),
}));

vi.mock("@/lib/api/adminV2MoneyHomeApi", () => ({
  getDashboardInsights: api.getDashboardInsights,
}));

vi.mock("@/lib/csvExport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/csvExport")>()),
  downloadCsv: api.downloadCsv,
}));

// The mock viewer (analyst@gogocash.co): every ":view" permission, no other.
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    role: "viewer",
    countrySet: permissions.countrySet,
    can: (permission: string) => permissions.can(permission),
  }),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: React.ComponentProps<"a">) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

import ExecutiveOverview from "./ExecutiveOverview";

const day = (iso: string) => formatDateTimeParts(iso).date;

function newClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

function renderPage(client = newClient()) {
  return render(
    <QueryClientProvider client={client}>
      <ExecutiveOverview />
    </QueryClientProvider>,
  );
}

/** The scorecard's card for a label: a button when it can be charted. */
function cardFor(label: string): HTMLElement {
  const node = screen
    .getAllByText(label)
    .find((n) => n.closest("[data-card]"))
    ?.closest("[data-card]");
  if (!(node instanceof HTMLElement)) throw new Error(`no card ${label}`);
  return node;
}

function cardText(label: string): string {
  return cardFor(label).textContent ?? "";
}

/**
 * The month chart's own read spans six calendar months; This month and
 * Last month each span one.
 */
function isMonthsRead(range: string | undefined): boolean {
  const match = /^custom:(\d{4}-\d{2})-\d{2}:(\d{4}-\d{2})-\d{2}$/.exec(
    range ?? "",
  );
  return Boolean(match && match[1] !== match[2]);
}

/** The ranges the page asked for, in order. */
function rangesAsked(): string[] {
  return api.getDashboardInsights.mock.calls.map(
    ([query]) => (query as { range: string }).range,
  );
}

function chartRegion(name: string): HTMLElement {
  return screen.getByRole("region", { name });
}

beforeEach(() => {
  permissions.countrySet = "all";
  permissions.can = (permission) => permission.endsWith(":view");
  api.getDashboardInsights.mockImplementation(
    async (query: { range?: string }) => {
      if (isMonthsRead(query.range)) return monthsAnswer();
      return query.range === "7d" ? noSalesAnswer() : executiveAnswer();
    },
  );
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

describe("ExecutiveOverview", () => {
  it("1A: eight cards against the period before, sales by month, by partner, top brands and risks", async () => {
    renderPage();
    const sales = await screen.findByRole("button", {
      name: /^Sales through GoGoCash/,
    });
    expect(sales).toHaveAttribute("aria-pressed", "true");
    expect(api.getDashboardInsights).toHaveBeenCalledWith({ range: "30d" });
    expect(document.body.textContent).toContain(
      `Updated ${formatDateTimeLine(executiveAnswer().lastUpdated)}.`,
    );

    expect(cardText("Sales through GoGoCash")).toContain(
      "2,480,320.00THBUp 8.2%",
    );
    expect(cardText("Commission from partners")).toContain(
      "96,412.50THBUp 11.0%",
    );
    expect(cardText("Conversions")).toContain("1,284Up 16.5%");
    expect(cardText("Approved by partners")).toContain("62.4%");
    expect(cardText("Members")).toContain("18,240Up 1.7%");
    expect(cardText("New members")).toContain("312Down 8.5%");
    expect(cardText("Live brands")).toContain("204of 633Right now");
    expect(cardText("Withdrawal fees kept")).toContain("6,240.00THBAll time");

    // Board 1A: the last six months from the chart's own read, whatever the
    // window, the last month so far, each bar with its figure.
    expect(
      await screen.findByRole("img", {
        name: "Sales through GoGoCash by month: May 1,620,400, Jun 1,845,200, Jul 2,010,800, Aug 2,154,300, Sep 2,388,900, Oct so far 1,240,160.",
      }),
    ).toBeTruthy();
    const chart = chartRegion("Sales through GoGoCash by month");
    expect(
      within(chart).getByText(
        "Last 6 months. October runs to 15/10/2026. Amounts in THB.",
      ),
    ).toBeTruthy();
    expect(within(chart).getByText("1,620,400")).toBeTruthy();
    expect(within(chart).getByText("Oct so far")).toBeTruthy();
    const months = rangesAsked().filter(isMonthsRead);
    expect(months).toHaveLength(1);
    const [, from, to] = months[0].split(":");
    const index = (iso: string) =>
      Number(iso.slice(0, 4)) * 12 + Number(iso.slice(5, 7));
    expect(from.slice(8)).toBe("01");
    expect(index(to) - index(from)).toBe(5);

    const partners = screen.getByRole("region", { name: "By partner" });
    expect(within(partners).getByText("Involve Asia")).toBeTruthy();
    expect(within(partners).getByText("55% of sales")).toBeTruthy();

    const brands = screen.getByRole("region", { name: "Top brands by sales" });
    // The server picks the brands with the most conversions; the page only
    // orders them, and says so.
    expect(
      within(brands).getByText(
        "Ranked by THB sales, among the 6 brands with the most conversions.",
      ),
    ).toBeTruthy();
    expect(within(brands).getByText("Shopee TH")).toBeTruthy();
    expect(within(brands).queryByText("Tops Online")).toBeNull();
    expect(within(brands).getByText("Commission")).toBeTruthy();

    const risks = screen.getByRole("region", { name: "Risks to look at" });
    expect(within(risks).getByText("4 active")).toBeTruthy();
    expect(
      within(risks).getByRole("link", {
        name: "Open Withdraw requests: Aged withdrawals require review",
      }),
    ).toHaveAttribute("href", "/withdraw?status=pending");
  });

  it("1B: picking Conversions charts conversions by month", async () => {
    renderPage();
    const conversions = await screen.findByRole("button", {
      name: /^Conversions/,
    });
    fireEvent.click(conversions);
    expect(conversions).toHaveAttribute("aria-pressed", "true");
    expect(
      screen.getByRole("button", { name: /^Sales through GoGoCash/ }),
    ).toHaveAttribute("aria-pressed", "false");
    expect(
      screen.getByRole("heading", { name: "Conversions by month" }),
    ).toBeTruthy();
  });

  it("asks for This month as a calendar window, and All without a comparison", async () => {
    renderPage();
    await screen.findByRole("button", { name: /^Sales through GoGoCash/ });

    fireEvent.click(screen.getByRole("radio", { name: "This month" }));
    await waitFor(() =>
      expect(api.getDashboardInsights).toHaveBeenLastCalledWith({
        range: expect.stringMatching(
          /^custom:\d{4}-\d{2}-01:\d{4}-\d{2}-\d{2}$/,
        ),
      }),
    );

    api.getDashboardInsights.mockResolvedValue(
      executiveAnswer({ range: "all" }),
    );
    fireEvent.click(screen.getByRole("radio", { name: "All" }));
    await waitFor(() =>
      expect(api.getDashboardInsights).toHaveBeenLastCalledWith({
        range: "all",
      }),
    );
    expect(await screen.findByText(/^All time, to /)).toBeTruthy();
    expect(cardText("Conversions")).not.toMatch(/Up|Down/);
  });

  it("1C: loading shows grey blocks under the card names, and export is off", () => {
    api.getDashboardInsights.mockReturnValue(new Promise(() => {}));
    renderPage();
    expect(
      screen.getByText("Loading the numbers for the last 30 days."),
    ).toBeTruthy();
    expect(screen.getByText("Withdrawal fees kept")).toBeTruthy();
    expect(screen.getAllByRole("status").length).toBeGreaterThan(0);
    expect(
      screen.getByRole("button", { name: "Export numbers (CSV)" }),
    ).toBeDisabled();
    // Every section is in place with grey blocks, under the title it will have.
    for (const name of ["Sales through GoGoCash by month", "By partner"]) {
      expect(screen.getByRole("region", { name })).toBeTruthy();
    }
    for (const name of ["Top brands by sales", "Risks to look at"]) {
      expect(screen.getByRole("heading", { name })).toBeTruthy();
    }
  });

  it("the month chart waits for its own read, and says so when that read fails, while the rest of the page stands", async () => {
    let failMonths = true;
    api.getDashboardInsights.mockImplementation(
      async (query: { range?: string }) => {
        if (!isMonthsRead(query.range)) return executiveAnswer();
        if (failMonths) throw new Error("The server did not answer.");
        return monthsAnswer();
      },
    );
    renderPage();
    await screen.findByRole("button", { name: /^Sales through GoGoCash/ });
    const chart = chartRegion("Sales through GoGoCash by month");
    const alert = await within(chart).findByRole("alert");
    expect(alert).toHaveTextContent("Could not load the month chart");
    expect(alert).toHaveTextContent("The server did not answer.");
    expect(within(chart).queryByRole("img")).toBeNull();
    // The rest of the page loaded and can be exported.
    expect(screen.getByRole("region", { name: "By partner" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Export numbers (CSV)" }),
    ).toBeEnabled();

    failMonths = false;
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByRole("img", { name: /May 1,620,400/ }),
    ).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a short window charts by day from the page's own read, with no month read", async () => {
    renderPage();
    await screen.findByRole("img", { name: /May 1,620,400/ });
    fireEvent.click(screen.getByRole("radio", { name: "7D" }));
    expect(
      await screen.findByRole("heading", {
        name: "Sales through GoGoCash by day",
      }),
    ).toBeTruthy();
    expect(rangesAsked().filter(isMonthsRead)).toHaveLength(1);
  });

  it("1D: could not load shows the reason and Try again; the cards say Not loaded and export is off", async () => {
    let failed = false;
    api.getDashboardInsights.mockImplementation(
      async (query: { range?: string }) => {
        if (isMonthsRead(query.range)) return monthsAnswer();
        if (!failed) {
          failed = true;
          throw new Error("The server did not answer. Try again in a moment.");
        }
        return executiveAnswer();
      },
    );
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Could not load the numbers");
    expect(alert).toHaveTextContent(
      "The server did not answer. Try again in a moment.",
    );
    // The period, never "Loading", over numbers that did not load.
    expect(screen.getByText("The last 30 days.")).toBeTruthy();
    expect(screen.queryByText(/^Loading the numbers/)).toBeNull();
    expect(screen.getAllByText("Not loaded")).toHaveLength(8);
    expect(
      screen.getByRole("button", { name: "Export numbers (CSV)" }),
    ).toBeDisabled();
    expect(screen.queryByRole("region", { name: "By partner" })).toBeNull();

    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByRole("button", { name: /^Sales through GoGoCash/ }),
    ).toBeTruthy();
    expect(rangesAsked().filter((range) => range === "30d")).toHaveLength(2);
  });

  it("1D: a failed read over numbers already loaded shows none of them, and export is off", async () => {
    // Open the page, leave it (a risk link), and come back while the
    // numbers are still cached: the read runs again and fails.
    const client = newClient();
    const first = renderPage(client);
    await screen.findByRole("region", { name: "By partner" });
    first.unmount();

    api.getDashboardInsights.mockRejectedValue(
      new Error("Your session has ended. Sign in again."),
    );
    renderPage(client);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Your session has ended. Sign in again.",
    );
    expect(screen.getAllByText("Not loaded")).toHaveLength(8);
    for (const name of [
      "By partner",
      "Top brands by sales",
      "Risks to look at",
    ]) {
      expect(screen.queryByRole("region", { name })).toBeNull();
    }
    expect(screen.queryByRole("img")).toBeNull();
    expect(document.body.textContent).not.toContain("Updated ");
    const exportButton = screen.getByRole("button", {
      name: "Export numbers (CSV)",
    });
    expect(exportButton).toBeDisabled();
    fireEvent.click(exportButton);
    expect(api.downloadCsv).not.toHaveBeenCalled();
  });

  it("never shows sample numbers on a production build with no API", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NEXT_PUBLIC_API_URL", "");
    renderPage();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Dashboard API is not configured for this production deployment.",
    );
    expect(api.getDashboardInsights).not.toHaveBeenCalled();
    expect(screen.queryByRole("region", { name: "By partner" })).toBeNull();
  });

  it("an answer missing what the page reads is an error, never a broken page", async () => {
    api.getDashboardInsights.mockResolvedValue({});
    renderPage();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      DASHBOARD_ANSWER_INCOMPLETE,
    );
    expect(screen.getAllByText("Not loaded")).toHaveLength(8);
    expect(
      screen.getByRole("button", { name: "Export numbers (CSV)" }),
    ).toBeDisabled();
  });

  it("a server refusal shows its own words", async () => {
    api.getDashboardInsights.mockRejectedValue({
      status: 403,
      data: { message: ADMIN_V2_OUT_OF_SCOPE_MESSAGE },
    });
    renderPage();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      ADMIN_V2_OUT_OF_SCOPE_MESSAGE,
    );
  });

  it("1E: a number the server does not send is Not available yet, never 0", async () => {
    api.getDashboardInsights.mockResolvedValue(
      executiveAnswer({ conversionHealth: undefined }),
    );
    renderPage();
    await screen.findByRole("button", { name: /^Sales through GoGoCash/ });
    // The kit's dashed card (StateBlock notYet), never a 0.
    expect(cardText("Approved by partners")).toBe(
      "Approved by partnersNot available yet",
    );
    // Member cashback and GoGoCash's share wait on the server (#4366):
    // drawn greyed with the kit's words, never hidden or faked.
    expect(cardText("Commission from partners")).toContain(
      "Cashback to membersWaiting on the server",
    );
    expect(cardText("Commission from partners")).toContain(
      "GoGoCash's shareWaiting on the server",
    );
  });

  it("an answer whose growth block came back broken shows Could not load, never a broken page", async () => {
    api.getDashboardInsights.mockResolvedValue({
      ...executiveAnswer(),
      growth: {},
    });
    renderPage();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      DASHBOARD_ANSWER_INCOMPLETE,
    );
    expect(screen.getAllByText("Not loaded")).toHaveLength(8);
  });

  it("a month chart answer with a broken month bundle says the chart could not load", async () => {
    api.getDashboardInsights.mockImplementation(
      async (query: { range?: string }) => {
        if (!isMonthsRead(query.range)) return executiveAnswer();
        const answer = monthsAnswer();
        return {
          ...answer,
          statistics: { ...answer.statistics, month: { categories: [] } },
        };
      },
    );
    renderPage();
    await screen.findByRole("button", { name: /^Sales through GoGoCash/ });
    const chart = chartRegion("Sales through GoGoCash by month");
    expect(await within(chart).findByRole("alert")).toHaveTextContent(
      DASHBOARD_ANSWER_INCOMPLETE,
    );
  });

  it("a chart whose series the server does not send says Not available yet in place of bars", async () => {
    api.getDashboardInsights.mockImplementation(
      async (query: { range?: string }) =>
        isMonthsRead(query.range)
          ? monthsAnswer({ growth: undefined })
          : executiveAnswer(),
    );
    renderPage();
    fireEvent.click(
      await screen.findByRole("button", { name: /^New members/ }),
    );
    const chart = screen.getByRole("region", {
      name: "New members by month",
    });
    expect(await within(chart).findByText("Not available yet")).toBeTruthy();
    expect(within(chart).queryByRole("img")).toBeNull();
  });

  it("D22 on the page: two currencies each keep their code and change, in the cards, the partner total and the brand rows", async () => {
    api.getDashboardInsights.mockImplementation(
      async (query: { range?: string }) =>
        isMonthsRead(query.range)
          ? monthsAnswer()
          : executiveAnswer({
              currencyBreakdown: [THB_NOW, USD_NOW],
              priorCurrencyBreakdown: [
                USD_BEFORE,
                { ...THB_NOW, gmv: 2292348 },
              ],
            }),
    );
    renderPage();
    await screen.findByRole("button", { name: /^Sales through GoGoCash/ });
    expect(cardText("Sales through GoGoCash")).toContain(
      "2,480,320.00THBUp 8.2%",
    );
    expect(cardText("Sales through GoGoCash")).toContain("1,520.40USDUp 8.6%");
    expect(cardText("Commission from partners")).toContain(
      "61.25USDDown 12.5%",
    );

    const partners = screen.getByRole("region", { name: "By partner" });
    const total = within(partners).getByText("Total").parentElement;
    expect(total?.textContent).toBe("Total2,480,320.00 THB1,520.40 USD");

    const brands = screen.getByRole("region", { name: "Top brands by sales" });
    const shopee = within(brands)
      .getAllByRole("row")
      .find((row) => row.textContent?.includes("Shopee TH"));
    if (!shopee) throw new Error("no Shopee TH row");
    expect(
      within(shopee)
        .getAllByRole("cell")
        .slice(1)
        .map((cell) => cell.textContent),
    ).toEqual([
      "806,104.00 THB",
      "Waiting on the server",
      "32.5% of THB sales",
      "30,580.00 THB",
      "412",
    ]);
  });

  it("the trend line under a card is hidden from screen readers: the figure is the number", async () => {
    renderPage();
    const sales = await screen.findByRole("button", {
      name: /^Sales through GoGoCash/,
    });
    const line = sales.querySelector("polyline")?.closest("svg");
    expect(line).toBeTruthy();
    expect(line).toHaveAttribute("aria-hidden", "true");
  });

  it("Last month: the member count is right now with no change, the chart is by day with no figures over 31 bars, and the report agrees", async () => {
    renderPage();
    await screen.findByRole("button", { name: /^Sales through GoGoCash/ });
    fireEvent.click(screen.getByRole("radio", { name: "Last month" }));
    const bars = await screen.findByRole("img", {
      name: /^Sales through GoGoCash by day: /,
    });
    const chart = chartRegion("Sales through GoGoCash by day");
    expect(bars.getAttribute("aria-label")).toContain("15/10 76,000");
    expect(within(chart).queryByText("76,000")).toBeNull();
    expect(within(chart).getByText("15/10")).toBeTruthy();
    expect(cardText("Members")).toContain("18,240Right now");
    expect(cardText("Members")).not.toMatch(/Up|Down/);

    fireEvent.click(
      screen.getByRole("button", { name: "Export numbers (CSV)" }),
    );
    const [, csv] = api.downloadCsv.mock.calls[0] as [string, string];
    expect(csv.split("\r\n")).toContain("Scorecard,Members,18240,,Right now");
  });

  it("reads again for a new set of countries", async () => {
    permissions.countrySet = ["TH"];
    const client = newClient();
    const view = renderPage(client);
    await screen.findByRole("button", { name: /^Sales through GoGoCash/ });
    permissions.countrySet = ["VN"];
    view.rerender(
      <QueryClientProvider client={client}>
        <ExecutiveOverview />
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(rangesAsked().filter((range) => range === "30d")).toHaveLength(2),
    );
    await waitFor(() =>
      expect(rangesAsked().filter(isMonthsRead)).toHaveLength(2),
    );
  });

  it("says Sample data while the page reads the mock, and not on a real API", async () => {
    vi.stubEnv("NEXT_PUBLIC_API_URL", "");
    renderPage();
    expect(await screen.findByText("Sample data")).toBeTruthy();
    cleanup();
    vi.stubEnv("NEXT_PUBLIC_API_URL", "https://api.example.com");
    renderPage();
    await screen.findByRole("button", { name: /^Sales through GoGoCash/ });
    expect(screen.queryByText("Sample data")).toBeNull();
  });

  it("1F: a period with no sales says so everywhere, and has no risks", async () => {
    renderPage();
    await screen.findByRole("button", { name: /^Sales through GoGoCash/ });
    fireEvent.click(screen.getByRole("radio", { name: "7D" }));
    // The chart and By partner both say it, as drawn.
    expect(await screen.findAllByText("No sales in this period")).toHaveLength(
      2,
    );

    expect(cardText("Sales through GoGoCash")).toContain("0.00THBNo sales");
    expect(cardText("Conversions")).toContain("0No sales");
    expect(cardText("Approved by partners")).toContain(
      "—No conversions to rate",
    );
    expect(
      screen.getByRole("heading", { name: "Sales through GoGoCash by day" }),
    ).toBeTruthy();
    const answer = noSalesAnswer();
    expect(
      screen.getByText(
        `No partner sent a sale between ${day(answer.period.from).slice(0, 5)} and ${day(answer.period.to)}.`,
      ),
    ).toBeTruthy();
    expect(
      screen.getByText("Pick a longer period to see where sales came from."),
    ).toBeTruthy();
    expect(screen.getByText("No brand had sales in this period")).toBeTruthy();
    expect(screen.getByText("No risks right now")).toBeTruthy();
    expect(
      screen.getByText(
        `Last checked ${formatDateTimeLine(answer.lastUpdated)}.`,
      ),
    ).toBeTruthy();
  });

  it("1G: export downloads the numbers and says where the file went", async () => {
    api.getDashboardInsights.mockResolvedValue(
      executiveAnswer({ currencyBreakdown: [THB_NOW, USD_NOW] }),
    );
    renderPage();
    await screen.findByRole("button", { name: /^Sales through GoGoCash/ });
    fireEvent.click(
      screen.getByRole("button", { name: "Export numbers (CSV)" }),
    );

    expect(api.downloadCsv).toHaveBeenCalledTimes(1);
    const [name, csv] = api.downloadCsv.mock.calls[0] as [string, string];
    expect(name).toMatch(
      /^executive-overview-\d{2}-\d{2}-2026-to-\d{2}-\d{2}-2026\.csv$/,
    );
    expect(csv).toContain("Scorecard,Sales through GoGoCash,1520.40,USD,");
    expect(await screen.findByText("Numbers exported")).toBeTruthy();
    expect(screen.getByText(`${name} is in your downloads.`)).toBeTruthy();
  });

  it("the brand table's columns line up: no row sizes a column by its own content", async () => {
    renderPage();
    const brands = await screen.findByRole("region", {
      name: "Top brands by sales",
    });
    const tracks = [...brands.querySelectorAll<HTMLElement>("[style]")]
      .map((node) => node.style.gridTemplateColumns)
      .filter(Boolean);
    expect(tracks.length).toBeGreaterThan(1);
    for (const track of tracks) expect(track).not.toMatch(/content/);
  });

  it("the custom range waits for the period picker: greyed, it cannot be used, and says why in words on the page", async () => {
    renderPage();
    await screen.findByRole("button", { name: /^Sales through GoGoCash/ });
    const custom = screen.getByRole("button", { name: "Custom range" });
    expect(custom).toBeDisabled();
    // A disabled button takes no focus and a title shows on no touch
    // screen, so the reason is visible text the button points at.
    const reason = "Custom range comes with the new period picker.";
    expect(screen.getByText(reason).tagName).not.toBe("BUTTON");
    expect(custom).toHaveAccessibleDescription(reason);
    expect(custom).not.toHaveAttribute("title");
  });

  it("View all opens the conversion list only for an admin who may open it", async () => {
    renderPage();
    const brands = await screen.findByRole("region", {
      name: "Top brands by sales",
    });
    expect(
      within(brands).getByRole("link", {
        name: "View all: Top brands by sales",
      }),
    ).toHaveAttribute("href", "/conversion");
    cleanup();

    permissions.can = (permission) =>
      permission.endsWith(":view") && permission !== "conversion:view";
    renderPage();
    const hidden = await screen.findByRole("region", {
      name: "Top brands by sales",
    });
    expect(within(hidden).queryByRole("link")).toBeNull();
  });

  it("a brand logo that fails to load is replaced by the brand's initial", async () => {
    const answer = executiveAnswer();
    const [shopee, ...rest] = answer.topOffers;
    api.getDashboardInsights.mockResolvedValue({
      ...answer,
      topOffers: [
        { ...shopee, logoUrl: "https://cdn.example.com/shopee.png" },
        ...rest,
      ],
    });
    renderPage();
    const brands = await screen.findByRole("region", {
      name: "Top brands by sales",
    });
    const logo = brands.querySelector("img");
    expect(logo).toHaveAttribute("src", "https://cdn.example.com/shopee.png");
    expect(within(brands).queryByText("S")).toBeNull();
    fireEvent.error(logo as HTMLImageElement);
    expect(brands.querySelector("img")).toBeNull();
    expect(within(brands).getByText("S")).toBeTruthy();
  });

  it("an admin who may not open withdrawals gets no link to them", async () => {
    permissions.can = (permission) =>
      permission.endsWith(":view") && permission !== "withdraw:view";
    renderPage();
    const risks = await screen.findByRole("region", {
      name: "Risks to look at",
    });
    expect(
      within(risks)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual(["Open Conversion lists", "Open Brands"]);
    expect(
      within(risks).getByText("Aged withdrawals require review"),
    ).toBeTruthy();
  });

  it("no countries assigned: nothing is read and the page says why", () => {
    permissions.countrySet = [];
    renderPage();
    expect(
      screen.getByText(
        "You have no countries assigned, so there are no numbers to show.",
      ),
    ).toBeTruthy();
    expect(api.getDashboardInsights).not.toHaveBeenCalled();
  });
});

describe("ExecutiveOverview: read only for every role", () => {
  it("viewer analyst@gogocash.co: the page loads with no edit or decision control", async () => {
    renderPage();
    await screen.findByRole("button", { name: /^Sales through GoGoCash/ });
    for (const button of screen.getAllByRole("button")) {
      expect(button).toHaveAccessibleName(
        /^(Export numbers \(CSV\)|Custom range|Sales through GoGoCash|Commission from partners|Conversions|New members)/,
      );
    }
    for (const radio of screen.getAllByRole("radio")) {
      expect(radio).toHaveAccessibleName(
        /^(7D|30D|90D|All|This month|Last month)$/,
      );
    }
    for (const link of screen.getAllByRole("link")) {
      expect(link).toHaveAccessibleName(/^(Open |View all)/);
    }
  });
});

describe("ExecutiveOverview: accessibility", () => {
  it("names every control", async () => {
    renderPage();
    await screen.findByRole("button", { name: /^Sales through GoGoCash/ });
    for (const control of [
      ...screen.getAllByRole("button"),
      ...screen.getAllByRole("radio"),
      ...screen.getAllByRole("link"),
    ]) {
      expect(control).toHaveAccessibleName();
    }
  });

  it("opens no panel or dialog, so Escape leaves focus where it was", async () => {
    const user = userEvent.setup();
    renderPage();
    const conversions = await screen.findByRole("button", {
      name: /^Conversions/,
    });
    await user.click(conversions);
    await user.keyboard("{Escape}");
    expect(conversions).toHaveFocus();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
