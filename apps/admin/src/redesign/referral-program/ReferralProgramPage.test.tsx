// @vitest-environment happy-dom
/**
 * Referral program, redesign page 44 (#4233): one render test per drawn
 * board, 1A to 1G, the Super Admin rule for Edit, Plan and Pause, the
 * server's words for a refusal, the money rules (the server's figures only,
 * nothing shown as saved before the server answers), accessible names and
 * Escape.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  Referral,
  ReferralInsights,
  ReferralPage,
  ReferralReceipt,
} from "@/types/adminModules";

const h = vi.hoisted(() => ({
  getReferralInsights: vi.fn(),
  getReferrals: vi.fn(),
  getReferralReceipt: vi.fn(),
  get: vi.fn(),
  save: vi.fn(),
  downloadCsv: vi.fn(),
  perms: { apiRole: "superadmin" as string | undefined },
}));

vi.mock("@/lib/api/adminModulesApi", () => ({
  getReferralInsights: h.getReferralInsights,
  getReferrals: h.getReferrals,
  getReferralReceipt: h.getReferralReceipt,
}));

vi.mock("@/lib/api", () => {
  const api = { get: h.get, saveReferralProgramme: h.save };
  return { default: api, apiClient: api };
});

vi.mock("@/lib/csvExport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/csvExport")>()),
  downloadCsv: h.downloadCsv,
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({ apiRole: h.perms.apiRole }),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: ComponentProps<"a">) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

import { makeQueryClient } from "@/lib/query/queryClient";

import ReferralProgramPage from "./ReferralProgramPage";
import { periodBoundaryLine } from "./referralProgramModel";

const NOW = Date.now();
const DAY = 86_400_000;
const FORBIDDEN =
  "You don't have permission for this action. Ask an administrator if you need access.";
const OUT_OF_SCOPE = "This record is outside your assigned markets.";
const PAUSE_TICK = /I checked: every referral bonus payment waits/;
const RULES_TICK = /I checked the new rules/;

/** GET /point/admin-referral-programme as the API sends it: the live admin on 27 Oct (#4233). */
function programme(reward: Record<string, unknown> = {}) {
  return {
    referral_bonus_percent: 10,
    copy: {},
    errors: [],
    reward: {
      inviter_reward_percent: 10,
      inviter_max_cap: 0,
      inviter_max_conversions: 10,
      friend_purchase_window_days: 90,
      referral_bonus_enabled: false,
      referral_bonus_paused: false,
      // Local time, so the line reads 22/09/2026 · 21:27 on any machine.
      inviter_bonus_started_at: new Date(2026, 8, 22, 21, 27).toISOString(),
      bonus_period_starts_at: null,
      bonus_period_ends_at: null,
      bonus_period_max_conversions: null,
      bonus_period_max_cap: null,
      ...reward,
    },
  };
}

const INSIGHTS: ReferralInsights = {
  range: "30d",
  currency: "THB",
  inviters: 12,
  friendsJoined: 34,
  friendsShopped: 9,
  joinToShopPercent: 26.5,
  bonusPaid: 1290,
  bonusPaidOtherCurrencies: [
    { currency: "USD", count: 2, amount: 3.5, takenBackCount: 1 },
  ],
  bonusPaidCurrencyUnknown: 0,
  bonusPaidTakenBack: 2,
};

const MALI: Referral = {
  id: "66f1c2a9e4b07d3a1c5e8f21",
  inviterId: "66f1c2a9e4b07d3a1c5e8f20",
  inviterName: "somchai.j",
  friendId: "66f1c2a9e4b07d3a1c5e8f21",
  friendName: "mali.t",
  createdAt: new Date(2026, 9, 14, 20, 41).toISOString(),
  conversions: 3,
  earned: 64,
  pending: 32,
};

const NO_USERNAME: Referral = {
  id: "66f1c2a9e4b07d3a1c5e8f31",
  inviterId: "66f1c2a9e4b07d3a1c5e8f30",
  inviterName: "niran.k",
  friendId: "66f1c2a9e4b07d3a1c5e8f31",
  friendName: "",
  createdAt: new Date(2026, 9, 12, 9, 7).toISOString(),
  conversions: 0,
  earned: 0,
  pending: 0,
};

function listOf(rows: Referral[]): ReferralPage {
  return {
    data: rows,
    page: 1,
    limit: 10,
    total: rows.length,
    totalPages: 1,
    maxConversions: 10,
  };
}

/** One referral. Its totals are the server's own and deliberately not the sum of its lines. */
const RECEIPT: ReferralReceipt = {
  inviter: { id: MALI.inviterId, name: "somchai.j" },
  friend: { id: MALI.friendId, name: "mali.t", createdAt: MALI.createdAt },
  maxConversions: 10,
  lines: [
    {
      conversion_id: "4419023",
      state: "paid",
      paid_at: new Date(2026, 9, 20, 10, 5).toISOString(),
      friend_received: 214,
      percent: 15,
      bonus: 32,
    },
    {
      conversion_id: "4417292",
      state: "paid",
      takenBack: "open",
      paid_at: new Date(2026, 9, 18, 9, 0).toISOString(),
      friend_received: 214,
      percent: 15,
      bonus: 32,
    },
    {
      conversion_id: "4415561",
      state: "pending",
      paid_at: null,
      friend_received: null,
      percent: 15,
      bonus: 32,
    },
  ],
  totals: { slots: 3, conversions: 3, friendReceived: 428, earned: 1290 },
};

