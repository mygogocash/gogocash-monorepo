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
  fireEvent,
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
  perms: {
    apiRole: "superadmin" as string | undefined,
    /** The admin's scope: head office, a region lead, or a country team. */
    scope: "hq" as "hq" | "region" | "country",
  },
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

vi.mock("@/hooks/usePermissions", async () => {
  // The app's own head-office rule (#5326), so the page reads what it reads.
  const { canChangeGlobalSetting } = await vi.importActual<
    typeof import("@/lib/rbac/geoScope")
  >("@/lib/rbac/geoScope");
  return {
    usePermissions: () => ({
      apiRole: h.perms.apiRole,
      canChangeGlobalSetting: canChangeGlobalSetting(h.perms.scope),
    }),
  };
});

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: ComponentProps<"a">) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

import { makeQueryClient } from "@/lib/query/queryClient";
import { renderWithAppQueryClient } from "@/redesign/testing/appQueryClient";
import {
  expectOnCardFace,
  stubViewport,
} from "@/redesign/testing/stackedCards";

import ReferralProgramPage from "./ReferralProgramPage";
import { periodBoundaryLine } from "./referralProgramModel";

const NOW = Date.now();
const DAY = 86_400_000;
const FORBIDDEN =
  "You don't have permission for this action. Ask an administrator if you need access.";
const OUT_OF_SCOPE = "This record is outside your assigned markets.";
const PAUSE_TICK = /I checked: every referral bonus payment waits/;
const RULES_TICK = /I checked the new rules/;
const PERIOD_TICK =
  /I checked the dates, the conversions that count and the max cap/;
const CLEAR_TICK = "I checked that this bonus period should be removed.";
const RESUME_TICK = "I checked that held bonuses should be paid now.";
const PAUSED_DONE =
  "You paused referral payouts. Held bonuses are paid when payouts resume.";
const NO_ANSWER = "The server did not answer within 30 seconds.";
const MAY_HAVE_SAVED =
  "It may still have been saved. The cards below show the server's latest answer.";
const LATE_TAIL =
  "was not confirmed, and has now answered. The cards show the server's latest answer.";
/** The fixture's start date line: programme() sets it in local time, so it reads the same in any zone. */
const STARTED = "22/09/2026 · 21:27, set by the system";
const SERVER_ERROR = "Internal server error";
/** #5255's stored-wording notice (ReferralProgramPage.tsx WORDING_REFUSED). */
const WORDING_NOTICE =
  "The referral card wording breaks today's wording rules, so saving how inviters earn is refused until it is fixed on Referral offer. Pause and Resume still work.";
/** #5367: the note for a Super Admin outside head office (ReferralProgramPage.tsx HEAD_OFFICE_NOTE). */
const HEAD_OFFICE_NOTE =
  "How inviters earn, the special bonus period and Pause payouts are set by head office for every country, so they are read only here.";
/** The API's words for a refused global-setting write (#5326). */
const HEAD_OFFICE_REFUSAL =
  "This setting applies to every country, so only head office can change it. Nothing was saved.";

/** A period the API saved for 1 to 30 Nov, as its GET answers it since #5239. */
const NOVEMBER = {
  bonus_period_starts_at: "2026-11-01T00:00:00.000+07:00",
  bonus_period_ends_at: "2026-11-30T23:59:59.999+07:00",
  bonus_period_max_conversions: 0,
  bonus_period_max_cap: 500,
};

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
    limit: 25,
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

/**
 * A 403 with no words of its own, as the admin client rejects with it (the
 * response itself, `lib/axios/client.ts`): an empty body from the proxy.
 */
const BARE_REFUSAL = { status: 403, data: "" };

