// @vitest-environment happy-dom
/**
 * Markets (tab 71, #4263): one render check per drawn board (1A, 1C, 1D,
 * 1E, 1F), the Super Admin gate, and the server's refusal words.
 */
import React from "react";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MarketsOverview } from "./marketsApi";

const api = vi.hoisted(() => ({
  loadMarketsOverview: vi.fn(),
  loadMarketsSummary: vi.fn(),
  setMarketSwitch: vi.fn(),
  addCountry: vi.fn(),
}));

const perms = vi.hoisted(() => ({
  apiRole: "superadmin" as string | undefined,
  ready: true,
}));

vi.mock("./marketsApi", () => ({
  MARKETS_OVERVIEW_KEY: ["admin", "markets", "overview"],
  MARKETS_SUMMARY_KEY: ["admin", "markets", "summary"],
  ...api,
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    apiRole: perms.apiRole,
    ready: perms.ready,
    role: perms.apiRole === "superadmin" ? "super_admin" : "viewer",
    can: () => true,
    canAny: () => true,
  }),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: React.ComponentProps<"a">) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

import MarketsPage from "./MarketsPage";

function overview(): MarketsOverview {
  return {
    countries: [
      {
        iso2: "TH",
        name: "Thailand",
        timezone: "Asia/Bangkok",
        locale_ids: ["en", "th"],
        payout_rails: ["bank", "promptpay", "crypto"],
        fee_lane: "THB",
      },
      {
        iso2: "VN",
        name: "Vietnam",
        timezone: "Asia/Ho_Chi_Minh",
        locale_ids: ["en", "vi"],
        payout_rails: ["crypto"],
        fee_lane: "USD",
      },
      {
        iso2: "LA",
        name: "Laos",
        timezone: "Asia/Vientiane",
        locale_ids: ["en", "lo"],
        payout_rails: ["crypto"],
        fee_lane: "USD",
      },
      {
        iso2: "KH",
        name: "Cambodia",
        timezone: "Asia/Phnom_Penh",
        locale_ids: ["en"],
        payout_rails: ["crypto"],
        fee_lane: "USD",
      },
    ],
    view: {
      availability: {
        TH: { launched: true, withdrawalsEnabled: true },
        VN: { launched: true, withdrawalsEnabled: false },
        LA: { launched: false, withdrawalsEnabled: false },
      },
      recorded: [
        {
          market: "VN",
          launched: true,
          withdrawals_enabled: false,
          hold_reason: "Fee rule review",
          updated_at: "2026-10-27T03:15:00.000Z",
          updated_by: "krit.s@gogocash.co",
        },
      ],
      readiness: [
        { market: "TH", feeRule: "not-required", legalVariants: 0 },
        {
          market: "VN",
          feeRule: "ready",
          feeRuleCurrency: "USD",
          legalVariants: 2,
        },
        { market: "LA", feeRule: "missing", legalVariants: 0 },
      ],
    },
    chrome: {
      chrome: {
        TH: { bottom_nav_4: "quest", mobile: { density: 5 } },
        VN: { bottom_nav_4: "favorites", mobile: { density: 5 } },
      },
      recorded: [],
    } as unknown as MarketsOverview["chrome"],
  };
}

const SUMMARY = {
  summary: {
    counts: {},
    totals: {},
    items: {
      TH: {
        counts: { members: 15890, signups_7d: 214, withdrawals_in_review: 9 },
      },
      VN: {
        counts: { members: 1203, signups_7d: 31, withdrawals_in_review: 2 },
      },
    },
    asOf: "2026-11-02T03:00:00.000Z",
  },
};

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MarketsPage />
    </QueryClientProvider>,
  );
}

function rowOf(name: string): HTMLElement {
  const cell = screen.getByText(new RegExp(`^\\S+ ${name}$`));
  const row = cell.closest('[role="row"]');
  if (!(row instanceof HTMLElement)) throw new Error(`no row for ${name}`);
  return row;
}

beforeEach(() => {
  perms.apiRole = "superadmin";
  perms.ready = true;
  api.loadMarketsOverview.mockReset().mockResolvedValue(overview());
  api.loadMarketsSummary.mockReset().mockResolvedValue(SUMMARY);
  api.setMarketSwitch.mockReset();
  api.addCountry.mockReset();
});

afterEach(() => {
  cleanup();
});

