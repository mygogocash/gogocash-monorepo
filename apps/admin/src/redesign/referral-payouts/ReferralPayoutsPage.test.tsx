// @vitest-environment happy-dom
/**
 * Referral payouts, redesign page 13 (#4196): one render test per drawn
 * board (1A to 1F), what each frame reads, the export, the permission rule,
 * the server's words for a refusal, accessible names and Escape.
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

import {
  ADMIN_V2_OUT_OF_SCOPE_MESSAGE,
  type AdminV2ReferralPayoutsSummary,
  type AdminV2ReferralUnpaidResponse,
} from "@gogocash/contracts";
import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import type {
  ReferralPayoutPage,
  ReferralPayoutRow,
  ReferralReceipt,
} from "@/types/adminModules";

const h = vi.hoisted(() => ({
  getReferralPayouts: vi.fn(),
  getReferralReceipt: vi.fn(),
  getReferralPayoutsSummary: vi.fn(),
  getUnpaidReferralBonuses: vi.fn(),
  getLiveReferralRules: vi.fn(),
  getFee: vi.fn(),
  downloadCsv: vi.fn(),
  perms: { role: "super_admin", apiRole: "superadmin" },
  /** Each receipt line's currency in the friend's own ledger; THB when unset. */
  friendCurrencies: {} as Record<string, string | null>,
}));

vi.mock("@/lib/api/adminModulesApi", () => ({
  getReferralPayouts: h.getReferralPayouts,
  getReferralReceipt: h.getReferralReceipt,
}));

vi.mock("@/lib/api/adminV2SharedApi", () => ({
  getReferralPayoutsSummary: h.getReferralPayoutsSummary,
}));

vi.mock("@/lib/api/adminV2MoneyHomeApi", () => ({
  getUnpaidReferralBonuses: h.getUnpaidReferralBonuses,
}));

vi.mock("./referralRulesApi", () => ({
  getLiveReferralRules: h.getLiveReferralRules,
}));

// The fee record is only the engine's fallback: page 58's Rules editor sets
// the rate the engine pays without touching it. It is mocked to a stale 15%
// so a page that quoted it would be caught.
vi.mock("@/lib/api", () => {
  const api = { getFee: h.getFee };
  return { default: api, apiClient: api };
});

vi.mock("@/lib/csvExport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/csvExport")>()),
  downloadCsv: h.downloadCsv,
}));

// The page reads no role: it has no edit or decision control for anyone. The
// mock is here so a later control gated on a role would be seen by the
// permission test below.
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    role: h.perms.role,
    apiRole: h.perms.apiRole,
    can: (permission: string) =>
      h.perms.role === "viewer" ? permission.endsWith(":view") : true,
  }),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: ComponentProps<"a">) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

vi.mock(
  "next/navigation",
  async () => (await import("../testing/addressHistory")).addressNavigationMock,
);

import { address, lagAddress, startAt } from "../testing/addressHistory";
import { chooseShow } from "../testing/pagerControls";
import { periodOf, QUERY_ROOT } from "./referralPayoutsModel";
import { stubPhoneWidth, unstubPhoneWidth } from "../testing/narrowViewport";
import { cardHeadings, cardNamed, cardParts } from "../testing/stackedCards";
import ReferralPayoutsPage from "./ReferralPayoutsPage";

const INVITER = "64f2a1c9e3b07d5a1c2e9f40";
const FRIEND = "6512be03a9d4c71e8f0b2a63";

function payout(extra: Partial<ReferralPayoutRow> = {}): ReferralPayoutRow {
  return {
    id: "pay_1",
    state: "paid",
    paidAt: "2026-10-25T19:00:00.000Z",
    conversionId: "4419023",
    inviterId: INVITER,
    inviterName: "nattaya.s",
    friendId: FRIEND,
    friendName: "pimchanok.l",
    bonus: 18.45,
    bonusCurrency: "THB",
    ...extra,
  };
}

const PAID_ROWS = [
  payout(),
  payout({
    id: "pay_2",
    conversionId: "4418877",
    inviterId: "64a8d27f1b9c03e5d6a7f812",
    inviterName: "somchai.j",
    friendId: "6520c4e1f7a39b02d58e6c17",
    friendName: "arthit.p",
    bonus: 7.2,
    takenBack: "open",
  }),
  payout({
    id: "pay_3",
    conversionId: "4418702",
    inviterId: "6498f03c2d7e5a1b9c40e6d3",
    inviterName: "",
    friendId: "65271a9e3c0f84b6d2e5a790",
    friendName: "mali.s",
    bonus: 3.5,
    bonusCurrency: "USD",
  }),
  payout({
    id: "pay_4",
    conversionId: "4418655",
    friendId: "652a0d5c8e1b7f39a46c2e01",
    friendName: "tanawat.b",
    bonus: 4.35,
    bonusCurrency: null,
  }),
];

const WAITING_ROWS = [
  payout({
    id: "pay_w",
    state: "pending",
    paidAt: "",
    conversionId: "4417760",
    bonus: 9.75,
  }),
  payout({
    id: "pay_v",
    state: "voided",
    paidAt: "",
    conversionId: "4417700",
    bonus: 2.1,
  }),
];

function page(
  data: ReferralPayoutRow[],
  total = data.length,
): ReferralPayoutPage {
  return { data, page: 1, limit: 25, total, totalPages: 1 };
}

const SUMMARY: AdminV2ReferralPayoutsSummary = {
  counts: { paid: 1032, not_paid: 6, paid_currency_unknown: 1 },
  totals: { paid: { amount: 6420.5, currency: "THB" } },
  items: {
    USD: {
      counts: { paid: 2 },
      totals: { paid: { amount: 3.5, currency: "USD" } },
    },
  },
  asOf: "2026-11-02T03:00:00.000Z",
};

const EMPTY_SUMMARY: AdminV2ReferralPayoutsSummary = {
  counts: { paid: 0, not_paid: 0 },
  totals: { paid: { amount: 0, currency: "THB" } },
  items: {},
  asOf: "2026-11-02T03:00:00.000Z",
};

function owed(
  data: AdminV2ReferralUnpaidResponse["data"],
  owedTotal: number,
  total = data.length,
): AdminV2ReferralUnpaidResponse {
  return {
    data,
    meta: {
      total,
      page: 1,
      limit: 25,
      totalPages: 1,
      owedTotal,
      byReason: {},
    },
  };
}

const OWED_ROWS: AdminV2ReferralUnpaidResponse["data"] = [
  {
    _id: "b1",
    conversion_id: 4418702,
    inviter: { _id: "6498f03c2d7e5a1b9c40e6d3", username: "ploy.k" },
    friend: { _id: "65271a9e3c0f84b6d2e5a790", username: "mali.s" },
    friend_cashback: 315,
    owed: 31.5,
    reason: "gave_up",
  },
  {
    _id: "b2",
    conversion_id: 4418236,
    inviter: { _id: "64c90b2e5a7d1f38c6e0a9b4", username: "krit.s" },
    friend: { _id: "652e19c6a3f07d8b5e2c4a10", username: "wipa.c" },
    friend_cashback: 21,
    owed: 2.1,
    reason: "stuck",
  },
  {
    _id: "b3",
    conversion_id: 4418655,
    inviter: { _id: INVITER, username: "nattaya.s" },
    friend: { _id: "652a0d5c8e1b7f39a46c2e01", username: "tanawat.b" },
    friend_cashback: 6.6,
    owed: 0.66,
    reason: "rounded_away",
  },
];

const RECEIPT: ReferralReceipt = {
  inviter: { id: INVITER, name: "nattaya.s" },
  friend: {
    id: FRIEND,
    name: "pimchanok.l",
    createdAt: "2026-09-14T13:41:00.000Z",
  },
  maxConversions: 10,
  lines: [
    {
      conversion_id: "4419023",
      state: "paid",
      paid_at: "2026-10-24T19:00:00.000Z",
      friend_received: 123,
      percent: 10,
      bonus: 12.3,
    },
    {
      conversion_id: "4419001",
      state: "paid",
      paid_at: "2026-10-12T19:00:00.000Z",
      friend_received: 64,
      percent: 10,
      bonus: 6.4,
    },
    {
      conversion_id: "4418990",
      state: "paid",
      takenBack: "open",
      paid_at: "2026-10-02T19:00:00.000Z",
      friend_received: 210,
      percent: 10,
      bonus: 21,
    },
  ],
  totals: { slots: 3, conversions: 3, friendReceived: 397, earned: 39.7 },
};

/**
 * The friend's own ledger rows, which the side panel reads (no `state`, the
 * friend's User ID as the search) for each purchase's currency (R102).
 */
function friendLedger(friendId: string): ReferralPayoutPage {
  return page(
    RECEIPT.lines.map((line) =>
      payout({
        id: `pay_${line.conversion_id}`,
        conversionId: line.conversion_id,
        friendId,
        bonus: line.bonus,
        bonusCurrency: Object.hasOwn(h.friendCurrencies, line.conversion_id)
          ? h.friendCurrencies[line.conversion_id]
          : "THB",
      }),
    ),
  );
}

/**
 * A 403 with no words of its own, as the admin client rejects with it (the
 * response itself, `lib/axios/client.ts`): an empty body from the proxy.
 */
const BARE_REFUSAL = { status: 403, data: "" };

/** The app's plain no-permission line (`friendlyStatusMessage(403)`). */
const NO_PERMISSION =
  "You don't have permission to do that. Ask an administrator if you need access.";

function apiError(status: number, message: string) {
  return Object.assign(new Error(`Request failed with status code ${status}`), {
    response: { status, data: { statusCode: status, message } },
  });
}

/** The hrefs this test's clicks hand to `history.replaceState`, in order. */
function recordReplaces(): string[] {
  const urls: string[] = [];
  const current = window.history.replaceState.bind(window.history);
  window.history.replaceState = (data, unused, url) => {
    if (typeof url === "string") urls.push(url);
    return current(data, unused, url);
  };
  return urls;
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <ReferralPayoutsPage />
    </QueryClientProvider>,
  );
}

async function table(name = "Paid bonuses") {
  return screen.findByRole("table", { name });
}