/** The app's plain no-permission line (`friendlyStatusMessage(403)`). */
const NO_PERMISSION =
  "You don't have permission to do that. Ask an administrator if you need access.";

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
  h.perms.scope = "hq";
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
    // D3 (#3667): a friend with no username is the user ID alone, with Copy user ID.
    expect(within(rows[1]).queryByText("No username")).toBeNull();
    expect(within(rows[1]).getAllByText(NO_USERNAME.friendId)).toHaveLength(1);
    expect(
      within(rows[1]).getByRole("button", { name: "Copy user ID" }),
    ).toBeInTheDocument();
    expect(
      within(rows[1]).getByRole("button", {
        name: `View referral of ${NO_USERNAME.friendId}`,
      }),
    ).toBeInTheDocument();
    expect(h.getReferrals).toHaveBeenCalledWith({
      page: 1,
      limit: 25,
      search: "",
    });
  });

  it("1A: Show on page 1 reads page 1 again at the size picked (#5812 review r2, L4)", async () => {
    renderPage();
    await screen.findByRole("table", { name: "Referrals" });
    const nav = screen.getByRole("navigation", { name: "Referrals pages" });
    fireEvent.change(within(nav).getByLabelText("Show"), {
      target: { value: "50" },
    });
    await waitFor(() =>
      expect(h.getReferrals).toHaveBeenLastCalledWith({
        page: 1,
        limit: 50,
        search: "",
      }),
    );
    fireEvent.change(within(nav).getByLabelText("Show"), {
      target: { value: "10" },
    });
    await waitFor(() =>
      expect(h.getReferrals).toHaveBeenLastCalledWith({
        page: 1,
        limit: 10,
        search: "",
      }),
    );
  });

  // The list keeps the last answer while the next loads. Once the app's cache
  // has let the unfiltered list go (30 minutes on, or another size), the last
  // answer after Clear filters is the search's empty one: not this list's
  // (#5812 review r3, M1).
  it("1A: Clear filters when the unfiltered list is no longer cached > the loading rows while it reads, never No referrals yet (#5812 review r3, M1)", async () => {
    let held = false;
    let unfiltered: (value: ReferralPage) => void = () => {};
    h.getReferrals.mockImplementation((query: { search: string }) =>
      query.search
        ? Promise.resolve(listOf([]))
        : held
          ? new Promise<ReferralPage>((resolve) => {
              unfiltered = resolve;
            })
          : Promise.resolve(listOf([MALI, NO_USERNAME])),
    );
    const { client } = renderWithAppQueryClient(<ReferralProgramPage />);
    await screen.findByRole("table", { name: "Referrals" });
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search referrals" }),
      { target: { value: "zzz" } },
    );
    await screen.findByText('No friend matches "zzz"');
    client.removeQueries({
      predicate: (query) =>
        query.queryKey.includes("list") && query.queryKey.at(-1) === "",
    });
    held = true;
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    await waitFor(() =>
      expect(h.getReferrals).toHaveBeenLastCalledWith({
        page: 1,
        limit: 25,
        search: "",
      }),
    );
    expect(screen.queryByText("No referrals yet")).toBeNull();
    expect(screen.queryByText('No friend matches "zzz"')).toBeNull();
    expect(screen.getByText("Loading referrals")).toBeInTheDocument();
    expect(document.activeElement).not.toBe(document.body);
    await act(async () => unfiltered(listOf([MALI, NO_USERNAME])));
    expect(
      await screen.findByRole("table", { name: "Referrals" }),
    ).toBeInTheDocument();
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
        limit: 25,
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
    expect(within(period).getByText("No limit")).toBeInTheDocument();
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

  async function openPlan(user: ReturnType<typeof userEvent.setup>) {
    await user.click(
      await screen.findByRole("button", { name: "Plan a bonus period" }),
    );
    return screen.getByRole("dialog", { name: "Plan a bonus period" });
  }

  function setDay(
    dialog: HTMLElement,
    label: "Starts" | "Ends",
    value: string,
  ) {
    fireEvent.change(within(dialog).getByLabelText(label), {
      target: { value },
    });
  }

  async function savePeriod(
    user: ReturnType<typeof userEvent.setup>,
    dialog: HTMLElement,
  ) {
    await user.click(
      within(dialog).getByRole("checkbox", { name: PERIOD_TICK }),
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Save bonus period" }),
    );
  }

  it("1C Plan a bonus period: the dates, the conversions that count and the max cap can be filled in, only the rate waits on the server, and Save sends date-only days and the numbers after the tick, never the pause (#5244)", async () => {
    h.save.mockResolvedValue(
      programme({
        bonus_period_starts_at: "2026-11-01T00:00:00.000+07:00",
        bonus_period_ends_at: "2026-11-30T23:59:59.999+07:00",
        bonus_period_max_conversions: 25,
        bonus_period_max_cap: 200.5,
      }),
    );
    const user = userEvent.setup();
    renderPage();
    const dialog = await openPlan(user);
    expect(
      within(dialog).getByText("Waiting on the server"),
    ).toBeInTheDocument();
    expect(
      within(dialog).queryByRole("textbox", { name: "Rate (%)" }),
    ).toBeNull();
    expect(
      within(dialog).queryByRole("button", { name: "Clear bonus period" }),
    ).toBeNull();
    expect(
      within(dialog).getByRole("button", { name: "Save bonus period" }),
    ).toBeDisabled();

    setDay(dialog, "Starts", "2026-11-01");
    setDay(dialog, "Ends", "2026-11-30");
    expect(
      within(dialog).getByText("From 01/11/2026 · 00:00, Bangkok time."),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText(
        "Until 30/11/2026 · 23:59, Bangkok time. The last day counts.",
      ),
    ).toBeInTheDocument();
    await user.selectOptions(
      within(dialog).getByRole("combobox", { name: "Conversions that count" }),
      "number",
    );
    await user.type(
      within(dialog).getByRole("textbox", { name: "Number of conversions" }),
      "25",
    );
    await user.type(
      within(dialog).getByRole("textbox", { name: "Max cap (THB)" }),
      "200.50",
    );
    expect(
      within(dialog).getByRole("button", { name: "Save bonus period" }),
    ).toBeDisabled();
    expect(h.save).not.toHaveBeenCalled();

    await savePeriod(user, dialog);
    await waitFor(() => expect(h.save).toHaveBeenCalledTimes(1));
    expect(h.save).toHaveBeenCalledWith({
      bonus_period_starts_at: "2026-11-01",
      bonus_period_ends_at: "2026-11-30",
      bonus_period_max_conversions: 25,
      bonus_period_max_cap: 200.5,
    });
    expect(Object.keys(h.save.mock.calls[0][0] as object)).not.toContain(
      "referral_bonus_paused",
    );
    expect(
      await screen.findByText("You saved the special bonus period."),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("dialog", { name: "Plan a bonus period" }),
    ).toBeNull();
    const period = screen.getByRole("region", { name: "Special bonus period" });
    expect(
      within(period).getByText("01/11/2026 · 00:00 to 30/11/2026 · 23:59"),
    ).toBeInTheDocument();
    expect(
      within(period).getByText("First 25 approved per friend"),
    ).toBeInTheDocument();
    expect(
      within(period).getByText("200.50 THB on each bonus"),
    ).toBeInTheDocument();
  });

  it("1C reads a saved period back as the same Bangkok days on any machine, and sends only the box that changed (#5239, #5244)", async () => {
    h.get.mockResolvedValue(
      programme({
        ...NOVEMBER,
        bonus_period_starts_at: "2026-10-31T17:00:00.000Z",
      }),
    );
    h.save.mockResolvedValue(
      programme({ ...NOVEMBER, bonus_period_max_cap: 300 }),
    );
    const user = userEvent.setup();
    renderPage();
    const dialog = await openPlan(user);
    expect(within(dialog).getByLabelText("Starts")).toHaveValue("2026-11-01");
    expect(within(dialog).getByLabelText("Ends")).toHaveValue("2026-11-30");
    expect(
      within(dialog).getByText(
        "Saved: 01/11/2026 · 00:00 to 30/11/2026 · 23:59",
      ),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("combobox", { name: "Conversions that count" }),
    ).toHaveDisplayValue("No limit");
    const cap = within(dialog).getByRole("textbox", { name: "Max cap (THB)" });
    expect(cap).toHaveValue("500");
    await user.clear(cap);
    await user.type(cap, "300");
    await savePeriod(user, dialog);
    await waitFor(() => expect(h.save).toHaveBeenCalledTimes(1));
    expect(h.save).toHaveBeenCalledWith({ bonus_period_max_cap: 300 });
  });

  it("1C: changing one day sends both days together, as date-only strings (#5244)", async () => {
    h.get.mockResolvedValue(programme(NOVEMBER));
    h.save.mockResolvedValue(
      programme({
        ...NOVEMBER,
        bonus_period_ends_at: "2026-12-15T23:59:59.999+07:00",
      }),
    );
    const user = userEvent.setup();
    renderPage();
    const dialog = await openPlan(user);
    setDay(dialog, "Ends", "2026-12-15");
    await savePeriod(user, dialog);
    await waitFor(() => expect(h.save).toHaveBeenCalledTimes(1));
    expect(h.save).toHaveBeenCalledWith({
      bonus_period_starts_at: "2026-11-01",
      bonus_period_ends_at: "2026-12-15",
    });
  });

  it("1C: a box the server would refuse is marked and nothing can be sent; equal days, 1000 conversions and 0.29 THB are fine (#5244)", async () => {
    const user = userEvent.setup();
    renderPage();
    const dialog = await openPlan(user);
    const tick = () =>
      within(dialog).getByRole("checkbox", { name: PERIOD_TICK });
    setDay(dialog, "Starts", "2026-11-05");
    expect(within(dialog).getByLabelText("Ends")).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    expect(
      within(dialog).getByText(
        "A special bonus period needs both dates. One on its own does nothing at all.",
      ),
    ).toBeInTheDocument();
    expect(tick()).toBeDisabled();
    setDay(dialog, "Ends", "2026-11-04");
    expect(
      within(dialog).getByText("The period cannot end before it starts."),
    ).toBeInTheDocument();
    expect(tick()).toBeDisabled();
    setDay(dialog, "Ends", "2026-11-05");
    expect(within(dialog).getByLabelText("Ends")).not.toHaveAttribute(
      "aria-invalid",
    );
    expect(tick()).toBeEnabled();

    await user.selectOptions(
      within(dialog).getByRole("combobox", { name: "Conversions that count" }),
      "number",
    );
    const count = within(dialog).getByRole("textbox", {
      name: "Number of conversions",
    });
    for (const text of ["", "2.5", "1001", "0"]) {
      await user.clear(count);
      if (text) await user.type(count, text);
      expect(count).toHaveAttribute("aria-invalid", "true");
      expect(tick()).toBeDisabled();
    }
    await user.clear(count);
    await user.type(count, "1000");
    expect(count).not.toHaveAttribute("aria-invalid");

    const cap = within(dialog).getByRole("textbox", { name: "Max cap (THB)" });
    for (const text of ["12.345", "100000000.01", "-1"]) {
      await user.clear(cap);
      await user.type(cap, text);
      expect(cap).toHaveAttribute("aria-invalid", "true");
      expect(tick()).toBeDisabled();
    }
    for (const text of ["100000000", "0", "0.29"]) {
      await user.clear(cap);
      await user.type(cap, text);
      expect(cap).not.toHaveAttribute("aria-invalid");
    }
    expect(h.save).not.toHaveBeenCalled();

    h.save.mockResolvedValue(programme());
    await savePeriod(user, dialog);
    await waitFor(() => expect(h.save).toHaveBeenCalledTimes(1));
    expect(h.save).toHaveBeenCalledWith({
      bonus_period_starts_at: "2026-11-05",
      bonus_period_ends_at: "2026-11-05",
      bonus_period_max_conversions: 1000,
      bonus_period_max_cap: 0.29,
    });
  });

  it("1C: a refused save shows the server's words on the page as sent, keeps the boxes and clears the tick (#5244)", async () => {
    h.save.mockRejectedValue(
      apiError(400, "bonus_period_max_cap can have at most 2 decimal places"),
    );
    const user = userEvent.setup();
    renderPage();
    const dialog = await openPlan(user);
    setDay(dialog, "Starts", "2026-11-01");
    setDay(dialog, "Ends", "2026-11-30");
    await user.type(
      within(dialog).getByRole("textbox", { name: "Max cap (THB)" }),
      "200.50",
    );
    await savePeriod(user, dialog);
    expect(
      await screen.findByText(
        "The bonus period was not saved: bonus_period_max_cap can have at most 2 decimal places",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("dialog", { name: "Plan a bonus period" }),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("textbox", { name: "Max cap (THB)" }),
    ).toHaveValue("200.50");
    expect(
      within(dialog).getByRole("checkbox", { name: PERIOD_TICK }),
    ).not.toBeChecked();
    const period = screen.getByRole("region", { name: "Special bonus period" });
    expect(within(period).getByText("None planned")).toBeInTheDocument();
    expect(
      screen.queryByText("You saved the special bonus period."),
    ).toBeNull();
  });

  it("1C: nothing reads as saved until the server answers, and the panel cannot be closed meanwhile (#5244)", async () => {
    let land: (value: unknown) => void = () => {};
    h.save.mockReturnValueOnce(
      new Promise((resolve) => {
        land = resolve;
      }),
    );
    const user = userEvent.setup();
    renderPage();
    const dialog = await openPlan(user);
    setDay(dialog, "Starts", "2026-11-01");
    setDay(dialog, "Ends", "2026-11-30");
    await savePeriod(user, dialog);
    await waitFor(() => expect(h.save).toHaveBeenCalledTimes(1));
    expect(
      within(dialog).getByRole("button", { name: "Saving…" }),
    ).toBeDisabled();
    expect(
      screen.queryByText("You saved the special bonus period."),
    ).toBeNull();
    const period = screen.getByRole("region", { name: "Special bonus period" });
    expect(within(period).getByText("None planned")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(
      screen.getByRole("dialog", { name: "Plan a bonus period" }),
    ).toBeInTheDocument();

    land(
      programme({
        bonus_period_starts_at: "2026-11-01T00:00:00.000+07:00",
        bonus_period_ends_at: "2026-11-30T23:59:59.999+07:00",
      }),
    );
    expect(
      await screen.findByText("You saved the special bonus period."),
    ).toBeInTheDocument();
    expect(
      within(period).getByText("01/11/2026 · 00:00 to 30/11/2026 · 23:59"),
    ).toBeInTheDocument();
  });

  it("1C Clear: after its own tick it sends the four fields as null and nothing else, and the card shows none planned (#5244)", async () => {
    h.get.mockResolvedValue(programme(NOVEMBER));
    h.save.mockResolvedValue(programme());
    const user = userEvent.setup();
    renderPage();
    const dialog = await openPlan(user);
    await user.click(
      within(dialog).getByRole("button", { name: "Clear bonus period" }),
    );
    const confirm = screen.getByRole("dialog", {
      name: "Clear the special bonus period?",
    });
    const clear = within(confirm).getByRole("button", {
      name: "Clear bonus period",
    });
    expect(clear).toBeDisabled();
    await user.click(
      within(confirm).getByRole("checkbox", { name: CLEAR_TICK }),
    );
    await user.click(clear);
    await waitFor(() => expect(h.save).toHaveBeenCalledTimes(1));
    expect(h.save).toHaveBeenCalledWith({
      bonus_period_starts_at: null,
      bonus_period_ends_at: null,
      bonus_period_max_conversions: null,
      bonus_period_max_cap: null,
    });
    expect(
      await screen.findByText("You cleared the special bonus period."),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("dialog", { name: "Clear the special bonus period?" }),
    ).toBeNull();
    expect(
      screen.queryByRole("dialog", { name: "Plan a bonus period" }),
    ).toBeNull();
    const period = screen.getByRole("region", { name: "Special bonus period" });
    expect(within(period).getByText("None planned")).toBeInTheDocument();
  });

  it("1C: every control in the panel has an accessible name, and Escape closes it and returns focus to Plan a bonus period", async () => {
    h.get.mockResolvedValue(programme(NOVEMBER));
    const user = userEvent.setup();
    renderPage();
    const plan = await screen.findByRole("button", {
      name: "Plan a bonus period",
    });
    await user.click(plan);
    const dialog = screen.getByRole("dialog", { name: "Plan a bonus period" });
    await user.selectOptions(
      within(dialog).getByRole("combobox", { name: "Conversions that count" }),
      "number",
    );
    for (const role of ["button", "combobox", "textbox", "checkbox"] as const) {
      for (const element of within(dialog).queryAllByRole(role)) {
        expect(element).toHaveAccessibleName();
      }
    }
    expect(within(dialog).getByLabelText("Starts")).toBeInTheDocument();
    expect(within(dialog).getByLabelText("Ends")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(
      screen.queryByRole("dialog", { name: "Plan a bonus period" }),
    ).toBeNull();
    expect(plan).toHaveFocus();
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

  it("1D: a refusal shows the server's words on the page and the panel stays open", async () => {
    h.save.mockRejectedValue(apiError(403, FORBIDDEN));
    const user = userEvent.setup();
    renderPage();
    const rules = await rulesCard();
    await pauseFlow(user, rules);
    expect(
      await screen.findByText(`Payouts were not paused: ${FORBIDDEN}`),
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
    expect(screen.queryByText(HEAD_OFFICE_NOTE)).toBeNull();
  });

  // #5367 (founder decision, 3 Nov 2026): the programme is one offer for
  // every country, so only head office changes it (#5326); the API refuses
  // anyone else (403 GLOBAL_SETTING_COUNTRY_SCOPED).
  it.each(["region", "country"] as const)(
    "permission: a Super Admin who is a %s admin reads both cards with the reason, and gets no Edit, Plan, Pause or Resume (#5367)",
    async (scope) => {
      h.perms.scope = scope;
      h.get.mockResolvedValue(
        programme({ ...NOVEMBER, referral_bonus_paused: true }),
      );
      renderPage();
      const rules = await rulesCard();
      expect(await within(rules).findByText("10%")).toBeInTheDocument();
      expect(within(rules).getByText("Paused")).toBeInTheDocument();
      const period = screen.getByRole("region", {
        name: "Special bonus period",
      });
      expect(
        within(period).getByText("500.00 THB on each bonus"),
      ).toBeInTheDocument();
      expect(screen.getByText(HEAD_OFFICE_NOTE)).toBeInTheDocument();
      for (const name of CHANGE_BUTTONS) {
        expect(screen.queryByRole("button", { name })).toBeNull();
      }
      expect(h.save).not.toHaveBeenCalled();
    },
  );

  it("permission: a Super Admin outside head office whose stored wording is refused gets the head-office note in place of the wording notice (#5367)", async () => {
    h.perms.scope = "region";
    h.get.mockResolvedValue({
      ...programme(),
      errors: [{ field: "cash_lead_en", reason: "Do not quote spend." }],
    });
    renderPage();
    const rules = await rulesCard();
    expect(await within(rules).findByText("10%")).toBeInTheDocument();
    expect(screen.getByText(HEAD_OFFICE_NOTE)).toBeInTheDocument();
    // Its "Pause and Resume still work" does not hold outside head office.
    expect(screen.queryByText(WORDING_NOTICE)).toBeNull();
  });

  it("permission: a head-office save the server refuses as head office's shows its words, and the page drew no note (#5367)", async () => {
    h.save.mockRejectedValue(apiError(403, HEAD_OFFICE_REFUSAL));
    const user = userEvent.setup();
    renderPage();
    const rules = await rulesCard();
    expect(screen.queryByText(HEAD_OFFICE_NOTE)).toBeNull();
    await saveRate(user, rules, "15");
    expect(
      await within(rules).findByText(
        `The rules were not saved: ${HEAD_OFFICE_REFUSAL}`,
      ),
    ).toBeInTheDocument();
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

  it("a refusal with no words of its own reads the plain no-permission line in each part, never that the server did not answer, and offers no Try again (#5363)", async () => {
    h.getReferralInsights.mockRejectedValue(BARE_REFUSAL);
    h.getReferrals.mockRejectedValue(BARE_REFUSAL);
    h.get.mockRejectedValue(BARE_REFUSAL);
    renderPage();
    const performance = screen.getByRole("region", { name: "Performance" });
    const list = screen.getByRole("region", { name: "Referrals" });
    const rules = await rulesCard();
    const period = screen.getByRole("region", { name: "Special bonus period" });
    for (const part of [performance, list, rules, period]) {
      expect(await within(part).findByText(NO_PERMISSION)).toBeInTheDocument();
    }
    expect(screen.queryByText("The server did not answer.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("a referral refused with no words of its own reads the plain no-permission line in the panel (#5363)", async () => {
    h.getReferralReceipt.mockRejectedValue(BARE_REFUSAL);
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "View referral of mali.t" }),
    );
    const dialog = screen.getByRole("dialog", { name: "mali.t" });
    expect(await within(dialog).findByText(NO_PERMISSION)).toBeInTheDocument();
    expect(within(dialog).queryByText("The server did not answer.")).toBeNull();
    expect(
      within(dialog).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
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

  it("F3: while a pause save runs, the Pause panel cannot be closed, and its refusal shows on the page", async () => {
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
      await screen.findByText(`Payouts were not paused: ${FORBIDDEN}`),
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
      await screen.findByText(`Payouts were not paused: ${FORBIDDEN}`),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("checkbox", { name: PAUSE_TICK }),
    ).not.toBeChecked();
  });

  it("Item 1 (#5244): a refused pause still shows its words on the page after View replaced the Pause panel", async () => {
    let refusePause: (reason: unknown) => void = () => {};
    h.save.mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        refusePause = reject;
      }),
    );
    const user = userEvent.setup();
    renderPage();
    const rules = await rulesCard();
    await pauseFlow(user, rules);
    await waitFor(() => expect(h.save).toHaveBeenCalledTimes(1));
    await user.click(
      await screen.findByRole("button", { name: "View referral of mali.t" }),
    );
    expect(screen.getByRole("dialog", { name: "mali.t" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Pause payouts" })).toBeNull();

    refusePause(apiError(403, FORBIDDEN));
    expect(
      await screen.findByText(`Payouts were not paused: ${FORBIDDEN}`),
    ).toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "mali.t" })).toBeInTheDocument();
  });

  it("Item 1 (#5244): a pause that lands after Plan replaced the Pause panel closes nothing the admin opened since", async () => {
    let landPause: (value: unknown) => void = () => {};
    h.save.mockReturnValueOnce(
      new Promise((resolve) => {
        landPause = resolve;
      }),
    );
    const user = userEvent.setup();
    renderPage();
    const rules = await rulesCard();
    await pauseFlow(user, rules);
    await waitFor(() => expect(h.save).toHaveBeenCalledTimes(1));
    await user.click(
      screen.getByRole("button", { name: "Plan a bonus period" }),
    );
    expect(
      screen.getByRole("dialog", { name: "Plan a bonus period" }),
    ).toBeInTheDocument();

    landPause(programme({ referral_bonus_paused: true }));
    expect(await screen.findByText(PAUSED_DONE)).toBeInTheDocument();
    expect(
      screen.getByRole("dialog", { name: "Plan a bonus period" }),
    ).toBeInTheDocument();
    expect(within(rules).getByText("Paused")).toBeInTheDocument();
  });

  it("Item 1 (#5244): a refused resume also shows on the page, and its words stay there after Cancel", async () => {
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
      within(dialog).getByRole("checkbox", { name: RESUME_TICK }),
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Resume payouts" }),
    );
    expect(await within(dialog).findByText(FORBIDDEN)).toBeInTheDocument();
    expect(
      screen.getByText(`Payouts were not resumed: ${FORBIDDEN}`),
    ).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(
      screen.queryByRole("dialog", { name: "Resume referral payouts?" }),
    ).toBeNull();
    expect(
      screen.getByText(`Payouts were not resumed: ${FORBIDDEN}`),
    ).toBeInTheDocument();
  });

  it("Item 1 with #5255: a save's outcome and the stored-wording notice both show, the outcome first (a pin: it passes on f05607ce5 too)", async () => {
    const refused = [{ field: "cash_lead_en", reason: "Do not quote spend." }];
    h.get.mockResolvedValue({ ...programme(), errors: refused });
    h.save.mockResolvedValue({
      ...programme({ referral_bonus_paused: true }),
      errors: refused,
    });
    const user = userEvent.setup();
    renderPage();
    const rules = await rulesCard();
    await pauseFlow(user, rules);
    const outcome = await screen.findByText(PAUSED_DONE);
    const wording = screen.getByText(WORDING_NOTICE);
    expect(
      outcome.compareDocumentPosition(wording) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(within(rules).getByText("Paused")).toBeInTheDocument();
  });

  it("Item 2 (#5244): a pause that outlives the page never lands over the next visit's newer read", async () => {
    let landSave: (value: unknown) => void = () => {};
    h.save.mockReturnValueOnce(
      new Promise((resolve) => {
        landSave = resolve;
      }),
    );
    const client = makeQueryClient();
    const visit = () => (
      <QueryClientProvider client={client}>
        <ReferralProgramPage />
      </QueryClientProvider>
    );
    const user = userEvent.setup();
    const first = render(visit());
    await pauseFlow(user, await rulesCard());
    await waitFor(() => expect(h.save).toHaveBeenCalledTimes(1));
    first.unmount();

    // Meanwhile another admin set the share to 12%: the next visit reads that.
    h.get.mockResolvedValue(
      programme({ referral_bonus_paused: true, inviter_reward_percent: 12 }),
    );
    render(visit());
    const rules = await rulesCard();
    expect(await within(rules).findByText("12%")).toBeInTheDocument();
    expect(h.get).toHaveBeenCalledTimes(2);

    // The old save answers now, with the record as it was when it committed: 10%.
    landSave(programme({ referral_bonus_paused: true }));
    await waitFor(() => expect(h.get).toHaveBeenCalledTimes(3));
    expect(await within(rules).findByText("12%")).toBeInTheDocument();
    expect(within(rules).queryByText("10%")).toBeNull();
  });

  it.each([
    {
      status: 0,
      words: "Couldn't reach the server. Check your connection and try again.",
      notice:
        "Pausing payouts is not confirmed. Couldn't reach the server. Check your connection and try again. It may still have been saved. The cards below show the server's latest answer.",
    },
    {
      status: 500,
      words: "Internal server error",
      notice:
        "Pausing payouts is not confirmed. Internal server error. It may still have been saved. The cards below show the server's latest answer.",
    },
  ])(
    "Item 3 (#5244): a pause that ends with no HTTP answer, or a 5xx, is not confirmed either, and the page reads again (status $status)",
    async ({ status, words, notice }) => {
      h.save.mockRejectedValueOnce(apiError(status, words));
      const user = userEvent.setup();
      renderPage();
      const rules = await rulesCard();
      await pauseFlow(user, rules);
      expect(await screen.findByText(notice)).toBeInTheDocument();
      expect(screen.queryByText(/were not paused/)).toBeNull();
      await waitFor(() => expect(h.get).toHaveBeenCalledTimes(2));
      expect(
        screen.queryByRole("dialog", { name: "Pause payouts" }),
      ).toBeNull();
    },
  );

  it("R1 (#5244 review): a not-confirmed line takes focus, has its own Dismiss, and goes when the same action answers again", async () => {
    h.save
      .mockRejectedValueOnce(apiError(500, SERVER_ERROR))
      .mockResolvedValueOnce(programme({ referral_bonus_paused: true }));
    const user = userEvent.setup();
    renderPage();
    const rules = await rulesCard();
    await pauseFlow(user, rules);
    const line = await screen.findByText(
      `Pausing payouts is not confirmed. ${SERVER_ERROR}. ${MAY_HAVE_SAVED}`,
    );
    await waitFor(() => expect(line).toHaveFocus());
    expect(
      screen.getByRole("button", {
        name: "Dismiss the note on pausing payouts",
      }),
    ).toBeInTheDocument();
    await pauseFlow(user, rules);
    expect(await screen.findByText(PAUSED_DONE)).toBeInTheDocument();
    expect(screen.queryByText(/Pausing payouts is not confirmed/)).toBeNull();
  });

  it("R1 (#5244 review): a rules line goes when the next rules save is refused, and the refusal shows in the card", async () => {
    h.save
      .mockRejectedValueOnce(apiError(500, SERVER_ERROR))
      .mockRejectedValueOnce(
        apiError(400, "The inviter reward was not saved."),
      );
    const user = userEvent.setup();
    renderPage();
    const rules = await rulesCard();
    await saveRate(user, rules, "15");
    expect(
      await screen.findByText(
        `Saving the rules is not confirmed. ${SERVER_ERROR}. ${MAY_HAVE_SAVED}`,
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: "Dismiss the note on saving the rules",
      }),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(
        within(rules).getByRole("button", { name: "Edit how inviters earn" }),
      ).toBeEnabled(),
    );
    await saveRate(user, rules, "15");
    expect(
      await within(rules).findByText(
        "The rules were not saved: The inviter reward was not saved.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Saving the rules is not confirmed/)).toBeNull();
  });

  it("R1 (#5244 review): a bonus period line goes when the next period answer comes, here a Clear", async () => {
    h.get.mockResolvedValue(programme(NOVEMBER));
    h.save
      .mockRejectedValueOnce(apiError(500, SERVER_ERROR))
      .mockResolvedValueOnce(programme());
    const user = userEvent.setup();
    renderPage();
    const first = await openPlan(user);
    const cap = within(first).getByRole("textbox", { name: "Max cap (THB)" });
    await user.clear(cap);
    await user.type(cap, "300");
    await savePeriod(user, first);
    expect(
      await screen.findByText(
        `Saving the bonus period is not confirmed. ${SERVER_ERROR}. ${MAY_HAVE_SAVED}`,
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: "Dismiss the note on saving the bonus period",
      }),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Plan a bonus period" }),
      ).toBeEnabled(),
    );
    const second = await openPlan(user);
    await user.click(
      within(second).getByRole("button", { name: "Clear bonus period" }),
    );
    const confirm = screen.getByRole("dialog", {
      name: "Clear the special bonus period?",
    });
    await user.click(
      within(confirm).getByRole("checkbox", { name: CLEAR_TICK }),
    );
    await user.click(
      within(confirm).getByRole("button", { name: "Clear bonus period" }),
    );
    expect(
      await screen.findByText("You cleared the special bonus period."),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/Saving the bonus period is not confirmed/),
    ).toBeNull();
  });

  it("R1 (#5244 review): a resume line goes when the next resume is refused", async () => {
    h.get.mockResolvedValue(programme({ referral_bonus_paused: true }));
    h.save
      .mockRejectedValueOnce(apiError(500, SERVER_ERROR))
      .mockRejectedValueOnce(apiError(403, FORBIDDEN));
    const user = userEvent.setup();
    renderPage();
    const rules = await rulesCard();
    async function resumeOnce() {
      await user.click(
        await within(rules).findByRole("button", { name: "Resume payouts" }),
      );
      const dialog = screen.getByRole("dialog", {
        name: "Resume referral payouts?",
      });
      await user.click(
        within(dialog).getByRole("checkbox", { name: RESUME_TICK }),
      );
      await user.click(
        within(dialog).getByRole("button", { name: "Resume payouts" }),
      );
    }
    await resumeOnce();
    expect(
      await screen.findByText(
        `Resuming payouts is not confirmed. ${SERVER_ERROR}. ${MAY_HAVE_SAVED}`,
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: "Dismiss the note on resuming payouts",
      }),
    ).toBeInTheDocument();
    await resumeOnce();
    expect(
      await screen.findByText(`Payouts were not resumed: ${FORBIDDEN}`),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Resuming payouts is not confirmed/)).toBeNull();
  });

  it("R1 (#5244 review): each line has its own Dismiss, named after its action, and Dismiss removes only that line", async () => {
    h.save
      .mockRejectedValueOnce(apiError(500, SERVER_ERROR))
      .mockRejectedValueOnce(apiError(500, SERVER_ERROR));
    const user = userEvent.setup();
    renderPage();
    const rules = await rulesCard();
    await pauseFlow(user, rules);
    expect(
      await screen.findByText(
        `Pausing payouts is not confirmed. ${SERVER_ERROR}. ${MAY_HAVE_SAVED}`,
      ),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(
        within(rules).getByRole("button", { name: "Edit how inviters earn" }),
      ).toBeEnabled(),
    );
    await saveRate(user, rules, "15");
    expect(
      await screen.findByText(
        `Saving the rules is not confirmed. ${SERVER_ERROR}. ${MAY_HAVE_SAVED}`,
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        `Pausing payouts is not confirmed. ${SERVER_ERROR}. ${MAY_HAVE_SAVED}`,
      ),
    ).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", {
        name: "Dismiss the note on pausing payouts",
      }),
    );
    expect(screen.queryByText(/Pausing payouts is not confirmed/)).toBeNull();
    expect(
      screen.getByText(
        `Saving the rules is not confirmed. ${SERVER_ERROR}. ${MAY_HAVE_SAVED}`,
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: "Dismiss the note on saving the rules",
      }),
    ).toBeInTheDocument();
  });

  it("R4 (#5244 review): a save that answers while a read is still running makes the page read again instead of applying it", async () => {
    let landSave: (value: unknown) => void = () => {};
    let landOldRead: (value: unknown) => void = () => {};
    h.save.mockReturnValueOnce(
      new Promise((resolve) => {
        landSave = resolve;
      }),
    );
    const client = makeQueryClient();
    const visit = () => (
      <QueryClientProvider client={client}>
        <ReferralProgramPage />
      </QueryClientProvider>
    );
    const user = userEvent.setup();
    const first = render(visit());
    await pauseFlow(user, await rulesCard());
    await waitFor(() => expect(h.save).toHaveBeenCalledTimes(1));
    first.unmount();

    // The next visit's read is still running when the old save answers.
    h.get.mockReturnValueOnce(
      new Promise((resolve) => {
        landOldRead = resolve;
      }),
    );
    h.get.mockResolvedValue(
      programme({ referral_bonus_paused: true, inviter_reward_percent: 12 }),
    );
    render(visit());
    const rules = await rulesCard();
    await waitFor(() => expect(h.get).toHaveBeenCalledTimes(2));

    landSave(programme({ referral_bonus_paused: true }));
    await waitFor(() => expect(h.get).toHaveBeenCalledTimes(3));
    expect(await within(rules).findByText("12%")).toBeInTheDocument();
    landOldRead(
      programme({ referral_bonus_paused: true, inviter_reward_percent: 11 }),
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(within(rules).getByText("12%")).toBeInTheDocument();
    expect(within(rules).queryByText("11%")).toBeNull();
  });

  it("R4 (#5244 review): a Pause panel left open while the programme is read again keeps Pause payouts off until the read lands", async () => {
    let landRead: (value: unknown) => void = () => {};
    h.save.mockRejectedValueOnce(apiError(500, SERVER_ERROR));
    const user = userEvent.setup();
    renderPage();
    const rules = await rulesCard();
    await user.click(
      await within(rules).findByRole("button", { name: "Pause payouts" }),
    );
    const pause = screen.getByRole("dialog", { name: "Pause payouts" });
    expect(
      within(pause).getByRole("checkbox", { name: PAUSE_TICK }),
    ).toBeEnabled();
    h.get.mockReturnValueOnce(
      new Promise((resolve) => {
        landRead = resolve;
      }),
    );
    // The editor's save ends with a 500: not confirmed, and the page reads again.
    await saveRate(user, rules, "15");
    expect(
      await screen.findByText(
        `Saving the rules is not confirmed. ${SERVER_ERROR}. ${MAY_HAVE_SAVED}`,
      ),
    ).toBeInTheDocument();
    expect(
      within(pause).getByRole("checkbox", { name: PAUSE_TICK }),
    ).toBeDisabled();
    expect(
      within(pause).getByRole("button", { name: "Pause payouts" }),
    ).toBeDisabled();
    landRead(programme());
    await waitFor(() =>
      expect(
        within(pause).getByRole("checkbox", { name: PAUSE_TICK }),
      ).toBeEnabled(),
    );
  });

  it("R4 (#5244 review): a Plan panel left open while the programme is read again keeps Save and Clear off until the read lands", async () => {
    let landRead: (value: unknown) => void = () => {};
    h.get.mockResolvedValue(programme(NOVEMBER));
    h.save.mockRejectedValueOnce(apiError(500, SERVER_ERROR));
    const user = userEvent.setup();
    renderPage();
    const rules = await rulesCard();
    const dialog = await openPlan(user);
    const cap = within(dialog).getByRole("textbox", { name: "Max cap (THB)" });
    await user.clear(cap);
    await user.type(cap, "300");
    expect(
      within(dialog).getByRole("checkbox", { name: PERIOD_TICK }),
    ).toBeEnabled();
    expect(
      within(dialog).getByRole("button", { name: "Clear bonus period" }),
    ).toBeEnabled();
    h.get.mockReturnValueOnce(
      new Promise((resolve) => {
        landRead = resolve;
      }),
    );
    await saveRate(user, rules, "15");
    expect(
      await screen.findByText(
        `Saving the rules is not confirmed. ${SERVER_ERROR}. ${MAY_HAVE_SAVED}`,
      ),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("checkbox", { name: PERIOD_TICK }),
    ).toBeDisabled();
    expect(
      within(dialog).getByRole("button", { name: "Clear bonus period" }),
    ).toBeDisabled();
    landRead(programme(NOVEMBER));
    await waitFor(() =>
      expect(
        within(dialog).getByRole("checkbox", { name: PERIOD_TICK }),
      ).toBeEnabled(),
    );
    expect(
      within(dialog).getByRole("button", { name: "Clear bonus period" }),
    ).toBeEnabled();
  });

  it("R4 (#5244 review): the outcome notice takes focus", async () => {
    h.save.mockResolvedValue(programme({ referral_bonus_paused: true }));
    const user = userEvent.setup();
    renderPage();
    await pauseFlow(user, await rulesCard());
    const outcome = await screen.findByText(PAUSED_DONE);
    await waitFor(() => expect(outcome).toHaveFocus());
  });

  it("R4 (#5244 review): a refused Resume keeps focus in its dialog while its words also reach the page", async () => {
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
      within(dialog).getByRole("checkbox", { name: RESUME_TICK }),
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Resume payouts" }),
    );
    const pageWords = await screen.findByText(
      `Payouts were not resumed: ${FORBIDDEN}`,
    );
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(pageWords).not.toHaveFocus();
  });

  it("R4 (#5244 review): a refused Clear keeps focus in its dialog while its words also reach the page", async () => {
    h.get.mockResolvedValue(programme(NOVEMBER));
    h.save.mockRejectedValue(apiError(403, FORBIDDEN));
    const user = userEvent.setup();
    renderPage();
    const dialog = await openPlan(user);
    await user.click(
      within(dialog).getByRole("button", { name: "Clear bonus period" }),
    );
    const confirm = screen.getByRole("dialog", {
      name: "Clear the special bonus period?",
    });
    await user.click(
      within(confirm).getByRole("checkbox", { name: CLEAR_TICK }),
    );
    await user.click(
      within(confirm).getByRole("button", { name: "Clear bonus period" }),
    );
    const pageWords = await screen.findByText(
      `The bonus period was not cleared: ${FORBIDDEN}`,
    );
    expect(confirm.contains(document.activeElement)).toBe(true);
    expect(pageWords).not.toHaveFocus();
  });

  it("R4 (#5244 review): a bonus period save that lands after View replaced the Plan panel closes nothing the admin opened since", async () => {
    let land: (value: unknown) => void = () => {};
    h.save.mockReturnValueOnce(
      new Promise((resolve) => {
        land = resolve;
      }),
    );
    const user = userEvent.setup();
    renderPage();
    const dialog = await openPlan(user);
    setDay(dialog, "Starts", "2026-11-01");
    setDay(dialog, "Ends", "2026-11-30");
    await savePeriod(user, dialog);
    await waitFor(() => expect(h.save).toHaveBeenCalledTimes(1));
    await user.click(
      await screen.findByRole("button", { name: "View referral of mali.t" }),
    );
    expect(screen.getByRole("dialog", { name: "mali.t" })).toBeInTheDocument();

    land(
      programme({
        bonus_period_starts_at: "2026-11-01T00:00:00.000+07:00",
        bonus_period_ends_at: "2026-11-30T23:59:59.999+07:00",
      }),
    );
    expect(
      await screen.findByText("You saved the special bonus period."),
    ).toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "mali.t" })).toBeInTheDocument();
  });

  it("R4 (#5244 review): a bonus period save that ends not confirmed after View replaced the Plan panel closes nothing the admin opened since", async () => {
    let refuse: (reason: unknown) => void = () => {};
    h.save.mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        refuse = reject;
      }),
    );
    const user = userEvent.setup();
    renderPage();
    const dialog = await openPlan(user);
    setDay(dialog, "Starts", "2026-11-01");
    setDay(dialog, "Ends", "2026-11-30");
    await savePeriod(user, dialog);
    await waitFor(() => expect(h.save).toHaveBeenCalledTimes(1));
    await user.click(
      await screen.findByRole("button", { name: "View referral of mali.t" }),
    );
    expect(screen.getByRole("dialog", { name: "mali.t" })).toBeInTheDocument();

    refuse(apiError(500, SERVER_ERROR));
    expect(
      await screen.findByText(
        `Saving the bonus period is not confirmed. ${SERVER_ERROR}. ${MAY_HAVE_SAVED}`,
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "mali.t" })).toBeInTheDocument();
  });

  it("R4 (#5244 review): a Pause that ends not confirmed after Plan replaced the Pause panel closes nothing the admin opened since", async () => {
    let refuse: (reason: unknown) => void = () => {};
    h.save.mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        refuse = reject;
      }),
    );
    const user = userEvent.setup();
    renderPage();
    await pauseFlow(user, await rulesCard());
    await waitFor(() => expect(h.save).toHaveBeenCalledTimes(1));
    await user.click(
      screen.getByRole("button", { name: "Plan a bonus period" }),
    );
    expect(
      screen.getByRole("dialog", { name: "Plan a bonus period" }),
    ).toBeInTheDocument();

    refuse(apiError(500, SERVER_ERROR));
    expect(
      await screen.findByText(
        `Pausing payouts is not confirmed. ${SERVER_ERROR}. ${MAY_HAVE_SAVED}`,
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("dialog", { name: "Plan a bonus period" }),
    ).toBeInTheDocument();
  });
});

