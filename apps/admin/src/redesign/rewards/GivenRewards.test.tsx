// @vitest-environment happy-dom
/**
 * Given rewards filters (#4178): Type, Given by, Date, and search.
 */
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
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  getRewardHistory: vi.fn(),
  getRewardGivers: vi.fn(),
}));

vi.mock("@/lib/api/adminModulesApi", () => ({
  getRewardHistory: api.getRewardHistory,
  getRewardGivers: api.getRewardGivers,
}));

const writes = vi.hoisted(() => ({ cancelScheduledReward: vi.fn() }));

const perms = vi.hoisted(() => ({
  role: "super_admin" as string,
  apiRole: "superadmin" as string | undefined,
  isHq: true,
}));

vi.mock("@/lib/api/adminV2RewardCancelApi", () => ({
  cancelScheduledReward: writes.cancelScheduledReward,
}));

const auth = vi.hoisted(() => ({ id: "admin-1" }));
vi.mock("next-auth/react", () => ({
  useSession: () => ({
    status: "authenticated",
    data: { user: { id: auth.id, name: "admin.ad" } },
  }),
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    role: perms.role,
    apiRole: perms.apiRole,
    isHq: perms.isHq,
  }),
}));

import { stubPhoneWidth, unstubPhoneWidth } from "../testing/narrowViewport";
import { cardHeadings, cardNamed, cardParts } from "../testing/stackedCards";
import GivenRewards from "./GivenRewards";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import { chooseShow, pagerNav } from "@/redesign/testing/pagerControls";

const ADMIN_A = "aa".repeat(12);
const ADMIN_B = "bb".repeat(12);
const MEMBER = "507f1f77bcf86cd799439011";

const ROW = {
  given_at: "2026-10-27T10:15:00.000Z",
  user_id: MEMBER,
  username: "mina.k",
  reward_kind: "compensation" as const,
  amount: 75,
  currency: "THB",
  reason: "Shopee make-good",
  reference: "TICKET-42",
  given_by: "arun.w",
  source: "reward_conversion" as const,
  source_id: "conv_1",
};