beforeEach(() => {
  startAt("/referral-payouts");
  vi.stubEnv("NEXT_PUBLIC_API_URL", "");
  h.perms.role = "super_admin";
  h.perms.apiRole = "superadmin";
  h.getReferralPayoutsSummary.mockResolvedValue({ summary: SUMMARY });
  h.getUnpaidReferralBonuses.mockImplementation(
    async (query: { limit?: number }) =>
      query.limit === 1
        ? owed(OWED_ROWS.slice(0, 1), 486, 41)
        : owed(OWED_ROWS, 34.26),
  );
  h.friendCurrencies = {};
  h.getReferralPayouts.mockImplementation(
    async (query: { state?: string; search?: string }) =>
      query.state === undefined
        ? friendLedger(query.search ?? "")
        : query.state === "not_paid"
          ? page(WAITING_ROWS)
          : page(PAID_ROWS, 1032),
  );
  h.getReferralReceipt.mockResolvedValue(RECEIPT);
  h.getLiveReferralRules.mockResolvedValue({ rate: 10, maxConversions: 10 });
  h.getFee.mockResolvedValue([{ _id: "fee", referral_bonus_percent: 15 }]);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

describe("1A Referral payouts", () => {
  it("draws the rule with the live rate, the three frames and the paid list", async () => {
    renderPage();
    const list = await table();

    expect(
      screen.getByRole("heading", { level: 1, name: "Referral payouts" }),
    ).toBeTruthy();
    expect(screen.getByText("Sample data")).toBeTruthy();
    expect(
      await screen.findByText(
        "An inviter earns the Referral program rate (10% today) of a friend's cashback, on the friend's first 10 approved conversions, with any per-bonus cap the program sets. A bonus period runs on its own limit and cap. Paid from GoGoCash's fee. Thailand only.",
      ),
    ).toBeTruthy();

    const paid = screen.getByRole("button", { name: /^Paid/ });
    expect(paid.getAttribute("aria-pressed")).toBe("true");
    expect(paid.textContent).toContain("1,032");
    // R102: other currencies beside THB, never added to it.
    expect(paid.textContent).toContain(
      "6,420.50 THB · 3.50 USD · 1 in an unknown currency · last 30 days",
    );
    const waiting = screen.getByRole("button", { name: /^Waiting or voided/ });
    expect(waiting.getAttribute("aria-pressed")).toBe("false");
    expect(waiting.textContent).toContain("6");
    const notPaid = screen.getByRole("button", { name: /^Not paid/ });
    expect(notPaid.textContent).toContain("41");
    expect(notPaid.textContent).toContain(
      "486.00 THB the system could not pay",
    );

    expect(
      screen.getByRole("heading", { level: 2, name: "Paid bonuses" }),
    ).toBeTruthy();
    const rows = within(list).getAllByRole("row");
    expect(rows).toHaveLength(PAID_ROWS.length + 1);
    // D3: the username is the member name; the User ID sits under it.
    expect(within(rows[1]).getByText("nattaya.s")).toBeTruthy();
    expect(within(rows[1]).getByText(INVITER)).toBeTruthy();
    expect(within(rows[1]).getByText("pimchanok.l")).toBeTruthy();
    expect(within(rows[1]).getByText("4419023")).toBeTruthy();
    expect(within(rows[1]).getByText("18.45 THB")).toBeTruthy();
    // R119: a paid bonus taken back says so; its amount stays gross.
    expect(within(rows[2]).getByText("7.20 THB")).toBeTruthy();
    expect(within(rows[2]).getByText("Paid, taken back")).toBeTruthy();
    // D3 (#5014): with no username the kit cell shows the User ID alone.
    expect(within(rows[3]).queryByText("No username")).toBeNull();
    expect(within(rows[3]).getByText("6498f03c2d7e5a1b9c40e6d3")).toBeTruthy();
    expect(
      within(rows[3]).getByRole("button", { name: "Copy user ID" }),
    ).toBeTruthy();
    // Each bonus in its own currency; an unreadable one is never THB.
    expect(within(rows[3]).getByText("3.50 USD")).toBeTruthy();
    expect(within(rows[4]).getByText("4.35, currency unknown")).toBeTruthy();
    expect(
      within(rows[1]).getByRole("button", {
        name: "Copy conversion ID 4419023",
      }),
    ).toBeTruthy();
    expect(screen.getByText("Showing 1 to 25 of 1032 results")).toBeTruthy();
  });

  it("Show on page 1 reads page 1 again at the size picked (#5812 review r2, L4)", async () => {
    renderPage();
    await table();
    const nav = screen.getByRole("navigation", { name: "Paid bonuses pages" });
    fireEvent.change(within(nav).getByLabelText("Show"), {
      target: { value: "50" },
    });
    await waitFor(() =>
      expect(h.getReferralPayouts).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 1, limit: 50, state: "paid" }),
      ),
    );
    fireEvent.change(within(nav).getByLabelText("Show"), {
      target: { value: "10" },
    });
    await waitFor(() =>
      expect(h.getReferralPayouts).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 1, limit: 10, state: "paid" }),
      ),
    );
  });

  it("reads the paid rows of the last 30 Bangkok days, and the summary for the same window", async () => {
    renderPage();
    await table();
    const window = periodOf("30D", Date.now());
    expect(h.getReferralPayouts).toHaveBeenCalledWith({
      page: 1,
      limit: 25,
      state: "paid",
      ...window,
    });
    expect(h.getReferralPayoutsSummary).toHaveBeenCalledWith(window);
    // The summary ignores state; it is never sent.
    for (const [query] of h.getReferralPayoutsSummary.mock.calls) {
      expect(query).not.toHaveProperty("state");
    }
  });

  it("All reads every day; the period moves the list and the summary together", async () => {
    const user = userEvent.setup();
    renderPage();
    await table();
    await user.click(screen.getByRole("radio", { name: "All" }));
    await waitFor(() =>
      expect(h.getReferralPayouts).toHaveBeenLastCalledWith({
        page: 1,
        limit: 25,
        state: "paid",
      }),
    );
    expect(h.getReferralPayoutsSummary).toHaveBeenLastCalledWith({});
  });

  it("one search box takes a User ID or a conversion ID, for the list and the summary", async () => {
    const user = userEvent.setup();
    renderPage();
    await table();
    await user.type(
      screen.getByRole("searchbox", {
        name: "Search User ID or conversion ID",
      }),
      ` ${INVITER} `,
    );
    await waitFor(() =>
      expect(h.getReferralPayouts).toHaveBeenLastCalledWith(
        expect.objectContaining({ search: INVITER, state: "paid", page: 1 }),
      ),
    );
    expect(h.getReferralPayoutsSummary).toHaveBeenLastCalledWith(
      expect.objectContaining({ search: INVITER }),
    );
  });

  it("under a search, the frames say which follow it, and Not paid says it is every member", async () => {
    const user = userEvent.setup();
    renderPage();
    await table();
    expect(
      screen.getByRole("button", { name: /^Paid/ }).textContent,
    ).not.toContain("matching the search");
    await user.type(
      screen.getByRole("searchbox", {
        name: "Search User ID or conversion ID",
      }),
      INVITER,
    );
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: /^Paid/ }).textContent,
      ).toContain("last 30 days · matching the search"),
    );
    expect(
      screen.getByRole("button", { name: /^Waiting or voided/ }).textContent,
    ).toContain("last 30 days · matching the search");
    // GET /admin/referral-unpaid takes no search: the 41 are everyone's.
    expect(
      screen.getByRole("button", { name: /^Not paid/ }).textContent,
    ).toContain("486.00 THB the system could not pay · every member");
    for (const [query] of h.getUnpaidReferralBonuses.mock.calls) {
      expect(query).not.toHaveProperty("search");
    }
  });

  it("quotes the rate the engine pays, never the stale fee record", async () => {
    renderPage();
    await screen.findByText(/\(10% today\)/);
    expect(h.getLiveReferralRules).toHaveBeenCalled();
    // The fee record says 15% here; the engine pays 10%.
    expect(screen.queryByText(/15%/)).toBeNull();
    expect(h.getFee).not.toHaveBeenCalled();
  });

  it("follows a changed rate, and names no number it does not have", async () => {
    h.getLiveReferralRules.mockResolvedValue({
      rate: 12.5,
      maxConversions: null,
    });
    renderPage();
    expect(
      await screen.findByText(
        "An inviter earns the Referral program rate (12.5% today) of a friend's cashback, on the friend's first approved conversions, up to the program's limit, with any per-bonus cap the program sets. A bonus period runs on its own limit and cap. Paid from GoGoCash's fee. Thailand only.",
      ),
    ).toBeTruthy();
  });

  it("a failed rules read leaves the numbers out and the page loads", async () => {
    h.getLiveReferralRules.mockRejectedValue(
      apiError(500, "Internal server error"),
    );
    renderPage();
    await table();
    expect(
      await screen.findByText(
        "An inviter earns the Referral program rate of a friend's cashback, on the friend's first approved conversions, up to the program's limit, with any per-bonus cap the program sets. A bonus period runs on its own limit and cap. Paid from GoGoCash's fee. Thailand only.",
      ),
    ).toBeTruthy();
  });
});

describe("Waiting or voided (R101)", () => {
  it("reads the ledger's not_paid rows and says where each stands", async () => {
    const user = userEvent.setup();
    renderPage();
    await table();
    await user.click(
      screen.getByRole("button", { name: /^Waiting or voided/ }),
    );
    const list = await table("Waiting or voided");
    expect(h.getReferralPayouts).toHaveBeenLastCalledWith(
      expect.objectContaining({ state: "not_paid", page: 1 }),
    );
    expect(within(list).getByText("Waiting for partner")).toBeTruthy();
    expect(within(list).getByText("Voided")).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: /^Waiting or voided/ })
        .getAttribute("aria-pressed"),
    ).toBe("true");
  });
});

