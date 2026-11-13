// @vitest-environment happy-dom
import React from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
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
import {
  PHONE_WIDTH,
  stubViewportWidth,
} from "@/redesign/testing/narrowViewport";
import { gridItemWidthAt, gridRowsAt } from "@/redesign/testing/gridColumns";
import {
  cardParts,
  moreDetailsColumns,
  stackedCard,
} from "@/redesign/testing/stackedCards";
import {
  THB_BEFORE,
  THB_NOW,
  USD_BEFORE,
  USD_NOW,
  customAnswer,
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

// A viewer in Manila (review M1 on #5806): every time on this page is on the
// Bangkok clock, so its note says Bangkok time for this viewer too.
vi.mock("../viewerClock", () => ({
  readViewerClock: () => ({ zone: "Asia/Manila", offsetMinutes: -480 }),
}));

import { DASHBOARD_ICON_PATHS } from "../dashboard/dashboardIcons";
import { BANGKOK_TIME_NOTE } from "../format";
import { MANILA_NOTE } from "../testing/viewerZone";
import ExecutiveOverview from "./ExecutiveOverview";

function newClient() {
  return makeTestQueryClient();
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

/**
 * The row of controls that holds the periods and Export, and the boxes
 * between the periods and it, nearest first.
 */
function controlsRow(): { row: HTMLElement; between: HTMLElement[] } {
  const toggle = screen.getByRole("radiogroup", { name: "Period" });
  const exportButton = screen.getByRole("button", {
    name: "Export numbers (CSV)",
  });
  const between: HTMLElement[] = [];
  let row = toggle.parentElement;
  while (row && !row.contains(exportButton)) {
    between.push(row);
    row = row.parentElement;
  }
  if (!row) throw new Error("no row holds the periods and Export");
  return { row, between };
}

/** 15/09 to 31/10/2026: 47 Bangkok days, so the page charts it by month. */
const LONG_DAYS = { from: "2026-09-15", to: "2026-10-31" };
const LONG_RANGE = "custom:2026-09-15:2026-10-31";
/** 06/10 to 15/10/2026: 10 Bangkok days, so the page charts it by day. */
const SHORT_DAYS = { from: "2026-10-06", to: "2026-10-15" };
const SHORT_RANGE = "custom:2026-10-06:2026-10-15";

/**
 * The kit's Custom range (#4350), as an admin applies it: open the boxes,
 * pick From and To as the browser's date picker sends them, then Apply.
 */
function applyCustomRange(days: { from: string; to: string }) {
  fireEvent.click(screen.getByRole("button", { name: /^Custom range/ }));
  fireEvent.change(screen.getByLabelText("From"), {
    target: { value: days.from },
  });
  fireEvent.change(screen.getByLabelText("To"), {
    target: { value: days.to },
  });
  fireEvent.click(screen.getByRole("button", { name: "Apply" }));
}

/** The API's answers, with each custom range's own numbers. */
function answerCustomRanges() {
  api.getDashboardInsights.mockImplementation(
    async (query: { range?: string }) => {
      if (query.range === LONG_RANGE) return customAnswer(LONG_DAYS);
      if (query.range === SHORT_RANGE) return customAnswer(SHORT_DAYS);
      if (isMonthsRead(query.range)) return monthsAnswer();
      return executiveAnswer();
    },
  );
}

/**
 * A class's utility with its variants taken off (`sm:`, `[&>*]:`) and its
 * important mark: `sm:[overflow-x:auto]` is `[overflow-x:auto]`.
 */
function utilityOf(name: string): string {
  const utility = /^(?:(?:\[[^\]]*\]|[^:[\]]+):)*(.*)$/.exec(name)?.[1] ?? name;
  return utility.replace(/^!|!$/g, "");
}

/**
 * An element's classes that let it scroll or clip what it holds, at any
 * breakpoint: every overflow utility but `overflow-visible`, in its named
 * or bracketed form (`overflow-hidden`, `overflow-clip`, `overflow-x-auto`,
 * `[overflow-x:auto]`), and `truncate` and `line-clamp-*`, which set
 * overflow hidden.
 */
function overflowClasses(element: Element): string[] {
  return [...element.classList].filter((name) => {
    const utility = utilityOf(name);
    if (utility === "overflow-visible") return false;
    return /^(\[?overflow|truncate$|line-clamp-(?!none$))/.test(utility);
  });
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
    expect(api.getDashboardInsights).toHaveBeenCalledWith({
      range: "30d",
      include: "share",
    });
    expect(
      screen.getByRole("heading", { level: 1, name: "Executive overview" }),
    ).toBeTruthy();
    // Made at 02:30 UTC: 09:30 in Bangkok, the clock the window's days are on.
    expect(document.body.textContent).toContain("Updated 15/10/2026 · 09:30.");
    expect(screen.getAllByText(BANGKOK_TIME_NOTE)).toHaveLength(1);
    expect(screen.queryByText(MANILA_NOTE)).toBeNull();
    expect(document.body.textContent).not.toContain("(Bangkok time)");

    expect(cardText("Sales through GoGoCash")).toContain(
      "2,480,320.00THBUp 8.2%",
    );
    expect(cardText("Commission from partners")).toContain(
      "96,412.50THBUp 11.0%",
    );
    // #4366: the commission split into member cashback and GoGoCash's share.
    expect(cardText("Commission from partners")).toContain(
      "Cashback to members67,488.75 THBGoGoCash's share28,923.75 THB",
    );
    expect(cardText("Conversions")).toContain("1,284Up 16.5%");
    expect(cardText("Approved by partners")).toContain("62.4%");
    expect(cardText("Members")).toContain("18,240Up 1.7%");
    expect(cardText("New members")).toContain("312Down 8.5%");
    expect(cardText("Live brands")).toContain("204of 633Right now");
    expect(cardText("Withdrawal fees kept")).toContain("6,240.00THBAll time");
    // Two rows of four as drawn from 960px of room, at every wider panel too:
    // the cards widen with the page, never 5 + 3 or 7 + 1, and never narrower
    // than in the old 1040px page (#5707 review round 1, M1). Two to a row in
    // a narrow window, so a money figure never runs off its card.
    const cards = sales.parentElement?.className ?? "";
    expect(sales.parentElement?.children).toHaveLength(8);
    expect(gridRowsAt(cards, 600, 8)).toEqual([2, 2, 2, 2]);
    expect(gridRowsAt(cards, 959, 8)).toEqual([2, 2, 2, 2]);
    // The old page was 1040px wide: four cards and three 16px gaps, 248px each.
    const oldCard = (1040 - 3 * 16) / 4;
    for (const room of [960, 1069, 1309, 1549, 2400]) {
      expect(gridRowsAt(cards, room, 8), `${room}px of room`).toEqual([4, 4]);
      if (room >= 1040) {
        expect(gridItemWidthAt(cards, room, 8)).toBeGreaterThanOrEqual(oldCard);
      }
    }
    // A rise in the accent ink with an arrow up, a fall in the danger ink
    // with an arrow down.
    const up = within(cardFor("Sales through GoGoCash")).getByText("Up 8.2%");
    expect(up).toHaveClass("text-ggc-accent-strong");
    expect(up).not.toHaveClass("text-ggc-danger");
    expect(up.querySelector("path")).toHaveAttribute(
      "d",
      DASHBOARD_ICON_PATHS.up,
    );
    const down = within(cardFor("New members")).getByText("Down 8.5%");
    expect(down).toHaveClass("text-ggc-danger");
    expect(down).not.toHaveClass("text-ggc-accent-strong");
    expect(down.querySelector("path")).toHaveAttribute(
      "d",
      DASHBOARD_ICON_PATHS.down,
    );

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
    // Each bar is drawn as tall as its value against the tallest (Sep).
    const heights = [
      ...chart.querySelectorAll<HTMLElement>('[role="img"] [style*="height"]'),
    ].map((bar) => bar.style.height);
    expect(heights).toHaveLength(6);
    expect(heights[4]).toBe("100%");
    expect(parseFloat(heights[0])).toBeCloseTo(67.83, 1);
    expect(parseFloat(heights[5])).toBeCloseTo(51.91, 1);
    const months = rangesAsked().filter(isMonthsRead);
    expect(months).toHaveLength(1);
    const [, from, to] = months[0].split(":");
    const index = (iso: string) =>
      Number(iso.slice(0, 4)) * 12 + Number(iso.slice(5, 7));
    expect(from.slice(8)).toBe("01");
    expect(index(to) - index(from)).toBe(5);

    const partners = screen.getByRole("region", { name: "By partner" });
    expect(
      within(partners).getByText("Where the sales came from."),
    ).toBeTruthy();
    expect(within(partners).getByText("Involve Asia")).toBeTruthy();
    // The chart and By partner share a row, one under the other on a narrow
    // screen: a column never wider than the page, so it never scrolls sideways.
    expect(partners.parentElement).toBe(chart.parentElement);
    expect(partners.parentElement?.className).toContain(
      "grid-cols-[repeat(auto-fit,minmax(min(380px,100%),1fr))]",
    );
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
    const sales = screen.getByRole("button", {
      name: /^Sales through GoGoCash/,
    });
    // The picked card: the board's 2px accent line on the accent tint.
    const pickedLook = ["border-2", "border-ggc-accent", "bg-ggc-accent-tint"];
    expect(sales).toHaveClass(...pickedLook);
    expect(conversions).toHaveClass("border-ggc-line", "bg-ggc-surface");
    expect(conversions).not.toHaveClass("bg-ggc-accent-tint");
    fireEvent.click(conversions);
    expect(conversions).toHaveAttribute("aria-pressed", "true");
    expect(conversions).toHaveClass(...pickedLook);
    expect(sales).toHaveAttribute("aria-pressed", "false");
    expect(sales).not.toHaveClass("bg-ggc-accent-tint");
    expect(sales).toHaveClass("border-ggc-line");
    expect(
      screen.getByRole("heading", { name: "Conversions by month" }),
    ).toBeTruthy();

    // Commission charts the partners' commission, never the sales.
    fireEvent.click(
      screen.getByRole("button", { name: /^Commission from partners/ }),
    );
    expect(
      await screen.findByRole("img", {
        name: "Commission from partners by month: May 63,200, Jun 71,900, Jul 78,400, Aug 84,000, Sep 93,100, Oct so far 48,206.",
      }),
    ).toBeTruthy();
  });

  it("1C: the month chart, while its own read loads, says what it is loading", async () => {
    api.getDashboardInsights.mockImplementation(
      async (query: { range?: string }) =>
        isMonthsRead(query.range) ? new Promise(() => {}) : executiveAnswer(),
    );
    renderPage();
    await screen.findByRole("button", { name: /^Sales through GoGoCash/ });
    const chart = chartRegion("Sales through GoGoCash by month");
    expect(within(chart).getByRole("status")).toHaveTextContent(
      "Loading Sales through GoGoCash by month",
    );
    expect(within(chart).queryByRole("img")).toBeNull();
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
        include: "share",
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

  it("asks for This month, Last month and the month chart on Bangkok's date when the page opens", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // 01:00 on 01/11/2026 in Bangkok: still 31/10 on a UTC clock.
    vi.setSystemTime(new Date("2026-10-31T18:00:00.000Z"));
    try {
      renderPage();
      await screen.findByRole("button", { name: /^Sales through GoGoCash/ });
      await waitFor(() =>
        expect(rangesAsked()).toEqual(["30d", "custom:2026-06-01:2026-11-01"]),
      );

      // The clock is read once, when the page opens: a visit left open past
      // Bangkok's midnight (00:30 on 01/12) keeps asking for the same window.
      vi.setSystemTime(new Date("2026-11-30T17:30:00.000Z"));
      fireEvent.click(screen.getByRole("radio", { name: "This month" }));
      await waitFor(() =>
        expect(api.getDashboardInsights).toHaveBeenLastCalledWith({
          range: "custom:2026-11-01:2026-11-01",
          include: "share",
        }),
      );

      fireEvent.click(screen.getByRole("radio", { name: "Last month" }));
      await waitFor(() =>
        expect(api.getDashboardInsights).toHaveBeenLastCalledWith({
          range: "custom:2026-10-01:2026-10-31",
          include: "share",
        }),
      );
      expect(rangesAsked()).toEqual([
        "30d",
        "custom:2026-06-01:2026-11-01",
        "custom:2026-11-01:2026-11-01",
        "custom:2026-10-01:2026-10-31",
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("1C: loading shows grey blocks under the card names, and export is off", () => {
    api.getDashboardInsights.mockReturnValue(new Promise(() => {}));
    renderPage();
    expect(
      screen.getByText("Loading the numbers for the last 30 days."),
    ).toBeTruthy();
    expect(screen.getByText("Withdrawal fees kept")).toBeTruthy();
    // The cards' grey blocks are announced as loading, under their names.
    const cardsLoading = screen
      .getAllByRole("status")
      .find((node) => node.textContent?.includes("Withdrawal fees kept"));
    expect(cardsLoading?.textContent).toContain("Loading the numbers");
    // The grey cards keep the board's two rows of four on a 1920px window.
    expect(gridRowsAt(cardsLoading?.className ?? "", 1549, 8)).toEqual([4, 4]);
    expect(
      screen.getByRole("button", { name: "Export numbers (CSV)" }),
    ).toBeDisabled();
    // Every section is in place with grey blocks, under the title it will have.
    for (const name of ["Sales through GoGoCash by month", "By partner"]) {
      expect(
        screen.getByRole("region", { name }).parentElement?.className,
      ).toContain("grid-cols-[repeat(auto-fit,minmax(min(380px,100%),1fr))]");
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

  it("1D: a failed month read over a chart already loaded draws none of the old bars", async () => {
    // Open the page, leave it, and come back while the six months are still
    // cached: the month read runs again and fails.
    const client = newClient();
    const first = renderPage(client);
    await screen.findByRole("img", { name: /May 1,620,400/ });
    first.unmount();

    api.getDashboardInsights.mockImplementation(
      async (query: { range?: string }) => {
        if (!isMonthsRead(query.range)) return executiveAnswer();
        throw new Error("Your session has ended. Sign in again.");
      },
    );
    renderPage(client);
    // The cached bars may show while the read runs again; once it has
    // failed, the chart says so in their place.
    await waitFor(() =>
      expect(
        within(chartRegion("Sales through GoGoCash by month")).getByRole(
          "alert",
        ),
      ).toHaveTextContent("Could not load the month chart"),
    );
    const chart = chartRegion("Sales through GoGoCash by month");
    expect(within(chart).getByRole("alert")).toHaveTextContent(
      "Your session has ended. Sign in again.",
    );
    expect(within(chart).queryByRole("img")).toBeNull();
    expect(within(chart).queryByText("1,620,400")).toBeNull();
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

  it("a custom range (#4350): Apply asks for its Bangkok days with GoGoCash's share, says what loads, then names them, and no period reads as picked", async () => {
    let answer: ((value: unknown) => void) | undefined;
    api.getDashboardInsights.mockImplementation(
      async (query: { range?: string }) => {
        if (query.range === LONG_RANGE) {
          return new Promise((resolve) => {
            answer = resolve;
          });
        }
        if (isMonthsRead(query.range)) return monthsAnswer();
        return executiveAnswer();
      },
    );
    renderPage();
    await screen.findByRole("img", { name: /May 1,620,400/ });
    const sixMonths = rangesAsked().find(isMonthsRead);

    applyCustomRange(LONG_DAYS);
    await waitFor(() =>
      expect(api.getDashboardInsights).toHaveBeenLastCalledWith({
        range: LONG_RANGE,
        include: "share",
      }),
    );
    expect(
      screen.getByText("Loading the numbers for 15/09/2026 to 31/10/2026."),
    ).toBeTruthy();
    for (const radio of screen.getAllByRole("radio")) {
      expect(radio).toHaveAttribute("aria-checked", "false");
    }
    expect(
      screen.getByRole("button", {
        name: "Custom range, 15/09/2026 to 31/10/2026",
      }),
    ).toBeTruthy();

    answer?.(customAnswer(LONG_DAYS));
    expect(
      await screen.findByText(
        "15/09 to 31/10/2026, against the 47 days before. Pick a number to chart it.",
      ),
    ).toBeTruthy();
    // 47 days: by month, from the range's own read, never the six months to
    // today the windows chart.
    expect(
      await screen.findByRole("img", {
        name: "Sales through GoGoCash by month: Sep 1,240,160, Oct 1,240,159.",
      }),
    ).toBeTruthy();
    expect(
      within(chartRegion("Sales through GoGoCash by month")).getByText(
        "15/09/2026 to 31/10/2026. Amounts in THB.",
      ),
    ).toBeTruthy();
    expect(rangesAsked().filter((range) => range === sixMonths)).toHaveLength(
      1,
    );

    // 1G for the range: the file is named by its days.
    fireEvent.click(
      screen.getByRole("button", { name: "Export numbers (CSV)" }),
    );
    expect(api.downloadCsv).toHaveBeenCalledWith(
      "executive-overview-15-09-2026-to-31-10-2026.csv",
      expect.any(String),
    );
  });

  it("a custom range of a month or less charts every day of it, from its own read", async () => {
    answerCustomRanges();
    renderPage();
    await screen.findByRole("img", { name: /May 1,620,400/ });

    applyCustomRange(SHORT_DAYS);
    expect(
      await screen.findByRole("img", {
        name: "Sales through GoGoCash by day: 06/10 0, 07/10 0, 08/10 0, 09/10 0, 10/10 0, 11/10 0, 12/10 0, 13/10 0, 14/10 80,000, 15/10 76,000.",
      }),
    ).toBeTruthy();
    expect(
      within(chartRegion("Sales through GoGoCash by day")).getByText(
        "06/10/2026 to 15/10/2026. Amounts in THB.",
      ),
    ).toBeTruthy();
    expect(api.getDashboardInsights).toHaveBeenLastCalledWith({
      range: SHORT_RANGE,
      include: "share",
    });
  });

  it("picking a period after a custom range shows that period again, even the one picked before it", async () => {
    answerCustomRanges();
    renderPage();
    await screen.findByRole("img", { name: /May 1,620,400/ });
    applyCustomRange(LONG_DAYS);
    await screen.findByText(
      "15/09 to 31/10/2026, against the 47 days before. Pick a number to chart it.",
    );

    fireEvent.click(screen.getByRole("radio", { name: "30D" }));
    expect(
      await screen.findByText(
        "16/09 to 15/10/2026, against the same dates one period earlier. Pick a number to chart it.",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("radio", { name: "30D" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(screen.getByRole("button", { name: "Custom range" })).toBeTruthy();
    expect(
      await screen.findByRole("img", { name: /May 1,620,400/ }),
    ).toBeTruthy();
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
    // The cards that did not load keep two rows of four on a 1920px window.
    const notLoaded = screen
      .getAllByText("Not loaded")[0]
      .closest("[data-card]")?.parentElement?.className;
    expect(gridRowsAt(notLoaded ?? "", 1549, 8)).toEqual([4, 4]);
    // Each card keeps its name over the kit's dash, never a number.
    for (const label of [
      "Sales through GoGoCash",
      "Commission from partners",
      "Conversions",
      "Approved by partners",
      "Members",
      "New members",
      "Live brands",
      "Withdrawal fees kept",
    ]) {
      expect(cardText(label)).toBe(`${label}—Not loaded`);
    }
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
  });

  it("asks for GoGoCash's share on every period but All, and never for the month chart", async () => {
    renderPage();
    await screen.findByRole("button", { name: /^Sales through GoGoCash/ });
    for (const name of ["7D", "90D", "This month", "Last month", "All"]) {
      fireEvent.click(screen.getByRole("radio", { name }));
      await waitFor(() =>
        expect(screen.getByRole("radio", { name })).toHaveAttribute(
          "aria-checked",
          "true",
        ),
      );
    }
    await waitFor(() => expect(rangesAsked()).toContain("all"));
    const asked = api.getDashboardInsights.mock.calls.map(
      ([query]) => query as { range: string; include?: string },
    );
    for (const query of asked) {
      // The share read runs out of its 3 s bound on All, and the month
      // chart never draws it: neither asks for it.
      const wanted =
        query.range === "all" || isMonthsRead(query.range)
          ? undefined
          : "share";
      expect([query.range, query.include]).toEqual([query.range, wanted]);
    }
    expect(asked.map((query) => query.range)).toEqual(
      expect.arrayContaining(["30d", "7d", "90d", "all"]),
    );
  });

  it("draws member cashback and GoGoCash's share per currency, never added or converted", async () => {
    api.getDashboardInsights.mockImplementation(
      async (query: { range?: string }) =>
        isMonthsRead(query.range)
          ? monthsAnswer()
          : executiveAnswer({ currencyBreakdown: [THB_NOW, USD_NOW] }),
    );
    renderPage();
    await screen.findByRole("button", { name: /^Sales through GoGoCash/ });
    const commission = cardFor("Commission from partners");
    expect(commission.textContent).toContain(
      "Cashback to members67,488.75 THB42.87 USD",
    );
    expect(commission.textContent).toContain(
      "GoGoCash's share28,923.75 THB18.38 USD",
    );
    // A figure the server sent is in the card's ink, never greyed.
    expect(within(commission).getByText("67,488.75 THB")).toHaveClass(
      "text-ggc-ink",
    );
    expect(within(commission).getByText("18.38 USD")).not.toHaveClass(
      "text-ggc-ink-faint",
    );
    // The figures sit on the card's right, one line per currency, also
    // when a narrow card puts them under the part's name.
    expect(
      within(commission).getByText("67,488.75 THB").parentElement,
    ).toHaveClass("ml-auto", "flex-col", "items-end");
  });

  it("1E: a share the server answers as unavailable reads Not available yet, never 0", async () => {
    const { memberCashback: _c, gogocashShare: _s, ...thb } = THB_NOW;
    const { memberCashback: _uc, gogocashShare: _us, ...usd } = USD_NOW;
    api.getDashboardInsights.mockImplementation(
      async (query: { range?: string }) =>
        isMonthsRead(query.range)
          ? monthsAnswer()
          : executiveAnswer({ currencyBreakdown: [thb] }),
    );
    renderPage();
    await screen.findByRole("button", { name: /^Sales through GoGoCash/ });
    const commission = cardFor("Commission from partners");
    expect(commission.textContent).toContain(
      "Cashback to membersNot available yetGoGoCash's shareNot available yet",
    );
    expect(commission.textContent).not.toMatch(/Cashback to members0/);
    for (const node of within(commission).getAllByText("Not available yet")) {
      expect(node).toHaveClass("text-ggc-ink-muted");
    }
    cleanup();

    // One currency's sums did not add up: that currency alone says so.
    api.getDashboardInsights.mockImplementation(
      async (query: { range?: string }) =>
        isMonthsRead(query.range)
          ? monthsAnswer()
          : executiveAnswer({ currencyBreakdown: [THB_NOW, usd] }),
    );
    renderPage();
    await screen.findByRole("button", { name: /^Sales through GoGoCash/ });
    expect(cardText("Commission from partners")).toContain(
      "Cashback to members67,488.75 THBNot available yet (USD)GoGoCash's share28,923.75 THBNot available yet (USD)",
    );
    // Said in the muted ink, never greyed as a part that waits.
    const missing = within(cardFor("Commission from partners")).getAllByText(
      "Not available yet (USD)",
    );
    expect(missing).toHaveLength(2);
    for (const node of missing) {
      expect(node).toHaveClass("text-ggc-ink-muted");
      expect(node).not.toHaveClass("text-ggc-ink-faint");
    }
  });

  it("on All the commission's parts wait on the server, greyed: the page does not ask for the share there", async () => {
    api.getDashboardInsights.mockImplementation(
      async (query: { range?: string }) =>
        isMonthsRead(query.range)
          ? monthsAnswer()
          : executiveAnswer(query.range === "all" ? { range: "all" } : {}),
    );
    renderPage();
    await screen.findByRole("button", { name: /^Sales through GoGoCash/ });
    fireEvent.click(screen.getByRole("radio", { name: "All" }));
    await screen.findByText(/^All time, to /);
    const commission = cardFor("Commission from partners");
    expect(commission.textContent).toContain(
      "Cashback to membersWaiting on the serverGoGoCash's shareWaiting on the server",
    );
    const parts = within(commission).getAllByText("Waiting on the server");
    expect(parts).toHaveLength(2);
    for (const part of parts) expect(part).toHaveClass("text-ggc-ink-faint");
  });

  it("a time the server sends that is no date is left out of the subtitle, as page 7 does, never 'Updated —.'", async () => {
    api.getDashboardInsights.mockImplementation(
      async (query: { range?: string }) =>
        isMonthsRead(query.range)
          ? monthsAnswer()
          : executiveAnswer({ lastUpdated: "not a date" }),
    );
    renderPage();
    await screen.findByRole("button", { name: /^Sales through GoGoCash/ });
    expect(
      screen.getByText(
        "How the business did over a period: sales, money paid back, members and risks.",
      ),
    ).toBeTruthy();
    expect(document.body.textContent).not.toContain("Updated");
  });

  it("with no risks and no time from the server, the risks say none, never 'Last checked —.'", async () => {
    api.getDashboardInsights.mockImplementation(
      async (query: { range?: string }) =>
        isMonthsRead(query.range)
          ? monthsAnswer()
          : { ...noSalesAnswer(), lastUpdated: undefined },
    );
    renderPage();
    expect(await screen.findByText("No risks right now")).toBeTruthy();
    const risks = screen.getByRole("region", { name: "Risks to look at" });
    expect(risks.textContent).not.toContain("Last checked");
    expect(risks.textContent).not.toContain("—");
    expect(document.body.textContent).not.toContain("Updated");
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
      // No Change cell: the server sends no brand change (#5807 review round
      // 1, F1).
    ).toEqual(["806,104.00 THB", "32.5% of THB sales", "30,580.00 THB", "412"]);
  });

  it("D22 with no sale: each currency keeps its line, and the card still says No sales", async () => {
    const base = noSalesAnswer();
    api.getDashboardInsights.mockResolvedValue({
      ...base,
      currencyBreakdown: [
        { currency: "THB", conversions: 0, gmv: 0, payout: 0 },
        { currency: "USD", conversions: 0, gmv: 0, payout: 0 },
      ],
      // Both currencies had sales the week before.
      priorCurrencyBreakdown: [THB_BEFORE, USD_BEFORE],
    });
    renderPage();
    await screen.findByRole("button", { name: /^Sales through GoGoCash/ });
    for (const label of [
      "Sales through GoGoCash",
      "Commission from partners",
    ]) {
      const text = cardText(label);
      expect(text).toContain("0.00THB");
      // One note for the card, after its last currency line.
      expect(text).toContain("0.00USDNo sales");
      expect(text).not.toMatch(/Up|Down|No change/);
    }
  });

  it("a brand whose sales are all still pending in two other currencies draws its row once, with no repeated key", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const answer = executiveAnswer();
    const [shopee, ...rest] = answer.topOffers;
    api.getDashboardInsights.mockResolvedValue({
      ...answer,
      topOffers: [
        {
          ...shopee,
          offerName: "Pending Only",
          moneyByCurrency: [
            // Neither currency has sales on the page, so both shares are
            // empty and print the same words.
            { currency: "MYR", conversions: 2, gmv: 0, payout: 0 },
            { currency: "SGD", conversions: 1, gmv: 0, payout: 0 },
          ],
        },
        // Fewer than five brands, so the one with no sales yet is listed.
        ...rest.slice(0, 2),
      ],
    });
    try {
      renderPage();
      const brands = await screen.findByRole("region", {
        name: "Top brands by sales",
      });
      expect(within(brands).getAllByText("Pending Only")).toHaveLength(1);
      const keyWarnings = errors.mock.calls.filter((call) =>
        call.some((part) => String(part).includes("same key")),
      );
      expect(keyWarnings).toEqual([]);
    } finally {
      errors.mockRestore();
    }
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

  it("1A: a change or a trend line the server has nothing for yet is not drawn at all (#5705, no placeholder noise)", async () => {
    renderPage();
    await screen.findByRole("button", { name: /^Sales through GoGoCash/ });
    expect(cardText("Approved by partners")).toBe("Approved by partners62.4%");
    expect(cardText("Members")).toBe("Members18,240Up 1.7%");
    expect(cardText("Live brands")).toBe("Live brands204of 633Right now");
    expect(cardText("Withdrawal fees kept")).toBe(
      "Withdrawal fees kept6,240.00THBAll time",
    );
    for (const label of [
      "Approved by partners",
      "Members",
      "Live brands",
      "Withdrawal fees kept",
    ]) {
      const card = cardFor(label);
      expect(card.querySelector("polyline, svg line")).toBeNull();
      expect(card.textContent).not.toContain("Waiting on the server");
    }
    expect(screen.queryByText(/Trend line · Waiting/)).toBeNull();
    expect(screen.queryByText(/Change · Waiting/)).toBeNull();
    // A card with its own series draws its line, and nothing waits on it.
    for (const label of [
      "Sales through GoGoCash",
      "Conversions",
      "New members",
    ]) {
      expect(cardText(label)).not.toContain("Waiting on the server");
    }
    // The commission's parts come from the server on 30D: nothing waits.
    expect(cardText("Commission from partners")).not.toContain(
      "Waiting on the server",
    );
  });

  it("D22: a money card in another currency draws no THB trend line under it: the line waits on the server", async () => {
    const myr = { currency: "MYR", conversions: 40, gmv: 5000, payout: 250 };
    api.getDashboardInsights.mockImplementation(
      async (query: { range?: string }) =>
        isMonthsRead(query.range)
          ? monthsAnswer()
          : executiveAnswer({
              currencyBreakdown: [myr],
              priorCurrencyBreakdown: [{ ...myr, gmv: 4000, payout: 200 }],
            }),
    );
    renderPage();
    await screen.findByRole("button", { name: /^Sales through GoGoCash/ });
    expect(cardText("Sales through GoGoCash")).toBe(
      "Sales through GoGoCash5,000.00MYRUp 25.0%",
    );
    expect(cardText("Commission from partners")).toContain(`250.00MYRUp 25.0%`);
    for (const label of [
      "Sales through GoGoCash",
      "Commission from partners",
    ]) {
      const money = cardFor(label);
      // Never the THB series' line of zeros drawn as if it were MYR's.
      expect(money.querySelector("polyline")).toBeNull();
      expect(money.querySelector("svg line")).toBeNull();
      expect(money.textContent).not.toContain("Waiting on the server");
    }
    // Conversions count every currency: their line is drawn.
    expect(cardFor("Conversions").querySelector("polyline")).toBeTruthy();
  });

  it("a card with no series to draw shows no trend line and no placeholder (#5705)", async () => {
    const answer = executiveAnswer();
    api.getDashboardInsights.mockImplementation(
      async (query: { range?: string }) =>
        isMonthsRead(query.range)
          ? monthsAnswer()
          : {
              ...answer,
              // No daily series and no registrations from the server.
              statistics: { ...answer.statistics, day: undefined },
              growth: undefined,
            },
    );
    renderPage();
    await screen.findByRole("button", { name: /^Sales through GoGoCash/ });
    for (const label of [
      "Sales through GoGoCash",
      "Commission from partners",
      "Conversions",
      "Approved by partners",
      "Members",
      "New members",
      "Live brands",
      "Withdrawal fees kept",
    ]) {
      const node = cardFor(label);
      expect([
        label,
        node.querySelector("polyline, svg line") !== null,
      ]).toEqual([label, false]);
      expect(cardText(label)).not.toContain("Trend line");
    }
  });

  it("draws a trend line oldest on the left: a rising series ends higher on the right", async () => {
    const answer = executiveAnswer();
    api.getDashboardInsights.mockImplementation(
      async (query: { range?: string }) =>
        isMonthsRead(query.range)
          ? monthsAnswer()
          : executiveAnswer({
              statistics: {
                ...answer.statistics,
                day: {
                  description: "",
                  categories: ["2026-09-16", "2026-10-15"],
                  series: [
                    { name: "Conversions", data: [1, 9] },
                    { name: "Sale Amount", data: [100, 900] },
                    { name: "Estimated Earnings", data: [10, 90] },
                  ],
                },
              } as typeof answer.statistics,
            }),
    );
    renderPage();
    const sales = await screen.findByRole("button", {
      name: /^Sales through GoGoCash/,
    });
    const points = (
      sales.querySelector("polyline")?.getAttribute("points") ?? ""
    )
      .split(" ")
      .map((point) => point.split(",").map(Number));
    expect(points).toHaveLength(30);
    const [firstX, firstY] = points[0];
    const [lastX, lastY] = points[points.length - 1];
    // The window's first day on the left edge, its last on the right.
    expect([firstX, lastX]).toEqual([0, 120]);
    // On screen, higher is a smaller y. The window's first day (100, with
    // the quiet days between at 0, the bottom) sits low on the left; its
    // last day (900, the highest) at the top on the right.
    expect([firstY, lastY]).toEqual([26.9, 2]);
    expect(firstY).toBeGreaterThan(lastY);
  });

  it("draws No change in the faint ink with a level arrow, never as a rise or a fall", async () => {
    const answer = executiveAnswer();
    api.getDashboardInsights.mockImplementation(
      async (query: { range?: string }) =>
        isMonthsRead(query.range)
          ? monthsAnswer()
          : executiveAnswer({
              kpis: {
                ...answer.kpis,
                prior: {
                  ...(answer.kpis.prior as NonNullable<
                    typeof answer.kpis.prior
                  >),
                  gogocashUsers: 18240,
                },
              },
            }),
    );
    renderPage();
    await screen.findByRole("button", { name: /^Sales through GoGoCash/ });
    const flat = within(cardFor("Members")).getByText("No change");
    expect(flat).toHaveClass("text-ggc-ink-faint");
    expect(flat).not.toHaveClass("text-ggc-accent-strong");
    expect(flat).not.toHaveClass("text-ggc-danger");
  });

  it("a window of one day draws no line and says it has one day so far, never that it waits on the server", async () => {
    const answer = executiveAnswer();
    const oneDay = executiveAnswer({
      lastUpdated: "2026-11-01T03:00:00.000Z",
      period: {
        from: "2026-10-31T17:00:00.000Z",
        to: "2026-11-01T16:59:59.999Z",
      },
      statistics: {
        ...answer.statistics,
        day: {
          description: "",
          categories: ["2026-11-01"],
          series: [
            { name: "Conversions", data: [3] },
            { name: "Sale Amount", data: [500] },
            { name: "Estimated Earnings", data: [20] },
          ],
        },
      } as typeof answer.statistics,
      growth: {
        ...(answer.growth as NonNullable<typeof answer.growth>),
        registrations: [{ date: "2026-11-01", users: 2 }],
      },
    });
    api.getDashboardInsights.mockImplementation(
      async (query: { range?: string }) =>
        isMonthsRead(query.range)
          ? monthsAnswer()
          : query.range?.startsWith("custom:")
            ? oneDay
            : executiveAnswer(),
    );
    renderPage();
    await screen.findByRole("button", { name: /^Sales through GoGoCash/ });
    fireEvent.click(screen.getByRole("radio", { name: "This month" }));
    await screen.findAllByText(/^01\/11\/2026/);
    const words = "Trend line · One day so far";
    for (const label of [
      "Sales through GoGoCash",
      "Commission from partners",
      "Conversions",
      "New members",
    ]) {
      const node = cardFor(label);
      expect([label, node.querySelector("polyline")]).toEqual([label, null]);
      // Neutral words in the muted ink: the server is missing nothing.
      expect(within(node).getByText(words)).toHaveClass("text-ggc-ink-muted");
      expect(cardText(label)).not.toContain(
        "Trend line · Waiting on the server",
      );
    }
    // A card with no series on the server draws nothing about it.
    expect(cardText("Members")).not.toContain("Trend line");
    expect(cardText("Members")).not.toContain(words);
  });

  it("a flat trend line is drawn level, never with points that are no number", async () => {
    const answer = executiveAnswer();
    const day = answer.statistics?.day;
    if (!day) throw new Error("the sample has no daily bundle");
    api.getDashboardInsights.mockImplementation(
      async (query: { range?: string }) => {
        if (isMonthsRead(query.range)) return monthsAnswer();
        // Two days with no sale: every day of the window is 0.
        return executiveAnswer({
          statistics: {
            ...answer.statistics,
            day: {
              ...day,
              series: day.series.map((series) =>
                series.name === "Sale Amount"
                  ? { ...series, data: [0, 0] }
                  : series,
              ),
            },
          } as typeof answer.statistics,
        });
      },
    );
    renderPage();
    const sales = await screen.findByRole("button", {
      name: /^Sales through GoGoCash/,
    });
    const points = sales.querySelector("polyline")?.getAttribute("points");
    expect(points).toBeTruthy();
    expect(points).not.toContain("NaN");
    const heights = new Set(
      (points ?? "").split(" ").map((point) => point.split(",")[1]),
    );
    expect([...heights]).toEqual(["30.0"]);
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
    expect(cardText("Members")).toBe("Members18,240Right now");
    expect(cardText("Members")).not.toMatch(/Up|Down/);

    fireEvent.click(
      screen.getByRole("button", { name: "Export numbers (CSV)" }),
    );
    const [, csv] = api.downloadCsv.mock.calls[0] as [string, string];
    // The file says what the page says: no change the server cannot give
    // (#5807 review round 1, L5).
    expect(csv.split("\r\n")).toContain("Scorecard,Members,18240,,Right now");
    expect(csv).not.toContain("Change · Waiting on the server");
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

    // The week before had sales, yet no card claims a fall from them.
    expect(cardText("Sales through GoGoCash")).toContain("0.00THBNo sales");
    expect(cardText("Commission from partners")).toContain("0.00THBNo sales");
    expect(cardText("Conversions")).toContain("0No sales");
    for (const label of [
      "Sales through GoGoCash",
      "Commission from partners",
      "Conversions",
    ]) {
      expect(cardText(label)).not.toMatch(/Up|Down|No change/);
    }
    // The commission's parts have nothing to split, and each says so in the
    // muted ink, never greyed as a part that waits on the server.
    const commission = cardFor("Commission from partners");
    for (const part of ["Cashback to members", "GoGoCash's share"]) {
      const said = within(commission).getByText(part).nextElementSibling;
      expect(said?.textContent).toBe("No sales");
      expect(said).toHaveClass("text-ggc-ink-muted");
      expect(said).not.toHaveClass("text-ggc-ink-faint");
    }
    expect(cardText("Approved by partners")).toContain(
      "—No conversions to rate",
    );
    expect(
      screen.getByRole("heading", { name: "Sales through GoGoCash by day" }),
    ).toBeTruthy();
    expect(
      screen.getByText("No partner sent a sale between 02/10 and 08/10/2026."),
    ).toBeTruthy();
    expect(
      screen.getByText("Pick a longer period to see where sales came from."),
    ).toBeTruthy();
    expect(screen.getByText("No brand had sales in this period")).toBeTruthy();
    // With no brand listed there is nothing to rank or open.
    const brands = screen.getByRole("region", { name: "Top brands by sales" });
    expect(within(brands).queryByText(/^Ranked by/)).toBeNull();
    expect(within(brands).queryByRole("link")).toBeNull();
    expect(screen.getByText("No risks right now")).toBeTruthy();
    expect(screen.getByText("Last checked 08/10/2026 · 12:00.")).toBeTruthy();
    // No count pill over no risks: never "0 active".
    const risks = screen.getByRole("region", { name: "Risks to look at" });
    expect(within(risks).queryByText(/active$/)).toBeNull();
  });

  it("a viewer a zone east of Bangkok reads and exports the window on Bangkok days", async () => {
    const saved = process.env.TZ;
    process.env.TZ = "Asia/Shanghai";
    try {
      api.getDashboardInsights.mockImplementation(
        async (query: { range?: string }) =>
          isMonthsRead(query.range)
            ? monthsAnswer()
            : executiveAnswer({
                // 30D as the API cuts it at 23:30 on 01/11 in Bangkok
                // (#5540): from 00:00 on 03/10. In Shanghai it is already
                // 00:30 on 02/11.
                lastUpdated: "2026-11-01T16:30:00.000Z",
                period: {
                  from: "2026-10-02T17:00:00.000Z",
                  to: "2026-11-01T16:30:00.000Z",
                },
              }),
      );
      renderPage();
      // 30D, the period the page opens on.
      expect(
        await screen.findByText(
          "03/10 to 01/11/2026, against the same dates one period earlier. Pick a number to chart it.",
        ),
      ).toBeTruthy();
      fireEvent.click(
        screen.getByRole("button", { name: "Export numbers (CSV)" }),
      );
      // Made at 16:30 UTC: 23:30 on 01/11 in Bangkok, never the viewer's
      // 00:30 on 02/11.
      expect(document.body.textContent).toContain(
        "Updated 01/11/2026 · 23:30.",
      );
      const [name, csv] = api.downloadCsv.mock.calls[0] as [string, string];
      expect(name).toBe("executive-overview-03-10-2026-to-01-11-2026.csv");
      expect(csv.split("\r\n")[1]).toBe("Period,03/10/2026 to 01/11/2026,,,");
    } finally {
      if (saved === undefined) delete process.env.TZ;
      else process.env.TZ = saved;
    }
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
    // The UTF-8 byte-order mark first, once, so a spreadsheet reads the
    // file's "·" and a Thai or Vietnamese name as written.
    expect(
      csv.startsWith("\uFEFFSection,Item,Value,Unit,Change or note\r\n"),
    ).toBe(true);
    expect(csv.indexOf("\uFEFF", 1)).toBe(-1);
    // No "Change · Waiting on the server": the page draws no such line, so
    // the file has none either (#5807 review round 1, L5).
    expect(csv.split("\r\n")).toContain(
      "Scorecard,Approved by partners,62.4%,,",
    );
    expect(csv).not.toContain("Change · Waiting on the server");
    expect(csv).toContain("Scorecard,Sales through GoGoCash,1520.40,USD,");
    // The file holds the scorecard, By partner and Top brands, from the
    // page's own read.
    const lines = csv.split("\r\n");
    expect(lines).toContain(
      "By partner,Involve Asia,1364176.00,THB,55% of THB sales",
    );
    expect(lines).toContain("By partner,Total,1520.40,USD,");
    expect(lines).toContain(
      "Top brands by sales,Shopee TH: sales,806104.00,THB,32.5% of THB sales",
    );
    expect(lines).toContain("Top brands by sales,Shopee TH: conversions,412,,");
    expect(await screen.findByText("Numbers exported")).toBeTruthy();
    expect(screen.getByText(`${name} is in your downloads.`)).toBeTruthy();
  });

  it("1G on All: the file and its Period line say all time, never 01/01/1970", async () => {
    const allTime = executiveAnswer({
      range: "all",
      period: {
        from: "1970-01-01T00:00:00.000Z",
        to: "2026-10-15T05:00:00.000Z",
      },
    });
    api.getDashboardInsights.mockImplementation(
      async (query: { range?: string }) => {
        if (isMonthsRead(query.range)) return monthsAnswer();
        return query.range === "all" ? allTime : executiveAnswer();
      },
    );
    renderPage();
    await screen.findByRole("button", { name: /^Sales through GoGoCash/ });
    fireEvent.click(screen.getByRole("radio", { name: "All" }));
    expect(
      await screen.findByText(
        "All time, to 15/10/2026. Pick a number to chart it.",
      ),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Export numbers (CSV)" }),
    );

    expect(api.downloadCsv).toHaveBeenCalledTimes(1);
    const [name, csv] = api.downloadCsv.mock.calls[0] as [string, string];
    expect(name).toBe("executive-overview-all-time-to-15-10-2026.csv");
    expect(csv.split("\r\n")[1]).toBe('Period,"All time, to 15/10/2026",,,');
    expect(csv).not.toContain("1970");
    expect(
      await screen.findByText(`${name} is in your downloads.`),
    ).toBeTruthy();
  });

  it("the brand table draws no Change column, on a window with one before it or on All: the server sends no brand change yet (#5807 review round 1, F1)", async () => {
    const brandsRegion = () =>
      screen.getByRole("region", { name: "Top brands by sales" });
    const headers = () =>
      within(brandsRegion())
        .getAllByRole("columnheader")
        .map((cell) => cell.textContent);
    api.getDashboardInsights.mockImplementation(
      async (query: { range?: string }) => {
        if (isMonthsRead(query.range)) return monthsAnswer();
        return query.range === "all"
          ? executiveAnswer({ range: "all" })
          : executiveAnswer();
      },
    );
    renderPage();
    await screen.findByRole("region", { name: "Top brands by sales" });
    const columns = [
      "Brand",
      "Sales",
      "Share of sales",
      "Commission",
      "Conversions",
    ];
    expect(within(brandsRegion()).getAllByRole("row")).toHaveLength(6);
    expect(headers()).toEqual(columns);
    expect(brandsRegion().textContent).not.toContain("Waiting on the server");
    fireEvent.click(screen.getByRole("radio", { name: "All" }));
    await screen.findByText(/^All time, to /);
    expect(headers()).toEqual(columns);
    expect(brandsRegion().textContent).not.toContain("Waiting on the server");
    expect(brandsRegion().textContent).not.toContain("All time");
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

  it("draws the kit's 36px Custom range after the six periods and before Export (#4350), with no footnote; Escape closes its boxes and focus returns to it", async () => {
    renderPage();
    await screen.findByRole("button", { name: /^Sales through GoGoCash/ });
    const button = screen.getByRole("button", { name: "Custom range" });
    expect(button).toBeEnabled();
    expect(button.className).toContain("h-9");
    const periods = screen.getByRole("radiogroup", { name: "Period" });
    const exportButton = screen.getByRole("button", {
      name: "Export numbers (CSV)",
    });
    expect(
      periods.compareDocumentPosition(button) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      button.compareDocumentPosition(exportButton) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.queryByText(/period picker/)).toBeNull();

    const user = userEvent.setup();
    await user.click(button);
    expect(screen.getByLabelText("From")).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("group", { name: "Custom range" })).toBeNull();
    expect(button).toHaveFocus();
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
    // The period, never "Loading the numbers" for a read that never starts.
    expect(screen.getByText("The last 30 days.")).toBeTruthy();
    expect(screen.queryByText(/^Loading the numbers/)).toBeNull();
    // Nor any section's grey blocks: nothing is on its way.
    expect(
      screen
        .queryAllByRole("status")
        .filter((node) => /Loading/.test(node.textContent ?? "")),
    ).toEqual([]);
    for (const name of [
      "Sales through GoGoCash by month",
      "By partner",
      "Top brands by sales",
      "Risks to look at",
    ]) {
      expect(screen.queryByRole("heading", { name })).toBeNull();
    }
  });

  it("1C: the chart's grey blocks keep the title of the picked card, when the period changes and while the month chart loads", async () => {
    let holdMonths = false;
    api.getDashboardInsights.mockImplementation(
      async (query: { range?: string }) => {
        if (isMonthsRead(query.range)) {
          return holdMonths ? new Promise(() => {}) : monthsAnswer();
        }
        // 90D's read never answers: the page stays loading on it.
        if (query.range === "90d") return new Promise(() => {});
        return query.range === "7d" ? noSalesAnswer() : executiveAnswer();
      },
    );
    const client = newClient();
    const view = renderPage(client);
    fireEvent.click(
      await screen.findByRole("button", { name: /^Conversions/ }),
    );
    expect(
      screen.getByRole("heading", { name: "Conversions by month" }),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("radio", { name: "90D" }));
    const loading = await screen.findByRole("region", {
      name: "Conversions by month",
    });
    expect(within(loading).getByRole("status")).toBeTruthy();
    expect(screen.queryByText(/^Sales through GoGoCash by/)).toBeNull();
    view.unmount();

    // The month chart's own read, while it loads with Conversions picked.
    holdMonths = true;
    renderPage(newClient());
    fireEvent.click(
      await screen.findByRole("button", { name: /^Conversions/ }),
    );
    const chart = chartRegion("Conversions by month");
    expect(within(chart).getByRole("status")).toHaveTextContent(
      "Loading Conversions by month",
    );
  });

  it("1D: the month chart's error keeps the title of the picked card", async () => {
    api.getDashboardInsights.mockImplementation(
      async (query: { range?: string }) => {
        if (isMonthsRead(query.range)) {
          throw new Error("The server did not answer.");
        }
        return executiveAnswer();
      },
    );
    renderPage();
    fireEvent.click(
      await screen.findByRole("button", { name: /^New members/ }),
    );
    const chart = chartRegion("New members by month");
    expect(await within(chart).findByRole("alert")).toHaveTextContent(
      "Could not load the month chart",
    );
    expect(screen.queryByText(/^Sales through GoGoCash by/)).toBeNull();
  });

  it("1A: the risks say when they are checked, and count the active ones in the warning tone", async () => {
    renderPage();
    const risks = await screen.findByRole("region", {
      name: "Risks to look at",
    });
    expect(
      within(risks).getByText("Checked each time these numbers load."),
    ).toBeTruthy();
    const pill = within(risks).getByText("4 active");
    expect(pill).toHaveClass("bg-ggc-warning-soft", "text-ggc-warning");
  });

  it("prints the pending withdrawals' total in the guide's money format, never as the server words it", async () => {
    const answer = executiveAnswer();
    api.getDashboardInsights.mockImplementation(
      async (query: { range?: string }) =>
        isMonthsRead(query.range)
          ? monthsAnswer()
          : {
              ...answer,
              alerts: [
                {
                  id: "withdraw-pending",
                  severity: "medium",
                  category: "withdrawals",
                  title: "Withdrawal queue needs attention",
                  body: "3 pending request(s) (1,234.5 total).",
                  href: "/withdraw?status=pending",
                },
              ],
            },
    );
    renderPage();
    const risks = await screen.findByRole("region", {
      name: "Risks to look at",
    });
    expect(
      within(risks).getByText("3 pending request(s) (1,234.50 THB total)."),
    ).toBeTruthy();
    expect(risks.textContent).not.toContain("1,234.5 total");
  });
});

describe("ExecutiveOverview below 768px (#5707 S12)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("draws Top brands as one card per brand under the section's h2, every column a fact and no More details (#5807 review round 1, F1)", async () => {
    stubViewportWidth(PHONE_WIDTH);
    renderPage();
    const region = await screen.findByRole("region", {
      name: "Top brands by sales",
    });
    expect(within(region).queryByRole("table")).toBeNull();
    const list = within(region).getByRole("list", {
      name: "Top brands by sales",
    });
    const shopee = stackedCard(list, "Brand Shopee TH");
    expect(shopee.heading.tagName).toBe("H3");
    expect(shopee.fact("sales").textContent).toMatch(/THB/);
    expect(shopee.fact("share").textContent).toMatch(/%/);
    expect(shopee.fact("commission").textContent).toMatch(/THB/);
    expect(shopee.fact("conversions").textContent).toMatch(/^\d/);
    // The server sends no brand change, so there is no column to fold away:
    // no More details control that would open a placeholder alone.
    expect(() => shopee.fact("change")).toThrow();
    expect(shopee.card.textContent).not.toContain("Waiting on the server");
    expect(shopee.card.textContent).not.toContain("More details");
    expect(moreDetailsColumns(shopee.card)).toEqual([]);
  });

  it("tells two offers with one shop name apart, with nothing under More details (review round 1, L1 and L3; #5807 review round 1, F1)", async () => {
    stubViewportWidth(PHONE_WIDTH);
    const base = executiveAnswer();
    const [shopee] = base.topOffers;
    api.getDashboardInsights.mockImplementation(
      async (query: { range?: string }) =>
        isMonthsRead(query.range)
          ? monthsAnswer()
          : {
              ...base,
              topOffers: [shopee, { ...shopee, offerId: 9, merchantId: 9 }],
            },
    );
    renderPage();
    const region = await screen.findByRole("region", {
      name: "Top brands by sales",
    });
    const list = await within(region).findByRole("list", {
      name: "Top brands by sales",
    });
    const cards = within(list).getAllByRole("listitem");
    expect(cards.map((item) => cardParts(item).heading.textContent)).toEqual([
      "Brand Shopee TH, involve offer 1",
      "Brand Shopee TH, involve offer 9",
    ]);
    // The Brand column holds only the name (and its logo), so the card leaves
    // it off, and every other column is a fact: nothing is folded away.
    for (const card of cards) {
      expect(moreDetailsColumns(card)).toEqual([]);
    }
  });

  it("keeps the table from 768px", async () => {
    stubViewportWidth(768);
    renderPage();
    const region = await screen.findByRole("region", {
      name: "Top brands by sales",
    });
    expect(
      within(region).getByRole("table", { name: "Top brands by sales" }),
    ).toBeTruthy();
  });
});

describe("ExecutiveOverview: read only for every role", () => {
  it("viewer analyst@gogocash.co: the page loads with no edit or decision control", async () => {
    renderPage();
    await screen.findByRole("button", { name: /^Sales through GoGoCash/ });
    // Read controls only: Export, the cards that chart a number, and the
    // Custom range, which only picks the days the page reads (#4350).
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

  it("names the scorecard, the Period toggle and the brand table, and keeps the partner and brand tiles out of what is read aloud", async () => {
    const answer = executiveAnswer();
    const [shopee, ...rest] = answer.topOffers;
    api.getDashboardInsights.mockImplementation(
      async (query: { range?: string }) =>
        isMonthsRead(query.range)
          ? monthsAnswer()
          : {
              ...answer,
              topOffers: [
                { ...shopee, logoUrl: "https://cdn.example.com/shopee.png" },
                ...rest,
              ],
            },
    );
    renderPage();
    await screen.findByRole("button", { name: /^Sales through GoGoCash/ });
    const scorecard = screen.getByRole("region", { name: "Scorecard" });
    expect(
      within(scorecard).getByRole("radiogroup", { name: "Period" }),
    ).toBeTruthy();
    const brands = screen.getByRole("region", { name: "Top brands by sales" });
    expect(
      within(brands).getByRole("table", { name: "Top brands by sales" }),
    ).toBeTruthy();
    // The name beside each tile is what is read; the tile is decoration.
    const partners = screen.getByRole("region", { name: "By partner" });
    expect(within(partners).getByText("IA")).toHaveAttribute(
      "aria-hidden",
      "true",
    );
    expect(within(brands).getByText("L")).toHaveAttribute(
      "aria-hidden",
      "true",
    );
    const logo = brands.querySelector("img");
    expect(logo).toHaveAttribute("alt", "");
    expect(logo?.closest('[aria-hidden="true"]')).toBeTruthy();
  });

  it("the six periods sit in the row of controls, with no box around them that scrolls or clips", async () => {
    renderPage();
    await screen.findByRole("button", { name: /^Sales through GoGoCash/ });
    const toggle = screen.getByRole("radiogroup", { name: "Period" });
    expect(within(toggle).getAllByRole("radio")).toHaveLength(6);
    // The kit's toggle wraps its options to a second row on a narrow screen
    // and never scrolls sideways (#4350, pinned in RangeToggle.test.tsx;
    // founder, 4 Nov 2026). A scrolling box around it would hide options
    // again, and a clipping one cuts every option's focus ring, which runs
    // outside the track (measured in Chrome, #4274 cleanup review). So
    // nothing from the toggle's row up to the Scorecard section itself
    // scrolls or clips, at any breakpoint.
    const scorecard = screen.getByRole("region", { name: "Scorecard" });
    expect(scorecard).toContainElement(toggle);
    for (let el = toggle.parentElement; el; el = el.parentElement) {
      expect(overflowClasses(el), el.className).toEqual([]);
      if (el === scorecard) break;
    }
    // In the row with Export. The one box between them is the kit's own,
    // which holds the periods and their Custom range button (#4350); no box
    // of the page's own comes in between.
    const { between } = controlsRow();
    expect(between).toHaveLength(1);
    expect(between[0]).toContainElement(
      screen.getByRole("button", { name: "Custom range" }),
    );
  });

  it("at 360px and 320px the toggle stays inside the column: the row of controls that holds it wraps, and may shrink below the toggle", async () => {
    renderPage();
    await screen.findByRole("button", { name: /^Sales through GoGoCash/ });
    // The row that holds the periods and Export, and the kit's box that
    // holds the periods and the Custom range button inside it.
    const { row, between } = controlsRow();
    // The row wraps, so Export goes below the toggle when
    // they do not fit beside it. Without flex-wrap, Export ran out of the
    // column at every width from 320 to 509px and the toggle squeezed to
    // four rows (measured in Chrome, #4274 cleanup review). The kit's box
    // wraps too, so Custom range goes below the periods.
    for (const box of [row, ...between]) {
      expect(box, box.className).toHaveClass("flex-wrap");
      expect(
        [...box.classList].filter((name) =>
          /^flex-(nowrap|wrap-reverse)$/.test(utilityOf(name)),
        ),
      ).toEqual([]);
      // Measured in Chrome (#5372 review): a flex item keeps its content's
      // width unless told otherwise, so the row held the toggle's 328px in
      // the old scrolling box. It hung 16px over the column at 360px, and
      // at 320px the frame cut 40px off a picked "Last month". The kit's
      // toggle now wraps (#4350); min-width 0 stays as the guard that keeps
      // the row, and the toggle wrapping inside it, within the column.
      expect(box, box.className).toHaveClass("min-w-0");
    }
  });

  it("a card picked from the keyboard shows the kit's focus ring", async () => {
    renderPage();
    const sales = await screen.findByRole("button", {
      name: /^Sales through GoGoCash/,
    });
    expect(sales).toHaveClass(
      "focus-visible:outline-2",
      "focus-visible:outline-offset-2",
      "focus-visible:outline-ggc-focus",
    );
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