function renderList() {
  const client = makeTestQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <GivenRewards />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  auth.id = "admin-1";
  perms.role = "super_admin";
  perms.apiRole = "superadmin";
  perms.isHq = true;
  writes.cancelScheduledReward.mockReset();
  api.getRewardGivers.mockResolvedValue([
    { id: ADMIN_A, name: "arun.w" },
    { id: ADMIN_B, name: "ploy.k" },
  ]);
  api.getRewardHistory.mockResolvedValue({
    data: [ROW],
    meta: { total: 1, page: 1, limit: 20, totalPages: 1 },
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("GivenRewards filters (#4178)", () => {
  it("lists server history with the four filters", async () => {
    renderList();
    expect(
      await screen.findByRole("heading", { name: "Given rewards" }),
    ).toBeTruthy();
    expect(await screen.findByText("mina.k")).toBeTruthy();
    expect(screen.getAllByText("Compensation").length).toBeGreaterThan(0);
    expect(screen.getByText("TICKET-42")).toBeTruthy();
    expect(screen.getAllByText("arun.w").length).toBeGreaterThan(0);
    expect(screen.getByText("Shopee make-good")).toBeTruthy();

    const search = screen.getByRole("search", {
      name: "Search given rewards",
    });
    expect(within(search).getByLabelText("Type")).toBeTruthy();
    expect(within(search).getByLabelText("Given by")).toBeTruthy();
    expect(within(search).getByLabelText("Date")).toBeTruthy();
    expect(
      within(search).getByPlaceholderText(
        "Member, member ID, reason or reference",
      ),
    ).toBeTruthy();
  });

  it("sends given_by and q with the other filters", async () => {
    renderList();
    await screen.findByText("mina.k");
    const user = userEvent.setup();

    await user.selectOptions(screen.getByLabelText("Type"), "prize");
    await user.selectOptions(screen.getByLabelText("Given by"), ADMIN_A);
    await user.selectOptions(screen.getByLabelText("Date"), "7d");
    await user.type(
      screen.getByPlaceholderText("Member, member ID, reason or reference"),
      "TICKET-42",
    );

    await waitFor(() => {
      const last = api.getRewardHistory.mock.calls.at(-1)?.[0];
      expect(last).toMatchObject({
        kind: "prize",
        given_by: ADMIN_A,
        q: "TICKET-42",
      });
      expect(last.from).toMatch(
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
      );
      expect(last.to).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    });
  });

  it("shows the server's words when the list is refused", async () => {
    api.getRewardHistory.mockRejectedValue(
      Object.assign(new Error('Forbidden: this action requires "viewer"'), {
        response: {
          data: { message: 'Forbidden: this action requires "viewer"' },
        },
      }),
    );
    renderList();
    expect(
      await screen.findByText(/Could not load given rewards/i),
    ).toBeTruthy();
    expect(
      screen.getByText('Forbidden: this action requires "viewer"'),
    ).toBeTruthy();
  });

  it("shows Nothing yet when the unfiltered list is empty", async () => {
    api.getRewardHistory.mockResolvedValue({
      data: [],
      meta: { total: 0, page: 1, limit: 20, totalPages: 0 },
    });
    renderList();
    expect(await screen.findByText("Nothing yet")).toBeTruthy();
  });

  // One filter at a time: each one makes the list filtered, so the words say
  // so and Clear filters is offered (#5812 review r2, M1).
  it.each([
    ["Type", "Type", "prize"],
    ["Given by", "Given by", ADMIN_A],
    ["Date", "Date", "7d"],
    ["Status", "Status", "scheduled"],
    ["the search", null, "TICKET-42"],
  ] as const)(
    "only %s set and nothing found > the filtered words and Clear filters",
    async (_label, label, value) => {
      api.getRewardHistory.mockResolvedValue({
        data: [],
        meta: { total: 0, page: 1, limit: 25, totalPages: 0 },
      });
      renderList();
      expect(await screen.findByText("Nothing yet")).toBeTruthy();
      const user = userEvent.setup();
      if (label === "Status") {
        await user.click(screen.getByRole("button", { name: /More filters/ }));
      }
      if (label) {
        await user.selectOptions(screen.getByLabelText(label), value);
      } else {
        await user.type(
          screen.getByPlaceholderText("Member, member ID, reason or reference"),
          value,
        );
      }
      expect(
        await screen.findByText("No rewards match these filters"),
      ).toBeTruthy();
      expect(screen.queryByText("Nothing yet")).toBeNull();
      expect(
        screen.getByRole("button", { name: "Clear filters" }),
      ).toBeTruthy();
    },
  );

  it("Show on page 1 reads page 1 again at the size picked (#5707)", async () => {
    api.getRewardHistory.mockResolvedValue({
      data: [ROW],
      meta: { total: 80, page: 1, limit: 25, totalPages: 4 },
    });
    renderList();
    await screen.findByText("mina.k");
    expect(api.getRewardHistory.mock.calls.at(-1)?.[0]).toEqual({
      page: 1,
      limit: 25,
    });
    chooseShow(pagerNav("Given rewards pages"), 50);
    await waitFor(() =>
      expect(api.getRewardHistory.mock.calls.at(-1)?.[0]).toEqual({
        page: 1,
        limit: 50,
      }),
    );
  });

  it("Show from page 2 reads page 1 at the size picked, never a page past the end (#5812 review r3, L6)", async () => {
    api.getRewardHistory.mockResolvedValue({
      data: [ROW],
      meta: { total: 80, page: 1, limit: 25, totalPages: 4 },
    });
    renderList();
    await screen.findByText("mina.k");
    fireEvent.click(
      within(pagerNav("Given rewards pages")).getByRole("button", {
        name: "Next",
      }),
    );
    await waitFor(() =>
      expect(api.getRewardHistory.mock.calls.at(-1)?.[0]).toEqual({
        page: 2,
        limit: 25,
      }),
    );
    chooseShow(pagerNav("Given rewards pages"), 50);
    await waitFor(() =>
      expect(api.getRewardHistory.mock.calls.at(-1)?.[0]).toEqual({
        page: 1,
        limit: 50,
      }),
    );
    expect(api.getRewardHistory).not.toHaveBeenCalledWith({
      page: 2,
      limit: 50,
    });
  });

  // The list keeps the last answer while the next loads. A size picked while
  // filtered means the unfiltered list at that size was never read, so after
  // Clear filters the last answer is the filtered, empty one: it is not this
  // list's, and the page waits instead of saying Nothing yet (#5812 review
  // r3, M1).
  it("Clear filters after a size picked while filtered > loading while the unfiltered read is out, never Nothing yet (#5812 review r3, M1)", async () => {
    let answer: (value: unknown) => void = () => {};
    api.getRewardHistory.mockImplementation(
      (query: { kind?: string; given_by?: string; limit: number }) => {
        if (query.given_by) {
          return Promise.resolve({
            data: [],
            meta: { total: 0, page: 1, limit: query.limit, totalPages: 0 },
          });
        }
        if (!query.kind && query.limit === 50) {
          return new Promise((resolve) => {
            answer = resolve;
          });
        }
        return Promise.resolve({
          data: [ROW],
          meta: { total: 80, page: 1, limit: query.limit, totalPages: 4 },
        });
      },
    );
    const user = userEvent.setup();
    renderList();
    await screen.findByText("mina.k");
    await user.selectOptions(screen.getByLabelText("Type"), "prize");
    await waitFor(() =>
      expect(api.getRewardHistory.mock.calls.at(-1)?.[0]).toMatchObject({
        kind: "prize",
      }),
    );
    await screen.findByText("mina.k");
    chooseShow(pagerNav("Given rewards pages"), 50);
    await waitFor(() =>
      expect(api.getRewardHistory.mock.calls.at(-1)?.[0]).toMatchObject({
        kind: "prize",
        limit: 50,
      }),
    );
    await user.selectOptions(screen.getByLabelText("Given by"), ADMIN_A);
    expect(
      await screen.findByText("No rewards match these filters"),
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    await waitFor(() =>
      expect(api.getRewardHistory.mock.calls.at(-1)?.[0]).toEqual({
        page: 1,
        limit: 50,
      }),
    );
    expect(screen.queryByText("Nothing yet")).toBeNull();
    expect(screen.queryByText("No rewards match these filters")).toBeNull();
    expect(screen.getByText("Loading given rewards")).toBeTruthy();
    expect(document.activeElement).not.toBe(document.body);
    await act(async () =>
      answer({
        data: [ROW],
        meta: { total: 80, page: 1, limit: 50, totalPages: 2 },
      }),
    );
    expect(
      await screen.findByRole("table", { name: "Given rewards" }),
    ).toBeTruthy();
  });

  it("Clear filters puts every filter back, the Status under More filters too, and reads the unfiltered list (#5707)", async () => {
    renderList();
    await screen.findByText("mina.k");
    const unfiltered = api.getRewardHistory.mock.calls.at(-1)?.[0];
    api.getRewardHistory.mockResolvedValue({
      data: [],
      meta: { total: 0, page: 1, limit: 25, totalPages: 0 },
    });
    const user = userEvent.setup();
    await user.selectOptions(screen.getByLabelText("Type"), "prize");
    await user.selectOptions(screen.getByLabelText("Given by"), ADMIN_A);
    await user.selectOptions(screen.getByLabelText("Date"), "7d");
    await user.click(screen.getByRole("button", { name: /More filters/ }));
    await user.selectOptions(screen.getByLabelText("Status"), "scheduled");
    await user.type(
      screen.getByPlaceholderText("Member, member ID, reason or reference"),
      "TICKET-42",
    );
    expect(
      await screen.findByText("No rewards match these filters"),
    ).toBeTruthy();
    await waitFor(() =>
      expect(api.getRewardHistory.mock.calls.at(-1)?.[0]).toMatchObject({
        q: "TICKET-42",
      }),
    );

    api.getRewardHistory.mockResolvedValue({
      data: [ROW],
      meta: { total: 1, page: 1, limit: 25, totalPages: 1 },
    });
    const readsBefore = api.getRewardHistory.mock.calls.length;
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(await screen.findByText("mina.k")).toBeTruthy();
    // No read after the click carries a filter, not even for a typing pause.
    await new Promise((resolve) => setTimeout(resolve, 400));
    for (const [query] of api.getRewardHistory.mock.calls.slice(readsBefore)) {
      expect(query).toEqual({ page: 1, limit: 25 });
    }
    expect(screen.getByLabelText("Type")).toHaveValue("");
    expect(screen.getByLabelText("Given by")).toHaveValue("");
    expect(screen.getByLabelText("Date")).toHaveValue("");
    expect(
      screen.getByPlaceholderText("Member, member ID, reason or reference"),
    ).toHaveValue("");
    expect(screen.getByLabelText("Status")).toHaveValue("given");
    // Back on the unfiltered list's own key: its first answer, with no filter.
    await waitFor(() =>
      expect(screen.queryByText("No rewards match these filters")).toBeNull(),
    );
    expect(screen.getByText("mina.k")).toBeTruthy();
    expect(unfiltered).toEqual({ page: 1, limit: 25 });
    expect(document.activeElement).not.toBe(document.body);
  });
});

describe("GivenRewards: a member is shown by username (D3, #3667)", () => {
  it("the Member cell is the username over the ID, with Copy user ID of the username", async () => {
    renderList();
    const table = await screen.findByRole("table", { name: "Given rewards" });
    expect(within(table).getByText("mina.k")).toBeTruthy();
    expect(within(table).getAllByText(MEMBER)).toHaveLength(1);
    expect(
      within(table).getByRole("button", { name: "Copy user ID of mina.k" }),
    ).toBeTruthy();
  });

  it("a member with no username: the user ID once, with Copy user ID", async () => {
    api.getRewardHistory.mockResolvedValue({
      data: [{ ...ROW, username: "  " }],
      meta: { total: 1, page: 1, limit: 20, totalPages: 1 },
    });
    renderList();
    const table = await screen.findByRole("table", { name: "Given rewards" });
    expect(within(table).getAllByText(MEMBER)).toHaveLength(1);
    expect(
      within(table).getByRole("button", { name: "Copy user ID" }),
    ).toBeTruthy();
    expect(
      within(table).queryByRole("button", { name: /^Copy (member|user) ID ./ }),
    ).toBeNull();
  });
});

type User = ReturnType<typeof userEvent.setup>;

const SCHEDULED_ID = "665f0c0ffee0e00000000001";
const LATER_ID = "665f0c0ffee0e00000000002";
const ACTOR_WORDS =
  "The signed-in admin changed after this reward was reviewed. Review it again before submitting.";
const SESSION_CHANGED =
  "The signed-in admin changed, so the cancel dialog closed. Check this reward's state in Given rewards, and press Cancel again if it is still scheduled.";

/** A later payout waiting to be paid, as `GET /admin/rewards?status=scheduled` sends it. */
const PAYOUT = {
  given_at: null,
  user_id: "665f0c0ffee00000000000a1",
  username: "somchai.k",
  reward_kind: "giveaway" as const,
  amount: 30,
  currency: "THB",
  reason: "Quiz winner",
  reference: "Campaign LINE-1014",
  given_by: "nok.s",
  source: "scheduled_reward" as const,
  source_id: SCHEDULED_ID,
  status: "scheduled" as const,
  scheduled_id: SCHEDULED_ID,
  pay_at: "2026-11-20T12:00:00.000Z",
};

/** [who, role, apiRole, head office, sees Cancel] */
const CANCEL_ROLES: ReadonlyArray<[string, string, string, boolean, boolean]> =
  [
    ["a viewer", "viewer", "viewer", true, false],
    ["an Admin (approver)", "admin", "approver", true, false],
    ["a country-scoped Super Admin", "super_admin", "superadmin", false, false],
    ["a head-office Super Admin", "super_admin", "superadmin", true, true],
    ["a head-office Accountant", "accountant", "accountant", true, true],
  ];

function listOf(rows: readonly object[]) {
  return {
    data: rows,
    meta: { total: rows.length, page: 1, limit: 20, totalPages: 1 },
  };
}

/** A refusal as the axios client rejects it: the response. */
function refusedCancel(words: string, status: number, code?: string) {
  return {
    status,
    data: { statusCode: status, message: words, ...(code ? { code } : {}) },
  };
}

/** Opens the cancel dialog on somchai.k's payout and types the reason. */
async function cancelDialog(user: User, reason = "Wrong member") {
  const table = await screen.findByRole("table", { name: "Given rewards" });
  await user.click(
    await within(table).findByRole("button", {
      name: "Cancel the payout to somchai.k",
    }),
  );
  const dialog = screen.getByRole("dialog", {
    name: "Cancel this scheduled reward?",
  });
  if (reason) {
    await user.type(
      within(dialog).getByLabelText(/Why it is cancelled/),
      reason,
    );
  }
  return dialog;
}

describe("GivenRewards: later payouts by status, and cancel (#4373 slice 2b)", () => {
  it("the Status filter starts at Given and sends no status; Scheduled sends status=scheduled and nothing else new", async () => {
    renderList();
    await screen.findByText("mina.k");
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "More filters" }));
    expect(screen.getByLabelText("Status")).toHaveValue("given");
    expect(api.getRewardHistory.mock.calls.at(-1)?.[0]).toEqual({
      page: 1,
      limit: 25,
    });
    await user.selectOptions(screen.getByLabelText("Status"), "scheduled");
    await waitFor(() =>
      expect(api.getRewardHistory.mock.calls.at(-1)?.[0]).toEqual({
        page: 1,
        limit: 25,
        status: "scheduled",
      }),
    );
    expect(screen.getByText(/the next payout first/)).toBeInTheDocument();
  });

  it("keeps the server's order for scheduled payouts, never sorting them, with the payout's time as its Paid date and Scheduled under the amount", async () => {
    // Deliberately not in pay_at order, so a sort in the page would show.
    api.getRewardHistory.mockImplementation(
      async (params?: { status?: string }) =>
        params?.status === "scheduled"
          ? listOf([
              {
                ...PAYOUT,
                source_id: LATER_ID,
                scheduled_id: LATER_ID,
                username: "twin.a",
                pay_at: "2026-11-25T12:00:00.000Z",
              },
              PAYOUT,
            ])
          : listOf([ROW]),
    );
    renderList();
    await screen.findByText("mina.k");
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "More filters" }));
    await user.selectOptions(screen.getByLabelText("Status"), "scheduled");
    const table = await screen.findByRole("table", { name: "Given rewards" });
    await within(table).findByText("twin.a");
    expect(
      within(table)
        .getAllByText(/^(twin\.a|somchai\.k)$/)
        .map((node) => node.textContent),
    ).toEqual(["twin.a", "somchai.k"]);
    expect(within(table).getByText("25/11/2026")).toBeInTheDocument();
    expect(within(table).getByText("20/11/2026")).toBeInTheDocument();
    expect(within(table).getAllByText("Scheduled")).toHaveLength(2);
  });

  it("Status sits behind More filters: the row keeps Type, Given by and Date, the button opens Status, and a status other than given keeps it open", async () => {
    renderList();
    await screen.findByText("mina.k");
    const search = screen.getByRole("search", {
      name: "Search given rewards",
    });
    expect(within(search).getByLabelText("Type")).toBeInTheDocument();
    expect(within(search).getByLabelText("Given by")).toBeInTheDocument();
    expect(within(search).getByLabelText("Date")).toBeInTheDocument();
    expect(screen.queryByLabelText("Status")).toBeNull();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "More filters" }));
    const group = screen.getByRole("group", { name: "More filters" });
    expect(within(group).getByRole("combobox", { name: "Status" })).toHaveValue(
      "given",
    );
    await user.selectOptions(
      within(group).getByRole("combobox", { name: "Status" }),
      "scheduled",
    );
    await user.click(screen.getByRole("button", { name: "More filters" }));
    expect(
      within(screen.getByRole("group", { name: "More filters" })).getByRole(
        "combobox",
        { name: "Status" },
      ),
    ).toHaveValue("scheduled");
  });

  it("shows a cancelled, a not given and a failed payout with its state and why, and offers no Cancel on them", async () => {
    api.getRewardHistory.mockImplementation(async () =>
      listOf([
        {
          ...PAYOUT,
          source_id: "665f0c0ffee00000000003",
          scheduled_id: "665f0c0ffee00000000003",
          status: "cancelled",
          cancelled_at: "2026-11-05T12:00:00.000Z",
          cancelled_by: "krit.n",
          cancel_reason: "Wrong member",
        },
        {
          ...PAYOUT,
          source_id: "665f0c0ffee00000000004",
          scheduled_id: "665f0c0ffee00000000004",
          status: "not_given",
          not_given_code: "wallet_frozen",
        },
        {
          ...PAYOUT,
          source_id: "665f0c0ffee00000000005",
          scheduled_id: "665f0c0ffee00000000005",
          status: "failed",
        },
      ]),
    );
    renderList();
    const table = await screen.findByRole("table", { name: "Given rewards" });
    expect(await within(table).findByText("Cancelled")).toBeInTheDocument();
    expect(
      within(table).getByText(/^Cancelled by krit\.n on .+: Wrong member$/),
    ).toBeInTheDocument();
    expect(within(table).getByText("Not given")).toBeInTheDocument();
    expect(
      within(table).getByText(
        "Not paid at its time: the member's wallet was frozen.",
      ),
    ).toBeInTheDocument();
    expect(within(table).getByText("Failed")).toBeInTheDocument();
    expect(
      within(table).getByText(
        "Not paid after 5 tries. It does not pay by itself.",
      ),
    ).toBeInTheDocument();
    expect(
      within(table).queryByRole("button", { name: /^Cancel the payout/ }),
    ).toBeNull();
  });

  it("a head-office Super Admin cancels a scheduled payout with a reason: one cancel with the actor, done in words that take focus, and the list read again", async () => {
    api.getRewardHistory.mockImplementation(async () => listOf([PAYOUT]));
    writes.cancelScheduledReward.mockResolvedValue({
      ...PAYOUT,
      status: "cancelled",
      cancelled_at: "2026-11-05T12:00:00.000Z",
      cancelled_by: "admin.ad",
      cancel_reason: "Wrong member",
    });
    renderList();
    const user = userEvent.setup();
    const dialog = await cancelDialog(user);
    expect(
      within(dialog).getByText(
        /^This stops the payout of 30\.00 THB to somchai\.k on .+\. No money moves, and it can't be undone here\.$/,
      ),
    ).toBeInTheDocument();
    const reads = api.getRewardHistory.mock.calls.length;
    await user.click(
      within(dialog).getByRole("button", { name: "Cancel the payout" }),
    );
    const done = await screen.findByText(
      /^Cancelled by you: the payout of 30\.00 THB to somchai\.k on .+ will not be paid\. No money moved\.$/,
    );
    expect(document.activeElement).toBe(done);
    expect(writes.cancelScheduledReward).toHaveBeenCalledTimes(1);
    expect(writes.cancelScheduledReward).toHaveBeenCalledWith(
      SCHEDULED_ID,
      "Wrong member",
      "admin-1",
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() =>
      expect(api.getRewardHistory.mock.calls.length).toBeGreaterThan(reads),
    );
  });

  it("two presses of Cancel the payout before a re-render send one cancel", async () => {
    api.getRewardHistory.mockImplementation(async () => listOf([PAYOUT]));
    writes.cancelScheduledReward.mockResolvedValue({
      ...PAYOUT,
      status: "cancelled",
    });
    renderList();
    const user = userEvent.setup();
    const dialog = await cancelDialog(user);
    const confirm = within(dialog).getByRole("button", {
      name: "Cancel the payout",
    });
    // One act: both clicks land before React re-renders the button as busy,
    // so only the ref set in the handler can stop the second cancel.
    act(() => {
      fireEvent.click(confirm);
      fireEvent.click(confirm);
    });
    expect(await screen.findByText(/^Cancelled by you:/)).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(writes.cancelScheduledReward).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      "REWARD_ALREADY_PAID",
      "This reward was already paid, so it cannot be cancelled.",
    ],
    [
      "REWARD_NOT_SCHEDULED",
      "This reward is no longer waiting to be paid, so it cannot be cancelled.",
    ],
  ])(
    "a 409 %s closes the dialog, shows the server's words in an alert that takes focus, and reads the list again",
    async (code, words) => {
      api.getRewardHistory.mockImplementation(async () => listOf([PAYOUT]));
      writes.cancelScheduledReward.mockRejectedValue(
        refusedCancel(words, 409, code),
      );
      renderList();
      const user = userEvent.setup();
      const dialog = await cancelDialog(user);
      const reads = api.getRewardHistory.mock.calls.length;
      await user.click(
        within(dialog).getByRole("button", { name: "Cancel the payout" }),
      );
      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent(words);
      expect(document.activeElement).toBe(alert);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByText(/^Cancelled by you:/)).toBeNull();
      await waitFor(() =>
        expect(api.getRewardHistory.mock.calls.length).toBeGreaterThan(reads),
      );
    },
  );

  it.each(CANCEL_ROLES)(
    "%s (%s, %s, head office %s) sees Cancel on a scheduled payout: %s",
    async (_name, role, apiRole, isHq, sees) => {
      perms.role = role;
      perms.apiRole = apiRole;
      perms.isHq = isHq;
      api.getRewardHistory.mockImplementation(async () => listOf([PAYOUT]));
      renderList();
      const table = await screen.findByRole("table", { name: "Given rewards" });
      expect(await within(table).findByText("Scheduled")).toBeInTheDocument();
      expect(
        within(table).queryByRole("button", { name: /^Cancel the payout/ }) !==
          null,
      ).toBe(sees);
    },
  );

  it("with Status Scheduled and This month, the request runs to the end of the month's last day, so a payout due later this month is kept (2b-2 review, LOW-1)", async () => {
    const user = userEvent.setup();
    renderList();
    await user.click(
      await screen.findByRole("button", { name: "More filters" }),
    );
    await user.selectOptions(screen.getByLabelText("Status"), "scheduled");
    await user.selectOptions(screen.getByLabelText("Date"), "month");
    const now = new Date();
    await waitFor(() => {
      const last = api.getRewardHistory.mock.calls.at(-1)?.[0];
      expect(last?.status).toBe("scheduled");
      expect(last?.to).toBe(
        new Date(
          now.getFullYear(),
          now.getMonth() + 1,
          0,
          23,
          59,
          59,
          999,
        ).toISOString(),
      );
    });
  });

  it.each([
    [
      "a 404",
      () => refusedCancel("Scheduled reward not found.", 404),
      "Scheduled reward not found.",
    ],
    [
      "a 403",
      () => refusedCancel("Minting stays HQ-only.", 403),
      "Minting stays HQ-only.",
    ],
    [
      "a 409 ADMIN_ACTOR_PRECONDITION_FAILED",
      () => refusedCancel(ACTOR_WORDS, 409, "ADMIN_ACTOR_PRECONDITION_FAILED"),
      ACTOR_WORDS,
    ],
    [
      "no answer",
      () => new Error("Couldn't reach the server."),
      "Couldn't reach the server.",
    ],
  ])(
    "%s keeps the dialog open with the words, never says cancelled, and reads the list again (2b-2 review, LOW-2)",
    async (_name, error, words) => {
      api.getRewardHistory.mockImplementation(async () => listOf([PAYOUT]));
      writes.cancelScheduledReward.mockRejectedValue(error());
      renderList();
      const user = userEvent.setup();
      const dialog = await cancelDialog(user);
      const reads = api.getRewardHistory.mock.calls.length;
      await user.click(
        within(dialog).getByRole("button", { name: "Cancel the payout" }),
      );
      // #5377 (INFO 2): the server's words, not only an alert.
      expect(await within(dialog).findByRole("alert")).toHaveTextContent(words);
      expect(screen.getByRole("dialog")).toBeInTheDocument();
      expect(screen.queryByText(/^Cancelled by you:/)).toBeNull();
      await waitFor(() =>
        expect(api.getRewardHistory.mock.calls.length).toBeGreaterThan(reads),
      );
    },
  );

  it("a session that changes to another admin while the dialog is open closes it, so its send button is gone, and says why (2b-2 review, LOW-3)", async () => {
    api.getRewardHistory.mockImplementation(async () => listOf([PAYOUT]));
    const client = makeTestQueryClient();
    const view = render(
      <QueryClientProvider client={client}>
        <GivenRewards />
      </QueryClientProvider>,
    );
    const user = userEvent.setup();
    const dialog = await cancelDialog(user);
    const confirm = within(dialog).getByRole("button", {
      name: "Cancel the payout",
    });
    auth.id = "admin-2";
    // ConfirmDialog keeps the reason in its own state, so typing never
    // re-renders the page: re-render it with the same client, as a session
    // change does in the app.
    view.rerender(
      <QueryClientProvider client={client}>
        <GivenRewards />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // #5377 (INFO 2, money review): the button that would send is gone for
    // the new admin; it is not pressed, since a closed ConfirmDialog renders
    // nothing and a press on it could never fail.
    expect(confirm).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Cancel the payout" }),
    ).toBeNull();
    // #5377 (INFO 1): the page says why the dialog went away.
    expect(screen.getByRole("alert")).toHaveTextContent(SESSION_CHANGED);
    expect(writes.cancelScheduledReward).not.toHaveBeenCalled();
  });

  it("a session that changes while a cancel is in flight closes the dialog with the page's words, and a refusal that comes after shows the server's words (#5377 INFO 1)", async () => {
    api.getRewardHistory.mockImplementation(async () => listOf([PAYOUT]));
    let refuse: (error: unknown) => void = () => undefined;
    writes.cancelScheduledReward.mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          refuse = reject;
        }),
    );
    const client = makeTestQueryClient();
    const view = render(
      <QueryClientProvider client={client}>
        <GivenRewards />
      </QueryClientProvider>,
    );
    const user = userEvent.setup();
    const dialog = await cancelDialog(user);
    await user.click(
      within(dialog).getByRole("button", { name: "Cancel the payout" }),
    );
    await waitFor(() =>
      expect(writes.cancelScheduledReward).toHaveBeenCalledTimes(1),
    );
    auth.id = "admin-2";
    view.rerender(
      <QueryClientProvider client={client}>
        <GivenRewards />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const closed = screen.getByRole("alert");
    expect(closed).toHaveTextContent(SESSION_CHANGED);
    expect(document.activeElement).toBe(closed);

    await act(async () => {
      refuse(
        refusedCancel(ACTOR_WORDS, 409, "ADMIN_ACTOR_PRECONDITION_FAILED"),
      );
    });
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(ACTOR_WORDS),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText(/^Cancelled by you:/)).toBeNull();
    expect(writes.cancelScheduledReward).toHaveBeenCalledTimes(1);
  });

  it("a cancel that succeeds after the session changed says it was done, and the page's session words go (#5377 INFO 1)", async () => {
    api.getRewardHistory.mockImplementation(async () => listOf([PAYOUT]));
    let answer: (value: unknown) => void = () => undefined;
    writes.cancelScheduledReward.mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    const client = makeTestQueryClient();
    const view = render(
      <QueryClientProvider client={client}>
        <GivenRewards />
      </QueryClientProvider>,
    );
    const user = userEvent.setup();
    const dialog = await cancelDialog(user);
    await user.click(
      within(dialog).getByRole("button", { name: "Cancel the payout" }),
    );
    await waitFor(() =>
      expect(writes.cancelScheduledReward).toHaveBeenCalledTimes(1),
    );
    auth.id = "admin-2";
    view.rerender(
      <QueryClientProvider client={client}>
        <GivenRewards />
      </QueryClientProvider>,
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(SESSION_CHANGED);

    await act(async () => {
      answer({ ...PAYOUT, status: "cancelled" });
    });
    expect(await screen.findByText(/^Cancelled by you:/)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("Last 7 days is read from the clock when the list is read, so a Refresh after midnight keeps today's rewards (#5377 INFO 4)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date(2026, 10, 4, 23, 59, 0));
      const user = userEvent.setup();
      renderList();
      await screen.findByText("mina.k");
      await user.selectOptions(screen.getByLabelText("Date"), "7d");
      await waitFor(() =>
        expect(api.getRewardHistory.mock.calls.at(-1)?.[0]).toMatchObject({
          from: new Date(2026, 9, 29).toISOString(),
          to: new Date(new Date(2026, 10, 5).getTime() - 1).toISOString(),
        }),
      );
      const reads = api.getRewardHistory.mock.calls.length;

      vi.setSystemTime(new Date(2026, 10, 5, 0, 1, 0));
      await user.click(screen.getByRole("button", { name: "Refresh" }));
      await waitFor(() =>
        expect(api.getRewardHistory.mock.calls.length).toBeGreaterThan(reads),
      );
      const after = api.getRewardHistory.mock.calls.at(-1)?.[0];
      expect(after).toMatchObject({
        from: new Date(2026, 9, 30).toISOString(),
        to: new Date(new Date(2026, 10, 6).getTime() - 1).toISOString(),
      });
      expect(Date.parse(after.to)).toBeGreaterThan(Date.now());
    } finally {
      vi.useRealTimers();
    }
  });

  it("choosing Given after Scheduled keeps More filters open and the Status select focused (2b-2 review, LOW-4)", async () => {
    const user = userEvent.setup();
    renderList();
    await user.click(
      await screen.findByRole("button", { name: "More filters" }),
    );
    await user.selectOptions(screen.getByLabelText("Status"), "scheduled");
    await user.click(screen.getByRole("button", { name: "More filters" }));
    await user.selectOptions(screen.getByLabelText("Status"), "given");
    expect(screen.getByLabelText("Status")).toHaveFocus();
  });

  it("a reason over 200 characters is refused in words before anything is sent", async () => {
    api.getRewardHistory.mockImplementation(async () => listOf([PAYOUT]));
    renderList();
    const user = userEvent.setup();
    const dialog = await cancelDialog(user, "");
    fireEvent.change(within(dialog).getByLabelText(/Why it is cancelled/), {
      target: { value: "x".repeat(201) },
    });
    await user.click(
      within(dialog).getByRole("button", { name: "Cancel the payout" }),
    );
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "A reason is 1 to 200 characters.",
    );
    expect(writes.cancelScheduledReward).not.toHaveBeenCalled();
  });

  it("a 200 that does not show this payout cancelled is never shown as done: the words say so, and the list is read again", async () => {
    api.getRewardHistory.mockImplementation(async () => listOf([PAYOUT]));
    writes.cancelScheduledReward.mockResolvedValue({
      ...PAYOUT,
      status: "scheduled",
    });
    renderList();
    const user = userEvent.setup();
    const dialog = await cancelDialog(user);
    const reads = api.getRewardHistory.mock.calls.length;
    await user.click(
      within(dialog).getByRole("button", { name: "Cancel the payout" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The server's answer did not confirm the cancel.",
    );
    expect(screen.queryByText(/^Cancelled by you:/)).toBeNull();
    await waitFor(() =>
      expect(api.getRewardHistory.mock.calls.length).toBeGreaterThan(reads),
    );
  });
});

describe("GivenRewards: stacked cards below 768px (#5707 S12)", () => {
  afterEach(unstubPhoneWidth);

  it("at 390px > each reward is a card headed by its member and reference ID, with paid date, member, amount and reason as its facts, and Cancel in the action group of the scheduled one only, and no table", async () => {
    stubPhoneWidth(390);
    api.getRewardHistory.mockResolvedValue(listOf([ROW, PAYOUT]));
    const { container } = renderList();
    await screen.findByRole("list", { name: "Given rewards" });
    expect(screen.queryByRole("table")).toBeNull();
    expect(cardHeadings(container, "Given rewards")).toEqual([
      "Reward to mina.k, conv_1",
      `Reward to somchai.k, ${SCHEDULED_ID}`,
    ]);
    const given = cardParts(
      cardNamed(container, "Given rewards", "Reward to mina.k, conv_1"),
    );
    // Under the list's h2 title.
    expect(given.level).toBe(3);
    expect(given.status).toBeNull();
    expect(given.facts).toEqual(["Paid date", "Member", "Amount", "Reason"]);
    expect(given.more).not.toContain("Reason");
    // A reward already given has nothing to cancel: no action group.
    expect(given.actions).toBeNull();
    const scheduled = cardParts(
      cardNamed(
        container,
        "Given rewards",
        `Reward to somchai.k, ${SCHEDULED_ID}`,
      ),
    );
    expect(scheduled.facts).toEqual([
      "Paid date",
      "Member",
      "Amount",
      "Reason",
    ]);
    expect(scheduled.action("Cancel the payout to somchai.k")).toBeTruthy();
  });

  it("at 390px > with nothing to cancel the card has no action and the list still draws", async () => {
    stubPhoneWidth(390);
    renderList();
    const list = await screen.findByRole("list", { name: "Given rewards" });
    expect(within(list).queryByRole("button", { name: /^Cancel/ })).toBeNull();
  });

  it("at 1280px > the table, not cards", async () => {
    stubPhoneWidth(1280);
    renderList();
    expect(
      await screen.findByRole("table", { name: "Given rewards" }),
    ).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Given rewards" })).toBeNull();
  });
});