describe("1B Not paid, with the reason", () => {
  it("is the owed list with its own total and the reason in words", async () => {
    const user = userEvent.setup();
    renderPage();
    await table();
    await user.click(screen.getByRole("button", { name: /^Not paid/ }));
    const list = await table("Not paid");

    expect(
      screen.getByText(
        "Bonuses the nightly payout could not send, with the reason in words, largest first. This list is every bonus owed today: the period and the search do not apply to it.",
      ),
    ).toBeTruthy();
    expect(screen.getByText("3 bonuses · 34.26 THB owed")).toBeTruthy();
    const headers = within(list)
      .getAllByRole("columnheader")
      .map((cell) => cell.textContent);
    expect(headers).toEqual([
      "Inviter",
      "Friend",
      "Conversion ID",
      "Bonus owed",
      "Why not paid",
      "Action",
    ]);
    expect(within(list).getByText("31.50 THB")).toBeTruthy();
    expect(
      within(list).getByText("Tried for 8 nights, then stopped"),
    ).toBeTruthy();
    expect(within(list).getByText("A retry is overdue")).toBeTruthy();
    expect(
      within(list).getByText("Under 1.00 THB, so nothing was sent"),
    ).toBeTruthy();
  });

  it("gives Inviter and Friend the kit's 204px member column on both lists, so a User ID never runs into the next column", async () => {
    const user = userEvent.setup();
    renderPage();
    const paid = await table();
    for (const row of within(paid).getAllByRole("row")) {
      expect(row.style.gridTemplateColumns).toMatch(/^204px 204px /);
    }
    await user.click(screen.getByRole("button", { name: /^Not paid/ }));
    const owedList = await table("Not paid");
    for (const row of within(owedList).getAllByRole("row")) {
      expect(row.style.gridTemplateColumns).toMatch(/^204px 204px /);
    }
  });

  it("sends no period and no search, and filters by Why not paid", async () => {
    const user = userEvent.setup();
    renderPage();
    await table();
    await user.type(
      screen.getByRole("searchbox", {
        name: "Search User ID or conversion ID",
      }),
      "4418702",
    );
    await waitFor(() =>
      expect(h.getReferralPayouts).toHaveBeenLastCalledWith(
        expect.objectContaining({ search: "4418702" }),
      ),
    );
    await user.click(screen.getByRole("button", { name: /^Not paid/ }));
    await table("Not paid");
    expect(h.getUnpaidReferralBonuses).toHaveBeenLastCalledWith({
      page: 1,
      limit: 25,
    });

    await user.selectOptions(
      screen.getByRole("combobox", { name: "Why not paid" }),
      "stuck",
    );
    await waitFor(() =>
      expect(h.getUnpaidReferralBonuses).toHaveBeenLastCalledWith({
        page: 1,
        limit: 25,
        reason: "stuck",
      }),
    );
    for (const [query] of h.getUnpaidReferralBonuses.mock.calls) {
      expect(query).not.toHaveProperty("search");
      expect(query).not.toHaveProperty("from");
      expect(query).not.toHaveProperty("to");
    }
  });

  it("a reason with nothing owed offers to clear it", async () => {
    h.getUnpaidReferralBonuses.mockImplementation(
      async (query: { limit?: number; reason?: string }) =>
        query.reason ? owed([], 0) : owed(OWED_ROWS, 34.26),
    );
    const user = userEvent.setup();
    renderPage();
    await table();
    await user.click(screen.getByRole("button", { name: /^Not paid/ }));
    await table("Not paid");
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Why not paid" }),
      "gave_up",
    );
    expect(
      await screen.findByText("Nothing is owed for this reason"),
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    await table("Not paid");
    expect(
      (
        screen.getByRole("combobox", {
          name: "Why not paid",
        }) as HTMLSelectElement
      ).value,
    ).toBe("");
  });
});

// The list keeps the last answer while the next loads. Once the app's cache
// has let the unfiltered list go (30 minutes on, or another size), the last
// answer after Clear filters is the reason's empty one: not this list's
// (#5812 review r3, M1).
describe("Not paid: after Clear filters, while the unfiltered read is out (#5812 review r3, M1)", () => {
  it("draws the loading rows, never Nothing is owed", async () => {
    let held = false;
    let unfiltered: (value: AdminV2ReferralUnpaidResponse) => void = () => {};
    h.getUnpaidReferralBonuses.mockImplementation(
      (query: { limit?: number; reason?: string }) => {
        if (query.reason) return Promise.resolve(owed([], 0));
        if (query.limit === 1) {
          return Promise.resolve(owed(OWED_ROWS.slice(0, 1), 486, 41));
        }
        if (held) {
          return new Promise<AdminV2ReferralUnpaidResponse>((resolve) => {
            unfiltered = resolve;
          });
        }
        return Promise.resolve(owed(OWED_ROWS, 34.26));
      },
    );
    const client = makeTestQueryClient();
    render(
      <QueryClientProvider client={client}>
        <ReferralPayoutsPage />
      </QueryClientProvider>,
    );
    await table();
    fireEvent.click(screen.getByRole("button", { name: /^Not paid/ }));
    await table("Not paid");
    fireEvent.change(screen.getByRole("combobox", { name: "Why not paid" }), {
      target: { value: "gave_up" },
    });
    expect(
      await screen.findByText("Nothing is owed for this reason"),
    ).toBeTruthy();
    client.removeQueries({
      predicate: (query) =>
        query.queryKey.includes("owed") && query.queryKey.at(-1) === "",
    });
    held = true;
    const before = h.getUnpaidReferralBonuses.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    await waitFor(() =>
      expect(
        h.getUnpaidReferralBonuses.mock.calls
          .slice(before)
          .some(([query]) => !query.reason && query.limit !== 1),
      ).toBe(true),
    );
    expect(screen.queryByText("Nothing is owed")).toBeNull();
    expect(screen.queryByText("Nothing is owed for this reason")).toBeNull();
    expect(screen.getByText("Loading referral payouts")).toBeTruthy();
    expect(document.activeElement).not.toBe(document.body);
    await act(async () => unfiltered(owed(OWED_ROWS, 34.26)));
    expect(await table("Not paid")).toBeTruthy();
  });
});

