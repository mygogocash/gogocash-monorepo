// @vitest-environment happy-dom
/**
 * Markets (tab 71, #4263): one render check per drawn board (1A, 1C, 1D,
 * 1E, 1F), the Super Admin gate, and the server's refusal words.
 */
import React from "react";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  type QueryClient,
  QueryClientProvider,
  notifyManager,
  onlineManager,
} from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  expectCardParts,
  expectCards,
  expectShown,
  usePhoneWindow,
} from "@/redesign/testing/stackedCards";

import { makeQueryClient } from "@/lib/query/queryClient";
import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";

import { formatDateTimeLine } from "../format";
import { STATUS_TONE_CLASSES } from "../ui/statusTones";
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
  /** undefined or "all" is every country (HQ); a list limits the admin. */
  countrySet: undefined as "all" | string[] | undefined,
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
    countrySet: perms.countrySet,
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
          updated_by: "6710c2a9e4b0f1a2b3c4d5e6",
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

/** 1A's count line, as the board words it, with the open count kept (rule 16). */
function countText(total: number, open: number): string {
  return `${total} ${total === 1 ? "country" : "countries"}, ${open} open to new sign-ups. Switches work right away, with no app update. Closing a country stops new sign-ups there; members already there keep their accounts, but cannot withdraw until it opens again.`;
}

/** The page's query client, so a test can make a background re-read fail. */
let client: QueryClient;

function renderPage() {
  client = makeTestQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <MarketsPage />
    </QueryClientProvider>,
  );
}

function rowOf(name: string): HTMLElement {
  const cell = screen.getByText(new RegExp(`^${name} \\([A-Z]{2}\\)$`));
  const row = cell.closest('[role="row"]');
  if (!(row instanceof HTMLElement)) throw new Error(`no row for ${name}`);
  return row;
}

