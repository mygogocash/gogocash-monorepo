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
  QueryClient,
  QueryClientProvider,
  notifyManager,
  onlineManager,
} from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { makeQueryClient } from "@/lib/query/queryClient";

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

/** The page's query client, so a test can make a background re-read fail. */
let client: QueryClient;

function renderPage() {
  client = new QueryClient({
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
    expect(
      await screen.findByText("4 countries · 2 open to new sign-ups"),
    ).toBeTruthy();
    // Closing also stops withdrawals for members already there (the gate needs launched).
    expect(
      screen.getByText(
        "Switches take effect right away. Closing a country stops new sign-ups there, and stops withdrawals for members already placed without moving them. Thailand is the home country and is always open.",
      ),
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
    // When the country was set, from the server's record, not the time now.
    expect(
      within(vn).getByText(
        `VN · Set ${formatDateTimeLine("2026-10-27T03:15:00.000Z")}`,
      ),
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
      "US dollar lane: uses the US dollar rule",
      "Thai baht lane: needs its own rule in Fee structure",
    ]);
    // On the US dollar lane, opening starts payouts too, and the panel says so.
    expect(
      within(panel).getByText(
        "Withdrawals run there too once it opens, unless you pause them.",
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
    // Closing also stops withdrawals for the members already there.
    expect(dialog.textContent).toContain(
      "Members already there keep their accounts, but cannot ask for a withdrawal until Vietnam opens again.",
    );
    expect(dialog.textContent).toContain(
      "2 withdrawal requests from Vietnam are waiting for review.",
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
    // The list is read again so each switch shows what is stored: once when
    // the question opened, and again after the refusal.
    await waitFor(() =>
      expect(api.loadMarketsOverview).toHaveBeenCalledTimes(3),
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
    const dialog = screen.getByRole("dialog", {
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
    const dialog = screen.getByRole("dialog", {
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
    const dialog = screen.getByRole("dialog", {
      name: "Close new sign-ups in Zambia?",
    });
    await user.type(
      within(dialog).getByLabelText("Why are new sign-ups closing?"),
      "Test",
    );
    await user.click(
      within(dialog).getByRole("button", {
        name: "Close new sign-ups in Zambia",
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
    const dialog = screen.getByRole("dialog", {
      name: "Close new sign-ups in Vietnam?",
    });
    await user.click(
      within(dialog).getByLabelText("Why are new sign-ups closing?"),
    );
    await user.paste("x".repeat(501));
    await user.click(
      within(dialog).getByRole("button", {
        name: "Close new sign-ups in Vietnam",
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

    expect(await screen.findByText("Could not load markets")).toBeTruthy();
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
    expect(
      await screen.findByText("1 country · 1 open to new sign-ups"),
    ).toBeTruthy();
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
    const dialog = screen.getByRole("dialog", {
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
    const dialog = screen.getByRole("dialog", {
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
    const dialog = screen.getByRole("dialog", {
      name: "Pause withdrawals in Thailand?",
    });
    await user.click(
      within(dialog).getByLabelText("Why are withdrawals pausing?"),
    );
    await user.paste("x".repeat(500));
    await user.click(
      within(dialog).getByRole("button", {
        name: "Pause withdrawals in Thailand",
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
      screen.getByRole("dialog", { name: "Close new sign-ups in Vietnam?" }),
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
    const first = screen.getByRole("dialog", {
      name: "Close new sign-ups in Vietnam?",
    });
    await user.type(
      within(first).getByLabelText("Why are new sign-ups closing?"),
      "Test",
    );
    await user.click(
      within(first).getByRole("button", {
        name: "Close new sign-ups in Vietnam",
      }),
    );
    expect((await within(first).findByRole("alert")).textContent).toBe(
      "Forbidden resource",
    );
    // The page's read, the question's read, and the read after the refusal.
    await waitFor(() =>
      expect(api.loadMarketsOverview).toHaveBeenCalledTimes(3),
    );
    await user.keyboard("{Escape}");

    // Question two: nothing sent when the re-read fails.
    await user.click(
      screen.getByRole("switch", { name: "Withdrawals in Thailand" }),
    );
    expect(
      screen.getByRole("dialog", { name: "Pause withdrawals in Thailand?" }),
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
    expect(await screen.findByText("Could not load markets")).toBeTruthy();
    // The write is still out, so its answer must be shown, not lost.
    expect(
      screen.getByRole("dialog", { name: "Close new sign-ups in Vietnam?" }),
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
    const dialog = screen.getByRole("dialog", {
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
    const first = screen.getByRole("dialog", {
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
    const second = screen.getByRole("dialog", {
      name: "Pause withdrawals in Thailand?",
    });
    await waitFor(() =>
      expect(api.loadMarketsSummary).toHaveBeenCalledTimes(2),
    );
    expect(second.textContent).toContain("Counting members…");
    expect(second.textContent).not.toContain("9 withdrawal requests");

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
    await waitFor(() =>
      expect(second.textContent).toContain(
        "12 withdrawal requests from Thailand are waiting for review.",
      ),
    );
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
    const dialog = screen.getByRole("dialog", {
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
    const dialog = screen.getByRole("dialog", {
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
    const dialog = screen.getByRole("dialog", {
      name: "Pause withdrawals in Thailand?",
    });
    await user.type(
      within(dialog).getByLabelText("Why are withdrawals pausing?"),
      "Bank outage",
    );
    await user.click(
      within(dialog).getByRole("button", {
        name: "Pause withdrawals in Thailand",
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
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.setMarketSwitch).not.toHaveBeenCalled();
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
    expect(
      await screen.findByText("5 countries · 2 open to new sign-ups"),
    ).toBeTruthy();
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
    const dialog = screen.getByRole("dialog", {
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

  it("until the question's read answers, it shows no state, and a press sends nothing and says so", async () => {
    const user = userEvent.setup();
    api.loadMarketsOverview.mockResolvedValue(laosClosedOnRule(false));
    renderPage();
    const toggle = await screen.findByRole("switch", {
      name: "New sign-ups in Laos",
    });

    const reread = deferred<MarketsOverview>();
    api.loadMarketsOverview.mockReturnValueOnce(reread.promise);
    await user.click(toggle);
    const dialog = screen.getByRole("dialog", {
      name: "Open new sign-ups in Laos?",
    });
    expect(dialog.textContent).toContain("Checking the current state of Laos…");
    expect(dialog.textContent).not.toContain("Withdrawals there stay paused.");
    const confirm = within(dialog).getByRole("button", {
      name: "Open new sign-ups in Laos",
    });
    await user.click(confirm);
    expect((await within(dialog).findByRole("alert")).textContent).toBe(
      "Still checking the current state of Laos. Nothing was sent: confirm again once the question shows it.",
    );
    expect(api.setMarketSwitch).not.toHaveBeenCalled();

    await act(async () => {
      reread.resolve(laosClosedOnRule(false));
    });
    await waitFor(() =>
      expect(dialog.textContent).toContain(
        "New members who pick Laos are placed there from now on. Withdrawals there stay paused.",
      ),
    );
    expect(dialog.textContent).not.toContain("Checking the current state");
    expect(within(dialog).queryByRole("alert")).toBeNull();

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
    const dialog = screen.getByRole("dialog", {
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
    await waitFor(() =>
      expect(dialog.textContent).toContain(
        "Withdrawals are running there, so members in Laos can also withdraw from now on.",
      ),
    );
    expect(switchState("Withdrawals in Laos")).toBe("true");

    const opened = laosClosedOnRule(true).view;
    opened.availability.LA = { launched: true, withdrawalsEnabled: true };
    api.setMarketSwitch.mockResolvedValueOnce(opened);
    await user.click(confirm);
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
    const dialog = screen.getByRole("dialog", {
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
    const tick = await within(dialog).findByRole("checkbox", {
      name: "I checked that members in Laos may withdraw before it has a fee rule.",
    });
    expect(dialog.textContent).toContain(
      "Laos has no withdrawal fee rule yet: pause its withdrawals first, or add one in Fee structure.",
    );
    const confirm = within(dialog).getByRole("button", {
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
    const toggle = await screen.findByRole("switch", {
      name: "New sign-ups in Laos",
    });

    // Pressed while the question's read is out.
    const first = deferred<MarketsOverview>();
    api.loadMarketsOverview.mockReturnValueOnce(first.promise);
    await user.click(toggle);
    const dialog = screen.getByRole("dialog", {
      name: "Open new sign-ups in Laos?",
    });
    const confirm = within(dialog).getByRole("button", {
      name: "Open new sign-ups in Laos",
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
    const dialog = screen.getByRole("dialog", {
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
    const dialog = screen.getByRole("dialog", {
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
    await waitFor(() =>
      expect(dialog.textContent).toContain("Withdrawals there stay paused."),
    );
    expect(within(dialog).queryByRole("checkbox")).toBeNull();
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
    const dialog = screen.getByRole("dialog", {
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
    const dialog = screen.getByRole("dialog", {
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
      name: "Pause withdrawals in Thailand",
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

  it("a question asked while offline waits for its read, and a press sends nothing", async () => {
    const user = userEvent.setup();
    renderPage();
    const toggle = await screen.findByRole("switch", {
      name: "New sign-ups in Vietnam",
    });
    // The read waits for the network instead of going out.
    onlineManager.setOnline(false);
    try {
      await user.click(toggle);
      const dialog = screen.getByRole("dialog", {
        name: "Close new sign-ups in Vietnam?",
      });
      expect(dialog.textContent).toContain(
        "Checking the current state of Vietnam…",
      );
      await user.type(
        within(dialog).getByLabelText("Why are new sign-ups closing?"),
        "Test",
      );
      await user.click(
        within(dialog).getByRole("button", {
          name: "Close new sign-ups in Vietnam",
        }),
      );
      expect(api.setMarketSwitch).not.toHaveBeenCalled();
      expect(dialog.textContent).toContain(
        "Checking the current state of Vietnam…",
      );
    } finally {
      onlineManager.setOnline(true);
    }
    const dialog = screen.getByRole("dialog", {
      name: "Close new sign-ups in Vietnam?",
    });
    await waitFor(() =>
      expect(dialog.textContent).toContain(
        "New sign-ups in Vietnam stop right away",
      ),
    );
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

    expect(await screen.findByText("Could not load markets")).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByText("The question closed")).toBeTruthy();
    expect(api.setMarketSwitch).not.toHaveBeenCalled();
  });

  it("1A > the open count covers every country, not just the ones the search shows", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("4 countries · 2 open to new sign-ups");
    await user.type(
      screen.getByRole("searchbox", { name: "Search countries" }),
      "laos",
    );
    expect(
      screen.getByText("4 countries · 2 open to new sign-ups"),
    ).toBeTruthy();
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
    const dialog = screen.getByRole("dialog", {
      name: "Pause withdrawals in Thailand?",
    });
    await user.type(
      within(dialog).getByLabelText("Why are withdrawals pausing?"),
      "Bank outage",
    );
    await user.click(
      within(dialog).getByRole("button", {
        name: "Pause withdrawals in Thailand",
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
      "Withdrawals run there too once it opens, unless you pause them.",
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