describe("1C One friend opened", () => {
  it("opens the friend's bonuses in the side panel, and Escape returns focus to View", async () => {
    const user = userEvent.setup();
    renderPage();
    await table();
    const view = screen.getByRole("button", {
      name: "View bonus for conversion 4419023",
    });
    await user.click(view);

    const panel = await screen.findByRole("dialog", {
      name: "Bonus for pimchanok.l's purchases",
    });
    expect(h.getReferralReceipt).toHaveBeenCalledWith(FRIEND);
    await within(panel).findByText("3 of 10 used");
    expect(within(panel).getByText("Invited by nattaya.s")).toBeTruthy();
    expect(
      within(panel).getByText("10% of the friend's cashback"),
    ).toBeTruthy();
    expect(within(panel).getByText("397.00 THB")).toBeTruthy();
    expect(within(panel).getByText("39.70 THB")).toBeTruthy();
    expect(within(panel).getByText("12.30 THB")).toBeTruthy();
    expect(within(panel).getByText(/Paid, taken back/)).toBeTruthy();
    expect(
      within(panel).getByText(
        "Bonuses are cut to 2 decimals, never rounded. The friend's own cashback is not touched; the bonus comes out of GoGoCash's fee.",
      ),
    ).toBeTruthy();
    // The purchase window is drawn, greyed, until the server sends it.
    expect(within(panel).getByText("Waiting on the server")).toBeTruthy();
    // The row that was opened is marked among the friend's purchases.
    const purchases = within(panel).getByRole("table", { name: "Purchases" });
    const current = within(purchases)
      .getAllByRole("row")
      .find((r) => r.getAttribute("aria-current") === "true");
    expect(current?.textContent).toContain("4419023");

    expect(
      within(panel)
        .getByRole("link", { name: "Open inviter" })
        .getAttribute("href"),
    ).toBe(`/withdraw/${INVITER}`);
    expect(
      within(panel)
        .getByRole("link", { name: "Open friend" })
        .getAttribute("href"),
    ).toBe(`/withdraw/${FRIEND}`);
    expect(
      within(panel)
        .getByRole("link", { name: "Open conversion" })
        .getAttribute("href"),
    ).toBe("/conversion?key=conversion_id&search=4419023");

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(view);
  });

  it("marks the opened row in the list", async () => {
    const user = userEvent.setup();
    renderPage();
    const list = await table();
    expect(list.querySelector('[aria-current="true"]')).toBeNull();
    await user.click(
      screen.getByRole("button", { name: "View bonus for conversion 4418877" }),
    );
    await screen.findByRole("dialog");
    const marked = list.querySelectorAll('[aria-current="true"]');
    expect(marked).toHaveLength(1);
    expect(marked[0].textContent).toContain("4418877");
  });

  it("quotes the live rate before the friend has any bonus (decision 3)", async () => {
    h.getReferralReceipt.mockResolvedValue({
      ...RECEIPT,
      lines: [],
      totals: { slots: 0, conversions: 0, friendReceived: 0, earned: 0 },
    });
    const user = userEvent.setup();
    renderPage();
    await table();
    await user.click(
      screen.getByRole("button", { name: "View bonus for conversion 4419023" }),
    );
    const panel = await screen.findByRole("dialog");
    expect(await within(panel).findByText("No bonus yet")).toBeTruthy();
    expect(
      within(panel).getByText("10% of the friend's cashback"),
    ).toBeTruthy();
  });

  it("names the everyday limit, since a bonus period runs on its own", async () => {
    const user = userEvent.setup();
    renderPage();
    await table();
    await user.click(
      screen.getByRole("button", { name: "View bonus for conversion 4419023" }),
    );
    const panel = await screen.findByRole("dialog");
    await within(panel).findByText("3 of 10 used");
    expect(
      within(panel).getByText(
        "The everyday limit. A bonus period runs on its own.",
      ),
    ).toBeTruthy();
  });

  it("the close button closes it too", async () => {
    const user = userEvent.setup();
    renderPage();
    await table();
    await user.click(
      screen.getByRole("button", { name: "View bonus for conversion 4419023" }),
    );
    const panel = await screen.findByRole("dialog");
    await user.click(
      within(panel).getByRole("button", { name: "Close bonus" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("a receipt the server refuses shows its words", async () => {
    h.getReferralReceipt.mockRejectedValue(
      apiError(403, ADMIN_V2_OUT_OF_SCOPE_MESSAGE),
    );
    const user = userEvent.setup();
    renderPage();
    await table();
    await user.click(
      screen.getByRole("button", { name: "View bonus for conversion 4419023" }),
    );
    const panel = await screen.findByRole("dialog");
    expect(
      await within(panel).findByText(ADMIN_V2_OUT_OF_SCOPE_MESSAGE),
    ).toBeTruthy();
    // Trying again cannot change a refusal, so there is no Try again.
    expect(within(panel).queryByRole("button", { name: "Try again" })).toBe(
      null,
    );
    expect(within(panel).queryByText(/^Could not load/)).toBeNull();
  });

  it("a receipt refused with no words of its own reads the plain no-permission line, never that the server did not answer (#5363)", async () => {
    h.getReferralReceipt.mockRejectedValue(BARE_REFUSAL);
    const user = userEvent.setup();
    renderPage();
    await table();
    await user.click(
      screen.getByRole("button", { name: "View bonus for conversion 4419023" }),
    );
    const panel = await screen.findByRole("dialog");
    expect(await within(panel).findByText(NO_PERMISSION)).toBeTruthy();
    expect(within(panel).queryByText("The server did not answer.")).toBeNull();
    expect(
      within(panel).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
  });

  it("a receipt that failed for another reason offers Try again", async () => {
    h.getReferralReceipt.mockRejectedValueOnce(
      apiError(500, "Internal server error"),
    );
    const user = userEvent.setup();
    renderPage();
    await table();
    await user.click(
      screen.getByRole("button", { name: "View bonus for conversion 4419023" }),
    );
    const panel = await screen.findByRole("dialog");
    expect(
      await within(panel).findByText("Could not load this friend's bonuses"),
    ).toBeTruthy();
    await user.click(within(panel).getByRole("button", { name: "Try again" }));
    expect(await within(panel).findByText("3 of 10 used")).toBeTruthy();
  });
});

describe("1D Loading", () => {
  it("draws grey frames and rows until the first answer", async () => {
    h.getReferralPayoutsSummary.mockReturnValue(new Promise(() => {}));
    h.getReferralPayouts.mockReturnValue(new Promise(() => {}));
    renderPage();
    expect(await screen.findByText("Loading the totals")).toBeTruthy();
    expect(screen.getByText("Loading referral payouts")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Paid/ })).toBeNull();
  });
});

describe("1E Nothing paid yet", () => {
  it("says no bonus has been paid, with the way to the Referral program", async () => {
    h.getReferralPayoutsSummary.mockResolvedValue({ summary: EMPTY_SUMMARY });
    h.getReferralPayouts.mockResolvedValue(page([]));
    h.getUnpaidReferralBonuses.mockResolvedValue(owed([], 0));
    const user = userEvent.setup();
    renderPage();
    expect(
      await screen.findByText("No referral bonus was paid in the last 30 days"),
    ).toBeTruthy();
    await user.click(screen.getByRole("radio", { name: "All" }));
    expect(
      await screen.findByText("No referral bonus has been paid yet"),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "A bonus shows here the night after an invited friend's purchase is approved.",
      ),
    ).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "Open Referral program" })
        .getAttribute("href"),
    ).toBe("/referral-programme");
    expect(
      screen.getByRole("button", { name: /^Not paid/ }).textContent,
    ).toContain("Nothing owed");
  });

  it("a search with no match is not 'nothing paid'", async () => {
    h.getReferralPayouts.mockImplementation(
      async (query: { search?: string }) =>
        query.search ? page([]) : page(PAID_ROWS),
    );
    const user = userEvent.setup();
    renderPage();
    await table();
    await user.type(
      screen.getByRole("searchbox", {
        name: "Search User ID or conversion ID",
      }),
      "999",
    );
    expect(await screen.findByText("Nothing matches that search")).toBeTruthy();
    expect(screen.queryByText(/has been paid yet/)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    await table();
    expect(
      (
        screen.getByRole("searchbox", {
          name: "Search User ID or conversion ID",
        }) as HTMLInputElement
      ).value,
    ).toBe("");
  });
});

describe("1F Could not load", () => {
  it("says what did not load, in the server's words, and tries again", async () => {
    h.getReferralPayouts.mockRejectedValueOnce(
      apiError(500, "The server did not answer. Try again in a moment."),
    );
    const user = userEvent.setup();
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(
      within(alert).getByText("Could not load the referral payouts"),
    ).toBeTruthy();
    expect(
      within(alert).getByText(
        "The server did not answer. Try again in a moment.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    await table();
  });

  it("Try again re-reads a failed summary and a failed Not paid count too", async () => {
    h.getReferralPayoutsSummary.mockRejectedValueOnce(
      apiError(500, "Internal server error"),
    );
    const user = userEvent.setup();
    renderPage();
    let alert = await screen.findByRole("alert");
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("button", { name: /^Paid/ })).toBeTruthy();
    cleanup();

    h.getUnpaidReferralBonuses.mockRejectedValueOnce(
      apiError(500, "Internal server error"),
    );
    renderPage();
    alert = await screen.findByRole("alert");
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByRole("button", { name: /^Not paid/ }),
    ).toBeTruthy();
  });

  it("a failed total is a failed page, never a 0", async () => {
    h.getReferralPayoutsSummary.mockRejectedValue(
      apiError(500, "Internal server error"),
    );
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("Internal server error")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Paid/ })).toBeNull();
  });
});