function apiError(status: number, message: string) {
  return Object.assign(new Error(message), { status });
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <ReferralProgramPage />
    </QueryClientProvider>,
  );
}

function rulesCard() {
  return screen.findByRole("region", { name: "How inviters earn" });
}

async function saveRate(
  user: ReturnType<typeof userEvent.setup>,
  rules: HTMLElement,
  rate: string,
) {
  await user.click(
    await within(rules).findByRole("button", {
      name: "Edit how inviters earn",
    }),
  );
  const box = within(rules).getByRole("textbox", {
    name: "Share of the friend's cashback (%)",
  });
  await user.clear(box);
  await user.type(box, rate);
  await user.click(within(rules).getByRole("checkbox", { name: RULES_TICK }));
  await user.click(within(rules).getByRole("button", { name: "Save rules" }));
}

async function pauseFlow(
  user: ReturnType<typeof userEvent.setup>,
  rules: HTMLElement,
) {
  await user.click(
    await within(rules).findByRole("button", { name: "Pause payouts" }),
  );
  const dialog = screen.getByRole("dialog", { name: "Pause payouts" });
  await user.click(within(dialog).getByRole("checkbox", { name: PAUSE_TICK }));
  await user.click(
    within(dialog).getByRole("button", { name: "Pause payouts" }),
  );
  return dialog;
}

const CHANGE_BUTTONS = [
  /^Edit/,
  "Plan a bonus period",
  "Pause payouts",
  "Resume payouts",
];

beforeEach(() => {
  for (const fn of [
    h.getReferralInsights,
    h.getReferrals,
    h.getReferralReceipt,
    h.get,
    h.save,
    h.downloadCsv,
  ]) {
    fn.mockReset();
  }
  h.perms.apiRole = "superadmin";
  h.getReferralInsights.mockResolvedValue(INSIGHTS);
  h.getReferrals.mockResolvedValue(listOf([MALI, NO_USERNAME]));
  h.getReferralReceipt.mockResolvedValue(RECEIPT);
  h.get.mockResolvedValue(programme());
});

afterEach(() => {
  cleanup();
});