describe("MarketsPage boards", () => {
  it("1A Markets > the country list with its switches, fee rules, legal and app menu", async () => {
    renderPage();
    expect(
      await screen.findByRole("heading", { name: "Markets" }),
    ).toBeTruthy();
    expect(
      await screen.findByText("4 countries · 2 open to new sign-ups"),
    ).toBeTruthy();

    const table = screen.getByRole("table", { name: "Countries" });
    const names = within(table)
      .getAllByRole("row")
      .slice(1)
      .map((row) => within(row).getAllByRole("cell")[0].textContent);
    // Home first, then open, then the launch seed, then the rest.
    expect(names[0]).toMatch(/Thailand/);
    expect(names[1]).toMatch(/Vietnam/);
    expect(names[2]).toMatch(/Laos/);
    expect(names[3]).toMatch(/Cambodia/);

    const th = rowOf("Thailand");
    expect(within(th).getByText(/TH · Home country/)).toBeTruthy();
    expect(within(th).getByText("Home country, always open")).toBeTruthy();
    expect(
      within(th).queryByRole("switch", { name: "New sign-ups in Thailand" }),
    ).toBeNull();
    expect(within(th).getByText("Uses the global rule")).toBeTruthy();
    expect(within(th).getByText("Base documents")).toBeTruthy();
    expect(within(th).getByText("5 tabs · Quest")).toBeTruthy();

    const vn = rowOf("Vietnam");
    expect(
      within(vn).getByText(/VN · Set \d\d\/\d\d\/2026 · \d\d:\d\d/),
    ).toBeTruthy();
    const vnSignups = within(vn).getByRole("switch", {
      name: "New sign-ups in Vietnam",
    });
    expect(vnSignups.getAttribute("aria-checked")).toBe("true");
    expect(
      within(vn)
        .getByRole("switch", { name: "Withdrawals in Vietnam" })
        .getAttribute("aria-checked"),
    ).toBe("false");
    expect(within(vn).getByText("Own rule")).toBeTruthy();
    expect(within(vn).getByText("2 country versions")).toBeTruthy();
    expect(within(vn).getByText("5 tabs · Favorites")).toBeTruthy();
    expect(
      within(vn)
        .getByRole("link", { name: "Open Vietnam" })
        .getAttribute("href"),
    ).toBe("/markets/VN");

    // Missing fee rule in amber; resuming is off until one exists.
    const la = rowOf("Laos");
    expect(within(la).getByText("Missing")).toBeTruthy();
    const laWithdrawals = within(la).getByRole("switch", {
      name: "Withdrawals in Laos",
    }) as HTMLButtonElement;
    expect(laWithdrawals.disabled).toBe(true);
    expect(within(la).getByText("Add a fee rule to resume")).toBeTruthy();

    // A country the server sent no state for is never drawn as closed.
    const kh = rowOf("Cambodia");
    expect(within(kh).queryByRole("switch")).toBeNull();
    expect(within(kh).getAllByText("Not known").length).toBe(2);
    expect(within(kh).queryByText("Closed")).toBeNull();

    expect(screen.getByRole("button", { name: "Add a country" })).toBeTruthy();
  });

  it("1A search > by name or code, with a way out when nothing matches", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("table", { name: "Countries" });

    await user.type(
      screen.getByRole("searchbox", { name: "Search countries" }),
      "laos",
    );
    const table = screen.getByRole("table", { name: "Countries" });
    expect(within(table).getAllByRole("row")).toHaveLength(2);
    expect(within(table).getByText(/Laos/)).toBeTruthy();

    await user.clear(
      screen.getByRole("searchbox", { name: "Search countries" }),
    );
    await user.type(
      screen.getByRole("searchbox", { name: "Search countries" }),
      "zz",
    );
    expect(screen.getByText('No country matches "zz"')).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(screen.getByRole("table", { name: "Countries" })).toBeTruthy();
  });

  it("1C Add a country > the live fields in the side panel; open now is a second write", async () => {
    const user = userEvent.setup();
    api.addCountry.mockResolvedValue({ countries: [] });
    api.setMarketSwitch.mockResolvedValue(overview().view);
    renderPage();

    const opener = await screen.findByRole("button", { name: "Add a country" });
    await user.click(opener);
    const panel = screen.getByRole("dialog", { name: "Add a country" });
    const add = within(panel).getByRole("button", { name: "Add country" });
    expect((add as HTMLButtonElement).disabled).toBe(true);

    // A code already in the list is caught before the server.
    await user.type(within(panel).getByLabelText("Country code"), "kh");
    expect(
      within(panel).getByText("This country is already in the list."),
    ).toBeTruthy();
    await user.clear(within(panel).getByLabelText("Country code"));
    await user.type(within(panel).getByLabelText("Country code"), "sg");
    await user.type(within(panel).getByLabelText("Name"), "Singapore");
    await user.clear(within(panel).getByLabelText("Time zone"));
    await user.type(
      within(panel).getByLabelText("Time zone"),
      "Asia/Singapore",
    );
    expect(
      (within(panel).getByLabelText("Fee rule") as HTMLSelectElement).value,
    ).toBe("USD");
    await user.click(within(panel).getByLabelText("Open to new sign-ups now"));
    expect((add as HTMLButtonElement).disabled).toBe(false);
    await user.click(add);

    await waitFor(() =>
      expect(api.addCountry).toHaveBeenCalledWith({
        iso2: "SG",
        name: "Singapore",
        timezone: "Asia/Singapore",
        feeLane: "USD",
      }),
    );
    expect(api.setMarketSwitch).toHaveBeenCalledWith({
      market: "SG",
      launched: true,
    });
    expect(await screen.findByText("Added Singapore")).toBeTruthy();
    expect(screen.getByText("New sign-ups are open there.")).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "Add a country" })).toBeNull();
  });

  it("1C Add a country > a refusal shows the server's words; Escape closes and focus returns", async () => {
    const user = userEvent.setup();
    api.addCountry.mockRejectedValue({
      status: 400,
      data: { message: "timezone must be a valid IANA time zone" },
    });
    renderPage();

    const opener = await screen.findByRole("button", { name: "Add a country" });
    await user.click(opener);
    const panel = screen.getByRole("dialog", { name: "Add a country" });
    await user.type(within(panel).getByLabelText("Country code"), "SG");
    await user.type(within(panel).getByLabelText("Name"), "Singapore");
    await user.click(
      within(panel).getByRole("button", { name: "Add country" }),
    );
    expect((await within(panel).findByRole("alert")).textContent).toBe(
      "timezone must be a valid IANA time zone",
    );
    expect(api.setMarketSwitch).not.toHaveBeenCalled();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Add a country" })).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("1D Close new sign-ups > asks first with a reason and the member counts", async () => {
    const user = userEvent.setup();
    const closed = overview().view;
    closed.availability.VN = { launched: false, withdrawalsEnabled: false };
    api.setMarketSwitch.mockResolvedValue(closed);
    renderPage();

    const toggle = await screen.findByRole("switch", {
      name: "New sign-ups in Vietnam",
    });
    await user.click(toggle);
    const dialog = screen.getByRole("dialog", {
      name: "Close new sign-ups in Vietnam?",
    });
    await waitFor(() =>
      expect(dialog.textContent).toContain(
        "1,203 members can sign in there, and 31 joined in the last 7 days.",
      ),
    );
    expect(dialog.textContent).toContain(
      "new members who pick Vietnam are placed in Thailand instead",
    );
    const confirm = within(dialog).getByRole("button", {
      name: "Close new sign-ups in Vietnam",
    }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    await user.type(
      within(dialog).getByLabelText("Why are new sign-ups closing?"),
      "  Partner contract ended  ",
    );
    await user.click(confirm);

    await waitFor(() =>
      expect(api.setMarketSwitch).toHaveBeenCalledWith({
        market: "VN",
        launched: false,
        holdReason: "Partner contract ended",
      }),
    );
    expect(
      await screen.findByText("New sign-ups closed in Vietnam"),
    ).toBeTruthy();
    expect(
      screen
        .getByRole("switch", { name: "New sign-ups in Vietnam" })
        .getAttribute("aria-checked"),
    ).toBe("false");
  });

  it("1D Close new sign-ups > until the counts server is live the counts read Waiting on the server", async () => {
    const user = userEvent.setup();
    api.loadMarketsSummary.mockRejectedValue({
      status: 404,
      data: { message: "Cannot GET /admin/market-availability/summary" },
    });
    renderPage();

    await user.click(
      await screen.findByRole("switch", { name: "New sign-ups in Vietnam" }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "Close new sign-ups in Vietnam?",
    });
    await waitFor(() =>
      expect(dialog.textContent).toContain("Counts: Waiting on the server."),
    );
    expect(dialog.textContent).not.toMatch(/\b0 members\b/);
  });

  it("1D Close new sign-ups > a refusal stays in the dialog in the server's words; Escape returns focus", async () => {
    const user = userEvent.setup();
    api.setMarketSwitch.mockRejectedValue({
      status: 403,
      data: { message: "Forbidden resource" },
    });
    renderPage();

    const toggle = await screen.findByRole("switch", {
      name: "New sign-ups in Vietnam",
    });
    await user.click(toggle);
    const dialog = screen.getByRole("dialog", {
      name: "Close new sign-ups in Vietnam?",
    });
    await user.type(
      within(dialog).getByLabelText("Why are new sign-ups closing?"),
      "Test",
    );
    await user.click(
      within(dialog).getByRole("button", {
        name: "Close new sign-ups in Vietnam",
      }),
    );
    expect((await within(dialog).findByRole("alert")).textContent).toBe(
      "Forbidden resource",
    );
    // The list is read again so each switch shows what is stored.
    await waitFor(() =>
      expect(api.loadMarketsOverview).toHaveBeenCalledTimes(2),
    );

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("switch", { name: "New sign-ups in Vietnam" }),
    );
  });

  it("1E Pause withdrawals > asks first with a reason and the requests waiting for review", async () => {
    const user = userEvent.setup();
    api.setMarketSwitch.mockResolvedValue(overview().view);
    renderPage();

    await user.click(
      await screen.findByRole("switch", { name: "Withdrawals in Thailand" }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "Pause withdrawals in Thailand?",
    });
    await waitFor(() =>
      expect(dialog.textContent).toContain(
        "9 withdrawal requests from Thailand are waiting for review.",
      ),
    );
    const confirm = within(dialog).getByRole("button", {
      name: "Pause withdrawals in Thailand",
    }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    await user.type(
      within(dialog).getByLabelText("Why are withdrawals pausing?"),
      "Bank outage",
    );
    await user.click(confirm);
    await waitFor(() =>
      expect(api.setMarketSwitch).toHaveBeenCalledWith({
        market: "TH",
        withdrawalsEnabled: false,
        holdReason: "Bank outage",
      }),
    );
    expect(
      await screen.findByText("Withdrawals paused in Thailand"),
    ).toBeTruthy();
  });

  it("1E resume > asks for the end-to-end check, sends no reason and never reads the counts", async () => {
    const user = userEvent.setup();
    api.setMarketSwitch.mockResolvedValue(overview().view);
    renderPage();

    await user.click(
      await screen.findByRole("switch", { name: "Withdrawals in Vietnam" }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "Resume withdrawals in Vietnam?",
    });
    expect(within(dialog).queryByLabelText(/Why/)).toBeNull();
    const confirm = within(dialog).getByRole("button", {
      name: "Resume withdrawals in Vietnam",
    }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    await user.click(within(dialog).getByRole("checkbox"));
    await user.click(confirm);
    await waitFor(() =>
      expect(api.setMarketSwitch).toHaveBeenCalledWith({
        market: "VN",
        withdrawalsEnabled: true,
      }),
    );
    expect(api.loadMarketsSummary).not.toHaveBeenCalled();
  });

  it("1F Could not load > the switches are hidden and nothing reads as closed", async () => {
    const user = userEvent.setup();
    api.loadMarketsOverview.mockRejectedValueOnce({
      status: 500,
      data: { message: "Internal server error" },
    });
    renderPage();

    expect(await screen.findByText("Could not load markets")).toBeTruthy();
    expect(screen.getByText("Internal server error")).toBeTruthy();
    expect(
      screen.getByText(/Do not read this as closed or paused\./),
    ).toBeTruthy();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.queryByText("Closed")).toBeNull();
    expect(screen.queryByText("Paused")).toBeNull();
    expect(screen.queryByRole("button", { name: "Add a country" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByRole("switch", { name: "New sign-ups in Vietnam" }),
    ).toBeTruthy();
  });
});

describe("MarketsPage permissions", () => {
  it("a viewer (analyst@gogocash.co) sees the list in words, with no switch and no Add a country", async () => {
    perms.apiRole = "viewer";
    renderPage();

    expect(
      await screen.findByRole("table", { name: "Countries" }),
    ).toBeTruthy();
    expect(
      screen.getByText("Read only. Changing markets needs a Super Admin."),
    ).toBeTruthy();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.queryByRole("button", { name: "Add a country" })).toBeNull();
    const [, vnSignups, vnWithdrawals] = within(rowOf("Vietnam")).getAllByRole(
      "cell",
    );
    expect(vnSignups.textContent).toBe("Open");
    expect(vnWithdrawals.textContent).toBe("Paused");
    expect(within(rowOf("Laos")).getAllByRole("cell")[1].textContent).toBe(
      "Closed",
    );
    // Opening a country is reading, not deciding.
    expect(screen.getByRole("link", { name: "Open Vietnam" })).toBeTruthy();
  });

  it("an admin role below Super Admin gets no switch either", async () => {
    perms.apiRole = "admin";
    renderPage();
    expect(
      await screen.findByRole("table", { name: "Countries" }),
    ).toBeTruthy();
    expect(screen.queryByRole("switch")).toBeNull();
  });

  it("a Super Admin whose role reads super_admin (the mock sign-in) gets the switches and Add a country", async () => {
    perms.apiRole = "super_admin";
    renderPage();
    expect(
      await screen.findByRole("switch", { name: "New sign-ups in Vietnam" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add a country" })).toBeTruthy();
    expect(
      screen.queryByText("Read only. Changing markets needs a Super Admin."),
    ).toBeNull();
  });
});