describe("permissions", () => {
  it("a viewer (analyst@gogocash.co) loads the page with no edit or decision control", async () => {
    h.perms.role = "viewer";
    h.perms.apiRole = "viewer";
    const user = userEvent.setup();
    renderPage();
    await table();
    await user.click(
      screen.getByRole("button", { name: "View bonus for conversion 4419023" }),
    );
    await screen.findByRole("dialog");

    const allowed =
      /^(Paid|Waiting or voided|Not paid)|^(View bonus for conversion \d+|Copy .+|Export \(CSV\)|Previous|Next|Close bonus)$/;
    for (const button of screen.getAllByRole("button")) {
      const name = (
        button.getAttribute("aria-label") ??
        button.textContent ??
        ""
      ).trim();
      expect(name).toMatch(allowed);
    }
  });

  it("a refusal shows the server's words, with no Try again", async () => {
    h.getReferralPayouts.mockRejectedValue(
      apiError(403, ADMIN_V2_OUT_OF_SCOPE_MESSAGE),
    );
    renderPage();
    expect(await screen.findByText(ADMIN_V2_OUT_OF_SCOPE_MESSAGE)).toBeTruthy();
    // An admin outside Thailand is refused; trying again cannot change that.
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(
      screen.queryByText("Could not load the referral payouts"),
    ).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("a refused summary is a refusal too", async () => {
    h.getReferralPayoutsSummary.mockRejectedValue(
      apiError(403, ADMIN_V2_OUT_OF_SCOPE_MESSAGE),
    );
    renderPage();
    expect(await screen.findByText(ADMIN_V2_OUT_OF_SCOPE_MESSAGE)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("a refusal with no words of its own reads the plain no-permission line, never that the server did not answer (#5363)", async () => {
    h.getReferralPayouts.mockRejectedValue(BARE_REFUSAL);
    renderPage();
    expect(await screen.findByText(NO_PERMISSION)).toBeTruthy();
    expect(screen.queryByText("The server did not answer.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("every control has an accessible name", async () => {
    const user = userEvent.setup();
    renderPage();
    await table();
    await user.click(
      screen.getByRole("button", { name: "View bonus for conversion 4419023" }),
    );
    await screen.findByRole("dialog");
    for (const role of ["button", "link", "radio", "searchbox"] as const) {
      const all = screen.getAllByRole(role);
      expect(all.length).toBeGreaterThan(0);
      expect(screen.getAllByRole(role, { name: /\S/ })).toHaveLength(
        all.length,
      );
    }
  });
});

describe("Export (CSV)", () => {
  it("exports the frame's rows with the classic columns and says when it stops at 1,000", async () => {
    // The export reads up to 1,000 rows; 1,032 match, so it stops short.
    const user = userEvent.setup();
    renderPage();
    await table();
    await user.click(screen.getByRole("button", { name: "Export (CSV)" }));

    expect(
      await screen.findByText(
        "Exported the first 4 of 1,032 rows of paid bonuses, last 30 days. Pick a shorter period for the rest.",
      ),
    ).toBeTruthy();
    const window = periodOf("30D", Date.now());
    expect(h.getReferralPayouts).toHaveBeenLastCalledWith({
      page: 1,
      limit: 1000,
      state: "paid",
      ...window,
    });
    const [filename, csv] = h.downloadCsv.mock.calls[0] as [string, string];
    expect(filename).toBe(
      `referral-payouts-paid-${window.from}-to-${window.to}.csv`,
    );
    expect(csv.split("\r\n")[0]).toBe(
      "paid_at,inviter,inviter_id,friend,friend_id,conversion_id,bonus,status,currency,taken_back",
    );
    expect(csv).toContain(",4.35,paid,unknown,");
  });

  it("the owed list exports with its reason codes", async () => {
    const user = userEvent.setup();
    renderPage();
    await table();
    await user.click(screen.getByRole("button", { name: /^Not paid/ }));
    await table("Not paid");
    await user.click(screen.getByRole("button", { name: "Export (CSV)" }));
    expect(
      await screen.findByText(
        "Exported 3 rows of bonuses not paid, any reason.",
      ),
    ).toBeTruthy();
    expect(h.getUnpaidReferralBonuses).toHaveBeenLastCalledWith({
      page: 1,
      limit: 1000,
    });
    const [filename, csv] = h.downloadCsv.mock.calls[0] as [string, string];
    expect(filename).toBe("referral-unpaid.csv");
    expect(csv).toContain("ploy.k,6498f03c2d7e5a1b9c40e6d3,mali.s");
    expect(csv).toContain(",31.5,THB,gave_up");
  });

  it("a failed export says why", async () => {
    const user = userEvent.setup();
    renderPage();
    await table();
    h.getReferralPayouts.mockRejectedValueOnce(
      apiError(500, "Internal server error"),
    );
    await user.click(screen.getByRole("button", { name: "Export (CSV)" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("Could not export: Internal server error");
    expect(h.downloadCsv).not.toHaveBeenCalled();
  });

  it("Export cannot be pressed again while it runs", async () => {
    const user = userEvent.setup();
    renderPage();
    await table();
    let finish: (value: ReferralPayoutPage) => void = () => {};
    h.getReferralPayouts.mockReturnValueOnce(
      new Promise<ReferralPayoutPage>((resolve) => {
        finish = resolve;
      }),
    );
    const exportButton = screen.getByRole("button", { name: "Export (CSV)" });
    await user.click(exportButton);
    expect((exportButton as HTMLButtonElement).disabled).toBe(true);
    await user.click(exportButton);
    expect(
      h.getReferralPayouts.mock.calls.filter(
        ([query]) => (query as { limit?: number }).limit === 1000,
      ),
    ).toHaveLength(1);
    finish(page(PAID_ROWS));
    await screen.findByText(/^Exported 4 rows of paid bonuses/);
    expect((exportButton as HTMLButtonElement).disabled).toBe(false);
  });

  it("an export under a search keeps the search, and its file and note name it", async () => {
    const user = userEvent.setup();
    renderPage();
    await table();
    await user.type(
      screen.getByRole("searchbox", {
        name: "Search User ID or conversion ID",
      }),
      INVITER,
    );
    await waitFor(() =>
      expect(h.getReferralPayouts).toHaveBeenLastCalledWith(
        expect.objectContaining({ search: INVITER, limit: 25 }),
      ),
    );
    h.getReferralPayouts.mockResolvedValueOnce(page(PAID_ROWS.slice(0, 2)));
    await user.click(screen.getByRole("button", { name: "Export (CSV)" }));
    expect(
      await screen.findByText(
        `Exported 2 rows of paid bonuses, last 30 days, matching ${INVITER}.`,
      ),
    ).toBeTruthy();
    const window = periodOf("30D", Date.now());
    expect(h.getReferralPayouts).toHaveBeenLastCalledWith({
      page: 1,
      limit: 1000,
      state: "paid",
      search: INVITER,
      ...window,
    });
    const [filename] = h.downloadCsv.mock.calls[0] as [string, string];
    expect(filename).toBe(
      `referral-payouts-paid-${window.from}-to-${window.to}-search-${INVITER}.csv`,
    );
  });

  it("Waiting or voided exports its own rows, to a file named for it", async () => {
    const user = userEvent.setup();
    renderPage();
    await table();
    await user.click(
      screen.getByRole("button", { name: /^Waiting or voided/ }),
    );
    await table("Waiting or voided");
    await user.click(screen.getByRole("button", { name: "Export (CSV)" }));
    expect(
      await screen.findByText(
        "Exported 2 rows of bonuses waiting or voided, last 30 days.",
      ),
    ).toBeTruthy();
    const window = periodOf("30D", Date.now());
    expect(h.getReferralPayouts).toHaveBeenLastCalledWith({
      page: 1,
      limit: 1000,
      state: "not_paid",
      ...window,
    });
    const [filename, csv] = h.downloadCsv.mock.calls[0] as [string, string];
    expect(filename).toBe(
      `referral-payouts-waiting-or-voided-${window.from}-to-${window.to}.csv`,
    );
    expect(csv).toContain(",9.75,pending,");
    expect(csv).not.toContain("18.45");
  });

  it("the owed export keeps the reason picked", async () => {
    const user = userEvent.setup();
    renderPage();
    await table();
    await user.click(screen.getByRole("button", { name: /^Not paid/ }));
    await table("Not paid");
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Why not paid" }),
      "stuck",
    );
    await waitFor(() =>
      expect(h.getUnpaidReferralBonuses).toHaveBeenLastCalledWith({
        page: 1,
        limit: 25,
        reason: "stuck",
      }),
    );
    await user.click(screen.getByRole("button", { name: "Export (CSV)" }));
    expect(
      await screen.findByText(
        "Exported 3 rows of bonuses not paid, Retry overdue.",
      ),
    ).toBeTruthy();
    expect(h.getUnpaidReferralBonuses).toHaveBeenLastCalledWith({
      page: 1,
      limit: 1000,
      reason: "stuck",
    });
    const [filename] = h.downloadCsv.mock.calls[0] as [string, string];
    expect(filename).toBe("referral-unpaid-stuck.csv");
  });
});

describe("money in its own currency (R102), cut and never rounded (#3106)", () => {
  async function openPanel(conversionId: string) {
    const user = userEvent.setup();
    renderPage();
    await table();
    await user.click(
      screen.getByRole("button", {
        name: `View bonus for conversion ${conversionId}`,
      }),
    );
    const panel = await screen.findByRole("dialog");
    await within(panel).findByText("3 of 10 used");
    return panel;
  }

  function purchaseRow(panel: HTMLElement, conversionId: string) {
    const purchases = within(panel).getByRole("table", { name: "Purchases" });
    const found = within(purchases)
      .getAllByRole("row")
      .find((r) => r.textContent?.includes(conversionId));
    if (!found) throw new Error(`no purchase ${conversionId}`);
    return found;
  }

  it("reads the friend's own ledger, every period and state, for each purchase's currency", async () => {
    await openPanel("4419023");
    expect(h.getReferralPayouts).toHaveBeenCalledWith({
      page: 1,
      limit: 1000,
      search: FRIEND,
    });
  });

  it("one friend's THB and USD bonuses, opened from the THB row: each in its own code, and no THB sum", async () => {
    h.friendCurrencies = { "4419001": "USD" };
    const panel = await openPanel("4419023");
    const usd = purchaseRow(panel, "4419001");
    expect(usd.textContent).toContain("6.40 USD");
    expect(usd.textContent).toContain("64.00 USD");
    expect(usd.textContent).not.toContain("THB");
    expect(purchaseRow(panel, "4419023").textContent).toContain("12.30 THB");
    expect(purchaseRow(panel, "4418990").textContent).toContain("21.00 THB");
    // R102: the server's sums add the USD bonus into the THB ones.
    expect(panel.textContent).not.toContain("39.70");
    expect(panel.textContent).not.toContain("397.00");
    expect(
      within(panel).getByText(
        "This friend's paid bonuses are in THB and USD, so the sums are not added up.",
      ),
    ).toBeTruthy();
    expect(within(panel).getAllByText("Waiting on the server")).toHaveLength(2);
  });

  it("the same friend opened from a Not paid row reads each purchase's own currency too", async () => {
    h.friendCurrencies = { "4419001": "USD" };
    const user = userEvent.setup();
    renderPage();
    await table();
    await user.click(screen.getByRole("button", { name: /^Not paid/ }));
    await table("Not paid");
    await user.click(
      screen.getByRole("button", { name: "View bonus for conversion 4418702" }),
    );
    const panel = await screen.findByRole("dialog");
    await within(panel).findByText("3 of 10 used");
    expect(h.getReferralPayouts).toHaveBeenCalledWith({
      page: 1,
      limit: 1000,
      search: "65271a9e3c0f84b6d2e5a790",
    });
    expect(purchaseRow(panel, "4419001").textContent).toContain("6.40 USD");
    expect(panel.textContent).not.toContain("39.70");
    // The owed bonus itself is valued in THB by the owed list.
    expect(within(panel).getByText("31.50 THB")).toBeTruthy();
  });

  it("a friend paid only in USD, opened from a USD row, adds up in USD and never prints THB", async () => {
    h.friendCurrencies = {
      "4419023": "USD",
      "4419001": "USD",
      "4418990": "USD",
    };
    const panel = await openPanel("4418702");
    expect(panel.textContent).not.toContain("THB");
    expect(within(panel).getByText("39.70 USD")).toBeTruthy();
    expect(within(panel).getByText("397.00 USD")).toBeTruthy();
  });

  it("a purchase whose currency cannot be read says so, carries no code, and stops the sums", async () => {
    h.friendCurrencies = { "4418990": null };
    const panel = await openPanel("4419023");
    const unknown = purchaseRow(panel, "4418990");
    expect(unknown.textContent).toContain("currency unknown");
    expect(within(unknown).getByText("21.00")).toBeTruthy();
    expect(unknown.textContent).not.toContain("THB");
    expect(panel.textContent).not.toContain("39.70");
    expect(
      within(panel).getByText(
        "The currency of 1 paid purchase cannot be read, so the sums are not added up.",
      ),
    ).toBeTruthy();
  });

  it("when the friend's ledger cannot be read, no amount carries a code and nothing adds up", async () => {
    h.getReferralPayouts.mockImplementation(
      async (query: { state?: string }) => {
        if (query.state === undefined) {
          throw apiError(500, "Internal server error");
        }
        return page(PAID_ROWS, 1032);
      },
    );
    const panel = await openPanel("4419023");
    expect(panel.textContent).not.toContain("THB");
    expect(
      within(purchaseRow(panel, "4419023")).getByText("12.30"),
    ).toBeTruthy();
    expect(panel.textContent).not.toContain("39.70");
    expect(
      within(panel).getByText(
        "The currency of each purchase could not be read, so the amounts carry no code and are not added up.",
      ),
    ).toBeTruthy();
  });

  it("a THB row cuts each amount and each sum, never rounding", async () => {
    h.getReferralReceipt.mockResolvedValue({
      ...RECEIPT,
      lines: [{ ...RECEIPT.lines[0], bonus: 12.309, friend_received: 123.009 }],
      totals: {
        slots: 3,
        conversions: 1,
        friendReceived: 123.009,
        earned: 12.309,
      },
    });
    const panel = await openPanel("4419023");
    expect(within(panel).getAllByText("12.30 THB")).toHaveLength(2);
    expect(within(panel).getAllByText("123.00 THB")).toHaveLength(2);
    expect(panel.textContent).not.toContain("12.31");
    expect(panel.textContent).not.toContain("123.01");
    expect(
      within(panel).getByText(
        "The sums count paid bonuses, a bonus taken back included.",
      ),
    ).toBeTruthy();
  });

  it("the page cuts the frames, the rows, the owed amounts and the owed total", async () => {
    h.getReferralPayoutsSummary.mockResolvedValue({
      summary: {
        ...SUMMARY,
        totals: { paid: { amount: 6420.509, currency: "THB" } },
        items: {
          USD: {
            counts: { paid: 2 },
            totals: { paid: { amount: 3.509, currency: "USD" } },
          },
        },
      },
    });
    h.getUnpaidReferralBonuses.mockImplementation(
      async (query: { limit?: number }) =>
        query.limit === 1
          ? owed(OWED_ROWS.slice(0, 1), 486.999, 41)
          : owed(
              [{ ...OWED_ROWS[0], owed: 31.509 }, ...OWED_ROWS.slice(1)],
              34.269,
            ),
    );
    h.getReferralPayouts.mockResolvedValue(
      page([payout({ bonus: 18.459 })], 1),
    );
    const user = userEvent.setup();
    renderPage();
    const list = await table();
    expect(screen.getByRole("button", { name: /^Paid/ }).textContent).toContain(
      "6,420.50 THB · 3.50 USD",
    );
    expect(
      screen.getByRole("button", { name: /^Not paid/ }).textContent,
    ).toContain("486.99 THB the system could not pay");
    expect(within(list).getByText("18.45 THB")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: /^Not paid/ }));
    const owedList = await table("Not paid");
    expect(within(owedList).getByText("31.50 THB")).toBeTruthy();
    expect(screen.getByText("3 bonuses · 34.26 THB owed")).toBeTruthy();
  });
});

describe("a new period, search or reason never shows the old totals", () => {
  it("the frames show loading until the new period's summary arrives", async () => {
    const user = userEvent.setup();
    renderPage();
    await table();
    expect(screen.getByRole("button", { name: /^Paid/ }).textContent).toContain(
      "6,420.50 THB · 3.50 USD · 1 in an unknown currency · last 30 days",
    );
    h.getReferralPayoutsSummary.mockReturnValue(new Promise(() => {}));
    await user.click(screen.getByRole("radio", { name: "7D" }));
    expect(await screen.findByText("Loading the totals")).toBeTruthy();
    // The 30-day total never stands under the 7-day words.
    expect(screen.queryByText(/6,420\.50 THB/)).toBeNull();
    expect(screen.queryByRole("button", { name: /^Paid/ })).toBeNull();
    // The controls stay where they were.
    expect(
      screen.getByRole("radio", { name: "7D" }).getAttribute("aria-checked"),
    ).toBe("true");
  });

  it("the frames show loading until the searched summary arrives", async () => {
    const user = userEvent.setup();
    renderPage();
    await table();
    h.getReferralPayoutsSummary.mockReturnValue(new Promise(() => {}));
    await user.type(
      screen.getByRole("searchbox", {
        name: "Search User ID or conversion ID",
      }),
      INVITER,
    );
    expect(await screen.findByText("Loading the totals")).toBeTruthy();
    expect(screen.queryByText(/6,420\.50 THB/)).toBeNull();
    expect(
      (
        screen.getByRole("searchbox", {
          name: "Search User ID or conversion ID",
        }) as HTMLInputElement
      ).value,
    ).toBe(INVITER);
  });

  it("the owed line shows loading until the new reason's total arrives", async () => {
    const user = userEvent.setup();
    renderPage();
    await table();
    await user.click(screen.getByRole("button", { name: /^Not paid/ }));
    await table("Not paid");
    expect(screen.getByText("3 bonuses · 34.26 THB owed")).toBeTruthy();
    h.getUnpaidReferralBonuses.mockImplementation(
      (query: { reason?: string }) =>
        query.reason
          ? new Promise(() => {})
          : Promise.resolve(owed(OWED_ROWS, 34.26)),
    );
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Why not paid" }),
      "stuck",
    );
    expect(await screen.findByText("Loading the total owed")).toBeTruthy();
    expect(screen.queryByText("3 bonuses · 34.26 THB owed")).toBeNull();
  });
});

describe("each frame keeps its own rows, and a change starts again from page 1", () => {
  it("another frame never shows this frame's rows while its own read is on the way", async () => {
    const user = userEvent.setup();
    renderPage();
    await table();
    h.getReferralPayouts.mockImplementation((query: { state?: string }) =>
      query.state === "not_paid"
        ? new Promise(() => {})
        : Promise.resolve(page(PAID_ROWS, 1032)),
    );
    await user.click(
      screen.getByRole("button", { name: /^Waiting or voided/ }),
    );
    expect(await screen.findByText("Loading referral payouts")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByText("4419023")).toBeNull();
  });

  it("a new period reads page 1", async () => {
    const user = userEvent.setup();
    renderPage();
    await table();
    await user.click(screen.getAllByRole("button", { name: "Next" })[0]);
    await waitFor(() =>
      expect(h.getReferralPayouts).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 2, state: "paid" }),
      ),
    );
    await user.click(screen.getByRole("radio", { name: "7D" }));
    await waitFor(() =>
      expect(h.getReferralPayouts).toHaveBeenLastCalledWith({
        page: 1,
        limit: 25,
        state: "paid",
        ...periodOf("7D", Date.now()),
      }),
    );
  });

  it("another frame reads page 1, closes the panel and clears the export note", async () => {
    const user = userEvent.setup();
    renderPage();
    await table();
    await user.click(screen.getAllByRole("button", { name: "Next" })[0]);
    await waitFor(() =>
      expect(h.getReferralPayouts).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 2, state: "paid" }),
      ),
    );
    await user.click(screen.getByRole("button", { name: "Export (CSV)" }));
    await screen.findByText(/^Exported the first 4 of 1,032 rows/);
    await user.click(
      screen.getByRole("button", { name: "View bonus for conversion 4419023" }),
    );
    await screen.findByRole("dialog");

    await user.click(
      screen.getByRole("button", { name: /^Waiting or voided/ }),
    );
    await table("Waiting or voided");
    expect(h.getReferralPayouts).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 1, state: "not_paid" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByText(/^Exported/)).toBeNull();
  });

  it("a new reason reads page 1", async () => {
    h.getUnpaidReferralBonuses.mockImplementation(
      async (query: { limit?: number }) =>
        query.limit === 1
          ? owed(OWED_ROWS.slice(0, 1), 486, 41)
          : owed(OWED_ROWS, 34.26, 60),
    );
    const user = userEvent.setup();
    renderPage();
    await table();
    await user.click(screen.getByRole("button", { name: /^Not paid/ }));
    await table("Not paid");
    await user.click(screen.getAllByRole("button", { name: "Next" })[0]);
    await waitFor(() =>
      expect(h.getUnpaidReferralBonuses).toHaveBeenLastCalledWith({
        page: 2,
        limit: 25,
      }),
    );
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Why not paid" }),
      "gave_up",
    );
    await waitFor(() =>
      expect(h.getUnpaidReferralBonuses).toHaveBeenLastCalledWith({
        page: 1,
        limit: 25,
        reason: "gave_up",
      }),
    );
  });
});