beforeEach(() => {
  perms.apiRole = "superadmin";
  perms.ready = true;
  perms.countrySet = undefined;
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
    // The board's subtitle, and its Countries heading over the count line.
    expect(
      screen.getByText(
        "Each country GoGoCash runs in: can people sign up, can they withdraw, which fees apply. Open a country for its app menu, home layout and sign-in options.",
      ),
    ).toBeTruthy();
    // Closing also stops withdrawals for members already there (the gate
    // needs launched), so the board's "members already there stay" says so.
    expect(await screen.findByText(countText(4, 2))).toBeTruthy();
    expect(
      screen.getByRole("heading", { level: 2, name: "Countries" }),
    ).toBeTruthy();
    expect(screen.queryByText(/Switches take effect right away/)).toBeNull();

    const table = screen.getByRole("table", { name: "Countries" });
    // The board's column names.
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((header) => header.textContent),
    ).toEqual([
      "Country",
      "New sign-ups",
      "Withdrawals",
      "Fee rule",
      "Legal",
      "App menu",
      "Open country",
    ]);
    const names = within(table)
      .getAllByRole("row")
      .slice(1)
      .map((row) => within(row).getAllByRole("cell")[0].textContent);
    // Home first, then open, then the launch seed, then the rest.
    expect(names[0]).toMatch(/Thailand/);
    expect(names[1]).toMatch(/Vietnam/);
    expect(names[2]).toMatch(/Laos/);
    expect(names[3]).toMatch(/Cambodia/);

    // The board's country cell: "Thailand (TH)", then what the line says.
    const th = rowOf("Thailand");
    const [thCountry, thSignups] = within(th).getAllByRole("cell");
    expect(thCountry.textContent).toBe(
      "Thailand (TH)Home country, always open",
    );
    expect(thSignups.textContent).toBe("Open");
    expect(
      within(th).queryByRole("switch", { name: "New sign-ups in Thailand" }),
    ).toBeNull();
    expect(within(th).getByText("Uses the global rule")).toBeTruthy();
    expect(within(th).getByText("Shared documents")).toBeTruthy();
    expect(within(th).getByText("5 tabs")).toBeTruthy();

    const vn = rowOf("Vietnam");
    // When the country was set, from the server's record, not the time now.
    expect(within(vn).getAllByRole("cell")[0].textContent).toBe(
      `Vietnam (VN)Set ${formatDateTimeLine("2026-10-27T03:15:00.000Z")}`,
    );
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
    expect(within(vn).getByText("2 own documents")).toBeTruthy();
    expect(within(vn).getByText("5 tabs")).toBeTruthy();
    expect(
      within(vn)
        .getByRole("link", { name: "Open Vietnam" })
        .getAttribute("href"),
    ).toBe("/markets/VN");

    // Missing fee rule in amber, with where to add one; resuming is off until
    // one exists.
    const la = rowOf("Laos");
    expect(within(la).getByText("Missing").className).toContain(
      STATUS_TONE_CLASSES.warning,
    );
    expect(within(la).getByText("Add one in Fee structure")).toBeTruthy();
    const laWithdrawals = within(la).getByRole("switch", {
      name: "Withdrawals in Laos",
    });
    // Off, but it stays in the tab order and says why.
    expect(laWithdrawals.getAttribute("aria-disabled")).toBe("true");
    expect(laWithdrawals).not.toBeDisabled();
    expect(laWithdrawals).toHaveAccessibleDescription(
      "Add a fee rule to resume",
    );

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
    const opened = overview().view;
    opened.availability.SG = { launched: true, withdrawalsEnabled: true };
    api.setMarketSwitch.mockResolvedValue(opened);
    renderPage();

    const opener = await screen.findByRole("button", { name: "Add a country" });
    await user.click(opener);
    const panel = screen.getByRole("dialog", { name: "Add a country" });
    const add = within(panel).getByRole("button", { name: "Add country" });
    expect((add as HTMLButtonElement).disabled).toBe(true);
    // The board's helper lines.
    expect(
      within(panel).getByText(
        "It starts closed to new sign-ups unless you tick the box.",
      ),
    ).toBeTruthy();
    expect(
      within(panel).getByLabelText("Country code"),
    ).toHaveAccessibleDescription("2 letters, like TH or PH.");
    expect(
      within(panel).getByLabelText("Fee rule"),
    ).toHaveAccessibleDescription(
      "You can give it its own rule later on Fee structure.",
    );

    // A code already in the list is caught before the server.
    await user.type(within(panel).getByLabelText("Country code"), "kh");
    expect(
      within(panel).getByText("This country is already in the list."),
    ).toBeTruthy();
    await user.clear(within(panel).getByLabelText("Country code"));
    await user.type(within(panel).getByLabelText("Country code"), "sg");
    // The name is sent trimmed.
    await user.type(within(panel).getByLabelText("Name"), " Singapore ");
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
    expect(api.setMarketSwitch.mock.calls[0][0]).toStrictEqual({
      market: "SG",
      launched: true,
    });
    expect(await screen.findByText("Added Singapore")).toBeTruthy();
    // Opening also starts payouts, so the toast says what the server stored.
    expect(
      screen.getByText(
        "New sign-ups are open there, and withdrawals are running.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "Add a country" })).toBeNull();
  });

  /** Fills the Add a country panel with Singapore and returns the panel. */
  async function fillSingapore(user: ReturnType<typeof userEvent.setup>) {
    await user.click(
      await screen.findByRole("button", { name: "Add a country" }),
    );
    const panel = screen.getByRole("dialog", { name: "Add a country" });
    await user.type(within(panel).getByLabelText("Country code"), "SG");
    await user.type(within(panel).getByLabelText("Name"), "Singapore");
    return panel;
  }

  it("1C Add a country > without the Open now tick the country is added and never opened", async () => {
    const user = userEvent.setup();
    api.addCountry.mockResolvedValue({ countries: [] });
    renderPage();

    const panel = await fillSingapore(user);
    expect(
      (
        within(panel).getByLabelText(
          "Open to new sign-ups now",
        ) as HTMLInputElement
      ).checked,
    ).toBe(false);
    await user.click(
      within(panel).getByRole("button", { name: "Add country" }),
    );

    expect(await screen.findByText("Added Singapore")).toBeTruthy();
    expect(
      screen.getByText("New sign-ups stay closed until you open them."),
    ).toBeTruthy();
    expect(api.addCountry).toHaveBeenCalledTimes(1);
    expect(api.setMarketSwitch).not.toHaveBeenCalled();
  });

  it("1C Add a country > a failed open keeps the country and says so in the server's words", async () => {
    const user = userEvent.setup();
    api.addCountry.mockResolvedValue({ countries: [] });
    api.setMarketSwitch.mockRejectedValue({
      status: 409,
      data: { message: "SG has no withdrawal fee rule" },
    });
    renderPage();

    const panel = await fillSingapore(user);
    await user.click(within(panel).getByLabelText("Open to new sign-ups now"));
    await user.click(
      within(panel).getByRole("button", { name: "Add country" }),
    );

    expect(await screen.findByText("Added Singapore")).toBeTruthy();
    expect(
      screen.getByText("It was not opened: SG has no withdrawal fee rule"),
    ).toBeTruthy();
    expect(screen.queryByText(/New sign-ups are open there/)).toBeNull();
  });

  it("1C Add a country > the fee rule names the lanes; the Thai baht lane cannot open now", async () => {
    const user = userEvent.setup();
    api.addCountry.mockResolvedValue({ countries: [] });
    api.setMarketSwitch.mockResolvedValue(overview().view);
    renderPage();

    const panel = await fillSingapore(user);
    const fee = within(panel).getByLabelText("Fee rule") as HTMLSelectElement;
    expect(Array.from(fee.options).map((option) => option.text)).toEqual([
      "Uses the US dollar rule",
      "Needs its own rule (Thai baht lane)",
    ]);
    // On the US dollar lane, opening starts payouts too, and the panel says
    // so after the board's line.
    expect(
      within(panel).getByText(
        "Leave off until the app menu and legal documents are ready. Withdrawals run there too once it opens, unless you pause them.",
      ),
    ).toBeTruthy();

    const openNow = within(panel).getByLabelText(
      "Open to new sign-ups now",
    ) as HTMLInputElement;
    await user.click(openNow);
    await user.selectOptions(fee, "THB");
    expect(openNow.checked).toBe(false);
    expect(openNow.disabled).toBe(true);
    expect(
      within(panel).getByText(
        "A Thai baht lane country has no fee rule until you add one in Fee structure. Open it from the list after that.",
      ),
    ).toBeTruthy();
    expect(fee).toHaveAccessibleDescription(
      "It needs its own rule on Fee structure before it can open.",
    );
    // Back on the US dollar lane, the old tick is gone: opening is asked again.
    await user.selectOptions(fee, "USD");
    expect(openNow.checked).toBe(false);
    expect(openNow.disabled).toBe(false);
    await user.selectOptions(fee, "THB");

    await user.click(
      within(panel).getByRole("button", { name: "Add country" }),
    );
    await waitFor(() =>
      expect(api.addCountry).toHaveBeenCalledWith(
        expect.objectContaining({ iso2: "SG", feeLane: "THB" }),
      ),
    );
    expect(
      await screen.findByText("New sign-ups stay closed until you open them."),
    ).toBeTruthy();
    expect(api.setMarketSwitch).not.toHaveBeenCalled();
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
    const dialog = await screen.findByRole("dialog", {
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
    // Closing also stops withdrawals for the members already there.
    expect(dialog.textContent).toContain(
      "Members already there keep their accounts, but cannot ask for a withdrawal until Vietnam opens again.",
    );
    expect(dialog.textContent).toContain(
      "2 withdrawal requests from Vietnam are waiting for review.",
    );
    const confirm = within(dialog).getByRole("button", {
      name: "Close sign-ups",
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
      screen.getByText(
        "Members already there keep their accounts, but cannot ask for a withdrawal until it opens again.",
      ),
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
    const dialog = await screen.findByRole("dialog", {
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
    const dialog = await screen.findByRole("dialog", {
      name: "Close new sign-ups in Vietnam?",
    });
    await user.type(
      within(dialog).getByLabelText("Why are new sign-ups closing?"),
      "Test",
    );
    await user.click(
      within(dialog).getByRole("button", {
        name: "Close sign-ups",
      }),
    );
    expect((await within(dialog).findByRole("alert")).textContent).toMatch(
      /^Forbidden resource/,
    );
    // The list is read again so each switch shows what is stored: once when
    // the question opened, and again after the refusal.
    await waitFor(() =>
      expect(api.loadMarketsOverview).toHaveBeenCalledTimes(3),
    );
    // The refusal stays, and the read after it says the question is as it was.
    await waitFor(() =>
      expect(within(dialog).getByRole("alert").textContent).toBe(
        "Forbidden resource. Vietnam was read again, and the question has not changed.",
      ),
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
    const dialog = await screen.findByRole("dialog", {
      name: "Pause withdrawals in Thailand?",
    });
    await waitFor(() =>
      expect(dialog.textContent).toContain(
        "9 withdrawal requests from Thailand are waiting for review.",
      ),
    );
    // The board's amount waiting to be asked for has no server yet: it waits,
    // never hidden and never 0.
    expect(dialog.textContent).toContain(
      "Amount waiting to be asked for: Waiting on the server.",
    );
    // The board's button name.
    const confirm = within(dialog).getByRole("button", {
      name: "Pause withdrawals",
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
    const dialog = await screen.findByRole("dialog", {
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
    expect(
      await screen.findByText("Withdrawals resumed in Vietnam"),
    ).toBeTruthy();
    expect(screen.queryByText("Withdrawals paused in Vietnam")).toBeNull();
    expect(api.loadMarketsSummary).not.toHaveBeenCalled();
  });

  it("1F Could not load > the switches are hidden and nothing reads as closed", async () => {
    const user = userEvent.setup();
    api.loadMarketsOverview.mockRejectedValueOnce({
      status: 500,
      data: { message: "Internal server error" },
    });
    renderPage();

    expect(
      await screen.findByText("Could not load the countries"),
    ).toBeTruthy();
    expect(screen.getByText("Internal server error")).toBeTruthy();
    // The board's note: the switches stay hidden, so nothing looks closed.
    expect(
      screen.getByText(
        "The switches stay hidden until the list loads, so no country looks closed by mistake.",
      ),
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

/** 32 countries: Zambia open on page 1, then 30 closed ones that sort before it. */
function crowded(): MarketsOverview {
  const base = overview();
  const codes = [
    ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("").map((letter) => `Q${letter}`),
    "XA",
    "XB",
    "XC",
    "XD",
  ];
  const others: MarketsOverview["countries"] = codes.map((code) => ({
    iso2: code,
    name: `Test ${code}`,
    timezone: "UTC",
    locale_ids: ["en"],
    payout_rails: ["crypto"],
    fee_lane: "USD",
  }));
  return {
    ...base,
    countries: [
      base.countries[0],
      {
        iso2: "ZM",
        name: "Zambia",
        timezone: "Africa/Lusaka",
        locale_ids: ["en"],
        payout_rails: ["crypto"],
        fee_lane: "USD",
      },
      ...others,
    ],
    view: {
      availability: {
        TH: { launched: true, withdrawalsEnabled: true },
        ZM: { launched: true, withdrawalsEnabled: true },
        ...Object.fromEntries(
          codes.map((code) => [
            code,
            { launched: false, withdrawalsEnabled: false },
          ]),
        ),
      },
      recorded: [],
      readiness: [],
    },
  };
}

describe("MarketsPage opening and the review round 1 cases", () => {
  it("Open new sign-ups > asks first, writes nothing until confirmed, then sends launched true with no reason", async () => {
    const user = userEvent.setup();
    const opened = overview().view;
    opened.availability.LA = { launched: true, withdrawalsEnabled: false };
    api.setMarketSwitch.mockResolvedValue(opened);
    renderPage();

    await user.click(
      await screen.findByRole("switch", { name: "New sign-ups in Laos" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Open new sign-ups in Laos?",
    });
    expect(api.setMarketSwitch).not.toHaveBeenCalled();
    expect(dialog.textContent).toContain(
      "New members who pick Laos are placed there from now on. Withdrawals there stay paused.",
    );
    expect(within(dialog).queryByLabelText(/Why/)).toBeNull();
    expect(within(dialog).queryByRole("checkbox")).toBeNull();

    await user.click(
      within(dialog).getByRole("button", { name: "Open new sign-ups in Laos" }),
    );
    await waitFor(() => expect(api.setMarketSwitch).toHaveBeenCalledTimes(1));
    expect(api.setMarketSwitch.mock.calls[0][0]).toStrictEqual({
      market: "LA",
      launched: true,
    });
    expect(await screen.findByText("New sign-ups open in Laos")).toBeTruthy();
    expect(screen.getByText("Withdrawals there stay paused.")).toBeTruthy();
    expect(api.loadMarketsSummary).not.toHaveBeenCalled();
  });

  it("Open new sign-ups > where withdrawals run, the question says payouts start too; with no fee rule it needs a tick", async () => {
    const user = userEvent.setup();
    const running = overview();
    running.view.availability.LA = {
      launched: false,
      withdrawalsEnabled: true,
    };
    api.loadMarketsOverview.mockResolvedValue(running);
    const opened = overview().view;
    opened.availability.LA = { launched: true, withdrawalsEnabled: true };
    api.setMarketSwitch.mockResolvedValue(opened);
    renderPage();

    const toggle = await screen.findByRole("switch", {
      name: "New sign-ups in Laos",
    });
    // A closed country pays nothing out, even with withdrawals running.
    expect(
      within(rowOf("Laos")).getByText("No withdrawals while closed"),
    ).toBeTruthy();

    await user.click(toggle);
    const dialog = await screen.findByRole("dialog", {
      name: "Open new sign-ups in Laos?",
    });
    expect(dialog.textContent).toContain(
      "New members who pick Laos are placed there from now on. Withdrawals are running there, so members in Laos can also withdraw from now on. Laos has no withdrawal fee rule yet: pause its withdrawals first, or add one in Fee structure.",
    );
    const confirm = within(dialog).getByRole("button", {
      name: "Open new sign-ups in Laos",
    }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    await user.click(
      within(dialog).getByRole("checkbox", {
        name: "I checked that members in Laos may withdraw before it has a fee rule.",
      }),
    );
    await user.click(confirm);

    await waitFor(() => expect(api.setMarketSwitch).toHaveBeenCalledTimes(1));
    expect(api.setMarketSwitch.mock.calls[0][0]).toStrictEqual({
      market: "LA",
      launched: true,
    });
    expect(await screen.findByText("New sign-ups open in Laos")).toBeTruthy();
    expect(screen.getByText("Withdrawals are running there too.")).toBeTruthy();
  });

  it("a flipped row keeps its place, so it stays on its page and its switch keeps focus", async () => {
    const user = userEvent.setup();
    const before = crowded();
    api.loadMarketsOverview.mockResolvedValue(before);
    const after = crowded().view;
    after.availability.ZM = { launched: false, withdrawalsEnabled: true };
    api.setMarketSwitch.mockResolvedValue(after);
    renderPage();

    await user.click(
      await screen.findByRole("switch", { name: "New sign-ups in Zambia" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Close new sign-ups in Zambia?",
    });
    await user.type(
      within(dialog).getByLabelText("Why are new sign-ups closing?"),
      "Test",
    );
    await user.click(
      within(dialog).getByRole("button", {
        name: "Close sign-ups",
      }),
    );

    expect(
      await screen.findByText("New sign-ups closed in Zambia"),
    ).toBeTruthy();
    const toggle = screen.getByRole("switch", {
      name: "New sign-ups in Zambia",
    });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(document.activeElement).toBe(toggle);
    const table = screen.getByRole("table", { name: "Countries" });
    const names = within(table)
      .getAllByRole("row")
      .slice(1, 3)
      .map((row) => within(row).getAllByRole("cell")[0].textContent);
    expect(names[1]).toMatch(/Zambia/);
  });

  it("an empty country list says so, not that the search missed", async () => {
    api.loadMarketsOverview.mockResolvedValue({
      ...overview(),
      countries: [],
    });
    renderPage();

    expect(
      await screen.findByText("No countries in the list yet"),
    ).toBeTruthy();
    expect(screen.getByText("Use Add a country to start.")).toBeTruthy();
    expect(screen.queryByText(/No country matches/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Clear filters" })).toBeNull();
  });

  it("a reason over 500 characters is caught before the server", async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(
      await screen.findByRole("switch", { name: "New sign-ups in Vietnam" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Close new sign-ups in Vietnam?",
    });
    await user.click(
      within(dialog).getByLabelText("Why are new sign-ups closing?"),
    );
    await user.paste("x".repeat(501));
    await user.click(
      within(dialog).getByRole("button", {
        name: "Close sign-ups",
      }),
    );
    expect((await within(dialog).findByRole("alert")).textContent).toBe(
      "Keep the reason to 500 characters or fewer. It has 501.",
    );
    expect(api.setMarketSwitch).not.toHaveBeenCalled();
  });

  it("when the list cannot be read again after a refusal, the question closes and the refusal stays in view", async () => {
    const user = userEvent.setup();
    // The page's read and the question's read answer; the read after the
    // refusal fails.
    api.loadMarketsOverview
      .mockResolvedValueOnce(overview())
      .mockResolvedValueOnce(overview())
      .mockRejectedValue({
        status: 503,
        data: { message: "Service unavailable" },
      });
    api.setMarketSwitch.mockRejectedValue({
      status: 500,
      data: { message: "Internal server error" },
    });
    renderPage();

    await user.click(
      await screen.findByRole("switch", { name: "New sign-ups in Vietnam" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Close new sign-ups in Vietnam?",
    });
    await user.type(
      within(dialog).getByLabelText("Why are new sign-ups closing?"),
      "Test",
    );
    await user.click(
      within(dialog).getByRole("button", {
        name: "Close sign-ups",
      }),
    );

    expect(
      await screen.findByText("Could not load the countries"),
    ).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByText("The change was not saved")).toBeTruthy();
    expect(
      screen.getByText(
        "Internal server error. The switches could not be read again, so their state is unknown.",
      ),
    ).toBeTruthy();
    expect(api.setMarketSwitch).toHaveBeenCalledTimes(1);
  });
});

/** Laos closed to new sign-ups but on the US dollar rule, so its withdrawals switch is live. */
function laosClosedOnRule(withdrawalsEnabled: boolean): MarketsOverview {
  const data = overview();
  data.view.availability.LA = { launched: false, withdrawalsEnabled };
  data.view.readiness = data.view.readiness.map((row) =>
    row.market === "LA" ? { ...row, feeRule: "lane-default" } : row,
  );
  return data;
}

/** A promise the test settles by hand, to hold a write in flight. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("MarketsPage review round 2 cases", () => {
  it("one country reads 1 country, not 1 countries", async () => {
    api.loadMarketsOverview.mockResolvedValue({
      ...overview(),
      countries: [overview().countries[0]],
    });
    renderPage();
    expect(await screen.findByText(countText(1, 1))).toBeTruthy();
  });

  it("resuming in a closed country says withdrawals wait for it to open", async () => {
    const user = userEvent.setup();
    api.loadMarketsOverview.mockResolvedValue(laosClosedOnRule(false));
    const resumed = laosClosedOnRule(true).view;
    api.setMarketSwitch.mockResolvedValue(resumed);
    renderPage();

    await user.click(
      await screen.findByRole("switch", { name: "Withdrawals in Laos" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Resume withdrawals in Laos?",
    });
    expect(dialog.textContent).toContain(
      "Withdrawals stay off until new sign-ups open in Laos: a closed country pays nothing out.",
    );
    expect(dialog.textContent).not.toContain("again from now on");
    await user.click(within(dialog).getByRole("checkbox"));
    await user.click(
      within(dialog).getByRole("button", {
        name: "Resume withdrawals in Laos",
      }),
    );
    expect(await screen.findByText("Withdrawals resumed in Laos")).toBeTruthy();
    expect(
      screen.getByText("They start when new sign-ups open in Laos."),
    ).toBeTruthy();
  });

  it("pausing in a closed country says withdrawals are already off there", async () => {
    const user = userEvent.setup();
    api.loadMarketsOverview.mockResolvedValue(laosClosedOnRule(true));
    renderPage();

    await user.click(
      await screen.findByRole("switch", { name: "Withdrawals in Laos" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Pause withdrawals in Laos?",
    });
    expect(dialog.textContent).toContain(
      "Withdrawals in Laos are already off while it is closed. Paused, they stay off after it opens, until you resume them.",
    );
    expect(dialog.textContent).not.toContain("until you resume it.");
  });

  it("a reason of exactly 500 characters is sent", async () => {
    const user = userEvent.setup();
    api.setMarketSwitch.mockResolvedValue(overview().view);
    renderPage();

    await user.click(
      await screen.findByRole("switch", { name: "Withdrawals in Thailand" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Pause withdrawals in Thailand?",
    });
    await user.click(
      within(dialog).getByLabelText("Why are withdrawals pausing?"),
    );
    await user.paste("x".repeat(500));
    await user.click(
      within(dialog).getByRole("button", {
        name: "Pause withdrawals",
      }),
    );
    await waitFor(() => expect(api.setMarketSwitch).toHaveBeenCalledTimes(1));
    expect(api.setMarketSwitch.mock.calls[0][0]).toStrictEqual({
      market: "TH",
      withdrawalsEnabled: false,
      holdReason: "x".repeat(500),
    });
  });

  it("a background re-read that fails while the question is open, with nothing sent, never says not saved", async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(
      await screen.findByRole("switch", { name: "New sign-ups in Vietnam" }),
    );
    expect(
      await screen.findByRole("dialog", {
        name: "Close new sign-ups in Vietnam?",
      }),
    ).toBeTruthy();
    api.loadMarketsOverview.mockRejectedValue({
      status: 503,
      data: { message: "Service unavailable" },
    });
    await act(async () => {
      await client.refetchQueries({
        queryKey: ["admin", "markets", "overview"],
      });
    });

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.setMarketSwitch).not.toHaveBeenCalled();
    expect(screen.queryByText("The change was not saved")).toBeNull();
    expect(screen.getByText("The question closed")).toBeTruthy();
    expect(
      screen.getByText(
        "The switches could not be read again, so their state is unknown. Nothing was sent.",
      ),
    ).toBeTruthy();
  });

  it("an earlier question's refusal is not carried into the next question", async () => {
    const user = userEvent.setup();
    api.setMarketSwitch.mockRejectedValue({
      status: 403,
      data: { message: "Forbidden resource" },
    });
    renderPage();

    // Question one: refused, then cancelled.
    await user.click(
      await screen.findByRole("switch", { name: "New sign-ups in Vietnam" }),
    );
    const first = await screen.findByRole("dialog", {
      name: "Close new sign-ups in Vietnam?",
    });
    await user.type(
      within(first).getByLabelText("Why are new sign-ups closing?"),
      "Test",
    );
    await user.click(
      within(first).getByRole("button", {
        name: "Close sign-ups",
      }),
    );
    expect((await within(first).findByRole("alert")).textContent).toMatch(
      /^Forbidden resource/,
    );
    // The page's read, the question's read, and the read after the refusal.
    await waitFor(() =>
      expect(api.loadMarketsOverview).toHaveBeenCalledTimes(3),
    );
    await waitFor(() =>
      expect(within(first).getByRole("alert").textContent).toBe(
        "Forbidden resource. Vietnam was read again, and the question has not changed.",
      ),
    );
    await user.keyboard("{Escape}");

    // Question two: nothing sent when the re-read fails.
    await user.click(
      screen.getByRole("switch", { name: "Withdrawals in Thailand" }),
    );
    expect(
      await screen.findByRole("dialog", {
        name: "Pause withdrawals in Thailand?",
      }),
    ).toBeTruthy();
    api.loadMarketsOverview.mockRejectedValue({
      status: 503,
      data: { message: "Service unavailable" },
    });
    await act(async () => {
      await client.refetchQueries({
        queryKey: ["admin", "markets", "overview"],
      });
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByText("The question closed")).toBeTruthy();
    expect(screen.queryByText("The change was not saved")).toBeNull();
    expect(api.setMarketSwitch).toHaveBeenCalledTimes(1);
  });

  it("while a change is being saved, a failed re-read keeps the question open until the server answers", async () => {
    const user = userEvent.setup();
    const write = deferred<MarketsOverview["view"]>();
    api.setMarketSwitch.mockReturnValue(write.promise);
    renderPage();

    await user.click(
      await screen.findByRole("switch", { name: "New sign-ups in Vietnam" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Close new sign-ups in Vietnam?",
    });
    await user.type(
      within(dialog).getByLabelText("Why are new sign-ups closing?"),
      "Test",
    );
    await user.click(
      within(dialog).getByRole("button", {
        name: "Close sign-ups",
      }),
    );
    await waitFor(() => expect(api.setMarketSwitch).toHaveBeenCalledTimes(1));

    api.loadMarketsOverview.mockRejectedValue({
      status: 503,
      data: { message: "Service unavailable" },
    });
    await act(async () => {
      await client.refetchQueries({
        queryKey: ["admin", "markets", "overview"],
      });
    });
    expect(
      await screen.findByText("Could not load the countries"),
    ).toBeTruthy();
    // The write is still out, so its answer must be shown, not lost.
    expect(
      await screen.findByRole("dialog", {
        name: "Close new sign-ups in Vietnam?",
      }),
    ).toBeTruthy();

    const closed = overview().view;
    closed.availability.VN = { launched: false, withdrawalsEnabled: false };
    await act(async () => {
      write.resolve(closed);
    });
    expect(
      await screen.findByText("New sign-ups closed in Vietnam"),
    ).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("1C Add a country > a one-letter code or a blank time zone keeps Add country off", async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(
      await screen.findByRole("button", { name: "Add a country" }),
    );
    const panel = screen.getByRole("dialog", { name: "Add a country" });
    const add = within(panel).getByRole("button", {
      name: "Add country",
    }) as HTMLButtonElement;
    await user.type(within(panel).getByLabelText("Country code"), "S");
    await user.type(within(panel).getByLabelText("Name"), "Singapore");
    expect(add.disabled).toBe(true);

    await user.type(within(panel).getByLabelText("Country code"), "G");
    expect(add.disabled).toBe(false);

    await user.clear(within(panel).getByLabelText("Time zone"));
    await user.type(within(panel).getByLabelText("Time zone"), "   ");
    expect(add.disabled).toBe(true);
  });

  it("1C Add a country > the panel stays open while the country is being added", async () => {
    const user = userEvent.setup();
    const create = deferred<{ countries: [] }>();
    api.addCountry.mockReturnValue(create.promise);
    renderPage();

    await user.click(
      await screen.findByRole("button", { name: "Add a country" }),
    );
    const panel = screen.getByRole("dialog", { name: "Add a country" });
    await user.type(within(panel).getByLabelText("Country code"), "SG");
    await user.type(within(panel).getByLabelText("Name"), "Singapore");
    await user.click(
      within(panel).getByRole("button", { name: "Add country" }),
    );
    expect(await within(panel).findByText("Adding…")).toBeTruthy();

    await user.keyboard("{Escape}");
    await user.click(
      within(panel).getByRole("button", { name: "Close Add a country" }),
    );
    const cancel = within(panel).getByRole("button", { name: "Cancel" });
    expect(cancel).toBeDisabled();
    await user.click(cancel);
    expect(screen.getByRole("dialog", { name: "Add a country" })).toBeTruthy();

    await act(async () => {
      create.resolve({ countries: [] });
    });
    expect(await screen.findByText("Added Singapore")).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "Add a country" })).toBeNull();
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

  it("a Super Admin limited to Vietnam gets Vietnam's switches only, and no Add a country", async () => {
    perms.countrySet = ["VN"];
    renderPage();

    expect(
      await screen.findByRole("switch", { name: "New sign-ups in Vietnam" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("switch", { name: "Withdrawals in Vietnam" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("switch", { name: "Withdrawals in Thailand" }),
    ).toBeNull();
    expect(
      screen.queryByRole("switch", { name: "New sign-ups in Laos" }),
    ).toBeNull();
    expect(within(rowOf("Laos")).getAllByRole("cell")[1].textContent).toBe(
      "Closed",
    );
    expect(
      screen.getByText(
        "Your access covers Vietnam. The other countries are read only.",
      ),
    ).toBeTruthy();
    expect(
      screen.queryByText("Read only. Changing markets needs a Super Admin."),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Add a country" })).toBeNull();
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

/** The page on the admin's own client: a 2 minute cache and no read on mount. */
function renderOnAppClient(shared: QueryClient) {
  client = shared;
  return render(
    <QueryClientProvider client={shared}>
      <MarketsPage />
    </QueryClientProvider>,
  );
}

function switchState(name: string): string | null {
  return screen.getByRole("switch", { name }).getAttribute("aria-checked");
}

describe("MarketsPage review round 3 cases", () => {
  it("a return visit reads the switches again over the app's 2 minute cache, and draws none from the cache meanwhile", async () => {
    const shared = makeQueryClient();
    const first = renderOnAppClient(shared);
    await screen.findByRole("switch", { name: "Withdrawals in Vietnam" });
    expect(switchState("Withdrawals in Vietnam")).toBe("false");
    first.unmount();

    // Another Super Admin resumes Vietnam's withdrawals while this one is away.
    const reread = deferred<MarketsOverview>();
    api.loadMarketsOverview.mockReturnValue(reread.promise);
    renderOnAppClient(shared);
    await waitFor(() =>
      expect(api.loadMarketsOverview).toHaveBeenCalledTimes(2),
    );
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.getByText("Loading markets")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add a country" })).toBeNull();

    const resumed = overview();
    resumed.view.availability.VN = { launched: true, withdrawalsEnabled: true };
    await act(async () => {
      reread.resolve(resumed);
    });
    await screen.findByRole("switch", { name: "Withdrawals in Vietnam" });
    expect(switchState("Withdrawals in Vietnam")).toBe("true");
  });

  it("on a return visit, opening a country words its payouts from the state read again, not the first visit's", async () => {
    const user = userEvent.setup();
    const shared = makeQueryClient();
    api.loadMarketsOverview.mockResolvedValue(laosClosedOnRule(false));
    const first = renderOnAppClient(shared);
    await screen.findByRole("switch", { name: "New sign-ups in Laos" });
    first.unmount();

    // Another Super Admin resumes Laos's withdrawals (it has a rule) meanwhile.
    api.loadMarketsOverview.mockResolvedValue(laosClosedOnRule(true));
    renderOnAppClient(shared);
    await user.click(
      await screen.findByRole("switch", { name: "New sign-ups in Laos" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Open new sign-ups in Laos?",
    });
    expect(dialog.textContent).toContain(
      "Withdrawals are running there, so members in Laos can also withdraw from now on.",
    );
    expect(dialog.textContent).not.toContain("Withdrawals there stay paused.");
  });

  it("each close or pause question reads the counts again, and never shows the last question's numbers meanwhile", async () => {
    const user = userEvent.setup();
    renderOnAppClient(makeQueryClient());

    await user.click(
      await screen.findByRole("switch", { name: "Withdrawals in Thailand" }),
    );
    const first = await screen.findByRole("dialog", {
      name: "Pause withdrawals in Thailand?",
    });
    await waitFor(() =>
      expect(first.textContent).toContain(
        "9 withdrawal requests from Thailand are waiting for review.",
      ),
    );
    await user.keyboard("{Escape}");

    const later = deferred<typeof SUMMARY>();
    api.loadMarketsSummary.mockReturnValue(later.promise);
    await user.click(
      screen.getByRole("switch", { name: "Withdrawals in Thailand" }),
    );
    await waitFor(() =>
      expect(api.loadMarketsSummary).toHaveBeenCalledTimes(2),
    );
    // Until the new counts answer, the question is not drawn at all.
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      screen.getByText("Checking the current state of Thailand…"),
    ).toBeTruthy();
    expect(document.body.textContent).not.toContain("9 withdrawal requests");

    await act(async () => {
      later.resolve({
        summary: {
          ...SUMMARY.summary,
          items: {
            ...SUMMARY.summary.items,
            TH: {
              counts: {
                members: 15890,
                signups_7d: 214,
                withdrawals_in_review: 12,
              },
            },
          },
        },
      });
    });
    const second = await screen.findByRole("dialog", {
      name: "Pause withdrawals in Thailand?",
    });
    expect(second.textContent).toContain(
      "12 withdrawal requests from Thailand are waiting for review.",
    );
    expect(second.textContent).not.toContain("Counting members…");
  });

  it("a counts read that fails is said at once, not retried behind Counting members", async () => {
    const user = userEvent.setup();
    api.loadMarketsSummary.mockRejectedValue({
      status: 500,
      data: { message: "Internal server error" },
    });
    renderOnAppClient(makeQueryClient());

    await user.click(
      await screen.findByRole("switch", { name: "Withdrawals in Thailand" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Pause withdrawals in Thailand?",
    });
    // The app's client retries a 5xx after 1, 2 and 4 seconds; this read must not.
    await waitFor(() =>
      expect(dialog.textContent).toContain(
        "Counts could not be loaded: Internal server error",
      ),
    );
    expect(api.loadMarketsSummary).toHaveBeenCalledTimes(1);
  });

  it("a read that starts during a save and answers after it, with the state from before it, does not redraw the old state", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("switch", { name: "Withdrawals in Vietnam" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Resume withdrawals in Vietnam?",
    });
    await user.click(await within(dialog).findByRole("checkbox"));

    // The save is slow.
    const write = deferred<MarketsOverview["view"]>();
    api.setMarketSwitch.mockReturnValueOnce(write.promise);
    await user.click(
      within(dialog).getByRole("button", {
        name: "Resume withdrawals in Vietnam",
      }),
    );
    await waitFor(() => expect(api.setMarketSwitch).toHaveBeenCalledTimes(1));

    // Meanwhile the list is read again, slowly, from before the save.
    const reread = deferred<MarketsOverview>();
    api.loadMarketsOverview.mockReturnValueOnce(reread.promise);
    await act(async () => {
      void client.refetchQueries({
        queryKey: ["admin", "markets", "overview"],
      });
    });

    // The save answers; from now on the server reads Running.
    const resumed = overview();
    resumed.view.availability.VN = { launched: true, withdrawalsEnabled: true };
    api.loadMarketsOverview.mockResolvedValue(resumed);
    await act(async () => {
      write.resolve(resumed.view);
    });
    expect(
      await screen.findByText("Withdrawals resumed in Vietnam"),
    ).toBeTruthy();
    expect(switchState("Withdrawals in Vietnam")).toBe("true");

    // The slow read answers last, with the state from before the save. The
    // query cache tells React on a timer, so let that timer run.
    await act(async () => {
      reread.resolve(overview());
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(client.getQueryState(["admin", "markets", "overview"])).toEqual(
      expect.objectContaining({ fetchStatus: "idle" }),
    );
    expect(switchState("Withdrawals in Vietnam")).toBe("true");
  });

  it("a switch saved while the list is read again after Add a country still ends with the new country in the list", async () => {
    const user = userEvent.setup();
    api.addCountry.mockResolvedValue({ countries: [] });
    renderPage();

    await user.click(
      await screen.findByRole("button", { name: "Add a country" }),
    );
    const panel = screen.getByRole("dialog", { name: "Add a country" });
    await user.type(within(panel).getByLabelText("Country code"), "SG");
    await user.type(within(panel).getByLabelText("Name"), "Singapore");
    // The read after Add is slow; the server already has Singapore.
    const slow = deferred<MarketsOverview>();
    api.loadMarketsOverview.mockReturnValueOnce(slow.promise);
    const added = overview();
    added.countries.push({
      iso2: "SG",
      name: "Singapore",
      timezone: "Asia/Bangkok",
      locale_ids: ["en"],
      payout_rails: ["crypto"],
      fee_lane: "USD",
    });
    added.view.availability.SG = { launched: false, withdrawalsEnabled: true };
    api.loadMarketsOverview.mockResolvedValue(added);
    await user.click(
      within(panel).getByRole("button", { name: "Add country" }),
    );
    expect(await screen.findByText("Added Singapore")).toBeTruthy();
    await waitFor(() =>
      expect(api.loadMarketsOverview).toHaveBeenCalledTimes(2),
    );

    // Before that read answers, the admin pauses Thailand's withdrawals.
    const paused = added.view;
    api.setMarketSwitch.mockResolvedValue({
      ...paused,
      availability: {
        ...paused.availability,
        TH: { launched: true, withdrawalsEnabled: false },
      },
    });
    await user.click(
      screen.getByRole("switch", { name: "Withdrawals in Thailand" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Pause withdrawals in Thailand?",
    });
    await user.type(
      within(dialog).getByLabelText("Why are withdrawals pausing?"),
      "Bank outage",
    );
    await user.click(
      within(dialog).getByRole("button", {
        name: "Pause withdrawals",
      }),
    );
    expect(
      await screen.findByText("Withdrawals paused in Thailand"),
    ).toBeTruthy();

    // The dropped read is made again, so Singapore is in the list.
    const table = screen.getByRole("table", { name: "Countries" });
    expect(await within(table).findByText(/Singapore/)).toBeTruthy();
  });

  it("the withdrawals switch that cannot resume stays focusable and does nothing when pressed", async () => {
    const user = userEvent.setup();
    renderPage();
    const laos = await screen.findByRole("switch", {
      name: "Withdrawals in Laos",
    });
    laos.focus();
    expect(document.activeElement).toBe(laos);
    await user.click(laos);
    await user.keyboard(" ");
    // A question waits for its read before it opens, so look after any read
    // the press could have started has answered (review round 6, B46): the
    // press asked nothing, so nothing was read, checked or said.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(api.loadMarketsOverview).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/Checking the current state/)).toBeNull();
    expect(screen.queryByText(/cannot resume/)).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.setMarketSwitch).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(laos);
  });

  it("a live withdrawals switch in a closed country carries its note as its description", async () => {
    api.loadMarketsOverview.mockResolvedValue(laosClosedOnRule(true));
    renderPage();
    const laos = await screen.findByRole("switch", {
      name: "Withdrawals in Laos",
    });
    expect(laos).toHaveAccessibleDescription("No withdrawals while closed");
    expect(laos.getAttribute("aria-disabled")).toBeNull();
  });

  it("draws no switch until the admin's permissions are known", async () => {
    perms.ready = false;
    renderPage();
    await waitFor(() =>
      expect(
        client.getQueryData(["admin", "markets", "overview"]),
      ).toBeTruthy(),
    );
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getByText("Loading markets")).toBeTruthy();
  });

  it("1C Add a country > the list is read again, so the new country is in it", async () => {
    const user = userEvent.setup();
    api.addCountry.mockResolvedValue({ countries: [] });
    renderPage();

    await user.click(
      await screen.findByRole("button", { name: "Add a country" }),
    );
    const panel = screen.getByRole("dialog", { name: "Add a country" });
    await user.type(within(panel).getByLabelText("Country code"), "SG");
    await user.type(within(panel).getByLabelText("Name"), "Singapore");
    const added = overview();
    added.countries.push({
      iso2: "SG",
      name: "Singapore",
      timezone: "Asia/Bangkok",
      locale_ids: ["en"],
      payout_rails: ["crypto"],
      fee_lane: "USD",
    });
    added.view.availability.SG = { launched: false, withdrawalsEnabled: true };
    api.loadMarketsOverview.mockResolvedValue(added);
    await user.click(
      within(panel).getByRole("button", { name: "Add country" }),
    );

    expect(await screen.findByText("Added Singapore")).toBeTruthy();
    expect(await screen.findByText(countText(5, 2))).toBeTruthy();
    const table = screen.getByRole("table", { name: "Countries" });
    expect(within(table).getByText(/Singapore/)).toBeTruthy();
    expect(api.loadMarketsOverview).toHaveBeenCalledTimes(2);
  });

  it("a search from page 2 starts again on page 1, and the pager counts the matches", async () => {
    const user = userEvent.setup();
    const many = overview();
    for (let index = 0; index < 26; index += 1) {
      const code = `Q${String.fromCharCode(65 + index)}`;
      many.countries.push({
        iso2: code,
        name: `Testland ${code}`,
        timezone: "UTC",
        locale_ids: ["en"],
        payout_rails: ["crypto"],
        fee_lane: "USD",
      });
    }
    api.loadMarketsOverview.mockResolvedValue(many);
    renderPage();

    const pages = await screen.findByRole("navigation", {
      name: "Countries pages",
    });
    expect(
      within(pages).getByText("Showing 1 to 25 of 30 results"),
    ).toBeTruthy();
    await user.click(within(pages).getByRole("button", { name: "Next" }));
    expect(
      within(pages).getByText("Showing 26 to 30 of 30 results"),
    ).toBeTruthy();

    await user.type(
      screen.getByRole("searchbox", { name: "Search countries" }),
      "vietnam",
    );
    const table = screen.getByRole("table", { name: "Countries" });
    expect(within(table).getByText(/Vietnam/)).toBeTruthy();
    expect(
      within(
        screen.getByRole("navigation", { name: "Countries pages" }),
      ).getByText("Showing 1 to 1 of 1 results"),
    ).toBeTruthy();
  });
});

/** The toast's whole message: its title and, when there is one, its text. */
function toastWords(title: string): string | null | undefined {
  return screen.getByText(title).parentElement?.textContent;
}

describe("MarketsPage review round 4 cases", () => {
  it("with the page left open, a question reads the state again and is worded from that read", async () => {
    const user = userEvent.setup();
    api.loadMarketsOverview.mockResolvedValue(laosClosedOnRule(false));
    renderOnAppClient(makeQueryClient());
    await screen.findByRole("switch", { name: "New sign-ups in Laos" });
    expect(api.loadMarketsOverview).toHaveBeenCalledTimes(1);

    // Another Super Admin resumes Laos's withdrawals; this page stays open.
    api.loadMarketsOverview.mockResolvedValue(laosClosedOnRule(true));
    await user.click(
      screen.getByRole("switch", { name: "New sign-ups in Laos" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Open new sign-ups in Laos?",
    });
    await waitFor(() =>
      expect(dialog.textContent).toContain(
        "Withdrawals are running there, so members in Laos can also withdraw from now on.",
      ),
    );
    expect(dialog.textContent).not.toContain("Withdrawals there stay paused.");
    expect(api.loadMarketsOverview).toHaveBeenCalledTimes(2);
    // The list behind the question shows the same state.
    expect(switchState("Withdrawals in Laos")).toBe("true");

    const opened = laosClosedOnRule(true).view;
    opened.availability.LA = { launched: true, withdrawalsEnabled: true };
    api.setMarketSwitch.mockResolvedValue(opened);
    await user.click(
      within(dialog).getByRole("button", { name: "Open new sign-ups in Laos" }),
    );
    await waitFor(() => expect(api.setMarketSwitch).toHaveBeenCalledTimes(1));
    expect(api.setMarketSwitch.mock.calls[0][0]).toStrictEqual({
      market: "LA",
      launched: true,
    });
    expect(await screen.findByText("New sign-ups open in Laos")).toBeTruthy();
    expect(toastWords("New sign-ups open in Laos")).toBe(
      "New sign-ups open in LaosWithdrawals are running there too.",
    );
  });

  it("until the question's read answers, it shows no state and has nothing to press", async () => {
    const user = userEvent.setup();
    api.loadMarketsOverview.mockResolvedValue(laosClosedOnRule(false));
    renderPage();
    const toggle = await screen.findByRole("switch", {
      name: "New sign-ups in Laos",
    });

    const reread = deferred<MarketsOverview>();
    api.loadMarketsOverview.mockReturnValueOnce(reread.promise);
    await user.click(toggle);
    expect(
      screen.getByText("Checking the current state of Laos…"),
    ).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Open new sign-ups in Laos" }),
    ).toBeNull();
    expect(document.body.textContent).not.toContain(
      "Withdrawals there stay paused.",
    );
    expect(api.setMarketSwitch).not.toHaveBeenCalled();

    await act(async () => {
      reread.resolve(laosClosedOnRule(false));
    });
    const dialog = await screen.findByRole("dialog", {
      name: "Open new sign-ups in Laos?",
    });
    expect(dialog.textContent).toContain(
      "New members who pick Laos are placed there from now on. Withdrawals there stay paused.",
    );
    expect(dialog.textContent).not.toContain("Checking the current state");
    expect(within(dialog).queryByRole("alert")).toBeNull();
    const confirm = within(dialog).getByRole("button", {
      name: "Open new sign-ups in Laos",
    });

    const opened = laosClosedOnRule(false).view;
    opened.availability.LA = { launched: true, withdrawalsEnabled: false };
    api.setMarketSwitch.mockResolvedValue(opened);
    await user.click(confirm);
    await waitFor(() => expect(api.setMarketSwitch).toHaveBeenCalledTimes(1));
    expect(api.setMarketSwitch.mock.calls[0][0]).toStrictEqual({
      market: "LA",
      launched: true,
    });
  });

  it("after a refusal, the question follows the state read again, and a press before that read answers sends nothing", async () => {
    const user = userEvent.setup();
    api.loadMarketsOverview.mockResolvedValue(laosClosedOnRule(false));
    renderPage();
    await user.click(
      await screen.findByRole("switch", { name: "New sign-ups in Laos" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Open new sign-ups in Laos?",
    });
    await waitFor(() =>
      expect(dialog.textContent).toContain("Withdrawals there stay paused."),
    );

    // Refused. Another admin has resumed Laos meanwhile; the read after the
    // refusal is slow.
    const reread = deferred<MarketsOverview>();
    api.loadMarketsOverview.mockReturnValueOnce(reread.promise);
    api.setMarketSwitch.mockRejectedValueOnce({
      status: 503,
      data: { message: "Service unavailable" },
    });
    const confirm = within(dialog).getByRole("button", {
      name: "Open new sign-ups in Laos",
    });
    await user.click(confirm);
    expect((await within(dialog).findByRole("alert")).textContent).toBe(
      "Service unavailable",
    );
    expect(dialog.textContent).toContain("Checking the current state of Laos…");
    expect(dialog.textContent).not.toContain("Withdrawals there stay paused.");
    await user.click(confirm);
    expect(api.setMarketSwitch).toHaveBeenCalledTimes(1);

    await act(async () => {
      reread.resolve(laosClosedOnRule(true));
    });
    // A different question now: drawn anew from the read.
    await waitFor(() => expect(dialog.isConnected).toBe(false));
    const redrawn = screen.getByRole("dialog", {
      name: "Open new sign-ups in Laos?",
    });
    expect(redrawn.textContent).toContain(
      "Withdrawals are running there, so members in Laos can also withdraw from now on.",
    );
    expect(switchState("Withdrawals in Laos")).toBe("true");

    const opened = laosClosedOnRule(true).view;
    opened.availability.LA = { launched: true, withdrawalsEnabled: true };
    api.setMarketSwitch.mockResolvedValueOnce(opened);
    await user.click(
      within(redrawn).getByRole("button", {
        name: "Open new sign-ups in Laos",
      }),
    );
    await waitFor(() => expect(api.setMarketSwitch).toHaveBeenCalledTimes(2));
    expect(api.setMarketSwitch.mock.calls[1][0]).toStrictEqual({
      market: "LA",
      launched: true,
    });
    expect(
      await screen.findByText("Withdrawals are running there too."),
    ).toBeTruthy();
  });

  it("after a refusal, a read that shows payouts would start with no fee rule asks for the tick", async () => {
    const user = userEvent.setup();
    api.loadMarketsOverview.mockResolvedValue(laosClosedOnRule(false));
    renderPage();
    await user.click(
      await screen.findByRole("switch", { name: "New sign-ups in Laos" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Open new sign-ups in Laos?",
    });
    await waitFor(() =>
      expect(dialog.textContent).toContain("Withdrawals there stay paused."),
    );
    expect(within(dialog).queryByRole("checkbox")).toBeNull();

    // Meanwhile Laos lost its rule and its withdrawals were resumed.
    const running = overview();
    running.view.availability.LA = {
      launched: false,
      withdrawalsEnabled: true,
    };
    api.loadMarketsOverview.mockResolvedValue(running);
    api.setMarketSwitch.mockRejectedValueOnce({
      status: 503,
      data: { message: "Service unavailable" },
    });
    await user.click(
      within(dialog).getByRole("button", { name: "Open new sign-ups in Laos" }),
    );
    await waitFor(() => expect(dialog.isConnected).toBe(false));
    const redrawn = screen.getByRole("dialog", {
      name: "Open new sign-ups in Laos?",
    });
    const tick = within(redrawn).getByRole("checkbox", {
      name: "I checked that members in Laos may withdraw before it has a fee rule.",
    });
    expect(redrawn.textContent).toContain(
      "Laos has no withdrawal fee rule yet: pause its withdrawals first, or add one in Fee structure.",
    );
    const confirm = within(redrawn).getByRole("button", {
      name: "Open new sign-ups in Laos",
    }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    await user.click(tick);
    expect(confirm.disabled).toBe(false);
  });

  it("an early press is said once: a later refusal shows the server's words, not the early notice", async () => {
    const user = userEvent.setup();
    api.loadMarketsOverview.mockResolvedValue(laosClosedOnRule(false));
    renderPage();
    await user.click(
      await screen.findByRole("switch", { name: "New sign-ups in Laos" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Open new sign-ups in Laos?",
    });
    const confirm = within(dialog).getByRole("button", {
      name: "Open new sign-ups in Laos",
    });

    // Pressed while a read the question did not start is out.
    const first = deferred<MarketsOverview>();
    api.loadMarketsOverview.mockReturnValueOnce(first.promise);
    await act(async () => {
      void client.refetchQueries({
        queryKey: ["admin", "markets", "overview"],
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await user.click(confirm);
    expect((await within(dialog).findByRole("alert")).textContent).toMatch(
      /^Still checking/,
    );
    await act(async () => {
      first.resolve(laosClosedOnRule(false));
    });
    await waitFor(() =>
      expect(dialog.textContent).toContain("Withdrawals there stay paused."),
    );

    // Pressed again once read, and refused; the read after it is slow.
    const second = deferred<MarketsOverview>();
    api.loadMarketsOverview.mockReturnValueOnce(second.promise);
    api.setMarketSwitch.mockRejectedValueOnce({
      status: 503,
      data: { message: "Service unavailable" },
    });
    await user.click(confirm);
    await waitFor(() => expect(api.setMarketSwitch).toHaveBeenCalledTimes(1));
    expect((await within(dialog).findByRole("alert")).textContent).toBe(
      "Service unavailable",
    );
    await act(async () => {
      second.resolve(laosClosedOnRule(false));
    });
  });

  it("a refusal holds the question from the frame it shows in, even when the query cache reports its read late", async () => {
    const user = userEvent.setup();
    api.loadMarketsOverview.mockResolvedValue(laosClosedOnRule(false));
    renderPage();
    await user.click(
      await screen.findByRole("switch", { name: "New sign-ups in Laos" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Open new sign-ups in Laos?",
    });
    await waitFor(() =>
      expect(dialog.textContent).toContain("Withdrawals there stay paused."),
    );

    const reread = deferred<MarketsOverview>();
    api.loadMarketsOverview.mockReturnValueOnce(reread.promise);
    api.setMarketSwitch.mockRejectedValueOnce({
      status: 503,
      data: { message: "Service unavailable" },
    });
    // The query cache tells the page about the read 50 ms late.
    notifyManager.setScheduler((callback) => setTimeout(callback, 50));
    try {
      await user.click(
        within(dialog).getByRole("button", {
          name: "Open new sign-ups in Laos",
        }),
      );
      expect((await within(dialog).findByRole("alert")).textContent).toBe(
        "Service unavailable",
      );
      expect(dialog.textContent).toContain(
        "Checking the current state of Laos…",
      );
      expect(dialog.textContent).not.toContain(
        "Withdrawals there stay paused.",
      );
    } finally {
      notifyManager.setScheduler((callback) => setTimeout(callback, 0));
    }
    await act(async () => {
      reread.resolve(laosClosedOnRule(false));
    });
  });

  it("while a read is out after a refusal, the tick that depends on the state is not offered", async () => {
    const user = userEvent.setup();
    // Laos's withdrawals run and it has no fee rule, so opening asks for the tick.
    const running = overview();
    running.view.availability.LA = {
      launched: false,
      withdrawalsEnabled: true,
    };
    api.loadMarketsOverview.mockResolvedValue(running);
    renderPage();
    await user.click(
      await screen.findByRole("switch", { name: "New sign-ups in Laos" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Open new sign-ups in Laos?",
    });
    await user.click(
      await within(dialog).findByRole("checkbox", {
        name: "I checked that members in Laos may withdraw before it has a fee rule.",
      }),
    );

    const reread = deferred<MarketsOverview>();
    api.loadMarketsOverview.mockReturnValueOnce(reread.promise);
    api.setMarketSwitch.mockRejectedValueOnce({
      status: 503,
      data: { message: "Service unavailable" },
    });
    await user.click(
      within(dialog).getByRole("button", { name: "Open new sign-ups in Laos" }),
    );
    await within(dialog).findByRole("alert");
    expect(dialog.textContent).toContain("Checking the current state of Laos…");
    expect(within(dialog).queryByRole("checkbox")).toBeNull();

    // Its withdrawals were paused meanwhile: no tick is asked for.
    await act(async () => {
      reread.resolve(laosClosedOnRule(false));
    });
    await waitFor(() => expect(dialog.isConnected).toBe(false));
    const redrawn = screen.getByRole("dialog", {
      name: "Open new sign-ups in Laos?",
    });
    expect(redrawn.textContent).toContain("Withdrawals there stay paused.");
    expect(within(redrawn).queryByRole("checkbox")).toBeNull();
  });

  it("a question whose change the state read again already shows closes without sending it", async () => {
    const user = userEvent.setup();
    api.loadMarketsOverview.mockResolvedValue(laosClosedOnRule(false));
    renderPage();
    const toggle = await screen.findByRole("switch", {
      name: "New sign-ups in Laos",
    });

    // Another admin opened Laos after this page read it.
    const opened = laosClosedOnRule(false);
    opened.view.availability.LA = { launched: true, withdrawalsEnabled: false };
    api.loadMarketsOverview.mockResolvedValue(opened);
    await user.click(toggle);

    expect(
      await screen.findByText("New sign-ups are already open in Laos"),
    ).toBeTruthy();
    expect(toastWords("New sign-ups are already open in Laos")).toBe(
      "New sign-ups are already open in LaosThe state read again already shows this, so the question closed without sending it.",
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(switchState("New sign-ups in Laos")).toBe("true");
    expect(api.setMarketSwitch).not.toHaveBeenCalled();
  });

  it("after a refusal, a read that shows the change already made closes the question without sending it again", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("switch", { name: "Withdrawals in Vietnam" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Resume withdrawals in Vietnam?",
    });
    await user.click(await within(dialog).findByRole("checkbox"));

    // The answer is lost on the way back, but the write was stored.
    const resumed = overview();
    resumed.view.availability.VN = { launched: true, withdrawalsEnabled: true };
    api.loadMarketsOverview.mockResolvedValue(resumed);
    api.setMarketSwitch.mockRejectedValueOnce({
      status: 504,
      data: { message: "Gateway timeout" },
    });
    await user.click(
      within(dialog).getByRole("button", {
        name: "Resume withdrawals in Vietnam",
      }),
    );

    expect(
      await screen.findByText("Withdrawals are already running in Vietnam"),
    ).toBeTruthy();
    expect(toastWords("Withdrawals are already running in Vietnam")).toBe(
      "Withdrawals are already running in VietnamThe state read again already shows this, so the question closed without sending it again.",
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.setMarketSwitch).toHaveBeenCalledTimes(1);
    expect(switchState("Withdrawals in Vietnam")).toBe("true");
  });

  it("a resume question closes when the state read again shows the country has no fee rule", async () => {
    const user = userEvent.setup();
    api.loadMarketsOverview.mockResolvedValue(laosClosedOnRule(false));
    renderPage();
    const toggle = await screen.findByRole("switch", {
      name: "Withdrawals in Laos",
    });

    // Laos's fee rule was removed after this page read it.
    api.loadMarketsOverview.mockResolvedValue(overview());
    await user.click(toggle);

    expect(
      await screen.findByText("Withdrawals in Laos cannot resume"),
    ).toBeTruthy();
    expect(toastWords("Withdrawals in Laos cannot resume")).toBe(
      "Withdrawals in Laos cannot resumeThe state read again shows no fee rule for Laos, so the question closed without sending it. Add one in Fee structure first.",
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.setMarketSwitch).not.toHaveBeenCalled();
  });

  it("while any read of the list is out, the question shows no state and a press sends nothing", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("switch", { name: "Withdrawals in Thailand" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Pause withdrawals in Thailand?",
    });
    await waitFor(() =>
      expect(dialog.textContent).toContain(
        "Members in Thailand cannot ask for a withdrawal until you resume it.",
      ),
    );
    await user.type(
      within(dialog).getByLabelText("Why are withdrawals pausing?"),
      "Bank outage",
    );

    // A read the question did not start, still out.
    const reread = deferred<MarketsOverview>();
    api.loadMarketsOverview.mockReturnValueOnce(reread.promise);
    await act(async () => {
      void client.refetchQueries({
        queryKey: ["admin", "markets", "overview"],
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(dialog.textContent).toContain(
      "Checking the current state of Thailand…",
    );
    const confirm = within(dialog).getByRole("button", {
      name: "Pause withdrawals",
    });
    await user.click(confirm);
    expect(api.setMarketSwitch).not.toHaveBeenCalled();

    api.setMarketSwitch.mockResolvedValue(overview().view);
    await act(async () => {
      reread.resolve(overview());
    });
    await waitFor(() =>
      expect(dialog.textContent).toContain(
        "Members in Thailand cannot ask for a withdrawal until you resume it.",
      ),
    );
    await user.click(confirm);
    await waitFor(() =>
      expect(api.setMarketSwitch).toHaveBeenCalledWith({
        market: "TH",
        withdrawalsEnabled: false,
        holdReason: "Bank outage",
      }),
    );
  });

  it("a question asked while offline waits for its read, with nothing to press", async () => {
    const user = userEvent.setup();
    renderPage();
    const toggle = await screen.findByRole("switch", {
      name: "New sign-ups in Vietnam",
    });
    // The read waits for the network instead of going out.
    onlineManager.setOnline(false);
    try {
      await user.click(toggle);
      expect(
        screen.getByText(
          "Checking the current state of Vietnam… Waiting for the network to come back.",
        ),
      ).toBeTruthy();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(api.setMarketSwitch).not.toHaveBeenCalled();
    } finally {
      onlineManager.setOnline(true);
    }
    const dialog = await screen.findByRole("dialog", {
      name: "Close new sign-ups in Vietnam?",
    });
    expect(dialog.textContent).toContain(
      "New sign-ups in Vietnam stop right away",
    );
    expect(screen.queryByText(/Checking the current state/)).toBeNull();
  });

  it("a question whose read fails closes, says nothing was sent, and shows 1F", async () => {
    const user = userEvent.setup();
    renderPage();
    const toggle = await screen.findByRole("switch", {
      name: "New sign-ups in Vietnam",
    });
    api.loadMarketsOverview.mockRejectedValue({
      status: 503,
      data: { message: "Service unavailable" },
    });
    await user.click(toggle);

    expect(
      await screen.findByText("Could not load the countries"),
    ).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByText("The question closed")).toBeTruthy();
    expect(api.setMarketSwitch).not.toHaveBeenCalled();
  });

  it("1A > the open count covers every country, not just the ones the search shows", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText(countText(4, 2));
    await user.type(
      screen.getByRole("searchbox", { name: "Search countries" }),
      "laos",
    );
    expect(screen.getByText(countText(4, 2))).toBeTruthy();
  });

  it("1A > a new page size from the last page starts again on page 1", async () => {
    const user = userEvent.setup();
    api.loadMarketsOverview.mockResolvedValue(crowded());
    renderPage();
    const pages = await screen.findByRole("navigation", {
      name: "Countries pages",
    });
    await user.click(within(pages).getByRole("button", { name: "Next" }));
    expect(
      within(pages).getByText("Showing 26 to 32 of 32 results"),
    ).toBeTruthy();

    await user.selectOptions(within(pages).getByRole("combobox"), "10");
    expect(
      within(
        screen.getByRole("navigation", { name: "Countries pages" }),
      ).getByText("Showing 1 to 10 of 32 results"),
    ).toBeTruthy();
  });

  it("a Super Admin limited to no country is told so, read only", async () => {
    perms.countrySet = [];
    renderPage();
    expect(
      await screen.findByText("Read only. Your access covers no country."),
    ).toBeTruthy();
    expect(screen.queryByRole("switch")).toBeNull();
  });

  it("a viewer sees that a closed country pays nothing out, whatever its withdrawals read", async () => {
    perms.apiRole = "viewer";
    api.loadMarketsOverview.mockResolvedValue(laosClosedOnRule(true));
    renderPage();
    await screen.findByRole("table", { name: "Countries" });
    expect(within(rowOf("Laos")).getAllByRole("cell")[2].textContent).toBe(
      "RunningNo withdrawals while closed",
    );
  });

  it("1E > the pause toast says only that withdrawals paused", async () => {
    const user = userEvent.setup();
    const paused = overview().view;
    paused.availability.TH = { launched: true, withdrawalsEnabled: false };
    api.setMarketSwitch.mockResolvedValue(paused);
    renderPage();
    await user.click(
      await screen.findByRole("switch", { name: "Withdrawals in Thailand" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Pause withdrawals in Thailand?",
    });
    await user.type(
      within(dialog).getByLabelText("Why are withdrawals pausing?"),
      "Bank outage",
    );
    await user.click(
      within(dialog).getByRole("button", {
        name: "Pause withdrawals",
      }),
    );
    expect(
      await screen.findByText("Withdrawals paused in Thailand"),
    ).toBeTruthy();
    expect(toastWords("Withdrawals paused in Thailand")).toBe(
      "Withdrawals paused in Thailand",
    );
  });

  it("1C Add a country > opening where the server keeps withdrawals paused says so", async () => {
    const user = userEvent.setup();
    api.addCountry.mockResolvedValue({ countries: [] });
    const opened = overview().view;
    opened.availability.SG = { launched: true, withdrawalsEnabled: false };
    api.setMarketSwitch.mockResolvedValue(opened);
    renderPage();

    await user.click(
      await screen.findByRole("button", { name: "Add a country" }),
    );
    const panel = screen.getByRole("dialog", { name: "Add a country" });
    await user.type(within(panel).getByLabelText("Country code"), "SG");
    await user.type(within(panel).getByLabelText("Name"), "Singapore");
    const openNow = within(panel).getByLabelText("Open to new sign-ups now");
    // The tick carries what opening also does.
    expect(openNow).toHaveAccessibleDescription(
      "Leave off until the app menu and legal documents are ready. Withdrawals run there too once it opens, unless you pause them.",
    );
    await user.click(openNow);
    await user.click(
      within(panel).getByRole("button", { name: "Add country" }),
    );

    expect(await screen.findByText("Added Singapore")).toBeTruthy();
    expect(toastWords("Added Singapore")).toBe(
      "Added SingaporeNew sign-ups are open there. Withdrawals are paused.",
    );
  });
});

/** The countries in the order the list draws them. */
function rowNames(): string[] {
  const table = screen.getByRole("table", { name: "Countries" });
  return within(table)
    .getAllByRole("row")
    .slice(1)
    .map((row) => {
      const cell = within(row).getAllByRole("cell")[0].textContent ?? "";
      return (
        ["Thailand", "Vietnam", "Laos", "Cambodia", "Singapore"].find((name) =>
          cell.includes(name),
        ) ?? cell
      );
    });
}

/** Singapore, added on 1C: closed, on the US dollar lane. */
function withSingapore(): MarketsOverview {
  const data = overview();
  data.countries.push({
    iso2: "SG",
    name: "Singapore",
    timezone: "Asia/Singapore",
    locale_ids: ["en"],
    payout_rails: ["crypto"],
    fee_lane: "USD",
  });
  data.view.availability.SG = { launched: false, withdrawalsEnabled: true };
  return data;
}

/**
 * The description of each dialog at the moment it enters the page: what a
 * screen reader reads as focus moves in.
 */
function watchDialogsOpening(): { described: string[]; stop: () => void } {
  const described: string[] = [];
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      for (const node of Array.from(record.addedNodes)) {
        if (!(node instanceof HTMLElement)) continue;
        const dialogs = node.matches('[role="dialog"]')
          ? [node]
          : Array.from(node.querySelectorAll<HTMLElement>('[role="dialog"]'));
        for (const dialog of dialogs) {
          const id = dialog.getAttribute("aria-describedby") ?? "";
          described.push(document.getElementById(id)?.textContent ?? "");
        }
      }
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });
  return { described, stop: () => observer.disconnect() };
}

describe("MarketsPage review round 5 cases", () => {
  it.each([
    {
      name: "New sign-ups in Laos",
      title: "Open new sign-ups in Laos?",
      data: () => laosClosedOnRule(false),
      does: "New members who pick Laos are placed there from now on. Withdrawals there stay paused.",
    },
    {
      name: "New sign-ups in Vietnam",
      title: "Close new sign-ups in Vietnam?",
      data: overview,
      does: "New sign-ups in Vietnam stop right away: new members who pick Vietnam are placed in Thailand instead. Members already there keep their accounts, but cannot ask for a withdrawal until Vietnam opens again. 1,203 members can sign in there, and 31 joined in the last 7 days. 2 withdrawal requests from Vietnam are waiting for review.",
    },
    {
      name: "Withdrawals in Vietnam",
      title: "Resume withdrawals in Vietnam?",
      data: overview,
      does: "Members in Vietnam can ask for a withdrawal again from now on.",
    },
    {
      name: "Withdrawals in Thailand",
      title: "Pause withdrawals in Thailand?",
      data: overview,
      does: "Members in Thailand cannot ask for a withdrawal until you resume it. 9 withdrawal requests from Thailand are waiting for review. Amount waiting to be asked for: Waiting on the server.",
    },
  ])(
    "$title enters the page with what it does as its description, never Checking",
    async ({ name, title, data, does }) => {
      const user = userEvent.setup();
      api.loadMarketsOverview.mockResolvedValue(data());
      renderPage();
      const toggle = await screen.findByRole("switch", { name });

      const reread = deferred<MarketsOverview>();
      api.loadMarketsOverview.mockReturnValueOnce(reread.promise);
      const watch = watchDialogsOpening();
      try {
        await user.click(toggle);
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 20));
        });
        expect(screen.queryByRole("dialog")).toBeNull();
        await act(async () => {
          reread.resolve(data());
        });
        const dialog = await screen.findByRole("dialog", { name: title });
        expect(dialog).toHaveAccessibleDescription(does);
        expect(dialog.contains(document.activeElement)).toBe(true);
      } finally {
        watch.stop();
      }
      expect(watch.described).toEqual([does]);
    },
  );

  it("a question asked while another waits reads the counts again, and the first one never opens", async () => {
    const user = userEvent.setup();
    renderPage();
    const vietnam = await screen.findByRole("switch", {
      name: "New sign-ups in Vietnam",
    });
    const reread = deferred<MarketsOverview>();
    api.loadMarketsOverview.mockReturnValueOnce(reread.promise);
    await user.click(vietnam);
    // Its counts have answered; its list read has not.
    await waitFor(() =>
      expect(
        client.getQueryState(["admin", "markets", "summary"])?.status,
      ).toBe("success"),
    );
    expect(api.loadMarketsSummary).toHaveBeenCalledTimes(1);
    expect(
      screen.getByText("Checking the current state of Vietnam…"),
    ).toBeTruthy();

    api.loadMarketsSummary.mockResolvedValueOnce({
      summary: {
        ...SUMMARY.summary,
        items: {
          ...SUMMARY.summary.items,
          TH: {
            counts: {
              members: 15890,
              signups_7d: 214,
              withdrawals_in_review: 12,
            },
          },
        },
      },
    });
    await user.click(
      screen.getByRole("switch", { name: "Withdrawals in Thailand" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Pause withdrawals in Thailand?",
    });
    expect(api.loadMarketsSummary).toHaveBeenCalledTimes(2);
    expect(dialog).toHaveAccessibleDescription(
      "Members in Thailand cannot ask for a withdrawal until you resume it. 12 withdrawal requests from Thailand are waiting for review. Amount waiting to be asked for: Waiting on the server.",
    );
    expect(screen.queryByText(/Checking the current state/)).toBeNull();

    await act(async () => {
      reread.resolve(overview());
    });
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(
      screen.queryByRole("dialog", { name: "Close new sign-ups in Vietnam?" }),
    ).toBeNull();
  });

  it("a question opens only once its read answers, so a screen reader hears what it does as it opens", async () => {
    const user = userEvent.setup();
    api.loadMarketsOverview.mockResolvedValue(laosClosedOnRule(false));
    renderPage();
    const toggle = await screen.findByRole("switch", {
      name: "New sign-ups in Laos",
    });
    // The polite line is in the page before any question, so it is announced.
    const regions = screen.getAllByRole("status");

    const reread = deferred<MarketsOverview>();
    api.loadMarketsOverview.mockReturnValueOnce(reread.promise);
    await user.click(toggle);
    expect(screen.queryByRole("dialog")).toBeNull();
    const waiting = screen.getByText("Checking the current state of Laos…");
    expect(waiting.getAttribute("role")).toBe("status");
    expect(regions).toContain(waiting);
    expect(document.activeElement).toBe(toggle);

    // Another admin resumed Laos's withdrawals meanwhile.
    await act(async () => {
      reread.resolve(laosClosedOnRule(true));
    });
    const dialog = await screen.findByRole("dialog", {
      name: "Open new sign-ups in Laos?",
    });
    expect(dialog).toHaveAccessibleDescription(
      "New members who pick Laos are placed there from now on. Withdrawals are running there, so members in Laos can also withdraw from now on.",
    );
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(screen.queryByText(/Checking the current state/)).toBeNull();
    expect(within(dialog).queryByRole("alert")).toBeNull();
  });

  it("a close question opens once its counts answer too, with the counts in its description", async () => {
    const user = userEvent.setup();
    const counts = deferred<typeof SUMMARY>();
    api.loadMarketsSummary.mockReturnValueOnce(counts.promise);
    renderPage();
    await user.click(
      await screen.findByRole("switch", { name: "New sign-ups in Vietnam" }),
    );
    // The list has been read again; the counts are still out.
    await waitFor(() =>
      expect(api.loadMarketsOverview).toHaveBeenCalledTimes(2),
    );
    await waitFor(() =>
      expect(
        client.getQueryState(["admin", "markets", "overview"])?.fetchStatus,
      ).toBe("idle"),
    );
    expect(api.loadMarketsSummary).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      screen.getByText("Checking the current state of Vietnam…"),
    ).toBeTruthy();

    await act(async () => {
      counts.resolve(SUMMARY);
    });
    const dialog = await screen.findByRole("dialog", {
      name: "Close new sign-ups in Vietnam?",
    });
    expect(dialog).toHaveAccessibleDescription(
      "New sign-ups in Vietnam stop right away: new members who pick Vietnam are placed in Thailand instead. Members already there keep their accounts, but cannot ask for a withdrawal until Vietnam opens again. 1,203 members can sign in there, and 31 joined in the last 7 days. 2 withdrawal requests from Vietnam are waiting for review.",
    );
    expect(document.activeElement).toBe(
      within(dialog).getByLabelText("Why are new sign-ups closing?"),
    );
  });

  it("after a refusal, a read that changes the question draws it anew: focus moves in and its description is the state now", async () => {
    const user = userEvent.setup();
    api.loadMarketsOverview.mockResolvedValue(laosClosedOnRule(false));
    renderPage();
    await user.click(
      await screen.findByRole("switch", { name: "New sign-ups in Laos" }),
    );
    const before = await screen.findByRole("dialog", {
      name: "Open new sign-ups in Laos?",
    });
    expect(before).toHaveAccessibleDescription(
      "New members who pick Laos are placed there from now on. Withdrawals there stay paused.",
    );

    // Refused; another admin resumed Laos's withdrawals meanwhile.
    const reread = deferred<MarketsOverview>();
    api.loadMarketsOverview.mockReturnValueOnce(reread.promise);
    api.setMarketSwitch.mockRejectedValueOnce({
      status: 503,
      data: { message: "Service unavailable" },
    });
    await user.click(
      within(before).getByRole("button", { name: "Open new sign-ups in Laos" }),
    );
    expect((await within(before).findByRole("alert")).textContent).toBe(
      "Service unavailable",
    );
    await act(async () => {
      reread.resolve(laosClosedOnRule(true));
    });

    await waitFor(() => expect(before.isConnected).toBe(false));
    const after = await screen.findByRole("dialog", {
      name: "Open new sign-ups in Laos?",
    });
    expect(after).toHaveAccessibleDescription(
      "New members who pick Laos are placed there from now on. Withdrawals are running there, so members in Laos can also withdraw from now on.",
    );
    expect(after.contains(document.activeElement)).toBe(true);
    expect(within(after).getByRole("alert").textContent).toBe(
      "Service unavailable",
    );
  });

  it("after a refusal, a read that leaves the question as it was keeps the reason, and says it was read again", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("switch", { name: "New sign-ups in Vietnam" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Close new sign-ups in Vietnam?",
    });
    const reason = within(dialog).getByLabelText(
      "Why are new sign-ups closing?",
    ) as HTMLTextAreaElement;
    await user.type(reason, "Paused launch");

    const reread = deferred<MarketsOverview>();
    api.loadMarketsOverview.mockReturnValueOnce(reread.promise);
    api.setMarketSwitch.mockRejectedValueOnce({
      status: 503,
      data: { message: "Service unavailable" },
    });
    await user.click(
      within(dialog).getByRole("button", {
        name: "Close sign-ups",
      }),
    );
    expect((await within(dialog).findByRole("alert")).textContent).toBe(
      "Service unavailable",
    );
    await act(async () => {
      reread.resolve(overview());
    });

    await waitFor(() =>
      expect(within(dialog).getByRole("alert").textContent).toBe(
        "Service unavailable. Vietnam was read again, and the question has not changed.",
      ),
    );
    expect(dialog.isConnected).toBe(true);
    expect(reason.value).toBe("Paused launch");
    expect(dialog).toHaveAccessibleDescription(
      /1,203 members can sign in there/,
    );
  });

  it("a read nobody waited on leaves an unchanged question as it was, with nothing said", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("switch", { name: "Withdrawals in Thailand" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Pause withdrawals in Thailand?",
    });
    const reason = within(dialog).getByLabelText(
      "Why are withdrawals pausing?",
    ) as HTMLTextAreaElement;
    await user.type(reason, "Bank outage");

    const reread = deferred<MarketsOverview>();
    api.loadMarketsOverview.mockReturnValueOnce(reread.promise);
    await act(async () => {
      void client.refetchQueries({
        queryKey: ["admin", "markets", "overview"],
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(dialog.textContent).toContain(
      "Checking the current state of Thailand…",
    );
    await act(async () => {
      reread.resolve(overview());
    });
    await waitFor(() =>
      expect(dialog.textContent).toContain(
        "Members in Thailand cannot ask for a withdrawal until you resume it.",
      ),
    );
    expect(dialog.isConnected).toBe(true);
    expect(within(dialog).queryByRole("alert")).toBeNull();
    expect(reason.value).toBe("Bank outage");
  });

  it("while the counts are read again, the question shows no state and a press sends nothing; new counts draw it anew", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("switch", { name: "Withdrawals in Thailand" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Pause withdrawals in Thailand?",
    });
    await user.type(
      within(dialog).getByLabelText("Why are withdrawals pausing?"),
      "Bank outage",
    );

    const later = deferred<typeof SUMMARY>();
    api.loadMarketsSummary.mockReturnValueOnce(later.promise);
    await act(async () => {
      void client.refetchQueries({
        queryKey: ["admin", "markets", "summary"],
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(dialog.textContent).toContain(
      "Checking the current state of Thailand…",
    );
    expect(dialog.textContent).not.toContain("9 withdrawal requests");
    await user.click(
      within(dialog).getByRole("button", {
        name: "Pause withdrawals",
      }),
    );
    expect(api.setMarketSwitch).not.toHaveBeenCalled();

    await act(async () => {
      later.resolve({
        summary: {
          ...SUMMARY.summary,
          items: {
            ...SUMMARY.summary.items,
            TH: {
              counts: {
                members: 15890,
                signups_7d: 214,
                withdrawals_in_review: 12,
              },
            },
          },
        },
      });
    });
    await waitFor(() => expect(dialog.isConnected).toBe(false));
    const redrawn = screen.getByRole("dialog", {
      name: "Pause withdrawals in Thailand?",
    });
    expect(redrawn).toHaveAccessibleDescription(
      "Members in Thailand cannot ask for a withdrawal until you resume it. 12 withdrawal requests from Thailand are waiting for review. Amount waiting to be asked for: Waiting on the server.",
    );
    expect(redrawn.contains(document.activeElement)).toBe(true);
  });

  it.each(["Cancel", "Escape"] as const)(
    "a question drawn anew by new counts, then closed with %s > focus goes back to the switch, not the page body (#5210)",
    async (how) => {
      const user = userEvent.setup();
      renderPage();
      const toggle = await screen.findByRole("switch", {
        name: "Withdrawals in Thailand",
      });
      await user.click(toggle);
      const dialog = await screen.findByRole("dialog", {
        name: "Pause withdrawals in Thailand?",
      });
      const later = deferred<typeof SUMMARY>();
      api.loadMarketsSummary.mockReturnValueOnce(later.promise);
      await act(async () => {
        void client.refetchQueries({
          queryKey: ["admin", "markets", "summary"],
        });
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      await act(async () => {
        later.resolve({
          summary: {
            ...SUMMARY.summary,
            items: {
              ...SUMMARY.summary.items,
              TH: {
                counts: {
                  members: 15890,
                  signups_7d: 214,
                  withdrawals_in_review: 12,
                },
              },
            },
          },
        });
      });
      await waitFor(() => expect(dialog.isConnected).toBe(false));
      const redrawn = screen.getByRole("dialog", {
        name: "Pause withdrawals in Thailand?",
      });
      expect(redrawn.contains(document.activeElement)).toBe(true);
      if (how === "Cancel") {
        await user.click(
          within(redrawn).getByRole("button", { name: "Cancel" }),
        );
      } else {
        await user.keyboard("{Escape}");
      }
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(
        screen.getByRole("switch", { name: "Withdrawals in Thailand" }),
      ).toHaveFocus();
    },
  );

  it("the read-again note goes while the question is read again, and when it is pressed", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("switch", { name: "New sign-ups in Vietnam" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Close new sign-ups in Vietnam?",
    });
    api.setMarketSwitch.mockRejectedValueOnce({
      status: 503,
      data: { message: "Service unavailable" },
    });
    await user.click(
      within(dialog).getByLabelText("Why are new sign-ups closing?"),
    );
    // A reason of exactly 500 characters, refused by the server.
    await user.paste("x".repeat(500));
    await user.click(
      within(dialog).getByRole("button", {
        name: "Close sign-ups",
      }),
    );
    await waitFor(() =>
      expect(within(dialog).getByRole("alert").textContent).toBe(
        "Service unavailable. Vietnam was read again, and the question has not changed.",
      ),
    );

    // Read again: the note goes while the read is out.
    const reread = deferred<MarketsOverview>();
    api.loadMarketsOverview.mockReturnValueOnce(reread.promise);
    await act(async () => {
      void client.refetchQueries({
        queryKey: ["admin", "markets", "overview"],
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(within(dialog).getByRole("alert").textContent).toBe(
      "Service unavailable",
    );
    await act(async () => {
      reread.resolve(overview());
    });
    await waitFor(() =>
      expect(within(dialog).getByRole("alert").textContent).toMatch(
        /has not changed\.$/,
      ),
    );

    // Pressed with a reason over the limit: only that is said.
    await user.click(
      within(dialog).getByLabelText("Why are new sign-ups closing?"),
    );
    await user.paste("y");
    await user.click(
      within(dialog).getByRole("button", {
        name: "Close sign-ups",
      }),
    );
    expect(within(dialog).getByRole("alert").textContent).toBe(
      "Keep the reason to 500 characters or fewer. It has 501.",
    );
    expect(api.setMarketSwitch).toHaveBeenCalledTimes(1);
  });

  it("an early press is told when the read answers and the question has not changed", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("switch", { name: "Withdrawals in Thailand" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Pause withdrawals in Thailand?",
    });
    await user.type(
      within(dialog).getByLabelText("Why are withdrawals pausing?"),
      "Bank outage",
    );

    // A read the question did not start.
    const reread = deferred<MarketsOverview>();
    api.loadMarketsOverview.mockReturnValueOnce(reread.promise);
    await act(async () => {
      void client.refetchQueries({
        queryKey: ["admin", "markets", "overview"],
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await user.click(
      within(dialog).getByRole("button", {
        name: "Pause withdrawals",
      }),
    );
    expect(within(dialog).getByRole("alert").textContent).toMatch(
      /^Still checking/,
    );
    await act(async () => {
      reread.resolve(overview());
    });
    await waitFor(() =>
      expect(within(dialog).getByRole("alert").textContent).toBe(
        "Thailand was read again, and the question has not changed.",
      ),
    );
    expect(api.setMarketSwitch).not.toHaveBeenCalled();
  });

  it("a question asked offline waits on the status line, which Cancel ends, so nothing opens when the network is back", async () => {
    const user = userEvent.setup();
    renderPage();
    const toggle = await screen.findByRole("switch", {
      name: "New sign-ups in Vietnam",
    });
    onlineManager.setOnline(false);
    try {
      await user.click(toggle);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(
        screen.getByText(
          "Checking the current state of Vietnam… Waiting for the network to come back.",
        ),
      ).toBeTruthy();
      await user.click(screen.getByRole("button", { name: "Cancel" }));
      expect(screen.queryByText(/Checking the current state/)).toBeNull();
    } finally {
      onlineManager.setOnline(true);
    }
    await waitFor(() =>
      expect(api.loadMarketsOverview).toHaveBeenCalledTimes(2),
    );
    await waitFor(() =>
      expect(
        client.getQueryState(["admin", "markets", "overview"])?.fetchStatus,
      ).toBe("idle"),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.setMarketSwitch).not.toHaveBeenCalled();
  });

  it("1C Add a country > while it is being added, a polite status says so", async () => {
    const user = userEvent.setup();
    const create = deferred<{ countries: [] }>();
    api.addCountry.mockReturnValue(create.promise);
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Add a country" }),
    );
    const panel = screen.getByRole("dialog", { name: "Add a country" });
    const regions = within(panel).getAllByRole("status");
    await user.type(within(panel).getByLabelText("Country code"), "SG");
    await user.type(within(panel).getByLabelText("Name"), "Singapore");
    await user.click(
      within(panel).getByRole("button", { name: "Add country" }),
    );
    const adding = await within(panel).findByText("Adding Singapore…");
    expect(adding.getAttribute("role")).toBe("status");
    expect(regions).toContain(adding);
    // Every field is off while it is being added.
    for (const label of ["Country code", "Name", "Time zone", "Fee rule"]) {
      expect(within(panel).getByLabelText(label)).toBeDisabled();
    }
    await act(async () => {
      create.resolve({ countries: [] });
    });
    expect(await screen.findByText("Added Singapore")).toBeTruthy();
  });

  it("on a return visit the order comes from the state read again, not the cached one", async () => {
    const shared = makeQueryClient();
    const first = renderOnAppClient(shared);
    await screen.findByRole("table", { name: "Countries" });
    expect(rowNames()).toEqual(["Thailand", "Vietnam", "Laos", "Cambodia"]);
    first.unmount();

    // Another Super Admin opens Laos while this one is away.
    const opened = overview();
    opened.view.availability.LA = { launched: true, withdrawalsEnabled: false };
    api.loadMarketsOverview.mockResolvedValue(opened);
    renderOnAppClient(shared);
    await waitFor(() =>
      expect(switchState("New sign-ups in Laos")).toBe("true"),
    );
    expect(rowNames()).toEqual(["Thailand", "Laos", "Vietnam", "Cambodia"]);
  });

  it("after Add a country, a flipped row keeps its place in the list as read again", async () => {
    const user = userEvent.setup();
    api.addCountry.mockResolvedValue({ countries: [] });
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Add a country" }),
    );
    const panel = screen.getByRole("dialog", { name: "Add a country" });
    await user.type(within(panel).getByLabelText("Country code"), "SG");
    await user.type(within(panel).getByLabelText("Name"), "Singapore");
    api.loadMarketsOverview.mockResolvedValue(withSingapore());
    await user.click(
      within(panel).getByRole("button", { name: "Add country" }),
    );
    await screen.findByText(countText(5, 2));
    expect(rowNames()).toEqual([
      "Thailand",
      "Vietnam",
      "Laos",
      "Cambodia",
      "Singapore",
    ]);

    // Opened, Laos would rank before Vietnam; it keeps its place.
    const opened = withSingapore().view;
    opened.availability.LA = { launched: true, withdrawalsEnabled: false };
    api.setMarketSwitch.mockResolvedValue(opened);
    await user.click(
      screen.getByRole("switch", { name: "New sign-ups in Laos" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Open new sign-ups in Laos?",
    });
    await user.click(
      within(dialog).getByRole("button", { name: "Open new sign-ups in Laos" }),
    );
    expect(await screen.findByText("New sign-ups open in Laos")).toBeTruthy();
    expect(switchState("New sign-ups in Laos")).toBe("true");
    expect(rowNames()).toEqual([
      "Thailand",
      "Vietnam",
      "Laos",
      "Cambodia",
      "Singapore",
    ]);
  });

  it("a country whose withdrawals run with no fee rule can still be paused", async () => {
    const user = userEvent.setup();
    const running = overview();
    running.view.availability.LA = { launched: true, withdrawalsEnabled: true };
    api.loadMarketsOverview.mockResolvedValue(running);
    const paused = overview().view;
    paused.availability.LA = { launched: true, withdrawalsEnabled: false };
    api.setMarketSwitch.mockResolvedValue(paused);
    renderPage();

    const toggle = await screen.findByRole("switch", {
      name: "Withdrawals in Laos",
    });
    expect(toggle).toBeEnabled();
    expect(toggle.getAttribute("aria-disabled")).toBeNull();
    await user.click(toggle);
    const dialog = await screen.findByRole("dialog", {
      name: "Pause withdrawals in Laos?",
    });
    await user.type(
      within(dialog).getByLabelText("Why are withdrawals pausing?"),
      "No fee rule yet",
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Pause withdrawals" }),
    );
    await waitFor(() =>
      expect(api.setMarketSwitch).toHaveBeenCalledWith({
        market: "LA",
        withdrawalsEnabled: false,
        holdReason: "No fee rule yet",
      }),
    );
    expect(await screen.findByText("Withdrawals paused in Laos")).toBeTruthy();
  });

  it("a question whose read has no state for the country closes without sending, and says so", async () => {
    const user = userEvent.setup();
    api.loadMarketsOverview.mockResolvedValue(laosClosedOnRule(false));
    renderPage();
    const toggle = await screen.findByRole("switch", {
      name: "New sign-ups in Laos",
    });

    const unknown = laosClosedOnRule(false);
    delete unknown.view.availability.LA;
    api.loadMarketsOverview.mockResolvedValue(unknown);
    await user.click(toggle);

    expect(await screen.findByText("The question closed")).toBeTruthy();
    expect(toastWords("The question closed")).toBe(
      "The question closedThe state read again has nothing for Laos, so the question closed without sending it.",
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.setMarketSwitch).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("switch", { name: "New sign-ups in Laos" }),
    ).toBeNull();
  });

  it("after a refusal, a read with no state for the country closes the question without sending it again", async () => {
    const user = userEvent.setup();
    api.loadMarketsOverview.mockResolvedValue(laosClosedOnRule(false));
    renderPage();
    await user.click(
      await screen.findByRole("switch", { name: "New sign-ups in Laos" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Open new sign-ups in Laos?",
    });
    const unknown = laosClosedOnRule(false);
    delete unknown.view.availability.LA;
    api.loadMarketsOverview.mockResolvedValue(unknown);
    api.setMarketSwitch.mockRejectedValueOnce({
      status: 503,
      data: { message: "Service unavailable" },
    });
    await user.click(
      within(dialog).getByRole("button", { name: "Open new sign-ups in Laos" }),
    );

    expect(await screen.findByText("The question closed")).toBeTruthy();
    expect(toastWords("The question closed")).toBe(
      "The question closedThe state read again has nothing for Laos, so the question closed without sending it again.",
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.setMarketSwitch).toHaveBeenCalledTimes(1);
  });

  it("a refusal is not carried into the next question after Cancel", async () => {
    const user = userEvent.setup();
    api.loadMarketsOverview.mockResolvedValue(laosClosedOnRule(false));
    renderPage();
    await user.click(
      await screen.findByRole("switch", { name: "New sign-ups in Laos" }),
    );
    const first = await screen.findByRole("dialog", {
      name: "Open new sign-ups in Laos?",
    });
    api.setMarketSwitch.mockRejectedValueOnce({
      status: 503,
      data: { message: "Service unavailable" },
    });
    await user.click(
      within(first).getByRole("button", { name: "Open new sign-ups in Laos" }),
    );
    await waitFor(() =>
      expect(
        screen.getByRole("dialog").querySelector('[role="alert"]')?.textContent,
      ).toMatch(/^Service unavailable/),
    );
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Cancel",
      }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    await user.click(
      screen.getByRole("switch", { name: "New sign-ups in Laos" }),
    );
    const second = await screen.findByRole("dialog", {
      name: "Open new sign-ups in Laos?",
    });
    expect(within(second).queryByRole("alert")).toBeNull();
  });

  it("an early press in one question is not carried into the next", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("switch", { name: "Withdrawals in Thailand" }),
    );
    const first = await screen.findByRole("dialog", {
      name: "Pause withdrawals in Thailand?",
    });
    await user.type(
      within(first).getByLabelText("Why are withdrawals pausing?"),
      "Bank outage",
    );
    const reread = deferred<MarketsOverview>();
    api.loadMarketsOverview.mockReturnValueOnce(reread.promise);
    await act(async () => {
      void client.refetchQueries({
        queryKey: ["admin", "markets", "overview"],
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await user.click(
      within(first).getByRole("button", {
        name: "Pause withdrawals",
      }),
    );
    expect(within(first).getByRole("alert").textContent).toMatch(
      /^Still checking/,
    );
    await user.click(within(first).getByRole("button", { name: "Cancel" }));
    await act(async () => {
      reread.resolve(overview());
    });

    await user.click(
      screen.getByRole("switch", { name: "Withdrawals in Thailand" }),
    );
    const second = await screen.findByRole("dialog", {
      name: "Pause withdrawals in Thailand?",
    });
    expect(within(second).queryByRole("alert")).toBeNull();
  });

  it("a viewer's Open pill is green and Closed is not", async () => {
    perms.apiRole = "viewer";
    renderPage();
    await screen.findByRole("table", { name: "Countries" });
    const open = within(
      within(rowOf("Vietnam")).getAllByRole("cell")[1],
    ).getByText("Open");
    expect(open.className).toContain(STATUS_TONE_CLASSES.positive);
    const closed = within(
      within(rowOf("Laos")).getAllByRole("cell")[1],
    ).getByText("Closed");
    expect(closed.className).not.toContain(STATUS_TONE_CLASSES.positive);
  });

  it("1A > New sign-ups filters the list to open or closed countries, and Clear filters shows them all", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("table", { name: "Countries" });
    const filter = screen.getByRole("combobox", { name: "New sign-ups" });
    expect(
      within(filter)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["All", "Open", "Closed"]);

    await user.selectOptions(filter, "Closed");
    expect(rowNames()).toEqual(["Laos"]);
    // The count line still covers every country.
    expect(screen.getByText(countText(4, 2))).toBeTruthy();
    await user.selectOptions(filter, "Open");
    expect(rowNames()).toEqual(["Thailand", "Vietnam"]);

    await user.type(
      screen.getByRole("searchbox", { name: "Search countries" }),
      "laos",
    );
    expect(screen.getByText("No country matches these filters")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(rowNames()).toEqual(["Thailand", "Vietnam", "Laos", "Cambodia"]);
    expect(
      (
        screen.getByRole("combobox", {
          name: "New sign-ups",
        }) as HTMLSelectElement
      ).value,
    ).toBe("all");
  });

  it("1A > a New sign-ups filter from page 2 starts again on page 1, and the pager counts the matches", async () => {
    const user = userEvent.setup();
    const many = overview();
    for (let index = 0; index < 26; index += 1) {
      const code = `Q${String.fromCharCode(65 + index)}`;
      many.countries.push({
        iso2: code,
        name: `Testland ${code}`,
        timezone: "UTC",
        locale_ids: ["en"],
        payout_rails: ["crypto"],
        fee_lane: "USD",
      });
    }
    api.loadMarketsOverview.mockResolvedValue(many);
    renderPage();
    const pages = await screen.findByRole("navigation", {
      name: "Countries pages",
    });
    await user.click(within(pages).getByRole("button", { name: "Next" }));
    expect(
      within(pages).getByText("Showing 26 to 30 of 30 results"),
    ).toBeTruthy();

    await user.selectOptions(
      screen.getByRole("combobox", { name: "New sign-ups" }),
      "Open",
    );
    expect(rowNames()).toEqual(["Thailand", "Vietnam"]);
    expect(
      within(
        screen.getByRole("navigation", { name: "Countries pages" }),
      ).getByText("Showing 1 to 2 of 2 results"),
    ).toBeTruthy();
  });
});

describe("MarketsPage follow-up cases (option A, review round 6 Lows)", () => {
  it("1F > with no words from the server, the board's reason says to try again", async () => {
    api.loadMarketsOverview.mockRejectedValueOnce(new Error(""));
    renderPage();
    expect(
      await screen.findByText("Could not load the countries"),
    ).toBeTruthy();
    expect(
      screen.getByText("The server did not answer. Try again in a moment."),
    ).toBeTruthy();
    expect(screen.queryByRole("switch")).toBeNull();
  });

  it("an open question asked offline waits for its read, and never draws from the list as it was (B13)", async () => {
    const user = userEvent.setup();
    renderPage();
    const toggle = await screen.findByRole("switch", {
      name: "New sign-ups in Laos",
    });
    // Opening reads no counts, so only the list's own read waits.
    onlineManager.setOnline(false);
    try {
      await user.click(toggle);
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(
        screen.getByText(
          "Checking the current state of Laos… Waiting for the network to come back.",
        ),
      ).toBeTruthy();
    } finally {
      onlineManager.setOnline(true);
    }
    const dialog = await screen.findByRole("dialog", {
      name: "Open new sign-ups in Laos?",
    });
    expect(dialog).toHaveAccessibleDescription(
      "New members who pick Laos are placed there from now on. Withdrawals there stay paused.",
    );
    expect(api.loadMarketsSummary).not.toHaveBeenCalled();
  });

  it("Escape on the checking line ends the question: nothing opens when the read answers, and focus stays on the switch", async () => {
    const user = userEvent.setup();
    renderPage();
    const toggle = await screen.findByRole("switch", {
      name: "New sign-ups in Vietnam",
    });
    const reread = deferred<MarketsOverview>();
    api.loadMarketsOverview.mockReturnValueOnce(reread.promise);
    await user.click(toggle);
    expect(
      screen.getByText("Checking the current state of Vietnam…"),
    ).toBeTruthy();

    await user.keyboard("{Escape}");
    expect(screen.queryByText(/Checking the current state/)).toBeNull();
    expect(document.activeElement).toBe(toggle);

    await act(async () => {
      reread.resolve(overview());
    });
    await waitFor(() =>
      expect(
        client.getQueryState(["admin", "markets", "overview"])?.fetchStatus,
      ).toBe("idle"),
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.setMarketSwitch).not.toHaveBeenCalled();
  });

  it("Cancel on the checking line ends the question and hands focus back to the switch", async () => {
    const user = userEvent.setup();
    renderPage();
    const toggle = await screen.findByRole("switch", {
      name: "Withdrawals in Thailand",
    });
    const reread = deferred<MarketsOverview>();
    api.loadMarketsOverview.mockReturnValueOnce(reread.promise);
    await user.click(toggle);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByText(/Checking the current state/)).toBeNull();
    expect(document.activeElement).toBe(toggle);

    await act(async () => {
      reread.resolve(overview());
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("MarketsPage below 768px (#5707 S12)", () => {
  usePhoneWindow();

  it("draws each country as a card with its switches, fee rule and Open link, from the same data as the table", async () => {
    renderPage();
    await screen.findByRole("list", { name: "Countries" });
    const cards = expectCards("Countries", "Thailand (TH)");
    expect(cards).toHaveLength(4);
    expectCardParts(cards[0], {
      facts: ["New sign-ups", "Withdrawals", "Fee rule", "Legal"],
      folded: ["Country", "App menu"],
      action: "Open Thailand",
    });
    expect(
      within(cards[0])
        .getByRole("link", { name: "Open Thailand" })
        .getAttribute("href"),
    ).toBe("/markets/TH");
    expect(within(cards[0]).getByText("Uses the global rule")).toBeTruthy();
    expectShown(
      within(cards[1]).getByRole("switch", {
        name: "New sign-ups in Vietnam",
      }),
    );
    expect(
      within(cards[1]).getByRole("heading", { name: "Vietnam (VN)" }),
    ).toBeTruthy();
  });
});