describe("Referral program: members without a username (D3, #3667)", () => {
  const NAMELESS: Referral = {
    id: "66f1c2a9e4b07d3a1c5e8f41",
    inviterId: "66f1c2a9e4b07d3a1c5e8f40",
    inviterName: "   ",
    friendId: "66f1c2a9e4b07d3a1c5e8f41",
    friendName: "",
    createdAt: new Date(2026, 9, 15, 8, 30).toISOString(),
    conversions: 1,
    earned: 0,
    pending: 0,
  };
  const NAMELESS_RECEIPT: ReferralReceipt = {
    inviter: { id: NAMELESS.inviterId, name: "" },
    friend: { id: NAMELESS.friendId, name: " ", createdAt: NAMELESS.createdAt },
    maxConversions: 10,
    lines: [],
    totals: { slots: 1, conversions: 1, friendReceived: 0, earned: 0 },
  };

  it("the table shows the inviter's and the friend's user ID once each, alone, with Copy user ID", async () => {
    h.getReferrals.mockResolvedValue(listOf([NAMELESS]));
    renderPage();
    const table = await screen.findByRole("table", { name: "Referrals" });
    const [row] = within(table).getAllByRole("row").slice(1);
    const [inviter, friend] = within(row).getAllByRole("cell");
    for (const [cell, id] of [
      [inviter, NAMELESS.inviterId],
      [friend, NAMELESS.friendId],
    ] as const) {
      expect(within(cell).getAllByText(id)).toHaveLength(1);
      expect(
        within(cell).getByRole("button", { name: "Copy user ID" }),
      ).toBeInTheDocument();
      // No bold name line: no placeholder, and the ID never stands in for it.
      expect(cell.querySelector(".font-bold")).toBeNull();
      expect(within(cell).queryByText(/username|unknown member/i)).toBeNull();
    }
    expect(
      within(row).getByRole("button", {
        name: `View referral of ${NAMELESS.friendId}`,
      }),
    ).toBeInTheDocument();
  });

  it("the panel says who invited by the user ID, and lists each user ID once, alone", async () => {
    h.getReferrals.mockResolvedValue(listOf([NAMELESS]));
    h.getReferralReceipt.mockResolvedValue(NAMELESS_RECEIPT);
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", {
        name: `View referral of ${NAMELESS.friendId}`,
      }),
    );
    const dialog = screen.getByRole("dialog", { name: "Referral" });
    expect(
      within(dialog).getByText(`Invited by ${NAMELESS.inviterId}`),
    ).toBeInTheDocument();
    expect(
      await within(dialog).findByText("Friend user ID"),
    ).toBeInTheDocument();
    expect(within(dialog).getByText("Inviter user ID")).toBeInTheDocument();
    expect(within(dialog).queryByText("Friend")).toBeNull();
    expect(within(dialog).queryByText("Inviter")).toBeNull();
    expect(within(dialog).getAllByText(NAMELESS.friendId)).toHaveLength(1);
    expect(within(dialog).getAllByText(NAMELESS.inviterId)).toHaveLength(1);
    expect(within(dialog).queryByText(/username|unknown member/i)).toBeNull();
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

describe("Item 3 (#5244): a save with no answer in 30 seconds", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** Lets time pass, then lets every answer that is already there land. */
  async function flush(ms = 0) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
    for (let pass = 0; pass < 4; pass += 1) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10);
      });
    }
  }

  function rules() {
    return screen.getByRole("region", { name: "How inviters earn" });
  }

  function pauseNow() {
    fireEvent.click(
      within(rules()).getByRole("button", { name: "Pause payouts" }),
    );
    const dialog = screen.getByRole("dialog", { name: "Pause payouts" });
    fireEvent.click(within(dialog).getByRole("checkbox", { name: PAUSE_TICK }));
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Pause payouts" }),
    );
  }

  it("a Pause with no answer is not confirmed, the page reads the server again, the controls stay off until that read lands, and a later Pause is not stuck", async () => {
    h.save
      .mockReturnValueOnce(new Promise(() => {}))
      .mockResolvedValueOnce(programme({ referral_bonus_paused: true }));
    renderPage();
    await flush();
    pauseNow();
    await flush();
    expect(h.save).toHaveBeenCalledTimes(1);
    expect(h.get).toHaveBeenCalledTimes(1);

    let landRead: (value: unknown) => void = () => {};
    h.get.mockReturnValueOnce(
      new Promise((resolve) => {
        landRead = resolve;
      }),
    );
    await flush(30_000);
    expect(
      screen.getByText(
        `Pausing payouts is not confirmed. ${NO_ANSWER} ${MAY_HAVE_SAVED}`,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/were not paused/)).toBeNull();
    expect(screen.queryByRole("dialog", { name: "Pause payouts" })).toBeNull();
    expect(h.get).toHaveBeenCalledTimes(2);
    expect(
      within(rules()).queryByRole("button", { name: "Pause payouts" }),
    ).toBeNull();
    expect(
      within(rules()).getByRole("button", { name: "Edit how inviters earn" }),
    ).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Plan a bonus period" }),
    ).toBeDisabled();

    landRead(programme());
    await flush();
    expect(
      within(rules()).getByRole("button", { name: "Pause payouts" }),
    ).toBeEnabled();

    pauseNow();
    await flush();
    expect(h.save).toHaveBeenCalledTimes(2);
    expect(h.save).toHaveBeenLastCalledWith({ referral_bonus_paused: true });
    expect(screen.getByText(PAUSED_DONE)).toBeInTheDocument();
    expect(within(rules()).getByText("Paused")).toBeInTheDocument();
  });

  it("a save that answers after its 30 seconds makes the page read the server once more, and is never shown as a confirmation", async () => {
    let landLate: (value: unknown) => void = () => {};
    h.save.mockReturnValueOnce(
      new Promise((resolve) => {
        landLate = resolve;
      }),
    );
    renderPage();
    await flush();
    pauseNow();
    await flush(30_000);
    expect(h.get).toHaveBeenCalledTimes(2);

    h.get.mockResolvedValue(programme({ referral_bonus_paused: true }));
    landLate(programme({ referral_bonus_paused: true }));
    await flush();
    expect(h.get).toHaveBeenCalledTimes(3);
    expect(within(rules()).getByText("Paused")).toBeInTheDocument();
    expect(screen.queryByText(PAUSED_DONE)).toBeNull();
  });

  it("a Resume with no answer is not confirmed, never 'not resumed', and its dialog closes", async () => {
    h.get.mockResolvedValue(programme({ referral_bonus_paused: true }));
    h.save.mockReturnValueOnce(new Promise(() => {}));
    renderPage();
    await flush();
    fireEvent.click(
      within(rules()).getByRole("button", { name: "Resume payouts" }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "Resume referral payouts?",
    });
    fireEvent.click(
      within(dialog).getByRole("checkbox", { name: RESUME_TICK }),
    );
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Resume payouts" }),
    );
    await flush(30_000);
    expect(
      screen.getByText(
        `Resuming payouts is not confirmed. ${NO_ANSWER} ${MAY_HAVE_SAVED}`,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/were not resumed/)).toBeNull();
    expect(
      screen.queryByRole("dialog", { name: "Resume referral payouts?" }),
    ).toBeNull();
    expect(h.get).toHaveBeenCalledTimes(2);
  });

  it("a bonus period save with no answer is not confirmed, never 'not saved', and its panel closes", async () => {
    h.save.mockReturnValueOnce(new Promise(() => {}));
    renderPage();
    await flush();
    fireEvent.click(
      screen.getByRole("button", { name: "Plan a bonus period" }),
    );
    const dialog = screen.getByRole("dialog", { name: "Plan a bonus period" });
    fireEvent.change(within(dialog).getByLabelText("Starts"), {
      target: { value: "2026-11-01" },
    });
    fireEvent.change(within(dialog).getByLabelText("Ends"), {
      target: { value: "2026-11-30" },
    });
    fireEvent.click(
      within(dialog).getByRole("checkbox", { name: PERIOD_TICK }),
    );
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Save bonus period" }),
    );
    await flush();
    expect(h.save).toHaveBeenCalledTimes(1);
    await flush(30_000);
    expect(
      screen.getByText(
        `Saving the bonus period is not confirmed. ${NO_ANSWER} ${MAY_HAVE_SAVED}`,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/was not saved/)).toBeNull();
    expect(
      screen.queryByRole("dialog", { name: "Plan a bonus period" }),
    ).toBeNull();
    expect(h.get).toHaveBeenCalledTimes(2);
  });

  it("a rules save with no answer is not confirmed, never 'not saved', and the editor closes", async () => {
    h.save.mockReturnValueOnce(new Promise(() => {}));
    renderPage();
    await flush();
    fireEvent.click(
      within(rules()).getByRole("button", { name: "Edit how inviters earn" }),
    );
    fireEvent.change(
      within(rules()).getByRole("textbox", {
        name: "Share of the friend's cashback (%)",
      }),
      { target: { value: "15" } },
    );
    fireEvent.click(
      within(rules()).getByRole("checkbox", { name: RULES_TICK }),
    );
    fireEvent.click(
      within(rules()).getByRole("button", { name: "Save rules" }),
    );
    await flush();
    expect(h.save).toHaveBeenCalledTimes(1);
    await flush(30_000);
    expect(
      screen.getByText(
        `Saving the rules is not confirmed. ${NO_ANSWER} ${MAY_HAVE_SAVED}`,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/The rules were not saved/)).toBeNull();
    expect(
      within(rules()).queryByRole("button", { name: "Save rules" }),
    ).toBeNull();
    expect(h.get).toHaveBeenCalledTimes(2);
  });

  it("R1 (#5244 review): a Pause queued behind a stalled rules save answers, and the rules line stays beside the Pause outcome", async () => {
    h.save
      .mockReturnValueOnce(new Promise(() => {}))
      .mockResolvedValueOnce(programme({ referral_bonus_paused: true }));
    renderPage();
    await flush();
    fireEvent.click(
      within(rules()).getByRole("button", { name: "Pause payouts" }),
    );
    const pause = screen.getByRole("dialog", { name: "Pause payouts" });
    fireEvent.click(
      within(rules()).getByRole("button", { name: "Edit how inviters earn" }),
    );
    fireEvent.change(
      within(rules()).getByRole("textbox", {
        name: "Share of the friend's cashback (%)",
      }),
      { target: { value: "15" } },
    );
    fireEvent.click(
      within(rules()).getByRole("checkbox", { name: RULES_TICK }),
    );
    fireEvent.click(
      within(rules()).getByRole("button", { name: "Save rules" }),
    );
    await flush();
    expect(h.save).toHaveBeenCalledTimes(1);
    fireEvent.click(within(pause).getByRole("checkbox", { name: PAUSE_TICK }));
    fireEvent.click(
      within(pause).getByRole("button", { name: "Pause payouts" }),
    );
    await flush();
    expect(h.save).toHaveBeenCalledTimes(1);

    await flush(30_000);
    expect(h.save).toHaveBeenCalledTimes(2);
    expect(h.save).toHaveBeenLastCalledWith({ referral_bonus_paused: true });
    expect(screen.getByText(PAUSED_DONE)).toBeInTheDocument();
    expect(
      screen.getByText(
        `Saving the rules is not confirmed. ${NO_ANSWER} ${MAY_HAVE_SAVED}`,
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: "Dismiss the note on saving the rules",
      }),
    ).toBeInTheDocument();
  });

  it("R1 and R2 (#5244 review): a rules save queued behind a stalled Pause answers, the Pause line stays beside the rules outcome, and Plan stays off during the read with the editor open", async () => {
    let landRules: (value: unknown) => void = () => {};
    let landRead: (value: unknown) => void = () => {};
    h.save.mockReturnValueOnce(new Promise(() => {})).mockReturnValueOnce(
      new Promise((resolve) => {
        landRules = resolve;
      }),
    );
    renderPage();
    await flush();
    fireEvent.click(
      within(rules()).getByRole("button", { name: "Pause payouts" }),
    );
    const pause = screen.getByRole("dialog", { name: "Pause payouts" });
    fireEvent.click(
      within(rules()).getByRole("button", { name: "Edit how inviters earn" }),
    );
    fireEvent.click(within(pause).getByRole("checkbox", { name: PAUSE_TICK }));
    fireEvent.click(
      within(pause).getByRole("button", { name: "Pause payouts" }),
    );
    await flush();
    expect(h.save).toHaveBeenCalledTimes(1);
    fireEvent.change(
      within(rules()).getByRole("textbox", { name: "Most per friend (THB)" }),
      { target: { value: "12.5" } },
    );
    fireEvent.click(
      within(rules()).getByRole("checkbox", { name: RULES_TICK }),
    );
    fireEvent.click(
      within(rules()).getByRole("button", { name: "Save rules" }),
    );
    await flush();
    expect(h.save).toHaveBeenCalledTimes(1);

    h.get.mockReturnValueOnce(
      new Promise((resolve) => {
        landRead = resolve;
      }),
    );
    await flush(30_000);
    expect(
      screen.getByText(
        `Pausing payouts is not confirmed. ${NO_ANSWER} ${MAY_HAVE_SAVED}`,
      ),
    ).toBeInTheDocument();
    expect(h.save).toHaveBeenCalledTimes(2);
    expect(h.save).toHaveBeenLastCalledWith({ inviter_max_cap: 12.5 });
    // R2: the read after the Pause runs while the editor is still open (its save is running).
    expect(
      screen.getByRole("button", { name: "Plan a bonus period" }),
    ).toBeDisabled();

    landRules(programme({ inviter_max_cap: 12.5 }));
    await flush();
    expect(
      screen.getByText("You saved how inviters earn."),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        `Pausing payouts is not confirmed. ${NO_ANSWER} ${MAY_HAVE_SAVED}`,
      ),
    ).toBeInTheDocument();
    landRead(programme());
    await flush();
  });

  it("R3 (#5244 review): a save that answers after its deadline changes its line to 'has now answered', reads once more, and the line stays until dismissed", async () => {
    let landLate: (value: unknown) => void = () => {};
    h.save.mockReturnValueOnce(
      new Promise((resolve) => {
        landLate = resolve;
      }),
    );
    renderPage();
    await flush();
    pauseNow();
    await flush(30_000);
    expect(
      screen.getByText(
        `Pausing payouts is not confirmed. ${NO_ANSWER} ${MAY_HAVE_SAVED}`,
      ),
    ).toBeInTheDocument();
    expect(h.get).toHaveBeenCalledTimes(2);

    landLate(programme({ referral_bonus_paused: true }));
    await flush();
    expect(
      screen.getByText(`Pausing payouts ${LATE_TAIL}`),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Pausing payouts is not confirmed/)).toBeNull();
    expect(h.get).toHaveBeenCalledTimes(3);
    expect(screen.queryByText(PAUSED_DONE)).toBeNull();

    await flush(60_000);
    expect(
      screen.getByText(`Pausing payouts ${LATE_TAIL}`),
    ).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", {
        name: "Dismiss the note on pausing payouts",
      }),
    );
    expect(screen.queryByText(`Pausing payouts ${LATE_TAIL}`)).toBeNull();
  });

  it("R3 (#5244 review): a Clear that answers after its deadline names Clearing the bonus period in its line", async () => {
    let landLate: (value: unknown) => void = () => {};
    h.get.mockResolvedValue(programme(NOVEMBER));
    h.save.mockReturnValueOnce(
      new Promise((resolve) => {
        landLate = resolve;
      }),
    );
    renderPage();
    await flush();
    fireEvent.click(
      screen.getByRole("button", { name: "Plan a bonus period" }),
    );
    const dialog = screen.getByRole("dialog", { name: "Plan a bonus period" });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Clear bonus period" }),
    );
    const confirm = screen.getByRole("dialog", {
      name: "Clear the special bonus period?",
    });
    fireEvent.click(
      within(confirm).getByRole("checkbox", { name: CLEAR_TICK }),
    );
    fireEvent.click(
      within(confirm).getByRole("button", { name: "Clear bonus period" }),
    );
    await flush(30_000);
    expect(
      screen.getByText(
        `Clearing the bonus period is not confirmed. ${NO_ANSWER} ${MAY_HAVE_SAVED}`,
      ),
    ).toBeInTheDocument();

    landLate(programme());
    await flush();
    expect(
      screen.getByText(`Clearing the bonus period ${LATE_TAIL}`),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: "Dismiss the note on clearing the bonus period",
      }),
    ).toBeInTheDocument();
  });

  it("R4 (#5244 review): a late answer that is a refusal is never applied: one more read, and the 'has now answered' line", async () => {
    let refuseLate: (reason: unknown) => void = () => {};
    h.save.mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        refuseLate = reject;
      }),
    );
    renderPage();
    await flush();
    pauseNow();
    await flush(30_000);
    expect(h.get).toHaveBeenCalledTimes(2);

    refuseLate(apiError(403, FORBIDDEN));
    await flush();
    expect(h.get).toHaveBeenCalledTimes(3);
    expect(
      screen.getByText(`Pausing payouts ${LATE_TAIL}`),
    ).toBeInTheDocument();
    expect(screen.queryByText(/were not paused/)).toBeNull();
    expect(within(rules()).getByText("Running")).toBeInTheDocument();
  });

  /** Edit, set the share to `rate`, tick and Save rules. */
  function saveRulesNow(rate: string) {
    fireEvent.click(
      within(rules()).getByRole("button", { name: "Edit how inviters earn" }),
    );
    fireEvent.change(
      within(rules()).getByRole("textbox", {
        name: "Share of the friend's cashback (%)",
      }),
      { target: { value: rate } },
    );
    fireEvent.click(
      within(rules()).getByRole("checkbox", { name: RULES_TICK }),
    );
    fireEvent.click(
      within(rules()).getByRole("button", { name: "Save rules" }),
    );
  }

  function resumeNow() {
    fireEvent.click(
      within(rules()).getByRole("button", { name: "Resume payouts" }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "Resume referral payouts?",
    });
    fireEvent.click(
      within(dialog).getByRole("checkbox", { name: RESUME_TICK }),
    );
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Resume payouts" }),
    );
  }

  /** Plan a bonus period for 1 to 30 Nov, tick and save it. */
  function planNow() {
    fireEvent.click(
      screen.getByRole("button", { name: "Plan a bonus period" }),
    );
    const dialog = screen.getByRole("dialog", { name: "Plan a bonus period" });
    fireEvent.change(within(dialog).getByLabelText("Starts"), {
      target: { value: "2026-11-01" },
    });
    fireEvent.change(within(dialog).getByLabelText("Ends"), {
      target: { value: "2026-11-30" },
    });
    fireEvent.click(
      within(dialog).getByRole("checkbox", { name: PERIOD_TICK }),
    );
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Save bonus period" }),
    );
  }

  /** The next save waits until the test answers it with the returned function. */
  function heldSave() {
    let land: (value: unknown) => void = () => {};
    h.save.mockReturnValueOnce(
      new Promise((resolve) => {
        land = resolve;
      }),
    );
    return (value: unknown) => land(value);
  }

  it("#5281 item 1: two rules saves get no answer in turn; the older one's late answer leaves the newer one's line, and the newer one's own late answer changes it", async () => {
    const landOlder = heldSave();
    const landNewer = heldSave();
    const notConfirmed = `Saving the rules is not confirmed. ${NO_ANSWER} ${MAY_HAVE_SAVED}`;
    renderWithAppQueryClient(<ReferralProgramPage />);
    await flush();
    saveRulesNow("15");
    await flush(30_000);
    expect(screen.getByText(notConfirmed)).toBeInTheDocument();
    saveRulesNow("16");
    await flush(30_000);
    expect(h.save).toHaveBeenCalledTimes(2);
    expect(h.save).toHaveBeenLastCalledWith({ inviter_reward_percent: 16 });
    expect(screen.getByText(notConfirmed)).toBeInTheDocument();
    expect(h.get).toHaveBeenCalledTimes(3);

    landOlder(programme({ inviter_reward_percent: 15 }));
    await flush();
    // The older save answered: the page reads again, and the newer save's line stays.
    expect(h.get).toHaveBeenCalledTimes(4);
    expect(screen.getByText(notConfirmed)).toBeInTheDocument();
    expect(screen.queryByText(`Saving the rules ${LATE_TAIL}`)).toBeNull();

    landNewer(programme({ inviter_reward_percent: 16 }));
    await flush();
    expect(h.get).toHaveBeenCalledTimes(5);
    expect(
      screen.getByText(`Saving the rules ${LATE_TAIL}`),
    ).toBeInTheDocument();
    expect(screen.queryByText(notConfirmed)).toBeNull();
  });

  it("#5281 item 3: a rules save that answers after its deadline changes its line to 'has now answered'", async () => {
    const landLate = heldSave();
    renderWithAppQueryClient(<ReferralProgramPage />);
    await flush();
    saveRulesNow("15");
    await flush(30_000);
    expect(
      screen.getByText(
        `Saving the rules is not confirmed. ${NO_ANSWER} ${MAY_HAVE_SAVED}`,
      ),
    ).toBeInTheDocument();

    landLate(programme({ inviter_reward_percent: 15 }));
    await flush();
    expect(
      screen.getByText(`Saving the rules ${LATE_TAIL}`),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Saving the rules is not confirmed/)).toBeNull();
    expect(screen.queryByText("You saved how inviters earn.")).toBeNull();
  });

  it("#5281 item 3: a Resume that answers after its deadline changes its line to 'has now answered'", async () => {
    h.get.mockResolvedValue(programme({ referral_bonus_paused: true }));
    const landLate = heldSave();
    renderWithAppQueryClient(<ReferralProgramPage />);
    await flush();
    resumeNow();
    await flush(30_000);
    expect(
      screen.getByText(
        `Resuming payouts is not confirmed. ${NO_ANSWER} ${MAY_HAVE_SAVED}`,
      ),
    ).toBeInTheDocument();

    landLate(programme());
    await flush();
    expect(
      screen.getByText(`Resuming payouts ${LATE_TAIL}`),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Resuming payouts is not confirmed/)).toBeNull();
    expect(screen.queryByText(/You resumed referral payouts/)).toBeNull();
  });

  it("#5281 item 3: a bonus period save that answers after its deadline names Saving the bonus period in its line, never Clearing", async () => {
    const landLate = heldSave();
    renderWithAppQueryClient(<ReferralProgramPage />);
    await flush();
    planNow();
    await flush(30_000);
    expect(
      screen.getByText(
        `Saving the bonus period is not confirmed. ${NO_ANSWER} ${MAY_HAVE_SAVED}`,
      ),
    ).toBeInTheDocument();

    landLate(programme(NOVEMBER));
    await flush();
    expect(
      screen.getByText(`Saving the bonus period ${LATE_TAIL}`),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: "Dismiss the note on saving the bonus period",
      }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Clearing the bonus period/)).toBeNull();
  });

  it("#5281 item 3: a line dismissed before its save answers comes back, saying it has now answered, when the late answer comes", async () => {
    const landLate = heldSave();
    renderWithAppQueryClient(<ReferralProgramPage />);
    await flush();
    pauseNow();
    await flush(30_000);
    fireEvent.click(
      screen.getByRole("button", {
        name: "Dismiss the note on pausing payouts",
      }),
    );
    expect(screen.queryByText(/Pausing payouts/)).toBeNull();

    landLate(programme({ referral_bonus_paused: true }));
    await flush();
    expect(
      screen.getByText(`Pausing payouts ${LATE_TAIL}`),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: "Dismiss the note on pausing payouts",
      }),
    ).toBeInTheDocument();
  });

  it("#5281 item 4: the lines sit in one polite status region that is there before any line, so a new line and a changed one are read out", async () => {
    const landLate = heldSave();
    renderWithAppQueryClient(<ReferralProgramPage />);
    await flush();
    const region = screen.getByRole("status", { name: "Notes on saves" });
    expect(region).toHaveAttribute("aria-atomic", "false");
    expect(region).not.toHaveAttribute("aria-live");
    expect(region).toBeEmptyDOMElement();
    // Empty, it is screen-reader only, so it adds no gap to the page column.
    expect(region).toHaveClass("sr-only");

    pauseNow();
    await flush(30_000);
    expect(
      within(region).getByText(
        `Pausing payouts is not confirmed. ${NO_ANSWER} ${MAY_HAVE_SAVED}`,
      ),
    ).toBeInTheDocument();
    expect(region).not.toHaveClass("sr-only");

    landLate(programme({ referral_bonus_paused: true }));
    await flush();
    expect(screen.getByRole("status", { name: "Notes on saves" })).toBe(region);
    expect(
      within(region).getByText(`Pausing payouts ${LATE_TAIL}`),
    ).toBeInTheDocument();
  });

  /** Plan a bonus period with the max cap set to `cap`, tick and save it. */
  function planCapNow(cap: string) {
    fireEvent.click(
      screen.getByRole("button", { name: "Plan a bonus period" }),
    );
    const dialog = screen.getByRole("dialog", { name: "Plan a bonus period" });
    fireEvent.change(
      within(dialog).getByRole("textbox", { name: "Max cap (THB)" }),
      { target: { value: cap } },
    );
    fireEvent.click(
      within(dialog).getByRole("checkbox", { name: PERIOD_TICK }),
    );
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Save bonus period" }),
    );
  }

  /** Clear the stored bonus period after its own tick. */
  function clearNow() {
    fireEvent.click(
      screen.getByRole("button", { name: "Plan a bonus period" }),
    );
    const dialog = screen.getByRole("dialog", { name: "Plan a bonus period" });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Clear bonus period" }),
    );
    const confirm = screen.getByRole("dialog", {
      name: "Clear the special bonus period?",
    });
    fireEvent.click(
      within(confirm).getByRole("checkbox", { name: CLEAR_TICK }),
    );
    fireEvent.click(
      within(confirm).getByRole("button", { name: "Clear bonus period" }),
    );
  }

  it("#5281 review M1: an open editor never shows Payouts or the start date from before a failed read, shows the failure, and shows them again once a read answers", async () => {
    h.save.mockReturnValueOnce(new Promise(() => {}));
    renderWithAppQueryClient(<ReferralProgramPage />);
    await flush();
    pauseNow();
    await flush();
    fireEvent.click(
      within(rules()).getByRole("button", { name: "Edit how inviters earn" }),
    );
    expect(within(rules()).getByText("Running")).toBeInTheDocument();
    expect(within(rules()).getByText(STARTED)).toBeInTheDocument();

    // The Pause has no answer in 30 seconds, and the read after it fails.
    h.get.mockRejectedValueOnce(apiError(500, SERVER_ERROR));
    await flush(30_000);
    expect(
      screen.getByText(
        `Pausing payouts is not confirmed. ${NO_ANSWER} ${MAY_HAVE_SAVED}`,
      ),
    ).toBeInTheDocument();
    expect(
      within(rules()).getByRole("textbox", {
        name: "Share of the friend's cashback (%)",
      }),
    ).toBeInTheDocument();
    expect(within(rules()).queryByText("Running")).toBeNull();
    expect(within(rules()).queryByText(STARTED)).toBeNull();
    expect(
      within(rules()).getByText("Could not load how inviters earn"),
    ).toBeInTheDocument();
    expect(
      within(rules()).getByText(
        "The boxes keep the rules as you opened them. Payouts and the start date show again when a read answers.",
      ),
    ).toBeInTheDocument();

    // Try again in the editor: the read answers paused, and the editor shows it.
    h.get.mockResolvedValueOnce(programme({ referral_bonus_paused: true }));
    fireEvent.click(within(rules()).getByRole("button", { name: "Try again" }));
    await flush();
    expect(within(rules()).getByText("Paused")).toBeInTheDocument();
    expect(within(rules()).getByText(STARTED)).toBeInTheDocument();
    expect(
      within(rules()).queryByText("Could not load how inviters earn"),
    ).toBeNull();
    expect(
      within(rules()).getByRole("textbox", {
        name: "Share of the friend's cashback (%)",
      }),
    ).toBeInTheDocument();
  });

  it("#5281 review L1: an older rules save's late answer leaves a newer rules save's 5xx line", async () => {
    const landOlder = heldSave();
    h.save.mockRejectedValueOnce(apiError(500, SERVER_ERROR));
    const newer = `Saving the rules is not confirmed. ${SERVER_ERROR}. ${MAY_HAVE_SAVED}`;
    renderWithAppQueryClient(<ReferralProgramPage />);
    await flush();
    saveRulesNow("15");
    await flush(30_000);
    saveRulesNow("16");
    await flush();
    expect(screen.getByText(newer)).toBeInTheDocument();

    landOlder(programme({ inviter_reward_percent: 15 }));
    await flush();
    expect(screen.getByText(newer)).toBeInTheDocument();
    expect(screen.queryByText(`Saving the rules ${LATE_TAIL}`)).toBeNull();
  });

  it("#5281 review L1: an older bonus period save's late answer leaves a newer Clear's line on the shared period line", async () => {
    const landSave = heldSave();
    h.save.mockReturnValueOnce(new Promise(() => {}));
    const clearing = `Clearing the bonus period is not confirmed. ${NO_ANSWER} ${MAY_HAVE_SAVED}`;
    renderWithAppQueryClient(<ReferralProgramPage />);
    await flush();
    // The read after the save's deadline brings a stored period, so Clear is offered.
    h.get.mockResolvedValue(programme(NOVEMBER));
    planNow();
    await flush(30_000);
    clearNow();
    await flush(30_000);
    expect(screen.getByText(clearing)).toBeInTheDocument();

    landSave(programme(NOVEMBER));
    await flush();
    expect(screen.getByText(clearing)).toBeInTheDocument();
    expect(screen.queryByText(/Saving the bonus period/)).toBeNull();
  });

  it("#5281 review L4: after a Dismiss, a newer save's late answer replaces the older save's late line that came back", async () => {
    h.get.mockResolvedValue(programme(NOVEMBER));
    const landClear = heldSave();
    const landSave = heldSave();
    renderWithAppQueryClient(<ReferralProgramPage />);
    await flush();
    clearNow();
    await flush(30_000);
    expect(
      screen.getByText(
        `Clearing the bonus period is not confirmed. ${NO_ANSWER} ${MAY_HAVE_SAVED}`,
      ),
    ).toBeInTheDocument();
    planCapNow("300");
    await flush(30_000);
    fireEvent.click(
      screen.getByRole("button", {
        name: "Dismiss the note on saving the bonus period",
      }),
    );

    landClear(programme());
    await flush();
    expect(
      screen.getByText(`Clearing the bonus period ${LATE_TAIL}`),
    ).toBeInTheDocument();

    landSave(programme({ ...NOVEMBER, bonus_period_max_cap: 300 }));
    await flush();
    expect(
      screen.getByText(`Saving the bonus period ${LATE_TAIL}`),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Clearing the bonus period/)).toBeNull();
  });

  it("#5281 review L4: an older save's late answer never replaces a newer save's late line", async () => {
    h.get.mockResolvedValue(programme(NOVEMBER));
    const landClear = heldSave();
    const landSave = heldSave();
    renderWithAppQueryClient(<ReferralProgramPage />);
    await flush();
    clearNow();
    await flush(30_000);
    planCapNow("300");
    await flush(30_000);
    landSave(programme({ ...NOVEMBER, bonus_period_max_cap: 300 }));
    await flush();
    expect(
      screen.getByText(`Saving the bonus period ${LATE_TAIL}`),
    ).toBeInTheDocument();

    landClear(programme());
    await flush();
    expect(
      screen.getByText(`Saving the bonus period ${LATE_TAIL}`),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Clearing the bonus period/)).toBeNull();
  });

  it("#5281 review L3: a late line takes no focus: the control the admin is on keeps it", async () => {
    const landLate = heldSave();
    renderWithAppQueryClient(<ReferralProgramPage />);
    await flush();
    pauseNow();
    await flush(30_000);
    const search = screen.getByRole("searchbox", { name: "Search referrals" });
    act(() => {
      search.focus();
    });
    expect(search).toHaveFocus();

    landLate(programme({ referral_bonus_paused: true }));
    await flush();
    expect(
      screen.getByText(`Pausing payouts ${LATE_TAIL}`),
    ).toBeInTheDocument();
    expect(search).toHaveFocus();
  });
});