describe("a failed read on the Not paid side fails the page", () => {
  it("a failed Not paid count is a failed page, never a 0", async () => {
    h.getUnpaidReferralBonuses.mockImplementation(
      async (query: { limit?: number }) => {
        if (query.limit === 1) throw apiError(500, "The owed count broke");
        return owed(OWED_ROWS, 34.26);
      },
    );
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("The owed count broke")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Not paid/ })).toBeNull();
  });

  it("a failed owed list is a failed page", async () => {
    h.getUnpaidReferralBonuses.mockImplementation(
      async (query: { limit?: number }) => {
        if (query.limit === 1) return owed(OWED_ROWS.slice(0, 1), 486, 41);
        throw apiError(500, "The owed list broke");
      },
    );
    const user = userEvent.setup();
    renderPage();
    await table();
    await user.click(screen.getByRole("button", { name: /^Not paid/ }));
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("The owed list broke")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });
});

describe("Not paid ignores the period and the search", () => {
  it("draws no period there, and typing there re-reads nothing", async () => {
    const user = userEvent.setup();
    renderPage();
    await table();
    await user.click(screen.getByRole("button", { name: /^Not paid/ }));
    await table("Not paid");
    expect(screen.queryByRole("radiogroup")).toBeNull();
    // Board 1B draws a search the owed list's server does not take yet.
    expect(
      screen.getByText(
        "Waiting on the server: this list cannot be searched yet. A search applies to Paid and Waiting or voided.",
      ),
    ).toBeTruthy();
    const summaries = h.getReferralPayoutsSummary.mock.calls.length;
    const ledgers = h.getReferralPayouts.mock.calls.length;
    await user.type(
      screen.getByRole("searchbox", {
        name: "Search User ID or conversion ID",
      }),
      "4418702",
    );
    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(h.getReferralPayoutsSummary.mock.calls.length).toBe(summaries);
    expect(h.getReferralPayouts.mock.calls.length).toBe(ledgers);
    expect(screen.getByRole("button", { name: /^Paid/ })).toBeTruthy();

    // Back on Paid, the box's words apply.
    await user.click(screen.getByRole("button", { name: /^Paid/ }));
    await waitFor(() =>
      expect(h.getReferralPayouts).toHaveBeenLastCalledWith(
        expect.objectContaining({ search: "4418702", state: "paid" }),
      ),
    );
    expect(screen.getByRole("radiogroup")).toBeTruthy();
    expect(screen.queryByText(/this list cannot be searched yet/)).toBeNull();
  });
});

describe("Waiting or voided with nothing in it", () => {
  it("says so in its own words, with no way to the Referral program", async () => {
    h.getReferralPayouts.mockImplementation(
      async (query: { state?: string }) =>
        query.state === "not_paid" ? page([]) : page(PAID_ROWS, 1032),
    );
    const user = userEvent.setup();
    renderPage();
    await table();
    await user.click(
      screen.getByRole("button", { name: /^Waiting or voided/ }),
    );
    expect(
      await screen.findByText(
        "No bonus is waiting or voided in the last 30 days",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/has been paid yet/)).toBeNull();
    expect(screen.queryByRole("link", { name: "Open Referral program" })).toBe(
      null,
    );
  });
});

