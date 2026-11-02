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

import { formatDateTimeLine, formatDateTimeParts } from "../format";
import {
  THB_NOW,
  USD_NOW,
  executiveAnswer,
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

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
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

beforeEach(() => {
  permissions.countrySet = "all";
  permissions.can = (permission) => permission.endsWith(":view");
  api.getDashboardInsights.mockImplementation(
    async (query: { range?: string }) =>
      query.range === "7d" ? noSalesAnswer() : executiveAnswer(),
  );
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("ExecutiveOverview", () => {
  it("1A: eight cards against the period before, sales by month, by partner, top brands and risks", async () => {
    renderPage();
    const sales = await screen.findByRole("button", {
      name: /^Sales through GoGoCash/,
    });
    expect(sales).toHaveAttribute("aria-pressed", "true");
    expect(api.getDashboardInsights).toHaveBeenCalledWith({ range: "30d" });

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

    expect(
      screen.getByRole("heading", { name: "Sales through GoGoCash by month" }),
    ).toBeTruthy();
    expect(screen.getByRole("img", { name: /Sep 1,240,160/ })).toBeTruthy();

    const partners = screen.getByRole("region", { name: "By partner" });
    expect(within(partners).getByText("Involve Asia")).toBeTruthy();
    expect(within(partners).getByText("55% of sales")).toBeTruthy();

    const brands = screen.getByRole("region", { name: "Top brands by sales" });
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
  });

  it("1D: could not load shows the reason and Try again; the cards say Not loaded and export is off", async () => {
    api.getDashboardInsights.mockRejectedValueOnce(
      new Error("The server did not answer. Try again in a moment."),
    );
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Could not load the numbers");
    expect(alert).toHaveTextContent(
      "The server did not answer. Try again in a moment.",
    );
    expect(screen.getAllByText("Not loaded")).toHaveLength(8);
    expect(
      screen.getByRole("button", { name: "Export numbers (CSV)" }),
    ).toBeDisabled();
    expect(screen.queryByRole("region", { name: "By partner" })).toBeNull();

    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByRole("button", { name: /^Sales through GoGoCash/ }),
    ).toBeTruthy();
    expect(api.getDashboardInsights).toHaveBeenCalledTimes(2);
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
    // Member cashback and GoGoCash's share wait on the server (#4366).
    expect(cardText("Commission from partners")).toContain(
      "Cashback to membersNot available yet",
    );
    expect(cardText("Commission from partners")).toContain(
      "GoGoCash's shareNot available yet",
    );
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

  it("the custom range waits for the period picker: greyed, it cannot be used", async () => {
    renderPage();
    await screen.findByRole("button", { name: /^Sales through GoGoCash/ });
    expect(screen.getByRole("button", { name: "Custom range" })).toBeDisabled();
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