describe("Referral program: late lines, the kept editor, focus and read-out (#5281)", () => {
  const PROGRAMME_KEY = ["admin", "referral-program", "programme"];
  const RULES_NOT_CONFIRMED = `Saving the rules is not confirmed. ${SERVER_ERROR}. ${MAY_HAVE_SAVED}`;
  const PERIOD_NOT_CONFIRMED = `Saving the bonus period is not confirmed. ${SERVER_ERROR}. ${MAY_HAVE_SAVED}`;
  const PAUSE_NOT_CONFIRMED = `Pausing payouts is not confirmed. ${SERVER_ERROR}. ${MAY_HAVE_SAVED}`;
  const RESUME_NOT_CONFIRMED = `Resuming payouts is not confirmed. ${SERVER_ERROR}. ${MAY_HAVE_SAVED}`;

  async function resumeFlow(
    user: ReturnType<typeof userEvent.setup>,
    rules: HTMLElement,
  ) {
    await user.click(
      await within(rules).findByRole("button", { name: "Resume payouts" }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "Resume referral payouts?",
    });
    await user.click(
      within(dialog).getByRole("checkbox", { name: RESUME_TICK }),
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Resume payouts" }),
    );
  }

  /** Plan a bonus period for 1 to 30 Nov and save it, once Plan is on. */
  async function planSave(user: ReturnType<typeof userEvent.setup>) {
    const plan = await screen.findByRole("button", {
      name: "Plan a bonus period",
    });
    await waitFor(() => expect(plan).toBeEnabled());
    await user.click(plan);
    const dialog = screen.getByRole("dialog", { name: "Plan a bonus period" });
    fireEvent.change(within(dialog).getByLabelText("Starts"), {
      target: { value: "2026-11-01" },
    });
    fireEvent.change(within(dialog).getByLabelText("Ends"), {
      target: { value: "2026-11-30" },
    });
    await user.click(
      within(dialog).getByRole("checkbox", { name: PERIOD_TICK }),
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Save bonus period" }),
    );
  }

  /** Waits for the read after a save to land, so Edit is on again. */
  async function editOn(rules: HTMLElement) {
    await waitFor(() =>
      expect(
        within(rules).getByRole("button", { name: "Edit how inviters earn" }),
      ).toBeEnabled(),
    );
  }

  it("#5281 item 2: a read that fails while a rules save runs keeps the editor, so the save's outcome still shows", async () => {
    let landSave: (value: unknown) => void = () => {};
    h.save.mockReturnValueOnce(
      new Promise((resolve) => {
        landSave = resolve;
      }),
    );
    const { client } = renderWithAppQueryClient(<ReferralProgramPage />);
    const user = userEvent.setup();
    const rules = await rulesCard();
    await saveRate(user, rules, "15");
    await waitFor(() => expect(h.save).toHaveBeenCalledTimes(1));

    h.get.mockRejectedValueOnce(apiError(500, SERVER_ERROR));
    await act(async () => {
      await client.refetchQueries({ queryKey: PROGRAMME_KEY });
    });
    // The failed read shows in the other card before the save answers.
    const period = screen.getByRole("region", { name: "Special bonus period" });
    expect(
      await within(period).findByText(
        "Could not load the special bonus period",
      ),
    ).toBeInTheDocument();
    expect(
      within(rules).getByRole("button", { name: "Saving…" }),
    ).toBeDisabled();

    landSave(programme({ inviter_reward_percent: 15 }));
    expect(
      await screen.findByText("You saved how inviters earn."),
    ).toBeInTheDocument();
    expect(await within(rules).findByText("15%")).toBeInTheDocument();
  });

  it("#5281 item 2: a read that fails while a rules save runs keeps the editor, so a save that then ends with a 500 still draws its not-confirmed line", async () => {
    let failSave: (reason: unknown) => void = () => {};
    h.save.mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        failSave = reject;
      }),
    );
    const { client } = renderWithAppQueryClient(<ReferralProgramPage />);
    const user = userEvent.setup();
    const rules = await rulesCard();
    await saveRate(user, rules, "15");
    await waitFor(() => expect(h.save).toHaveBeenCalledTimes(1));

    h.get.mockRejectedValueOnce(apiError(500, SERVER_ERROR));
    await act(async () => {
      await client.refetchQueries({ queryKey: PROGRAMME_KEY });
    });
    // The failed read shows in the other card before the save answers.
    const period = screen.getByRole("region", { name: "Special bonus period" });
    expect(
      await within(period).findByText(
        "Could not load the special bonus period",
      ),
    ).toBeInTheDocument();
    expect(
      within(rules).getByRole("button", { name: "Saving…" }),
    ).toBeDisabled();

    failSave(apiError(500, SERVER_ERROR));
    expect(await screen.findByText(RULES_NOT_CONFIRMED)).toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: "Dismiss the note on saving the rules",
      }),
    ).toBeInTheDocument();
  });

  it("#5281 item 2: a read that lands while the editor is open, without one of the rules, keeps the editor on the copy it opened with", async () => {
    const { client } = renderWithAppQueryClient(<ReferralProgramPage />);
    const user = userEvent.setup();
    const rules = await rulesCard();
    await user.click(
      await within(rules).findByRole("button", {
        name: "Edit how inviters earn",
      }),
    );
    const share = within(rules).getByRole("textbox", {
      name: "Share of the friend's cashback (%)",
    });
    await user.clear(share);
    await user.type(share, "15");

    h.get.mockResolvedValueOnce(
      programme({ ...NOVEMBER, inviter_max_cap: null }),
    );
    await act(async () => {
      await client.refetchQueries({ queryKey: PROGRAMME_KEY });
    });
    // The read has landed: the other card shows the bonus period it brought.
    const period = screen.getByRole("region", { name: "Special bonus period" });
    expect(
      await within(period).findByText("500.00 THB on each bonus"),
    ).toBeInTheDocument();
    expect(
      within(rules).getByRole("textbox", {
        name: "Share of the friend's cashback (%)",
      }),
    ).toHaveValue("15");
    expect(within(rules).getByRole("button", { name: "Cancel" })).toBeEnabled();
  });

  it("#5281 item 3: a rules line goes when the next rules save is saved", async () => {
    h.save
      .mockRejectedValueOnce(apiError(500, SERVER_ERROR))
      .mockResolvedValueOnce(programme({ inviter_reward_percent: 15 }));
    renderWithAppQueryClient(<ReferralProgramPage />);
    const user = userEvent.setup();
    const rules = await rulesCard();
    await saveRate(user, rules, "15");
    expect(await screen.findByText(RULES_NOT_CONFIRMED)).toBeInTheDocument();
    await editOn(rules);
    await saveRate(user, rules, "15");
    expect(
      await screen.findByText("You saved how inviters earn."),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Saving the rules is not confirmed/)).toBeNull();
  });

  it("#5281 item 3: a resume line goes when the next resume is saved", async () => {
    h.get.mockResolvedValue(programme({ referral_bonus_paused: true }));
    h.save
      .mockRejectedValueOnce(apiError(500, SERVER_ERROR))
      .mockResolvedValueOnce(programme());
    renderWithAppQueryClient(<ReferralProgramPage />);
    const user = userEvent.setup();
    const rules = await rulesCard();
    await resumeFlow(user, rules);
    expect(await screen.findByText(RESUME_NOT_CONFIRMED)).toBeInTheDocument();
    await resumeFlow(user, rules);
    expect(
      await screen.findByText(
        "You resumed referral payouts. Held bonuses are paid on the next nightly run.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Resuming payouts is not confirmed/)).toBeNull();
  });

  it("#5281 item 3: a bonus period line goes when the next bonus period save is refused", async () => {
    h.save
      .mockRejectedValueOnce(apiError(500, SERVER_ERROR))
      .mockRejectedValueOnce(
        apiError(400, "bonus_period_max_cap can have at most 2 decimal places"),
      );
    renderWithAppQueryClient(<ReferralProgramPage />);
    const user = userEvent.setup();
    await rulesCard();
    await planSave(user);
    expect(await screen.findByText(PERIOD_NOT_CONFIRMED)).toBeInTheDocument();
    await planSave(user);
    expect(
      await screen.findByText(
        "The bonus period was not saved: bonus_period_max_cap can have at most 2 decimal places",
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/Saving the bonus period is not confirmed/),
    ).toBeNull();
  });

  it("#5281 item 3: a pause line goes when the next pause is refused", async () => {
    h.save
      .mockRejectedValueOnce(apiError(500, SERVER_ERROR))
      .mockRejectedValueOnce(apiError(403, FORBIDDEN));
    renderWithAppQueryClient(<ReferralProgramPage />);
    const user = userEvent.setup();
    const rules = await rulesCard();
    await pauseFlow(user, rules);
    expect(await screen.findByText(PAUSE_NOT_CONFIRMED)).toBeInTheDocument();
    await pauseFlow(user, rules);
    expect(
      await screen.findByText(`Payouts were not paused: ${FORBIDDEN}`),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Pausing payouts is not confirmed/)).toBeNull();
  });

  it("#5281 item 3: the lines sit under the outcome notice and above the frames, in the order rules, bonus period, pause, resume", async () => {
    h.save
      .mockRejectedValueOnce(apiError(403, FORBIDDEN))
      .mockRejectedValueOnce(apiError(500, SERVER_ERROR))
      .mockRejectedValueOnce(apiError(500, SERVER_ERROR))
      .mockRejectedValueOnce(apiError(500, SERVER_ERROR))
      .mockRejectedValueOnce(apiError(500, SERVER_ERROR));
    renderWithAppQueryClient(<ReferralProgramPage />);
    const user = userEvent.setup();
    const rules = await rulesCard();
    // A refused Pause draws the outcome notice. The lines then come in the order pause, resume, bonus period, rules.
    await pauseFlow(user, rules);
    const outcome = await screen.findByText(
      `Payouts were not paused: ${FORBIDDEN}`,
    );
    h.get.mockResolvedValueOnce(programme({ referral_bonus_paused: true }));
    await pauseFlow(user, rules);
    expect(await screen.findByText(PAUSE_NOT_CONFIRMED)).toBeInTheDocument();
    await resumeFlow(user, rules);
    expect(await screen.findByText(RESUME_NOT_CONFIRMED)).toBeInTheDocument();
    await planSave(user);
    expect(await screen.findByText(PERIOD_NOT_CONFIRMED)).toBeInTheDocument();
    await editOn(rules);
    await saveRate(user, rules, "15");
    expect(await screen.findByText(RULES_NOT_CONFIRMED)).toBeInTheDocument();

    const drawn = [
      outcome,
      screen.getByText(RULES_NOT_CONFIRMED),
      screen.getByText(PERIOD_NOT_CONFIRMED),
      screen.getByText(PAUSE_NOT_CONFIRMED),
      screen.getByText(RESUME_NOT_CONFIRMED),
      screen.getByRole("region", { name: "Performance" }),
    ];
    for (let i = 1; i < drawn.length; i += 1) {
      expect(
        drawn[i - 1].compareDocumentPosition(drawn[i]) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    }
  });

  it("#5281 item 4: after Dismiss, focus goes to the next line's Dismiss", async () => {
    h.save
      .mockRejectedValueOnce(apiError(500, SERVER_ERROR))
      .mockRejectedValueOnce(apiError(500, SERVER_ERROR));
    renderWithAppQueryClient(<ReferralProgramPage />);
    const user = userEvent.setup();
    const rules = await rulesCard();
    await pauseFlow(user, rules);
    expect(await screen.findByText(PAUSE_NOT_CONFIRMED)).toBeInTheDocument();
    await editOn(rules);
    await saveRate(user, rules, "15");
    expect(await screen.findByText(RULES_NOT_CONFIRMED)).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", {
        name: "Dismiss the note on saving the rules",
      }),
    );
    expect(screen.queryByText(RULES_NOT_CONFIRMED)).toBeNull();
    expect(
      screen.getByRole("button", {
        name: "Dismiss the note on pausing payouts",
      }),
    ).toHaveFocus();
  });

  it("#5281 item 4: after Dismiss with no line after it, focus goes to the outcome notice", async () => {
    h.save
      .mockRejectedValueOnce(apiError(403, FORBIDDEN))
      .mockRejectedValueOnce(apiError(500, SERVER_ERROR));
    renderWithAppQueryClient(<ReferralProgramPage />);
    const user = userEvent.setup();
    const rules = await rulesCard();
    await pauseFlow(user, rules);
    const outcome = await screen.findByText(
      `Payouts were not paused: ${FORBIDDEN}`,
    );
    await saveRate(user, rules, "15");
    expect(await screen.findByText(RULES_NOT_CONFIRMED)).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", {
        name: "Dismiss the note on saving the rules",
      }),
    );
    expect(outcome).toHaveFocus();
    // happy-dom focuses any element; a browser focuses the notice only with its tabindex.
    expect(outcome).toHaveAttribute("tabindex", "-1");
  });

  it("#5281 item 4: after Dismiss with no other line and no outcome notice, focus goes to the How inviters earn heading, never the page body", async () => {
    h.save.mockRejectedValueOnce(apiError(500, SERVER_ERROR));
    renderWithAppQueryClient(<ReferralProgramPage />);
    const user = userEvent.setup();
    const rules = await rulesCard();
    await pauseFlow(user, rules);
    expect(await screen.findByText(PAUSE_NOT_CONFIRMED)).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", {
        name: "Dismiss the note on pausing payouts",
      }),
    );
    const heading = within(rules).getByRole("heading", {
      name: "How inviters earn",
    });
    expect(heading).toHaveFocus();
    // happy-dom focuses a plain h2 too; a browser needs the tabindex, or focus falls to the body.
    expect(heading).toHaveAttribute("tabindex", "-1");
    expect(document.activeElement).not.toBe(document.body);
  });

  it("#5281 review M1: while a read runs with the editor open, Payouts and the start date show a dash until it answers", async () => {
    let landRead: (value: unknown) => void = () => {};
    const { client } = renderWithAppQueryClient(<ReferralProgramPage />);
    const user = userEvent.setup();
    const rules = await rulesCard();
    await user.click(
      await within(rules).findByRole("button", {
        name: "Edit how inviters earn",
      }),
    );
    expect(within(rules).getByText("Running")).toBeInTheDocument();
    expect(within(rules).getByText(STARTED)).toBeInTheDocument();

    h.get.mockReturnValueOnce(
      new Promise((resolve) => {
        landRead = resolve;
      }),
    );
    act(() => {
      void client.refetchQueries({ queryKey: PROGRAMME_KEY });
    });
    await waitFor(() =>
      expect(within(rules).queryByText("Running")).toBeNull(),
    );
    expect(within(rules).queryByText(STARTED)).toBeNull();

    landRead(programme({ referral_bonus_paused: true }));
    expect(await within(rules).findByText("Paused")).toBeInTheDocument();
    expect(within(rules).getByText(STARTED)).toBeInTheDocument();
  });
});