describe("the side panel from any row", () => {
  it("View on a Not paid row shows the bonus owed and why, not 'No bonus yet'", async () => {
    h.getReferralReceipt.mockResolvedValue({
      ...RECEIPT,
      lines: [],
      totals: { slots: 0, conversions: 0, friendReceived: 0, earned: 0 },
    });
    const user = userEvent.setup();
    renderPage();
    await table();
    await user.click(screen.getByRole("button", { name: /^Not paid/ }));
    await table("Not paid");
    await user.click(
      screen.getByRole("button", { name: "View bonus for conversion 4418702" }),
    );
    const panel = await screen.findByRole("dialog", {
      name: "Bonus for mali.s's purchases",
    });
    expect(await within(panel).findByText("No bonus paid yet")).toBeTruthy();
    expect(within(panel).queryByText("No bonus yet")).toBeNull();
    expect(within(panel).getByText("31.50 THB")).toBeTruthy();
    expect(
      within(panel).getByText("Tried for 8 nights, then stopped"),
    ).toBeTruthy();
    expect(
      within(panel).getByText("Nothing retries it on its own."),
    ).toBeTruthy();
  });

  it("a Not paid row that could not be valued says so, never 0", async () => {
    h.getUnpaidReferralBonuses.mockImplementation(
      async (query: { limit?: number }) =>
        query.limit === 1
          ? owed(OWED_ROWS.slice(0, 1), 486, 41)
          : owed([{ ...OWED_ROWS[0], owed: null }], 0),
    );
    const user = userEvent.setup();
    renderPage();
    await table();
    await user.click(screen.getByRole("button", { name: /^Not paid/ }));
    await table("Not paid");
    await user.click(
      screen.getByRole("button", { name: "View bonus for conversion 4418702" }),
    );
    const panel = await screen.findByRole("dialog");
    await within(panel).findByText("3 of 10 used");
    expect(within(panel).getByText("Could not be valued")).toBeTruthy();
    expect(within(panel).queryByText("0.00 THB")).toBeNull();
    // The friend's own ledger says every paid bonus is THB, so the sums print THB.
    expect(within(panel).getByText("397.00 THB")).toBeTruthy();
    expect(within(panel).getByText("39.70 THB")).toBeTruthy();
  });

  it("a row with no friend User ID says so instead of loading forever", async () => {
    h.getReferralPayouts.mockResolvedValue(
      page([payout({ friendId: "", friendName: "" })]),
    );
    const user = userEvent.setup();
    renderPage();
    await table();
    await user.click(
      screen.getByRole("button", { name: "View bonus for conversion 4419023" }),
    );
    const panel = await screen.findByRole("dialog");
    expect(
      within(panel).getByText(
        "This bonus has no friend User ID on record, so the friend's bonuses cannot be read.",
      ),
    ).toBeTruthy();
    expect(within(panel).queryByText("Loading this friend's bonuses")).toBe(
      null,
    );
    expect(h.getReferralReceipt).not.toHaveBeenCalled();
    // No friend to search the ledger for: it is never read with an empty search.
    for (const [query] of h.getReferralPayouts.mock.calls) {
      expect(query).toHaveProperty("state");
    }
  });
});

describe("the period follows the clock", () => {
  it("a period picked days after the page opened reads that day's window", async () => {
    const opened = Date.now();
    const user = userEvent.setup();
    renderPage();
    await table();
    const later = opened + 2 * 86_400_000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(later);
    try {
      await user.click(screen.getByRole("radio", { name: "7D" }));
      await waitFor(() =>
        expect(h.getReferralPayouts).toHaveBeenLastCalledWith({
          page: 1,
          limit: 25,
          state: "paid",
          ...periodOf("7D", later),
        }),
      );
      expect(periodOf("7D", later)).not.toEqual(periodOf("7D", opened));
    } finally {
      clock.mockRestore();
    }
  });
});

describe("D3 (#3667): a member with no username is named by the user ID", () => {
  /** The value a KeyValueList shows next to `label`, in `scope`. */
  function valueOf(scope: HTMLElement, label: string) {
    const term = within(scope).getByText(label, { selector: "dt" });
    return (term.nextElementSibling?.textContent ?? "").trim();
  }

  /** The paid list serves `rows`; the friend's own ledger reads as usual. */
  function servePaid(rows: ReferralPayoutRow[]) {
    h.getReferralPayouts.mockImplementation(
      async (query: { state?: string; search?: string }) =>
        query.state === undefined
          ? friendLedger(query.search ?? "")
          : page(rows),
    );
  }

  it("a row with no conversion ID names the friend in its View button by the user ID, never 'this friend'", async () => {
    servePaid([payout({ conversionId: "", friendName: "   " })]);
    renderPage();
    const list = await table();
    expect(
      within(list).getByRole("button", { name: `View bonus for ${FRIEND}` }),
    ).toBeTruthy();
    expect(
      within(list).queryByRole("button", { name: /this friend/ }),
    ).toBeNull();
  });

  it("the panel names a friend and an inviter with no username by their user IDs, and lists each user ID once, with no name line", async () => {
    servePaid([payout({ inviterName: "", friendName: "  " })]);
    h.getReferralReceipt.mockResolvedValue({
      ...RECEIPT,
      inviter: { id: INVITER, name: "" },
      friend: { ...RECEIPT.friend, name: " " },
    });
    const user = userEvent.setup();
    renderPage();
    await table();
    await user.click(
      screen.getByRole("button", { name: "View bonus for conversion 4419023" }),
    );
    const panel = await screen.findByRole("dialog", {
      name: `Bonus for ${FRIEND}'s purchases`,
    });
    expect(within(panel).getByText(`Invited by ${INVITER}`)).toBeTruthy();
    await within(panel).findByText("3 of 10 used");
    expect(valueOf(panel, "Inviter user ID")).toBe(INVITER);
    expect(valueOf(panel, "Friend user ID")).toBe(FRIEND);
    expect(within(panel).queryByText("Inviter", { selector: "dt" })).toBeNull();
    expect(within(panel).queryByText("Friend", { selector: "dt" })).toBeNull();
    expect(within(panel).getAllByText(INVITER)).toHaveLength(1);
    expect(within(panel).getAllByText(FRIEND)).toHaveLength(1);
    expect(within(panel).queryByText(/no username|unknown member/i)).toBeNull();
    expect(within(panel).queryByText(/^Bonus for this friend/)).toBeNull();
  });

  it("a member with a username keeps it, trimmed, on the panel's lines, title and Invited by", async () => {
    servePaid([
      payout({ inviterName: " nattaya.s ", friendName: " pimchanok.l " }),
    ]);
    h.getReferralReceipt.mockResolvedValue({
      ...RECEIPT,
      inviter: { id: INVITER, name: " nattaya.s " },
      friend: { ...RECEIPT.friend, name: " pimchanok.l " },
    });
    const user = userEvent.setup();
    renderPage();
    await table();
    await user.click(
      screen.getByRole("button", { name: "View bonus for conversion 4419023" }),
    );
    const panel = await screen.findByRole("dialog", {
      name: "Bonus for pimchanok.l's purchases",
    });
    expect(within(panel).getByText("Invited by nattaya.s")).toBeTruthy();
    await within(panel).findByText("3 of 10 used");
    expect(valueOf(panel, "Inviter")).toBe("nattaya.s");
    expect(valueOf(panel, "Friend")).toBe("pimchanok.l");
    expect(valueOf(panel, "Inviter user ID")).toBe(INVITER);
    expect(valueOf(panel, "Friend user ID")).toBe(FRIEND);
  });
});

describe("Referral payouts: stacked cards below 768px (#5707 S12)", () => {
  afterEach(unstubPhoneWidth);

  it("at 390px > each paid bonus is a card headed by its conversion, with inviter, friend, conversion ID and bonus as its facts, and View in its action group, and no table", async () => {
    stubPhoneWidth(390);
    const { container } = renderPage();
    await screen.findByRole("list", { name: "Paid bonuses" });
    expect(screen.queryByRole("table")).toBeNull();
    expect(cardHeadings(container, "Paid bonuses")).toEqual([
      "Bonus for conversion 4419023",
      "Bonus for conversion 4418877",
      "Bonus for conversion 4418702",
      "Bonus for conversion 4418655",
    ]);
    const card = cardParts(
      cardNamed(container, "Paid bonuses", "Bonus for conversion 4419023"),
    );
    // Under the list's h2 title.
    expect(card.level).toBe(3);
    expect(card.status).toBeNull();
    expect(card.facts).toEqual(["Inviter", "Friend", "Conversion ID", "Bonus"]);
    expect(card.more).toEqual([]);
    expect(card.action("View bonus for conversion 4419023")).toBeTruthy();
  });

  it("at 390px > the Not paid list is cards with inviter, friend, the amount owed and the reason as facts, View in the action group, and no table", async () => {
    stubPhoneWidth(390);
    const user = userEvent.setup();
    const { container } = renderPage();
    await screen.findByRole("list", { name: "Paid bonuses" });
    await user.click(screen.getByRole("button", { name: /^Not paid/ }));
    await screen.findByRole("list", { name: "Not paid" });
    expect(screen.queryByRole("table")).toBeNull();
    const headings = cardHeadings(container, "Not paid");
    expect(headings[0]).toBe("Bonus for conversion 4418702");
    const card = cardParts(cardNamed(container, "Not paid", headings[0]));
    expect(card.level).toBe(3);
    expect(card.facts).toEqual([
      "Inviter",
      "Friend",
      "Bonus owed",
      "Why not paid",
    ]);
    // The conversion ID is in the heading, and also under More details.
    expect(card.more).toEqual(["Conversion ID"]);
    expect(card.action("View bonus for conversion 4418702")).toBeTruthy();
  });

  it("at 390px > two bonuses for one friend with no conversion ID get headings no other card has", async () => {
    stubPhoneWidth(390);
    h.getReferralPayouts.mockResolvedValue(
      page([
        payout({ id: "pay_a", conversionId: "" }),
        payout({ id: "pay_b", conversionId: "" }),
        payout({ id: "pay_c" }),
      ]),
    );
    const { container } = renderPage();
    await screen.findByRole("list", { name: "Paid bonuses" });
    expect(cardHeadings(container, "Paid bonuses")).toEqual([
      "Bonus for pimchanok.l, ID pay_a",
      "Bonus for pimchanok.l, ID pay_b",
      "Bonus for conversion 4419023",
    ]);
  });

  it("at 1280px > the table, not cards", async () => {
    stubPhoneWidth(1280);
    renderPage();
    expect(await table()).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Paid bonuses" })).toBeNull();
  });
});