describe("Referral program (#4233)", () => {
  it("1A Referral program: four frames, how inviters earn with Edit and Pause, no bonus period, and the referrals by username", async () => {
    renderPage();
    const performance = screen.getByRole("region", { name: "Performance" });
    expect(
      await within(performance).findByText("1,290.00"),
    ).toBeInTheDocument();
    expect(within(performance).getByText("Bonus paid")).toBeInTheDocument();
    expect(within(performance).getByText("THB")).toBeInTheDocument();
    expect(within(performance).getByText("2 taken back")).toBeInTheDocument();
    expect(
      within(performance).getByText("Also 3.50 USD · 1 taken back"),
    ).toBeInTheDocument();
    expect(within(performance).getByText("12")).toBeInTheDocument();
    expect(within(performance).getByText("34")).toBeInTheDocument();
    expect(
      within(performance).getByText("26.5% of those who joined"),
    ).toBeInTheDocument();
    expect(h.getReferralInsights).toHaveBeenCalledWith({ range: "30d" });

    const rules = await rulesCard();
    expect(await within(rules).findByText("10%")).toBeInTheDocument();
    for (const line of [
      "First 10 approved per friend",
      "90 days of signing up",
      "No cap",
      "Off",
      "Unlimited",
      "22/09/2026 · 21:27, set by the system",
      "Running",
    ]) {
      expect(within(rules).getByText(line)).toBeInTheDocument();
    }
    expect(
      within(rules).getByRole("button", { name: "Edit how inviters earn" }),
    ).toBeEnabled();
    expect(
      within(rules).getByRole("button", { name: "Pause payouts" }),
    ).toBeInTheDocument();
    expect(h.get).toHaveBeenCalledWith("/point/admin-referral-programme");

    const period = screen.getByRole("region", { name: "Special bonus period" });
    expect(within(period).getByText("None planned")).toBeInTheDocument();
    expect(
      within(period).getByRole("button", { name: "Plan a bonus period" }),
    ).toBeInTheDocument();

    const table = await screen.findByRole("table", { name: "Referrals" });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).getByText("somchai.j")).toBeInTheDocument();
    expect(within(rows[0]).getByText("mali.t")).toBeInTheDocument();
    expect(
      within(rows[0]).getByRole("button", { name: "Copy user ID of mali.t" }),
    ).toBeInTheDocument();
    expect(within(rows[0]).getByText("14/10/2026")).toBeInTheDocument();
    expect(within(rows[0]).getByText("3 of 10")).toBeInTheDocument();
    expect(within(rows[0]).getByText("64.00 THB")).toBeInTheDocument();
    expect(
      within(rows[0]).getByText("32.00 THB waiting for the partner"),
    ).toBeInTheDocument();
    expect(
      within(rows[0]).getByRole("button", { name: "View referral of mali.t" }),
    ).toBeInTheDocument();
    expect(within(rows[1]).getByText("No username")).toBeInTheDocument();
    expect(
      within(rows[1]).getByRole("button", { name: "Copy friend user ID" }),
    ).toBeInTheDocument();
    expect(
      within(rows[1]).getByRole("button", {
        name: "View referral of this friend",
      }),
    ).toBeInTheDocument();
    expect(h.getReferrals).toHaveBeenCalledWith({
      page: 1,
      limit: 10,
      search: "",
    });
  });

  it("1A: the search box and the time range reach the server", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("table", { name: "Referrals" });
    await user.type(
      screen.getByRole("searchbox", { name: "Search referrals" }),
      "mali",
    );
    await waitFor(() =>
      expect(h.getReferrals).toHaveBeenCalledWith({
        page: 1,
        limit: 10,
        search: "mali",
      }),
    );
    await user.click(screen.getByRole("radio", { name: "7D" }));
    await waitFor(() =>
      expect(h.getReferralInsights).toHaveBeenCalledWith({ range: "7d" }),
    );
  });

  it("1A: Export CSV saves the rows on this page under the classic columns", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("table", { name: "Referrals" });
    await user.click(screen.getByRole("button", { name: "Export CSV" }));
    expect(h.downloadCsv).toHaveBeenCalledTimes(1);
    const [name, csv] = h.downloadCsv.mock.calls[0] as [string, string];
    expect(name).toBe("referrals.csv");
    expect(csv).toContain(
      "inviter,inviterId,friend,friendId,createdAt,conversions,earned_THB,pending_THB",
    );
    expect(csv).toContain(
      "somchai.j,66f1c2a9e4b07d3a1c5e8f20,mali.t,66f1c2a9e4b07d3a1c5e8f21",
    );
  });

  it("1A: a planned bonus period shows when it runs, its own numbers and the usual rate", async () => {
    const starts = new Date(NOW - 2 * DAY).toISOString();
    const ends = new Date(NOW + 5 * DAY).toISOString();
    h.get.mockResolvedValue(
      programme({
        bonus_period_starts_at: starts,
        bonus_period_ends_at: ends,
        bonus_period_max_conversions: 0,
        bonus_period_max_cap: 500,
      }),
    );
    renderPage();
    const period = screen.getByRole("region", { name: "Special bonus period" });
    expect(
      await within(period).findByText(
        `${periodBoundaryLine(starts)} to ${periodBoundaryLine(ends)}`,
      ),
    ).toBeInTheDocument();
    expect(within(period).getByText("Running")).toBeInTheDocument();
    expect(within(period).getByText("Unlimited")).toBeInTheDocument();
    expect(
      within(period).getByText("500.00 THB on each bonus"),
    ).toBeInTheDocument();
    expect(within(period).getByText("The usual rate, 10%")).toBeInTheDocument();
    expect(within(period).queryByText("None planned")).toBeNull();
  });

  it("1B How inviters earn on edit mode: five boxes, the facts stay facts, and Save rules sends only what changed, after the tick", async () => {
    h.save.mockResolvedValue(programme({ inviter_reward_percent: 15 }));
    const user = userEvent.setup();
    renderPage();
    const rules = await rulesCard();
    await user.click(
      await within(rules).findByRole("button", {
        name: "Edit how inviters earn",
      }),
    );
    const rate = within(rules).getByRole("textbox", {
      name: "Share of the friend's cashback (%)",
    });
    expect(rate).toHaveValue("10");
    expect(
      within(rules).getByRole("textbox", { name: "Conversions that earn" }),
    ).toHaveValue("10");
    expect(
      within(rules).getByRole("textbox", { name: "Bought within (days)" }),
    ).toHaveValue("90");
    expect(
      within(rules).getByRole("textbox", { name: "Most per friend (THB)" }),
    ).toHaveValue("0");
    expect(
      within(rules).getByRole("combobox", { name: "Bonus for new sign-ups" }),
    ).toHaveValue("off");
    expect(within(rules).getByText("Unlimited")).toBeInTheDocument();
    expect(
      within(rules).getByText("22/09/2026 · 21:27, set by the system"),
    ).toBeInTheDocument();
    expect(within(rules).getByText("Running")).toBeInTheDocument();
    expect(
      within(rules).queryByRole("button", { name: "Pause payouts" }),
    ).toBeNull();

    await user.clear(rate);
    await user.type(rate, "15");
    const save = within(rules).getByRole("button", { name: "Save rules" });
    expect(save).toBeDisabled();
    await user.click(save);
    expect(h.save).not.toHaveBeenCalled();

    await user.click(within(rules).getByRole("checkbox", { name: RULES_TICK }));
    await user.click(within(rules).getByRole("button", { name: "Save rules" }));
    await waitFor(() => expect(h.save).toHaveBeenCalledTimes(1));
    expect(h.save).toHaveBeenCalledWith({ inviter_reward_percent: 15 });
    expect(await within(rules).findByText("15%")).toBeInTheDocument();
    expect(
      within(rules).queryByRole("button", { name: "Save rules" }),
    ).toBeNull();
    expect(
      screen.getByText("You saved how inviters earn."),
    ).toBeInTheDocument();
  });

  it("1B: a box the server would refuse is marked, and nothing can be saved", async () => {
    const user = userEvent.setup();
    renderPage();
    const rules = await rulesCard();
    await user.click(
      await within(rules).findByRole("button", {
        name: "Edit how inviters earn",
      }),
    );
    const rate = within(rules).getByRole("textbox", {
      name: "Share of the friend's cashback (%)",
    });
    await user.clear(rate);
    await user.type(rate, "0");
    expect(rate).toHaveAttribute("aria-invalid", "true");
    await user.clear(rate);
    await user.type(rate, "100.5");
    expect(rate).toHaveAttribute("aria-invalid", "true");
    await user.clear(rate);
    await user.type(rate, "10");
    expect(rate).not.toHaveAttribute("aria-invalid");
    const cap = within(rules).getByRole("textbox", {
      name: "Most per friend (THB)",
    });
    await user.clear(cap);
    await user.type(cap, "12.345");
    expect(cap).toHaveAttribute("aria-invalid", "true");
    const windowBox = within(rules).getByRole("textbox", {
      name: "Bought within (days)",
    });
    await user.clear(windowBox);
    await user.type(windowBox, "1.5");
    expect(windowBox).toHaveAttribute("aria-invalid", "true");
    expect(
      within(rules).getByRole("checkbox", { name: RULES_TICK }),
    ).toBeDisabled();
    expect(
      within(rules).getByRole("button", { name: "Save rules" }),
    ).toBeDisabled();
    expect(h.save).not.toHaveBeenCalled();
  });

  it("1B: a refusal shows the server's words, keeps the boxes, and Cancel keeps what was saved", async () => {
    h.save.mockRejectedValue(
      apiError(400, "The inviter reward was not saved."),
    );
    const user = userEvent.setup();
    renderPage();
    const rules = await rulesCard();
    await saveRate(user, rules, "15");
    expect(
      await within(rules).findByText(
        "The rules were not saved: The inviter reward was not saved.",
      ),
    ).toBeInTheDocument();
    expect(
      within(rules).getByRole("textbox", {
        name: "Share of the friend's cashback (%)",
      }),
    ).toHaveValue("15");
    await user.click(within(rules).getByRole("button", { name: "Cancel" }));
    expect(within(rules).getByText("10%")).toBeInTheDocument();
    expect(screen.queryByText("You saved how inviters earn.")).toBeNull();
  });

  it("1B: the card shows what the server saved, never what was typed", async () => {
    h.save.mockResolvedValue(programme({ inviter_reward_percent: 12 }));
    const user = userEvent.setup();
    renderPage();
    const rules = await rulesCard();
    await saveRate(user, rules, "15");
    expect(await within(rules).findByText("12%")).toBeInTheDocument();
    expect(within(rules).queryByText("15%")).toBeNull();
  });

  it("1C Plan a bonus period: the drawn panel, greyed and waiting on the server; nothing can be sent; Escape returns focus", async () => {
    const user = userEvent.setup();
    renderPage();
    const plan = await screen.findByRole("button", {
      name: "Plan a bonus period",
    });
    await user.click(plan);
    const dialog = screen.getByRole("dialog", { name: "Plan a bonus period" });
    expect(
      within(dialog).getByText("Waiting on the server"),
    ).toBeInTheDocument();
    for (const label of [
      "Starts",
      "Ends",
      "Rate (%)",
      "Conversions that count",
      "Max cap (THB)",
    ]) {
      expect(within(dialog).getByText(label)).toBeInTheDocument();
    }
    expect(within(dialog).queryAllByRole("textbox")).toHaveLength(0);
    expect(within(dialog).queryAllByRole("combobox")).toHaveLength(0);
    expect(
      within(dialog).queryByRole("button", { name: "Save bonus period" }),
    ).toBeNull();
    expect(
      within(dialog).getByRole("button", { name: "Close bonus period" }),
    ).toBeInTheDocument();
    expect(h.save).not.toHaveBeenCalled();
    await user.keyboard("{Escape}");
    expect(
      screen.queryByRole("dialog", { name: "Plan a bonus period" }),
    ).toBeNull();
    expect(plan).toHaveFocus();
  });

  it("1C shows a saved period in Bangkok time, still greyed (#5239)", async () => {
    h.get.mockResolvedValue(
      programme({
        bonus_period_starts_at: "2026-10-31T17:00:00.000Z",
        bonus_period_ends_at: "2026-11-30T16:59:59.999Z",
      }),
    );
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Plan a bonus period" }),
    );
    const dialog = screen.getByRole("dialog", { name: "Plan a bonus period" });

    expect(
      within(dialog).getByDisplayValue("01/11/2026 · 00:00"),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByDisplayValue("30/11/2026 · 23:59"),
    ).toBeInTheDocument();
    expect(h.save).not.toHaveBeenCalled();
  });

  it("1D Pause payouts: asks first, with what is held and a greyed reason; sends only the pause, after the tick", async () => {
    h.save.mockResolvedValue(programme({ referral_bonus_paused: true }));
    const user = userEvent.setup();
    renderPage();
    const rules = await rulesCard();
    await user.click(
      await within(rules).findByRole("button", { name: "Pause payouts" }),
    );
    expect(h.save).not.toHaveBeenCalled();
    const dialog = screen.getByRole("dialog", { name: "Pause payouts" });
    for (const line of [
      "Every referral bonus payment waits. None is settled while payouts are paused.",
      "Nothing owed is lost. Held bonuses are paid on the first nightly run after payouts resume.",
      "Who qualifies does not change.",
    ]) {
      expect(within(dialog).getByText(line)).toBeInTheDocument();
    }
    expect(
      within(dialog).getByText("Waiting on the server"),
    ).toBeInTheDocument();
    expect(within(dialog).queryByRole("textbox")).toBeNull();
    const confirm = within(dialog).getByRole("button", {
      name: "Pause payouts",
    });
    expect(confirm).toBeDisabled();
    await user.click(confirm);
    expect(h.save).not.toHaveBeenCalled();

    await user.click(
      within(dialog).getByRole("checkbox", { name: PAUSE_TICK }),
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Pause payouts" }),
    );
    await waitFor(() => expect(h.save).toHaveBeenCalledTimes(1));
    expect(h.save).toHaveBeenCalledWith({ referral_bonus_paused: true });
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Pause payouts" }),
      ).toBeNull(),
    );
    expect(within(rules).getByText("Paused")).toBeInTheDocument();
    expect(
      within(rules).getByRole("button", { name: "Resume payouts" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "You paused referral payouts. Held bonuses are paid when payouts resume.",
      ),
    ).toBeInTheDocument();
  });

  it("1D: the card shows what the server answered, not what was sent", async () => {
    h.save.mockResolvedValue(programme({ referral_bonus_paused: false }));
    const user = userEvent.setup();
    renderPage();
    const rules = await rulesCard();
    await pauseFlow(user, rules);
    expect(
      await screen.findByText(
        "Payouts were not paused. The server still reports them running.",
      ),
    ).toBeInTheDocument();
    expect(within(rules).getByText("Running")).toBeInTheDocument();
    expect(within(rules).queryByText("Paused")).toBeNull();
  });

  it("1D: a refusal shows the server's words and the panel stays open", async () => {
    h.save.mockRejectedValue(apiError(403, FORBIDDEN));
    const user = userEvent.setup();
    renderPage();
    const rules = await rulesCard();
    const dialog = await pauseFlow(user, rules);
    expect(
      await within(dialog).findByText(`Payouts were not paused: ${FORBIDDEN}`),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("dialog", { name: "Pause payouts" }),
    ).toBeInTheDocument();
    expect(within(rules).getByText("Running")).toBeInTheDocument();
  });

  it("1D: Escape closes the panel and focus returns to Pause payouts", async () => {
    const user = userEvent.setup();
    renderPage();
    const rules = await rulesCard();
    const pause = await within(rules).findByRole("button", {
      name: "Pause payouts",
    });
    await user.click(pause);
    expect(
      screen.getByRole("dialog", { name: "Pause payouts" }),
    ).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Pause payouts" })).toBeNull();
    expect(pause).toHaveFocus();
    expect(h.save).not.toHaveBeenCalled();
  });

  it("Resume payouts asks first and sends only the resume", async () => {
    h.get.mockResolvedValue(programme({ referral_bonus_paused: true }));
    h.save.mockResolvedValue(programme({ referral_bonus_paused: false }));
    const user = userEvent.setup();
    renderPage();
    const rules = await rulesCard();
    expect(await within(rules).findByText("Paused")).toBeInTheDocument();
    expect(
      within(rules).queryByRole("button", { name: "Pause payouts" }),
    ).toBeNull();
    await user.click(
      within(rules).getByRole("button", { name: "Resume payouts" }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "Resume referral payouts?",
    });
    expect(
      within(dialog).getByRole("button", { name: "Resume payouts" }),
    ).toBeDisabled();
    expect(h.save).not.toHaveBeenCalled();
    await user.click(
      within(dialog).getByRole("checkbox", {
        name: "I checked that held bonuses should be paid now.",
      }),
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Resume payouts" }),
    );
    await waitFor(() =>
      expect(h.save).toHaveBeenCalledWith({ referral_bonus_paused: false }),
    );
    expect(await within(rules).findByText("Running")).toBeInTheDocument();
    expect(
      screen.getByText(
        "You resumed referral payouts. Held bonuses are paid on the next nightly run.",
      ),
    ).toBeInTheDocument();
  });

  it("1E One referral opened: usernames with IDs, the server's own totals, each bonus in words, the link to Referral payouts; Escape returns focus", async () => {
    const user = userEvent.setup();
    renderPage();
    const view = await screen.findByRole("button", {
      name: "View referral of mali.t",
    });
    await user.click(view);
    const dialog = screen.getByRole("dialog", { name: "mali.t" });
    expect(
      within(dialog).getByText("Invited by somchai.j"),
    ).toBeInTheDocument();
    expect(await within(dialog).findByText("1,290.00 THB")).toBeInTheDocument();
    expect(within(dialog).queryByText("96.00 THB")).toBeNull();
    expect(within(dialog).getByText("3 of 10")).toBeInTheDocument();
    expect(within(dialog).getByText("14/10/2026 · 20:41")).toBeInTheDocument();
    for (const name of [
      "Copy friend user ID",
      "Copy inviter user ID",
      "Copy conversion ID 4419023",
    ]) {
      expect(within(dialog).getByRole("button", { name })).toBeInTheDocument();
    }
    expect(within(dialog).getByText("Paid, taken back")).toBeInTheDocument();
    expect(within(dialog).getByText("Waiting for partner")).toBeInTheDocument();
    expect(within(dialog).getByText("Not paid yet")).toBeInTheDocument();
    expect(
      within(dialog).getByRole("link", { name: /Open Referral payouts/ }),
    ).toHaveAttribute("href", "/referral-payouts");
    expect(h.getReferralReceipt).toHaveBeenCalledWith(MALI.friendId);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "mali.t" })).toBeNull();
    expect(view).toHaveFocus();
  });

  it("1F Loading: every part shows its grey blocks, and no Edit, Plan or Pause yet", () => {
    const never = new Promise<never>(() => {});
    h.getReferralInsights.mockReturnValue(never);
    h.getReferrals.mockReturnValue(never);
    h.get.mockReturnValue(never);
    renderPage();
    for (const text of [
      "Loading the referral figures",
      "Loading how inviters earn",
      "Loading the special bonus period",
      "Loading referrals",
    ]) {
      expect(screen.getByText(text)).toBeInTheDocument();
    }
    for (const name of CHANGE_BUTTONS) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
  });

  it("1G Could not load: each part says what did not load in the server's words, and Try again reads again", async () => {
    h.getReferralInsights.mockRejectedValue(
      apiError(500, "Internal server error"),
    );
    h.getReferrals.mockRejectedValue(apiError(500, "Internal server error"));
    h.get.mockRejectedValue(apiError(500, "Internal server error"));
    const user = userEvent.setup();
    renderPage();
    for (const text of [
      "Could not load the referral figures",
      "Could not load how inviters earn",
      "Could not load the special bonus period",
      "Could not load referrals",
    ]) {
      expect(await screen.findByText(text)).toBeInTheDocument();
    }
    expect(screen.getAllByText("Internal server error")).toHaveLength(4);
    h.getReferrals.mockResolvedValue(listOf([MALI]));
    const list = screen.getByRole("region", { name: "Referrals" });
    await user.click(within(list).getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByRole("table", { name: "Referrals" }),
    ).toBeInTheDocument();
    expect(h.getReferrals).toHaveBeenCalledTimes(2);
  });

  it("permission: a viewer sees the server's refusal in both cards and no Edit, Plan or Pause, while the frames, the table and a referral still load", async () => {
    h.perms.apiRole = "viewer";
    h.get.mockRejectedValue(apiError(403, FORBIDDEN));
    const user = userEvent.setup();
    renderPage();
    const rules = await rulesCard();
    expect(await within(rules).findByText(FORBIDDEN)).toBeInTheDocument();
    expect(
      within(rules).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
    const period = screen.getByRole("region", { name: "Special bonus period" });
    expect(within(period).getByText(FORBIDDEN)).toBeInTheDocument();
    for (const name of CHANGE_BUTTONS) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
    expect(
      await within(
        screen.getByRole("region", { name: "Performance" }),
      ).findByText("1,290.00"),
    ).toBeInTheDocument();
    await user.click(
      await screen.findByRole("button", { name: "View referral of mali.t" }),
    );
    expect(
      await within(screen.getByRole("dialog", { name: "mali.t" })).findByText(
        "1,290.00 THB",
      ),
    ).toBeInTheDocument();
  });

  it("permission: an Admin who is not a Super Admin gets no Edit, Plan or Pause, even when the rules load", async () => {
    h.perms.apiRole = "admin";
    renderPage();
    const rules = await rulesCard();
    expect(await within(rules).findByText("10%")).toBeInTheDocument();
    expect(within(rules).getByText("Running")).toBeInTheDocument();
    for (const name of CHANGE_BUTTONS) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
  });

  it("an admin without Thailand sees the server's words for the frames, and an empty table", async () => {
    h.getReferralInsights.mockRejectedValue(apiError(403, OUT_OF_SCOPE));
    h.getReferrals.mockResolvedValue(listOf([]));
    renderPage();
    const performance = screen.getByRole("region", { name: "Performance" });
    expect(
      await within(performance).findByText(OUT_OF_SCOPE),
    ).toBeInTheDocument();
    expect(
      within(performance).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
    expect(await screen.findByText("No referrals yet")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Friends who sign up from an invite show here. This list covers Thailand only.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Export CSV" })).toBeDisabled();
  });

  it("a referral the server refuses shows its words in the panel", async () => {
    h.getReferralReceipt.mockRejectedValue(apiError(403, OUT_OF_SCOPE));
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "View referral of mali.t" }),
    );
    const dialog = screen.getByRole("dialog", { name: "mali.t" });
    expect(await within(dialog).findByText(OUT_OF_SCOPE)).toBeInTheDocument();
    expect(
      within(dialog).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
  });

  it("every control has an accessible name, in view mode, edit mode and the referral panel", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("table", { name: "Referrals" });
    const rules = await rulesCard();
    await within(rules).findByRole("button", {
      name: "Edit how inviters earn",
    });
    const allNamed = () => {
      for (const role of [
        "button",
        "searchbox",
        "radio",
        "combobox",
        "textbox",
        "checkbox",
        "link",
      ] as const) {
        for (const element of screen.queryAllByRole(role)) {
          expect(element).toHaveAccessibleName();
        }
      }
    };
    allNamed();
    await user.click(
      within(rules).getByRole("button", { name: "Edit how inviters earn" }),
    );
    allNamed();
    await user.click(
      screen.getByRole("button", { name: "View referral of mali.t" }),
    );
    await within(screen.getByRole("dialog", { name: "mali.t" })).findByText(
      "1,290.00 THB",
    );
    allNamed();
  });

  /**
   * Mounts the page on the app's own client, lets it read Running, unmounts it,
   * and mounts it again with a read that waits for `land`.
   */
  async function returnVisit() {
    const client = makeQueryClient();
    const visit = () => (
      <QueryClientProvider client={client}>
        <ReferralProgramPage />
      </QueryClientProvider>
    );
    const first = render(visit());
    expect(
      await within(await rulesCard()).findByText("Running"),
    ).toBeInTheDocument();
    first.unmount();

    let release: (value: unknown) => void = () => {};
    h.get.mockReturnValueOnce(
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    render(visit());
    return {
      rules: await rulesCard(),
      land: (value: unknown) => release(value),
    };
  }

  it("F1: a return visit reads the server again, and does not show the cached pause state", async () => {
    const { rules, land } = await returnVisit();
    await waitFor(() => expect(h.get).toHaveBeenCalledTimes(2));
    // The cached "Running" is not shown while the read is in flight.
    expect(within(rules).queryByText("Running")).toBeNull();

    land(programme({ referral_bonus_paused: true }));
    expect(await within(rules).findByText("Paused")).toBeInTheDocument();
  });

  it("F1: Pause, Resume and Edit stay off until a return visit's read lands", async () => {
    const { rules, land } = await returnVisit();
    expect(
      within(rules).queryByRole("button", { name: "Pause payouts" }),
    ).toBeNull();
    expect(
      within(rules).queryByRole("button", { name: "Resume payouts" }),
    ).toBeNull();
    expect(
      within(rules).getByRole("button", { name: "Edit how inviters earn" }),
    ).toBeDisabled();

    land(programme({ referral_bonus_paused: true }));
    expect(await within(rules).findByText("Paused")).toBeInTheDocument();
    expect(
      within(rules).getByRole("button", { name: "Resume payouts" }),
    ).toBeEnabled();
  });

  it("F2: a pause that lands while Edit is open never sends a rules field the admin did not touch", async () => {
    h.save
      .mockResolvedValueOnce(
        programme({ referral_bonus_paused: true, inviter_reward_percent: 12 }),
      )
      .mockResolvedValueOnce(
        programme({
          referral_bonus_paused: true,
          inviter_reward_percent: 12,
          inviter_max_cap: 12.5,
        }),
      );
    const user = userEvent.setup();
    renderPage();
    const rules = await rulesCard();
    await user.click(
      await within(rules).findByRole("button", { name: "Pause payouts" }),
    );
    const dialog = screen.getByRole("dialog", { name: "Pause payouts" });
    await user.click(
      within(rules).getByRole("button", { name: "Edit how inviters earn" }),
    );
    await user.click(
      within(dialog).getByRole("checkbox", { name: PAUSE_TICK }),
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Pause payouts" }),
    );
    await waitFor(() => expect(h.save).toHaveBeenCalledTimes(1));
    expect(h.save).toHaveBeenCalledWith({ referral_bonus_paused: true });
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Pause payouts" }),
      ).toBeNull(),
    );

    // The live record now says 12%. The share box the admin never touched still says 10.
    const cap = within(rules).getByRole("textbox", {
      name: "Most per friend (THB)",
    });
    await user.clear(cap);
    await user.type(cap, "12.5");
    await user.click(within(rules).getByRole("checkbox", { name: RULES_TICK }));
    await user.click(within(rules).getByRole("button", { name: "Save rules" }));
    await waitFor(() => expect(h.save).toHaveBeenCalledTimes(2));
    expect(h.save).toHaveBeenLastCalledWith({ inviter_max_cap: 12.5 });
  });

  it("F2: a pause sent while a rules save runs waits for it, so neither save undoes the other", async () => {
    let landRules: (value: unknown) => void = () => {};
    h.save
      .mockReturnValueOnce(
        new Promise((resolve) => {
          landRules = resolve;
        }),
      )
      .mockResolvedValueOnce(
        programme({ referral_bonus_paused: true, inviter_max_cap: 12.5 }),
      );
    const user = userEvent.setup();
    renderPage();
    const rules = await rulesCard();
    await user.click(
      await within(rules).findByRole("button", { name: "Pause payouts" }),
    );
    const dialog = screen.getByRole("dialog", { name: "Pause payouts" });
    await user.click(
      within(rules).getByRole("button", { name: "Edit how inviters earn" }),
    );
    const cap = within(rules).getByRole("textbox", {
      name: "Most per friend (THB)",
    });
    await user.clear(cap);
    await user.type(cap, "12.5");
    await user.click(within(rules).getByRole("checkbox", { name: RULES_TICK }));
    await user.click(within(rules).getByRole("button", { name: "Save rules" }));
    await waitFor(() => expect(h.save).toHaveBeenCalledTimes(1));

    // The pause goes now, while the rules save is still in flight.
    await user.click(
      within(dialog).getByRole("checkbox", { name: PAUSE_TICK }),
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Pause payouts" }),
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(h.save).toHaveBeenCalledTimes(1);

    landRules(programme({ inviter_max_cap: 12.5 }));
    await waitFor(() => expect(h.save).toHaveBeenCalledTimes(2));
    expect(h.save).toHaveBeenLastCalledWith({ referral_bonus_paused: true });
  });

  it("F3: while a rules save runs, Cancel is off, and the result still shows", async () => {
    let landRules: (value: unknown) => void = () => {};
    h.save.mockReturnValueOnce(
      new Promise((resolve) => {
        landRules = resolve;
      }),
    );
    const user = userEvent.setup();
    renderPage();
    const rules = await rulesCard();
    await user.click(
      await within(rules).findByRole("button", {
        name: "Edit how inviters earn",
      }),
    );
    const cap = within(rules).getByRole("textbox", {
      name: "Most per friend (THB)",
    });
    await user.clear(cap);
    await user.type(cap, "12.5");
    await user.click(within(rules).getByRole("checkbox", { name: RULES_TICK }));
    await user.click(within(rules).getByRole("button", { name: "Save rules" }));
    await waitFor(() => expect(h.save).toHaveBeenCalledTimes(1));
    // Cancel is not offered while the save runs, so it cannot hide the outcome.
    expect(within(rules).queryByRole("button", { name: "Cancel" })).toBeNull();

    landRules(programme({ inviter_max_cap: 12.5 }));
    expect(
      await screen.findByText("You saved how inviters earn."),
    ).toBeInTheDocument();
    expect(
      await within(rules).findByText("12.50 THB on each bonus"),
    ).toBeInTheDocument();
  });

  it("F3: while a pause save runs, the Pause panel cannot be closed, and its refusal shows in it", async () => {
    let refusePause: (reason: unknown) => void = () => {};
    h.save.mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        refusePause = reject;
      }),
    );
    const user = userEvent.setup();
    renderPage();
    const rules = await rulesCard();
    const dialog = await pauseFlow(user, rules);
    await waitFor(() => expect(h.save).toHaveBeenCalledTimes(1));

    await user.keyboard("{Escape}");
    await user.click(
      within(dialog).getByRole("button", { name: "Close pause payouts" }),
    );
    expect(
      screen.getByRole("dialog", { name: "Pause payouts" }),
    ).toBeInTheDocument();

    refusePause(apiError(403, FORBIDDEN));
    expect(
      await within(dialog).findByText(`Payouts were not paused: ${FORBIDDEN}`),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("dialog", { name: "Pause payouts" }),
    ).toBeInTheDocument();
  });

  it("F4: a role that is not a Super Admin gets no Resume, even when payouts are paused", async () => {
    h.perms.apiRole = "admin";
    h.get.mockResolvedValue(programme({ referral_bonus_paused: true }));
    renderPage();
    const rules = await rulesCard();
    expect(await within(rules).findByText("Paused")).toBeInTheDocument();
    expect(
      within(rules).queryByRole("button", { name: "Resume payouts" }),
    ).toBeNull();
    expect(
      within(rules).queryByRole("button", { name: "Pause payouts" }),
    ).toBeNull();
  });

  it("F4: a resume the server still answers paused says so, and never 'You resumed'", async () => {
    h.get.mockResolvedValue(programme({ referral_bonus_paused: true }));
    h.save.mockResolvedValue(programme({ referral_bonus_paused: true }));
    const user = userEvent.setup();
    renderPage();
    const rules = await rulesCard();
    await user.click(
      await within(rules).findByRole("button", { name: "Resume payouts" }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "Resume referral payouts?",
    });
    await user.click(
      within(dialog).getByRole("checkbox", {
        name: "I checked that held bonuses should be paid now.",
      }),
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Resume payouts" }),
    );
    expect(
      await screen.findByText(
        "Payouts were not resumed. The server still reports them paused.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(
        "You resumed referral payouts. Held bonuses are paid on the next nightly run.",
      ),
    ).toBeNull();
    expect(within(rules).getByText("Paused")).toBeInTheDocument();
  });

  it("F4: a refused resume shows the server's words in the dialog", async () => {
    h.get.mockResolvedValue(programme({ referral_bonus_paused: true }));
    h.save.mockRejectedValue(apiError(403, FORBIDDEN));
    const user = userEvent.setup();
    renderPage();
    const rules = await rulesCard();
    await user.click(
      await within(rules).findByRole("button", { name: "Resume payouts" }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "Resume referral payouts?",
    });
    await user.click(
      within(dialog).getByRole("checkbox", {
        name: "I checked that held bonuses should be paid now.",
      }),
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Resume payouts" }),
    );
    expect(await within(dialog).findByText(FORBIDDEN)).toBeInTheDocument();
    expect(
      screen.getByRole("dialog", { name: "Resume referral payouts?" }),
    ).toBeInTheDocument();
    expect(within(rules).getByText("Paused")).toBeInTheDocument();
  });

  it("F4: after a refused save the tick is clear, in the rules card and in the pause panel", async () => {
    h.save.mockRejectedValueOnce(
      apiError(400, "The inviter reward was not saved."),
    );
    const user = userEvent.setup();
    renderPage();
    const rules = await rulesCard();
    await saveRate(user, rules, "15");
    expect(
      await within(rules).findByText(
        "The rules were not saved: The inviter reward was not saved.",
      ),
    ).toBeInTheDocument();
    expect(
      within(rules).getByRole("checkbox", { name: RULES_TICK }),
    ).not.toBeChecked();

    await user.click(within(rules).getByRole("button", { name: "Cancel" }));
    h.save.mockRejectedValueOnce(apiError(403, FORBIDDEN));
    const dialog = await pauseFlow(user, rules);
    expect(
      await within(dialog).findByText(`Payouts were not paused: ${FORBIDDEN}`),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("checkbox", { name: PAUSE_TICK }),
    ).not.toBeChecked();
  });
});

describe("Referral program: stored card wording that fails today's rules (#5241 review M1)", () => {
  const WORDING_REFUSED =
    "The referral card wording breaks today's wording rules, so saving how inviters earn is refused until it is fixed on Referral offer. Pause and Resume still work.";

  it("given the server reports a stored sentence it refuses > then a rule notice says why a rules save is refused", async () => {
    h.get.mockResolvedValue({
      ...programme(),
      errors: [{ field: "cash_lead_en", reason: "Do not quote spend." }],
    });
    renderPage();
    expect(await screen.findByText(WORDING_REFUSED)).toBeInTheDocument();
    await rulesCard();
  });

  it("given every stored sentence passes > then no wording notice", async () => {
    renderPage();
    await rulesCard();
    expect(screen.queryByText(WORDING_REFUSED)).toBeNull();
  });
});
