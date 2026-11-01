// @vitest-environment happy-dom
/**
 * Page 61 · Winners (#4251): boards 1A to 1E, who may pay a prize, and the
 * credit's request.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  ADMIN_V2_QUEST_PRIZE_HOLDER_CHANGED_MESSAGE,
  ADMIN_V2_QUEST_PRIZE_SETTLING_MESSAGE,
} from "@gogocash/contracts";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  fetchAdminQuests: vi.fn(),
  fetchQuestLeaderboard: vi.fn(),
  post: vi.fn(),
}));

const who = vi.hoisted(() => ({
  role: "super_admin",
  apiRole: "superadmin",
  email: "admin@gogocash.co",
}));

vi.mock("@/lib/query/questQueries", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/query/questQueries")
  >("@/lib/query/questQueries");
  return {
    ...actual,
    fetchAdminQuests: api.fetchAdminQuests,
    fetchQuestLeaderboard: api.fetchQuestLeaderboard,
  };
});

vi.mock("@/lib/axios/client", () => ({
  default: { post: api.post, get: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    role: who.role,
    apiRole: who.apiRole,
    can: () => true,
  }),
}));

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    status: "authenticated",
    data: { user: { id: "a1", email: who.email, role: who.role } },
  }),
}));

import { formatDateTimeLine } from "../format";
import QuestWinnersPage from "./QuestWinnersPage";
import {
  FIXTURE_FINAL_FIXED_AT,
  FIXTURE_FINAL_QUEST,
  FIXTURE_NOW_MS,
  FIXTURE_ROWS,
  FIXTURE_SETTLING_LOCKS_AT,
  FIXTURE_SETTLING_QUEST,
  leaderboardFor,
} from "./questWinnersFixtures";

function refusal(status: number, message: string) {
  return Object.assign(new Error(message), {
    response: { status, data: { statusCode: status, message } },
  });
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <QuestWinnersPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  who.role = "super_admin";
  who.apiRole = "superadmin";
  who.email = "admin@gogocash.co";
  vi.spyOn(Date, "now").mockReturnValue(FIXTURE_NOW_MS);
  api.fetchAdminQuests.mockResolvedValue([FIXTURE_FINAL_QUEST]);
  api.fetchQuestLeaderboard.mockResolvedValue(
    leaderboardFor(FIXTURE_FINAL_QUEST),
  );
  api.post.mockResolvedValue({ data: { _id: "conv1", conversion_id: 9002 } });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  api.fetchAdminQuests.mockReset();
  api.fetchQuestLeaderboard.mockReset();
  api.post.mockReset();
});

async function table() {
  return screen.findByRole("table", { name: "Winners" });
}

function rowFor(tableEl: HTMLElement, name: string): HTMLElement {
  const row = within(tableEl)
    .getAllByRole("row")
    .find((tr) => within(tr).queryByText(name));
  if (!row) throw new Error(`No row for ${name}`);
  return row;
}

describe("1A Winners", () => {
  it("shows the picker, the green line with the time the order was fixed, and every column", async () => {
    renderPage();
    const tableEl = await table();

    expect(
      screen.getByRole("heading", { level: 1, name: "Winners" }),
    ).toBeTruthy();
    expect(
      (screen.getByRole("combobox", { name: "Quest" }) as HTMLSelectElement)
        .value,
    ).toBe("q_sep_2026");
    expect(
      screen.getByText(
        `Final: safe to announce. The order was fixed on ${formatDateTimeLine(FIXTURE_FINAL_FIXED_AT)}.`,
      ),
    ).toBeTruthy();

    const krit = rowFor(tableEl, "Krit");
    expect(within(krit).getByText("2")).toBeTruthy();
    expect(within(krit).getByText("krit@example.com")).toBeTruthy();
    expect(
      within(krit).getByRole("button", { name: "Copy email of Krit" }),
    ).toBeTruthy();
    expect(within(krit).getByText("2,000")).toBeTruthy();
    expect(
      within(krit).getByText("Quest 150 · Referral 0 · Social 25"),
    ).toBeTruthy();
    expect(within(krit).getByText("800.00 THB")).toBeTruthy();
    expect(within(krit).getByText("Unpaid")).toBeTruthy();
    expect(
      within(krit).getByRole("button", {
        name: "Pay into wallet for rank 2, Krit",
      }),
    ).toBeTruthy();

    const ploy = rowFor(tableEl, "Ploy");
    expect(within(ploy).getByText("Paid")).toBeTruthy();
    expect(
      within(ploy).queryByRole("button", { name: /Pay into wallet/ }),
    ).toBeNull();

    const bee = rowFor(tableEl, "Bee");
    expect(within(bee).getByText("No prize")).toBeTruthy();
    expect(
      within(bee).queryByRole("button", { name: /Pay into wallet/ }),
    ).toBeNull();
  });

  it("copies every winner email in rank order, once the round is final", async () => {
    const user = userEvent.setup();
    renderPage();
    await table();

    await user.click(
      screen.getByRole("button", { name: "Copy all winner emails" }),
    );

    // user-event puts its own clipboard on navigator; read it back.
    expect(await navigator.clipboard.readText()).toBe(
      "ploy@example.com, krit@example.com, nok@example.com, arm@example.com, mew@example.com",
    );
    expect(await screen.findByText("Copied 5 winner emails.")).toBeTruthy();
  });

  it("pages the list, 10 rows first", async () => {
    const user = userEvent.setup();
    const many = Array.from({ length: 12 }, (_, index) => ({
      ...FIXTURE_ROWS[5],
      rank: index + 1,
      user_id: `65a00000000000000000aa${String(index).padStart(2, "0")}`,
      username: `Member ${index + 1}`,
    }));
    api.fetchQuestLeaderboard.mockResolvedValue(
      leaderboardFor(FIXTURE_FINAL_QUEST, many),
    );
    renderPage();
    const tableEl = await table();

    expect(screen.getByText("Showing 1 to 10 of 12 results")).toBeTruthy();
    expect(within(tableEl).queryByText("Member 11")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Next" }));
    expect(within(await table()).getByText("Member 11")).toBeTruthy();
  });

  it("given a list from another round's dates > then emails and Pay into wallet stay off", async () => {
    api.fetchQuestLeaderboard.mockResolvedValue({
      ...leaderboardFor(FIXTURE_FINAL_QUEST),
      data_source: "latest_available",
      source_start_date: "2026-08-01",
      source_end_date: "2026-08-31",
    });
    renderPage();
    await table();

    expect(
      screen.getByText(
        "No points in this round's own dates, so this list is from 01/08/2026 to 31/08/2026. Emails and Pay into wallet stay off.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("krit@example.com")).toBeNull();
    expect(
      screen.queryByRole("button", { name: /Pay into wallet/ }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Copy all winner emails" }),
    ).toBeNull();
  });
});

describe("1B Not final yet", () => {
  beforeEach(() => {
    api.fetchAdminQuests.mockResolvedValue([FIXTURE_SETTLING_QUEST]);
    api.fetchQuestLeaderboard.mockResolvedValue(
      leaderboardFor(FIXTURE_SETTLING_QUEST),
    );
  });

  it("hides the emails and says, in amber, when the order locks", async () => {
    renderPage();
    const tableEl = await table();

    expect(
      screen.getByText(
        `Not final yet: the order locks on ${formatDateTimeLine(FIXTURE_SETTLING_LOCKS_AT)}. Emails stay hidden until then.`,
      ),
    ).toBeTruthy();
    expect(within(tableEl).queryByText("krit@example.com")).toBeNull();
    expect(within(tableEl).getAllByText("Hidden until final")).toHaveLength(6);
    expect(
      screen.queryByRole("button", { name: "Copy all winner emails" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: /Copy email of/ })).toBeNull();
    // Names and points stay: watching the race is useful.
    expect(within(tableEl).getByText("Krit")).toBeTruthy();
  });

  it("offers no Pay into wallet, even to a Super Admin", async () => {
    renderPage();
    await table();
    expect(
      screen.queryByRole("button", { name: /Pay into wallet/ }),
    ).toBeNull();
  });
});

describe("1C Pay a prize into the wallet", () => {
  async function openPanel(user: ReturnType<typeof userEvent.setup>) {
    renderPage();
    await table();
    await user.click(
      screen.getByRole("button", { name: "Pay into wallet for rank 2, Krit" }),
    );
    return screen.getByRole("dialog", { name: "Pay a prize into the wallet" });
  }

  it("draws the prize, the reason box greyed Waiting on the server, and pays with the classic key and the admin header", async () => {
    const user = userEvent.setup();
    const panel = await openPanel(user);

    expect(within(panel).getByText("GGQ September 2026")).toBeTruthy();
    expect(within(panel).getByText("800.00 THB")).toBeTruthy();
    expect(within(panel).getByText("Waiting on the server")).toBeTruthy();
    const reason = within(panel).getByLabelText(/Reason/, {
      selector: "textarea",
    }) as HTMLTextAreaElement;
    expect(reason.disabled).toBe(true);
    expect(reason.closest("[inert]")).not.toBeNull();

    const pay = within(panel).getByRole("button", {
      name: "Pay 800.00 THB into the wallet",
    }) as HTMLButtonElement;
    expect(pay.disabled).toBe(true);
    await user.click(
      within(panel).getByRole("checkbox", {
        name: "I checked that Krit holds rank 2 and the prize is 800.00 THB",
      }),
    );
    await user.click(pay);

    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1));
    const [path, body, config] = api.post.mock.calls[0];
    expect(path).toBe("/withdraw/distribute-quest-rank");
    expect(body).toEqual({
      quest_id: "q_sep_2026",
      rank: 2,
      user: FIXTURE_ROWS[1].user_id,
      expected_amount: 800,
      expected_currency: "THB",
    });
    expect(body).not.toHaveProperty("reason");
    expect(config).toEqual({
      headers: {
        "Idempotency-Key": `legacy:quest:q_sep_2026:rank:2:user:${FIXTURE_ROWS[1].user_id}`,
        "X-Expected-Admin-Id": "a1",
      },
    });

    expect(
      await screen.findByText("Paid 800.00 THB into Krit's wallet for rank 2."),
    ).toBeTruthy();
    expect(
      screen.queryByRole("dialog", { name: "Pay a prize into the wallet" }),
    ).toBeNull();
    await waitFor(() =>
      expect(api.fetchQuestLeaderboard).toHaveBeenCalledTimes(2),
    );
  });

  it("given the rank changed hands > then the server's words and the list reloads", async () => {
    const user = userEvent.setup();
    api.post.mockRejectedValue(
      refusal(409, ADMIN_V2_QUEST_PRIZE_HOLDER_CHANGED_MESSAGE),
    );
    const panel = await openPanel(user);

    await user.click(within(panel).getByRole("checkbox"));
    await user.click(
      within(panel).getByRole("button", {
        name: "Pay 800.00 THB into the wallet",
      }),
    );

    expect((await within(panel).findByRole("alert")).textContent).toBe(
      ADMIN_V2_QUEST_PRIZE_HOLDER_CHANGED_MESSAGE,
    );
    await waitFor(() =>
      expect(api.fetchQuestLeaderboard).toHaveBeenCalledTimes(2),
    );
  });

  it("given a refusal > then its words, and the tick clears for another go", async () => {
    const user = userEvent.setup();
    api.post.mockRejectedValue(
      refusal(409, ADMIN_V2_QUEST_PRIZE_SETTLING_MESSAGE),
    );
    const panel = await openPanel(user);
    const tick = within(panel).getByRole("checkbox") as HTMLInputElement;

    await user.click(tick);
    await user.click(
      within(panel).getByRole("button", {
        name: "Pay 800.00 THB into the wallet",
      }),
    );

    expect((await within(panel).findByRole("alert")).textContent).toBe(
      ADMIN_V2_QUEST_PRIZE_SETTLING_MESSAGE,
    );
    await waitFor(() => expect(tick.checked).toBe(false));
    expect(tick.disabled).toBe(false);
  });

  it("closes on Escape and hands focus back to the opener", async () => {
    const user = userEvent.setup();
    await openPanel(user);
    await user.keyboard("{Escape}");
    expect(
      screen.queryByRole("dialog", { name: "Pay a prize into the wallet" }),
    ).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Pay into wallet for rank 2, Krit" }),
    );
  });
});

describe("1D Nobody has points yet", () => {
  it("draws the empty block", async () => {
    api.fetchQuestLeaderboard.mockResolvedValue(
      leaderboardFor(FIXTURE_FINAL_QUEST, []),
    );
    renderPage();
    expect(await screen.findByText("Nobody has points yet")).toBeTruthy();
    expect(screen.queryByRole("table", { name: "Winners" })).toBeNull();
  });
});

describe("1E Could not load", () => {
  it("given the winners read fails > then its words and Try again", async () => {
    const user = userEvent.setup();
    api.fetchQuestLeaderboard.mockRejectedValueOnce(
      refusal(500, "Internal server error"),
    );
    renderPage();

    expect(await screen.findByText("Could not load winners")).toBeTruthy();
    expect(screen.getByText("Internal server error")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await table()).toBeTruthy();
  });

  it("given the quest list fails > then Could not load quests", async () => {
    api.fetchAdminQuests.mockRejectedValue(
      refusal(403, "You don't have permission for this action."),
    );
    renderPage();
    expect(await screen.findByText("Could not load quests")).toBeTruthy();
    expect(
      screen.getByText("You don't have permission for this action."),
    ).toBeTruthy();
  });
});

describe("who may pay a prize", () => {
  it.each([
    ["a viewer (analyst@gogocash.co)", "viewer", "viewer"],
    ["an admin", "admin", "approver"],
    ["an editor", "editor", "support"],
  ])(
    "given %s > then the page loads with no Pay into wallet",
    async (_who, role, apiRole) => {
      who.role = role;
      who.apiRole = apiRole;
      who.email = "analyst@gogocash.co";
      renderPage();
      const tableEl = await table();
      expect(within(tableEl).getByText("Krit")).toBeTruthy();
      expect(within(tableEl).getAllByText("Unpaid")).toHaveLength(3);
      expect(
        screen.queryByRole("button", { name: /Pay into wallet/ }),
      ).toBeNull();
    },
  );

  it("given the Accountant > then Pay into wallet on each unpaid prize", async () => {
    who.role = "accountant";
    who.apiRole = "accountant";
    renderPage();
    await table();
    expect(
      screen.getAllByRole("button", { name: /^Pay into wallet for rank/ }),
    ).toHaveLength(3);
  });
});