describe("the view in the address (#5707 S13)", () => {
  it("opens a bonus as its own history entry, and Back closes it", async () => {
    const user = userEvent.setup();
    renderPage();
    await table();
    const before = window.history.length;
    await user.click(
      screen.getByRole("button", { name: "View bonus for conversion 4419023" }),
    );
    expect(await screen.findByRole("dialog")).toBeTruthy();
    expect(address()).toBe("/referral-payouts?open=pay_1");
    expect(window.history.length).toBe(before + 1);

    window.history.back();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(address()).toBe("/referral-payouts");
  });

  it("a deep link opens the bonus, and Close rewrites this entry", async () => {
    startAt("/referral-payouts?open=pay_1");
    const user = userEvent.setup();
    renderPage();
    const panel = await screen.findByRole("dialog");
    expect(h.getReferralReceipt).toHaveBeenCalledWith(FRIEND);
    const before = window.history.length;
    await user.click(
      within(panel).getByRole("button", { name: "Close bonus" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(address()).toBe("/referral-payouts");
    expect(window.history.length).toBe(before);
  });

  it("a frame is a new entry and keeps the window and Show size", async () => {
    startAt("/referral-payouts?range=7D&size=10&page=2&open=pay_1");
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("dialog");
    const before = window.history.length;
    await user.click(
      screen.getByRole("button", { name: /^Waiting or voided/ }),
    );
    await table("Waiting or voided");
    expect(address()).toBe("/referral-payouts?view=not_paid&range=7D&size=10");
    expect(window.history.length).toBe(before + 1);
    expect(screen.queryByRole("dialog")).toBeNull();

    window.history.back();
    await waitFor(() =>
      expect(address()).toBe(
        "/referral-payouts?range=7D&size=10&page=2&open=pay_1",
      ),
    );
    expect(await screen.findByRole("dialog")).toBeTruthy();
  });

  it("a period change rewrites this entry and clears the page and the open bonus", async () => {
    startAt("/referral-payouts?size=10&page=2&open=pay_1");
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("dialog");
    const before = window.history.length;
    const writes = recordReplaces();
    await user.click(screen.getByRole("radio", { name: "7D" }));
    expect(writes[0]).toBe("/referral-payouts?size=10&range=7D");
    expect(address()).toBe("/referral-payouts?size=10&range=7D");
    expect(window.history.length).toBe(before);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("Show on a later page rewrites this entry without the page or the open bonus", async () => {
    startAt("/referral-payouts?size=10&page=2&open=pay_1");
    renderPage();
    await screen.findByRole("dialog");
    const before = window.history.length;
    const writes = recordReplaces();
    chooseShow(
      await screen.findByRole("navigation", { name: "Paid bonuses pages" }),
      50,
    );
    expect(writes[0]).toBe("/referral-payouts?size=50");
    expect(address()).toBe("/referral-payouts?size=50");
    expect(window.history.length).toBe(before);
  });

  it("the next page rewrites this entry and closes the bonus", async () => {
    startAt("/referral-payouts?size=10&open=pay_1");
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("dialog");
    const before = window.history.length;
    const writes = recordReplaces();
    const pager = screen.getByRole("navigation", {
      name: "Paid bonuses pages",
    });
    await user.click(within(pager).getByRole("button", { name: "Next" }));
    expect(writes[0]).toBe("/referral-payouts?size=10&page=2");
    expect(address()).toBe("/referral-payouts?size=10&page=2");
    expect(window.history.length).toBe(before);
  });

  it("Why not paid rewrites this entry and clears the page and the open bonus", async () => {
    startAt("/referral-payouts?view=owed&size=10&page=2&open=b1");
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("dialog");
    const before = window.history.length;
    const writes = recordReplaces();
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Why not paid" }),
      "gave_up",
    );
    expect(writes[0]).toBe(
      "/referral-payouts?view=owed&size=10&reason=gave_up",
    );
    expect(address()).toBe(
      "/referral-payouts?view=owed&size=10&reason=gave_up",
    );
    expect(window.history.length).toBe(before);
  });

  it("unknown filters read as the defaults and leave the address", async () => {
    startAt(
      "/referral-payouts?view=nope&range=7d&reason=nope&size=7&page=0&open=../../admin",
    );
    renderPage();
    await table();
    await waitFor(() => expect(address()).toBe("/referral-payouts"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("a sloppy frame and window are rewritten in place", async () => {
    startAt("/referral-payouts?view=%20NOT_PAID%20&range=%207D%20");
    renderPage();
    await table("Waiting or voided");
    await waitFor(() =>
      expect(address()).toBe("/referral-payouts?view=not_paid&range=7D"),
    );
  });

  it("a well-formed id that is not on this page is dropped, and the panel never opens", async () => {
    startAt("/referral-payouts?open=pay_missing");
    renderPage();
    await table();
    await waitFor(() => expect(address()).toBe("/referral-payouts"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(h.getReferralReceipt).not.toHaveBeenCalled();
  });

  it("keeps an id that is on this page, including one that is not 24 hex", async () => {
    startAt("/referral-payouts?size=10&page=2&open=pay_1");
    renderPage();
    expect(await screen.findByRole("dialog")).toBeTruthy();
    expect(address()).toBe("/referral-payouts?size=10&page=2&open=pay_1");
  });

  it("an owed bonus that is on this page stays open", async () => {
    startAt("/referral-payouts?view=owed&open=b1");
    renderPage();
    expect(await screen.findByRole("dialog")).toBeTruthy();
    expect(address()).toBe("/referral-payouts?view=owed&open=b1");
  });

  it("search words stay out of the address", async () => {
    const user = userEvent.setup();
    renderPage();
    await table();
    await user.type(
      screen.getByRole("searchbox", {
        name: "Search User ID or conversion ID",
      }),
      INVITER,
    );
    await waitFor(() =>
      expect(h.getReferralPayouts).toHaveBeenLastCalledWith(
        expect.objectContaining({ search: INVITER }),
      ),
    );
    expect(address()).toBe("/referral-payouts");
  });

  it("an inbound search fills the box and leaves once the words change", async () => {
    startAt("/referral-payouts?search=agoda");
    const user = userEvent.setup();
    renderPage();
    const box = (await screen.findByRole("searchbox", {
      name: "Search User ID or conversion ID",
    })) as HTMLInputElement;
    expect(box.value).toBe("agoda");
    expect(address()).toBe("/referral-payouts?search=agoda");
    await user.type(box, "x");
    await waitFor(() => expect(address()).toBe("/referral-payouts"));
  });

  it("a page past the end falls back to page 1", async () => {
    h.getReferralPayouts.mockImplementation(
      async (query: { page?: number; state?: string }) =>
        query.state === undefined
          ? friendLedger(query.state ?? "")
          : (query.page ?? 1) > 1
            ? page([], 1032)
            : page(PAID_ROWS, 1032),
    );
    startAt("/referral-payouts?page=9&open=pay_1");
    renderPage();
    await table();
    await waitFor(() => expect(address()).toBe("/referral-payouts"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("does not drop an open id while the next page is still the previous rows", async () => {
    h.getReferralPayouts.mockImplementation(
      (query: { page?: number; state?: string }) => {
        if (query.state === undefined) {
          return Promise.resolve(friendLedger(""));
        }
        // Page 2 never answers on its own. The test settles it while the
        // click's address is still a task behind.
        if (query.page === 2) return new Promise<ReferralPayoutPage>(() => {});
        return Promise.resolve(page(PAID_ROWS, 1032));
      },
    );
    const client = makeTestQueryClient();
    const view = render(
      <QueryClientProvider client={client}>
        <ReferralPayoutsPage />
      </QueryClientProvider>,
    );
    await table();
    startAt("/referral-payouts?page=2&open=missing");
    expect(
      await screen.findByRole("button", {
        name: "View bonus for conversion 4419023",
      }),
    ).toBeTruthy();
    expect(address()).toBe("/referral-payouts?page=2&open=missing");

    lagAddress();
    fireEvent.click(
      screen.getByRole("button", {
        name: "View bonus for conversion 4419023",
      }),
    );
    expect(address()).toBe("/referral-payouts?page=2&open=pay_1");

    const pageTwo = client
      .getQueryCache()
      .findAll({ queryKey: [...QUERY_ROOT, "ledger"] })
      .find((query) => query.queryKey.includes(2));
    expect(pageTwo).toBeTruthy();
    // Settle page 2 while the page still reads open=missing. That id is not
    // on the rows. Dropping it must leave pay_1. Replacing open outright
    // would clear the id the click just wrote.
    act(() => {
      client.setQueryData(pageTwo!.queryKey, page(PAID_ROWS, 1032));
    });
    view.rerender(
      <QueryClientProvider client={client}>
        <ReferralPayoutsPage />
      </QueryClientProvider>,
    );
    expect(address()).toBe("/referral-payouts?page=2&open=pay_1");
  });

  it("a failed page still rewrites filters it does not know", async () => {
    h.getReferralPayoutsSummary.mockRejectedValue(
      apiError(500, "The summary broke"),
    );
    startAt("/referral-payouts?view=nope&size=7");
    renderPage();
    expect(await screen.findByRole("alert")).toBeTruthy();
    await waitFor(() => expect(address()).toBe("/referral-payouts"));
  });

  it("keeps the bonus open on the click's render, then closes it once the address lands without that row", async () => {
    const client = makeTestQueryClient();
    render(
      <QueryClientProvider client={client}>
        <ReferralPayoutsPage />
      </QueryClientProvider>,
    );
    await table();
    lagAddress();
    fireEvent.click(
      screen.getByRole("button", { name: "View bonus for conversion 4419023" }),
    );
    // The click's address has not landed. The panel is the picked row.
    expect(address()).toBe("/referral-payouts?open=pay_1");
    expect(screen.getByRole("dialog")).toBeTruthy();

    h.getReferralPayouts.mockImplementation(
      async (query: { state?: string }) =>
        query.state === undefined
          ? friendLedger("")
          : page(
              PAID_ROWS.filter((row) => row.id !== "pay_1"),
              1032,
            ),
    );
    await act(async () => {
      await client.invalidateQueries();
    });
    // A re-read during the lag must not strip the open id just written.
    expect(address()).toBe("/referral-payouts?open=pay_1");
    expect(screen.getByRole("dialog")).toBeTruthy();

    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    await waitFor(() => expect(address()).toBe("/referral-payouts"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