describe("Referral program: the bonus period and focus during a re-read, and the editor's read problem (#5281 follow-ups)", () => {
  const PROGRAMME_KEY = ["admin", "referral-program", "programme"];
  const SHARE = "Share of the friend's cashback (%)";
  /** RulesEditor.tsx READ_PROBLEM_LINE. */
  const READ_PROBLEM_LINE =
    "The boxes keep the rules as you opened them. Payouts and the start date show again when a read answers.";

  /** Renders the page, waits for the rules and opens the editor. */
  async function openEditor() {
    const view = renderWithAppQueryClient(<ReferralProgramPage />);
    const user = userEvent.setup();
    const rules = await rulesCard();
    await user.click(
      await within(rules).findByRole("button", {
        name: "Edit how inviters earn",
      }),
    );
    return { ...view, user, rules };
  }

  /** A read again of the programme (as after a save) fails with `error`. */
  async function failRead(client: QueryClient, error: unknown) {
    h.get.mockRejectedValueOnce(error);
    await act(async () => {
      await client.refetchQueries({ queryKey: PROGRAMME_KEY });
    });
  }

  /** The next programme read waits until the test answers or refuses it. */
  function heldRead() {
    let land: (value: unknown) => void = () => {};
    let refuse: (reason: unknown) => void = () => {};
    h.get.mockReturnValueOnce(
      new Promise((resolve, reject) => {
        land = resolve;
        refuse = reject;
      }),
    );
    return {
      land: (value: unknown) => land(value),
      refuse: (reason: unknown) => refuse(reason),
    };
  }

  /** Each element comes after the one before it in the page. */
  function expectInOrder(drawn: HTMLElement[]) {
    for (let i = 1; i < drawn.length; i += 1) {
      expect(
        drawn[i - 1].compareDocumentPosition(drawn[i]) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    }
  }

  it("while a read runs with the editor open, the bonus period card shows the read running, never the last good period as current, and then shows the read's answer", async () => {
    h.get.mockResolvedValue(programme(NOVEMBER));
    const { client, rules } = await openEditor();
    const period = screen.getByRole("region", { name: "Special bonus period" });
    expect(
      await within(period).findByText("500.00 THB on each bonus"),
    ).toBeInTheDocument();

    const read = heldRead();
    act(() => {
      void client.refetchQueries({ queryKey: PROGRAMME_KEY });
    });
    await waitFor(() =>
      expect(within(period).queryByText("500.00 THB on each bonus")).toBeNull(),
    );
    expect(
      within(period).getByText("Loading the special bonus period"),
    ).toBeInTheDocument();
    // The editor stays open on its own copy meanwhile.
    expect(
      within(rules).getByRole("textbox", { name: SHARE }),
    ).toBeInTheDocument();

    read.land(programme({ ...NOVEMBER, bonus_period_max_cap: 300 }));
    expect(
      await within(period).findByText("300.00 THB on each bonus"),
    ).toBeInTheDocument();
    expect(
      within(rules).getByRole("textbox", { name: SHARE }),
    ).toBeInTheDocument();
  });

  it("a read that fails (500) while the editor is open: Could not load, its Try again and the line about the boxes sit above the boxes", async () => {
    const { client, rules } = await openEditor();
    await failRead(client, apiError(500, SERVER_ERROR));

    const failed = await within(rules).findByText(
      "Could not load how inviters earn",
    );
    expectInOrder([
      failed,
      within(rules).getByRole("button", { name: "Try again" }),
      within(rules).getByText(READ_PROBLEM_LINE),
      within(rules).getByRole("textbox", { name: SHARE }),
    ]);
  });

  it("a read refused (403) while the editor is open: the server's words and the line about the boxes sit above the boxes, with no Try again, and Payouts and the start date are not shown from before", async () => {
    const { client, rules } = await openEditor();
    await failRead(client, apiError(403, OUT_OF_SCOPE));

    const words = await within(rules).findByText(OUT_OF_SCOPE);
    expect(
      within(rules).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
    expect(
      within(rules).queryByText("Could not load how inviters earn"),
    ).toBeNull();
    expectInOrder([
      words,
      within(rules).getByText(READ_PROBLEM_LINE),
      within(rules).getByRole("textbox", { name: SHARE }),
    ]);
    expect(within(rules).queryByText("Running")).toBeNull();
    expect(within(rules).queryByText(STARTED)).toBeNull();
  });

  it("Try again in the open editor: once the read brings the rules back, focus is on the How inviters earn heading, never the page body, and the boxes keep what was typed", async () => {
    const { client, user, rules } = await openEditor();
    const share = within(rules).getByRole("textbox", { name: SHARE });
    await user.clear(share);
    await user.type(share, "15");
    await failRead(client, apiError(500, SERVER_ERROR));
    const tryAgain = await within(rules).findByRole("button", {
      name: "Try again",
    });

    const read = heldRead();
    await user.click(tryAgain);
    // While the read runs, Try again stays where it is, with focus.
    expect(tryAgain).toHaveFocus();

    read.land(programme({ referral_bonus_paused: true }));
    expect(await within(rules).findByText("Paused")).toBeInTheDocument();
    expect(
      within(rules).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
    const heading = within(rules).getByRole("heading", {
      name: "How inviters earn",
    });
    await waitFor(() => expect(heading).toHaveFocus());
    expect(document.activeElement).not.toBe(document.body);
    expect(within(rules).getByRole("textbox", { name: SHARE })).toHaveValue(
      "15",
    );
  });

  it("Try again in the open editor that comes back refused (403): focus is on the server's words, and there is no Try again to press", async () => {
    const { client, user, rules } = await openEditor();
    await failRead(client, apiError(500, SERVER_ERROR));

    const read = heldRead();
    await user.click(
      await within(rules).findByRole("button", { name: "Try again" }),
    );
    read.refuse(apiError(403, OUT_OF_SCOPE));

    const words = await within(rules).findByText(OUT_OF_SCOPE);
    expect(
      within(rules).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
    await waitFor(() => expect(words).toHaveFocus());
    // happy-dom focuses a plain p too; a browser needs the tabindex, or focus falls to the body.
    expect(words).toHaveAttribute("tabindex", "-1");
    expect(
      within(rules).getByRole("textbox", { name: SHARE }),
    ).toBeInTheDocument();
  });

  it("Try again whose read fails again (5xx) keeps focus on Try again, which stays", async () => {
    const { client, user, rules } = await openEditor();
    await failRead(client, apiError(500, SERVER_ERROR));
    const tryAgain = await within(rules).findByRole("button", {
      name: "Try again",
    });

    const read = heldRead();
    await user.click(tryAgain);
    read.refuse(apiError(502, "Bad gateway"));
    expect(await within(rules).findByText("Bad gateway")).toBeInTheDocument();
    expect(tryAgain).toBeInTheDocument();
    expect(tryAgain).toHaveFocus();
  });

  it("a Try again whose read answers after the admin moved to a box leaves focus in that box", async () => {
    const { client, user, rules } = await openEditor();
    await failRead(client, apiError(500, SERVER_ERROR));

    const read = heldRead();
    await user.click(
      await within(rules).findByRole("button", { name: "Try again" }),
    );
    const share = within(rules).getByRole("textbox", { name: SHARE });
    await user.click(share);
    read.land(programme());
    await waitFor(() =>
      expect(
        within(rules).queryByRole("button", { name: "Try again" }),
      ).toBeNull(),
    );
    expect(share).toHaveFocus();
  });

  it("a read nobody asked for takes no focus: the page's first read leaves focus where it was", async () => {
    renderWithAppQueryClient(<ReferralProgramPage />);
    const rules = await rulesCard();
    expect(
      await within(rules).findByRole("button", {
        name: "Edit how inviters earn",
      }),
    ).toBeInTheDocument();
    expect(document.activeElement).toBe(document.body);
  });

  it("Try again on How inviters earn with the editor closed: once the read answers, focus is on the card's heading", async () => {
    const view = renderWithAppQueryClient(<ReferralProgramPage />);
    const user = userEvent.setup();
    const rules = await rulesCard();
    await within(rules).findByRole("button", {
      name: "Edit how inviters earn",
    });
    await failRead(view.client, apiError(500, SERVER_ERROR));

    const read = heldRead();
    await user.click(
      await within(rules).findByRole("button", { name: "Try again" }),
    );
    read.land(programme());
    expect(await within(rules).findByText("Running")).toBeInTheDocument();
    const heading = within(rules).getByRole("heading", {
      name: "How inviters earn",
    });
    await waitFor(() => expect(heading).toHaveFocus());
  });

  it("Try again on Special bonus period after the first read failed: once the read answers, focus is on that card's heading, never the page body", async () => {
    h.get.mockRejectedValueOnce(apiError(500, SERVER_ERROR));
    renderWithAppQueryClient(<ReferralProgramPage />);
    const user = userEvent.setup();
    const period = await screen.findByRole("region", {
      name: "Special bonus period",
    });

    const read = heldRead();
    await user.click(
      await within(period).findByRole("button", { name: "Try again" }),
    );
    read.land(programme(NOVEMBER));
    expect(
      await within(period).findByText("500.00 THB on each bonus"),
    ).toBeInTheDocument();
    const heading = within(period).getByRole("heading", {
      name: "Special bonus period",
    });
    await waitFor(() => expect(heading).toHaveFocus());
    // happy-dom focuses a plain h2 too; a browser needs the tabindex, or focus falls to the body.
    expect(heading).toHaveAttribute("tabindex", "-1");
    expect(document.activeElement).not.toBe(document.body);
  });

  it("Try again on Special bonus period that comes back refused (403): focus is on that card's words", async () => {
    const view = renderWithAppQueryClient(<ReferralProgramPage />);
    const user = userEvent.setup();
    const rules = await rulesCard();
    await within(rules).findByRole("button", {
      name: "Edit how inviters earn",
    });
    await failRead(view.client, apiError(500, SERVER_ERROR));
    const period = screen.getByRole("region", { name: "Special bonus period" });

    const read = heldRead();
    await user.click(
      await within(period).findByRole("button", { name: "Try again" }),
    );
    read.refuse(apiError(403, OUT_OF_SCOPE));
    const words = await within(period).findByText(OUT_OF_SCOPE);
    await waitFor(() => expect(words).toHaveFocus());
    expect(words).toHaveAttribute("tabindex", "-1");
  });
});

describe("Referral program: every Try again keeps focus on the page, and the bonus period's clock (#5281 follow-ups L1 to L4)", () => {
  const PROGRAMME_KEY = ["admin", "referral-program", "programme"];
  const LIST_KEY = ["admin", "referral-program", "list"];
  const HOUR = 3_600_000;

  /** The next call of `read` waits until the test answers or refuses it. */
  function held(read: ReturnType<typeof vi.fn>) {
    let land: (value: unknown) => void = () => {};
    let refuse: (reason: unknown) => void = () => {};
    read.mockReturnValueOnce(
      new Promise((resolve, reject) => {
        land = resolve;
        refuse = reject;
      }),
    );
    return {
      land: (value: unknown) => land(value),
      refuse: (reason: unknown) => refuse(reason),
    };
  }

  /** Renders the page on the app's client and waits for the rules (Edit on). */
  async function pageWithRules() {
    const view = renderWithAppQueryClient(<ReferralProgramPage />);
    const user = userEvent.setup();
    const rules = await rulesCard();
    const edit = await within(rules).findByRole("button", {
      name: "Edit how inviters earn",
    });
    return { ...view, user, rules, edit };
  }

  /** A read again of the programme fails with `error`, over the rules the card already has. */
  async function failRead(client: QueryClient, error: unknown) {
    h.get.mockRejectedValueOnce(error);
    await act(async () => {
      await client.refetchQueries({ queryKey: PROGRAMME_KEY });
    });
  }

  /** Focus falls to the page body, as when the admin clicks an empty part of the page. */
  function dropFocus() {
    act(() => {
      (document.activeElement as HTMLElement | null)?.blur();
    });
    expect(document.activeElement).toBe(document.body);
  }

  /**
   * A read of the programme nobody asked for (a save's re-read, a return to
   * the tab): it runs (Edit turns off), then lands with a 12% share.
   */
  async function unaskedRead(
    client: QueryClient,
    rules: HTMLElement,
    edit: HTMLElement,
  ) {
    const read = held(h.get);
    act(() => {
      void client.refetchQueries({ queryKey: PROGRAMME_KEY });
    });
    await waitFor(() => expect(edit).toBeDisabled());
    read.land(programme({ inviter_reward_percent: 12 }));
    expect(await within(rules).findByText("12%")).toBeInTheDocument();
    await waitFor(() => expect(edit).toBeEnabled());
  }

  // L1: with nothing cached, TanStack puts the read back to pending, so the
  // Could not load block and its Try again leave at the click.
  it("L1: Try again on How inviters earn after the first read failed: while the read runs, focus waits on the card's heading, never the page body, and stays there when the rules come back", async () => {
    h.get.mockRejectedValueOnce(apiError(500, SERVER_ERROR));
    renderWithAppQueryClient(<ReferralProgramPage />);
    const user = userEvent.setup();
    const rules = await rulesCard();
    const tryAgain = await within(rules).findByRole("button", {
      name: "Try again",
    });

    const read = held(h.get);
    await user.click(tryAgain);
    expect(
      await within(rules).findByText("Loading how inviters earn"),
    ).toBeInTheDocument();
    expect(tryAgain).not.toBeInTheDocument();
    const heading = within(rules).getByRole("heading", {
      name: "How inviters earn",
    });
    await waitFor(() => expect(heading).toHaveFocus());
    expect(heading).toHaveAttribute("tabindex", "-1");

    read.land(programme());
    expect(await within(rules).findByText("10%")).toBeInTheDocument();
    expect(heading).toHaveFocus();
  });

  it("L1: Try again on Special bonus period after the first read failed: while the read runs, focus waits on that card's heading, never the page body", async () => {
    h.get.mockRejectedValueOnce(apiError(500, SERVER_ERROR));
    renderWithAppQueryClient(<ReferralProgramPage />);
    const user = userEvent.setup();
    const period = await screen.findByRole("region", {
      name: "Special bonus period",
    });

    const read = held(h.get);
    await user.click(
      await within(period).findByRole("button", { name: "Try again" }),
    );
    expect(
      await within(period).findByText("Loading the special bonus period"),
    ).toBeInTheDocument();
    const heading = within(period).getByRole("heading", {
      name: "Special bonus period",
    });
    await waitFor(() => expect(heading).toHaveFocus());

    read.land(programme(NOVEMBER));
    expect(
      await within(period).findByText("500.00 THB on each bonus"),
    ).toBeInTheDocument();
    expect(heading).toHaveFocus();
  });

  it("L1: after the first read failed, a Try again that comes back refused (403) moves focus from the heading it waited on to the card's words", async () => {
    h.get.mockRejectedValueOnce(apiError(500, SERVER_ERROR));
    renderWithAppQueryClient(<ReferralProgramPage />);
    const user = userEvent.setup();
    const rules = await rulesCard();

    const read = held(h.get);
    await user.click(
      await within(rules).findByRole("button", { name: "Try again" }),
    );
    const heading = within(rules).getByRole("heading", {
      name: "How inviters earn",
    });
    await waitFor(() => expect(heading).toHaveFocus());

    read.refuse(apiError(403, OUT_OF_SCOPE));
    const words = await within(rules).findByText(OUT_OF_SCOPE);
    await waitFor(() => expect(words).toHaveFocus());
    expect(words).toHaveAttribute("tabindex", "-1");
  });

  it("L1: after the first read failed, a Try again whose read fails again (5xx) leaves focus on the card's heading, never the page body, with a new Try again under it", async () => {
    h.get.mockRejectedValueOnce(apiError(500, SERVER_ERROR));
    renderWithAppQueryClient(<ReferralProgramPage />);
    const user = userEvent.setup();
    const rules = await rulesCard();

    const read = held(h.get);
    await user.click(
      await within(rules).findByRole("button", { name: "Try again" }),
    );
    const heading = within(rules).getByRole("heading", {
      name: "How inviters earn",
    });
    await waitFor(() => expect(heading).toHaveFocus());

    read.refuse(apiError(502, "Bad gateway"));
    expect(
      await within(rules).findByRole("button", { name: "Try again" }),
    ).toBeInTheDocument();
    expect(within(rules).getByText("Bad gateway")).toBeInTheDocument();
    expect(heading).toHaveFocus();
  });

  // L2: the press is forgotten once its read answers, whatever happened to focus.
  it("L2: after a Try again's read brought the rules back, a read nobody asked for leaves focus on the page body", async () => {
    const { client, user, rules, edit } = await pageWithRules();
    await failRead(client, apiError(500, SERVER_ERROR));

    const read = held(h.get);
    await user.click(
      await within(rules).findByRole("button", { name: "Try again" }),
    );
    read.land(programme());
    const heading = within(rules).getByRole("heading", {
      name: "How inviters earn",
    });
    await waitFor(() => expect(heading).toHaveFocus());

    dropFocus();
    await unaskedRead(client, rules, edit);
    expect(document.activeElement).toBe(document.body);
  });

  it("L2: after a Try again whose read failed again (it kept focus), a read nobody asked for leaves focus on the page body", async () => {
    const { client, user, rules, edit } = await pageWithRules();
    await failRead(client, apiError(500, SERVER_ERROR));
    const tryAgain = await within(rules).findByRole("button", {
      name: "Try again",
    });

    const read = held(h.get);
    await user.click(tryAgain);
    read.refuse(apiError(502, "Bad gateway"));
    expect(await within(rules).findByText("Bad gateway")).toBeInTheDocument();
    expect(tryAgain).toHaveFocus();

    dropFocus();
    await unaskedRead(client, rules, edit);
    expect(document.activeElement).toBe(document.body);
  });

  // L3: the same Try again on Performance, Referrals and one referral.
  it("L3 Performance: Try again after the figures failed to load: while the read runs, focus waits on the Performance heading, and stays there when the figures come back", async () => {
    h.getReferralInsights.mockRejectedValueOnce(apiError(500, SERVER_ERROR));
    renderWithAppQueryClient(<ReferralProgramPage />);
    const user = userEvent.setup();
    const frames = screen.getByRole("region", { name: "Performance" });

    const read = held(h.getReferralInsights);
    await user.click(
      await within(frames).findByRole("button", { name: "Try again" }),
    );
    expect(
      await within(frames).findByText("Loading the referral figures"),
    ).toBeInTheDocument();
    const heading = within(frames).getByRole("heading", {
      name: "Performance",
    });
    await waitFor(() => expect(heading).toHaveFocus());
    expect(heading).toHaveAttribute("tabindex", "-1");

    read.land(INSIGHTS);
    expect(await within(frames).findByText("1,290.00")).toBeInTheDocument();
    expect(heading).toHaveFocus();
  });

  it("L3 Performance: Try again that comes back refused (403): focus is on the server's words, with no Try again", async () => {
    h.getReferralInsights.mockRejectedValueOnce(apiError(500, SERVER_ERROR));
    renderWithAppQueryClient(<ReferralProgramPage />);
    const user = userEvent.setup();
    const frames = screen.getByRole("region", { name: "Performance" });

    const read = held(h.getReferralInsights);
    await user.click(
      await within(frames).findByRole("button", { name: "Try again" }),
    );
    read.refuse(apiError(403, OUT_OF_SCOPE));
    const words = await within(frames).findByText(OUT_OF_SCOPE);
    expect(
      within(frames).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
    await waitFor(() => expect(words).toHaveFocus());
    expect(words).toHaveAttribute("tabindex", "-1");
  });

  it("L3 Referrals: Try again after the list failed to load: while the read runs, focus waits on the Referrals heading, and stays there when the table comes back", async () => {
    h.getReferrals.mockRejectedValueOnce(apiError(500, SERVER_ERROR));
    renderWithAppQueryClient(<ReferralProgramPage />);
    const user = userEvent.setup();
    const list = screen.getByRole("region", { name: "Referrals" });

    const read = held(h.getReferrals);
    await user.click(
      await within(list).findByRole("button", { name: "Try again" }),
    );
    expect(
      await within(list).findByText("Loading referrals"),
    ).toBeInTheDocument();
    const heading = within(list).getByRole("heading", { name: "Referrals" });
    await waitFor(() => expect(heading).toHaveFocus());
    expect(heading).toHaveAttribute("tabindex", "-1");

    read.land(listOf([MALI]));
    expect(
      await within(list).findByRole("table", { name: "Referrals" }),
    ).toBeInTheDocument();
    expect(heading).toHaveFocus();
  });

  it("L3 Referrals: Try again over a list already shown keeps focus while the read runs, and once the table comes back focus is on the Referrals heading", async () => {
    const { client } = renderWithAppQueryClient(<ReferralProgramPage />);
    const user = userEvent.setup();
    const list = screen.getByRole("region", { name: "Referrals" });
    await within(list).findByRole("table", { name: "Referrals" });
    h.getReferrals.mockRejectedValueOnce(apiError(500, SERVER_ERROR));
    await act(async () => {
      await client.refetchQueries({ queryKey: LIST_KEY });
    });
    const tryAgain = await within(list).findByRole("button", {
      name: "Try again",
    });

    const read = held(h.getReferrals);
    await user.click(tryAgain);
    expect(tryAgain).toHaveFocus();
    read.land(listOf([MALI]));
    await waitFor(() => expect(tryAgain).not.toBeInTheDocument());
    const heading = within(list).getByRole("heading", { name: "Referrals" });
    await waitFor(() => expect(heading).toHaveFocus());
  });

  it("L3 Referrals: Try again that comes back refused (403): focus is on the server's words, with no Try again", async () => {
    h.getReferrals.mockRejectedValueOnce(apiError(500, SERVER_ERROR));
    renderWithAppQueryClient(<ReferralProgramPage />);
    const user = userEvent.setup();
    const list = screen.getByRole("region", { name: "Referrals" });

    const read = held(h.getReferrals);
    await user.click(
      await within(list).findByRole("button", { name: "Try again" }),
    );
    read.refuse(apiError(403, OUT_OF_SCOPE));
    const words = await within(list).findByText(OUT_OF_SCOPE);
    expect(
      within(list).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
    await waitFor(() => expect(words).toHaveFocus());
    expect(words).toHaveAttribute("tabindex", "-1");
  });

  it("L3 one referral: Try again after the referral failed to load: while the read runs, focus waits on the panel, and stays there when the referral comes back", async () => {
    h.getReferralReceipt.mockRejectedValueOnce(apiError(500, SERVER_ERROR));
    renderWithAppQueryClient(<ReferralProgramPage />);
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: "View referral of mali.t" }),
    );
    const dialog = screen.getByRole("dialog", { name: "mali.t" });

    const read = held(h.getReferralReceipt);
    await user.click(
      await within(dialog).findByRole("button", { name: "Try again" }),
    );
    expect(
      await within(dialog).findByText("Loading this referral"),
    ).toBeInTheDocument();
    await waitFor(() => expect(dialog).toHaveFocus());
    expect(dialog).toHaveAttribute("tabindex", "-1");

    read.land(RECEIPT);
    expect(await within(dialog).findByText("1,290.00 THB")).toBeInTheDocument();
    expect(dialog).toHaveFocus();
  });

  it("L3 one referral: Try again that comes back refused (403): focus is on the server's words in the panel, with no Try again", async () => {
    h.getReferralReceipt.mockRejectedValueOnce(apiError(500, SERVER_ERROR));
    renderWithAppQueryClient(<ReferralProgramPage />);
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: "View referral of mali.t" }),
    );
    const dialog = screen.getByRole("dialog", { name: "mali.t" });

    const read = held(h.getReferralReceipt);
    await user.click(
      await within(dialog).findByRole("button", { name: "Try again" }),
    );
    read.refuse(apiError(403, OUT_OF_SCOPE));
    const words = await within(dialog).findByText(OUT_OF_SCOPE);
    expect(
      within(dialog).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
    await waitFor(() => expect(words).toHaveFocus());
    expect(words).toHaveAttribute("tabindex", "-1");
  });

  // L4: the Status pill compares the period with the time of the read that
  // drew it, not the time the page opened.
  it("L4: a bonus period that has started since the page opened reads Running after a re-read, not Scheduled", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(NOW);
      h.get.mockResolvedValue(
        programme({
          ...NOVEMBER,
          bonus_period_starts_at: new Date(NOW + HOUR).toISOString(),
          bonus_period_ends_at: new Date(NOW + 10 * DAY).toISOString(),
        }),
      );
      const { client } = renderWithAppQueryClient(<ReferralProgramPage />);
      const period = await screen.findByRole("region", {
        name: "Special bonus period",
      });
      expect(await within(period).findByText("Scheduled")).toBeInTheDocument();

      // Two hours on, the period has started; the page reads again.
      vi.setSystemTime(NOW + 2 * HOUR);
      await act(async () => {
        await client.refetchQueries({ queryKey: PROGRAMME_KEY });
      });
      expect(await within(period).findByText("Running")).toBeInTheDocument();
      expect(within(period).queryByText("Scheduled")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("Referral program: referrals on a phone, below 768px (#5707)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("each referral is a card with the inviter, friend, joined date, earnings and View", async () => {
    stubViewport(390);
    renderPage();
    const list = await screen.findByRole("list", { name: "Referrals" });
    expect(screen.queryByRole("table", { name: "Referrals" })).toBeNull();
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(
      within(items[0]).getByRole("heading", { name: "Referral of mali.t" }),
    ).toBeInTheDocument();
    expect(within(items[0]).getByText("somchai.j")).toBeInTheDocument();
    expect(within(items[0]).getByText("14/10/2026")).toBeInTheDocument();
    expect(within(items[0]).getByText("64.00 THB")).toBeInTheDocument();
    expect(
      within(items[0]).getByText("32.00 THB waiting for the partner"),
    ).toBeInTheDocument();
    // Conversions are not on the card's face; they stay under More details.
    expect(within(items[0]).getByText("3 of 10")).toBeInTheDocument();
    expect(
      within(items[0])
        .getByRole("button", { name: "View referral of mali.t" })
        .closest("details"),
    ).toBeNull();
    // The earnings are a fact on the face; conversions are under More details.
    expect(
      within(items[0]).getByText("64.00 THB").closest("details"),
    ).toBeNull();
    expect(
      within(items[0]).getByText("3 of 10").closest("details"),
    ).not.toBeNull();
    // Every fact on the card's face, never under More details (#5707 review
    // round 1, L1).
    expectOnCardFace(items[0], {
      inviter: "somchai.j",
      friend: "mali.t",
      joined: "14/10/2026",
      earned: "64.00 THB",
    });
  });

  it("from 768px it is the table", async () => {
    stubViewport(768);
    renderPage();
    expect(
      await screen.findByRole("table", { name: "Referrals" }),
    ).toBeInTheDocument();
  });
});

describe("saves carry the version the page read (#5263)", () => {
  const READ_AT = "2026-11-10T12:00:00.000Z";
  const NEXT_AT = "2026-11-10T12:05:00.000Z";
  const CHANGED = "This was changed since you opened it. Reload and try again.";
  const versioned = (
    reward: Record<string, unknown> = {},
    updatedAt: string = READ_AT,
  ) => ({ ...programme(reward), updated_at: updatedAt });

  it("a rules save sends the updated_at it read, and the next save sends the one the answer carried", async () => {
    h.get.mockResolvedValue(versioned());
    h.save.mockResolvedValue(
      versioned({ inviter_reward_percent: 15 }, NEXT_AT),
    );
    const user = userEvent.setup();
    renderPage();
    const rules = await rulesCard();

    await saveRate(user, rules, "15");
    await waitFor(() => expect(h.save).toHaveBeenCalledTimes(1));
    expect(h.save).toHaveBeenLastCalledWith({
      inviter_reward_percent: 15,
      expected_updated_at: READ_AT,
    });
    expect(await within(rules).findByText("15%")).toBeInTheDocument();

    await saveRate(user, rules, "20");
    await waitFor(() => expect(h.save).toHaveBeenCalledTimes(2));
    expect(h.save).toHaveBeenLastCalledWith({
      inviter_reward_percent: 20,
      expected_updated_at: NEXT_AT,
    });
  });

  it("a Pause sends the updated_at it read beside the hold", async () => {
    h.get.mockResolvedValue(versioned());
    h.save.mockResolvedValue(
      versioned({ referral_bonus_paused: true }, NEXT_AT),
    );
    const user = userEvent.setup();
    renderPage();
    const rules = await rulesCard();

    await pauseFlow(user, rules);

    await waitFor(() => expect(h.save).toHaveBeenCalledTimes(1));
    expect(h.save).toHaveBeenCalledWith({
      referral_bonus_paused: true,
      expected_updated_at: READ_AT,
    });
  });

  it("a stale save answered 409 shows the server's words and keeps what the admin typed", async () => {
    h.get.mockResolvedValue(versioned());
    h.save.mockRejectedValue(apiError(409, CHANGED));
    const user = userEvent.setup();
    renderPage();
    const rules = await rulesCard();

    await saveRate(user, rules, "15");

    expect(
      await within(rules).findByText(`The rules were not saved: ${CHANGED}`),
    ).toBeInTheDocument();
    expect(
      within(rules).getByRole("textbox", {
        name: "Share of the friend's cashback (%)",
      }),
    ).toHaveValue("15");
    expect(
      within(rules).getByRole("button", { name: "Save rules" }),
    ).toBeInTheDocument();
  });
});
