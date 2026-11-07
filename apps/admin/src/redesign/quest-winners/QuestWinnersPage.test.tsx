// @vitest-environment happy-dom
/**
 * Page 61 · Winners (#4251): boards 1A to 1E, who may pay a prize, and the
 * credit's request.
 */
import { QueryClientProvider } from "@tanstack/react-query";
import {
  ADMIN_V2_QUEST_PRIZE_ALREADY_PAID_MESSAGE,
  ADMIN_V2_QUEST_PRIZE_CHANGED_MESSAGE,
  ADMIN_V2_QUEST_PRIZE_HOLDER_CHANGED_MESSAGE,
  ADMIN_V2_QUEST_PRIZE_SETTLING_MESSAGE,
} from "@gogocash/contracts";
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
  fetchAdminQuests: vi.fn(),
  fetchQuestLeaderboard: vi.fn(),
  post: vi.fn(),
}));

const who = vi.hoisted(() => ({
  role: "super_admin",
  apiRole: "superadmin",
  email: "admin@gogocash.co",
  isHq: true,
  signedIn: true,
}));

/** The page's clock, moved by hand: `clock.set(ms)` re-renders the page. */
const clock = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const state = {
    nowMs: 0,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    set(next: number) {
      state.nowMs = next;
      for (const listener of listeners) listener();
    },
  };
  return state;
});

vi.mock("@/components/flash-sale/useNowMs", async () => {
  const { useSyncExternalStore } =
    await vi.importActual<typeof import("react")>("react");
  return {
    useNowMs: () => useSyncExternalStore(clock.subscribe, () => clock.nowMs),
  };
});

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
    isHq: who.isHq,
    can: () => true,
  }),
}));

vi.mock("next-auth/react", () => ({
  useSession: () =>
    who.signedIn
      ? {
          status: "authenticated",
          data: { user: { id: "a1", email: who.email, role: who.role } },
        }
      : { status: "unauthenticated", data: null },
}));

import {
  questLeaderboardQueryKey,
  questListQueryKey,
} from "@/lib/query/questQueries";
import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import {
  expectOnCardFace,
  moreDetailsColumns,
  stubViewport,
} from "@/redesign/testing/stackedViewport";
import type { QuestLeaderboardResponse } from "@/types/quest";

import { EMPTY_VALUE, formatDateTimeLine } from "../format";
import QuestWinnersPage from "./QuestWinnersPage";
import {
  FIXTURE_FINAL_FIXED_AT,
  FIXTURE_FINAL_QUEST,
  FIXTURE_NOW_MS,
  FIXTURE_ROWS,
  FIXTURE_SCHEDULED_AT,
  FIXTURE_SCHEDULED_QUEST,
  FIXTURE_SETTLING_LOCKS_AT,
  FIXTURE_SETTLING_QUEST,
  leaderboardFor,
} from "./questWinnersFixtures";

function refusal(status: number, message: string) {
  return Object.assign(new Error(message), {
    response: { status, data: { statusCode: status, message } },
  });
}

/** A promise the test settles by hand, for a request still in flight. */
function pending<T>() {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** `count` members with points and no prize, ranked 1 to `count`. */
function manyRows(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    ...FIXTURE_ROWS[5],
    rank: index + 1,
    user_id: `65a00000000000000000aa${String(index).padStart(2, "0")}`,
    username: `Member ${index + 1}`,
  }));
}

/** August's round, settled: a second quest for the picker. */
const AUGUST_QUEST = {
  ...FIXTURE_FINAL_QUEST,
  _id: "q_aug_2026",
  name: "GGQ August 2026",
  start_date: "2026-08-01T00:00:00+07:00",
  end_date: "2026-08-31T23:59:00+07:00",
};

/** The board with rank 2 (Krit) changed; the other rows as drawn. */
function withKrit(overrides: Partial<(typeof FIXTURE_ROWS)[number]>) {
  return FIXTURE_ROWS.map((row) =>
    row.rank === 2 ? { ...row, ...overrides } : row,
  );
}

const PAY_PANEL = { name: "Pay a prize into the wallet" } as const;
const LIST_CHANGED =
  "The list changed since you opened this prize. Close this panel and pick the row again.";
/** The reason the pay tests give (#4368): without one the tick stays off. */
const PAY_REASON = "Paid by hand after the board fix";

async function giveReason(
  user: ReturnType<typeof userEvent.setup>,
  panel: HTMLElement,
  text = PAY_REASON,
) {
  await user.type(
    within(panel).getByLabelText(/Reason/, { selector: "textarea" }),
    text,
  );
}

function renderPage(client = makeTestQueryClient()) {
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
  who.isHq = true;
  who.signedIn = true;
  vi.spyOn(Date, "now").mockReturnValue(FIXTURE_NOW_MS);
  clock.nowMs = FIXTURE_NOW_MS;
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

/**
 * Moves the wall clock (what a read of the list is stamped with) and the
 * page's 30 s clock together, as time passing does.
 */
function moveClockTo(ms: number) {
  vi.spyOn(Date, "now").mockReturnValue(ms);
  act(() => clock.set(ms));
}

/** The green Notice is announced as a status; the amber one carries the rule look. */
function expectTone(el: HTMLElement, tone: "confirmation" | "rule") {
  if (tone === "confirmation") {
    expect(el.getAttribute("role")).toBe("status");
    expect(el.className.split(" ")).toContain("bg-ggc-accent-tint");
  } else {
    expect(el.getAttribute("role")).toBeNull();
    expect(el.className.split(" ")).toContain("bg-ggc-notice");
  }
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
    expectTone(
      screen.getByText(
        `Final: safe to announce. The order was fixed on ${formatDateTimeLine(FIXTURE_FINAL_FIXED_AT)}.`,
      ),
      "confirmation",
    );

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
    // A rank with no prize reads the dash in the Prize cell, never 0.00 THB.
    expect(within(bee).getByText(EMPTY_VALUE)).toBeTruthy();
    expect(within(bee).queryByText("0.00 THB")).toBeNull();
    expect(
      within(bee).queryByRole("button", { name: /Pay into wallet/ }),
    ).toBeNull();
  });

  it("copies every winner email in rank order, once the round is final", async () => {
    const user = userEvent.setup();
    renderPage();
    await table();

    const copyAll = screen.getByRole("button", {
      name: "Copy all winner emails",
    });
    await user.click(copyAll);

    // user-event puts its own clipboard on navigator; read it back.
    expect(await navigator.clipboard.readText()).toBe(
      "ploy@example.com, krit@example.com, nok@example.com, arm@example.com, mew@example.com",
    );
    expect(await screen.findByText("Copied 5 winner emails.")).toBeTruthy();
    // Only the pay confirmation takes focus; this line leaves it on the button.
    expect(document.activeElement).toBe(copyAll);
  });

  it("given two winners share one address > then Copy all copies it once", async () => {
    const user = userEvent.setup();
    api.fetchQuestLeaderboard.mockResolvedValue(
      leaderboardFor(
        FIXTURE_FINAL_QUEST,
        FIXTURE_ROWS.map((row) =>
          row.rank === 3 ? { ...row, email: "krit@example.com" } : row,
        ),
      ),
    );
    renderPage();
    await table();

    await user.click(
      screen.getByRole("button", { name: "Copy all winner emails" }),
    );

    expect(await navigator.clipboard.readText()).toBe(
      "ploy@example.com, krit@example.com, arm@example.com, mew@example.com",
    );
    expect(await screen.findByText("Copied 4 winner emails.")).toBeTruthy();
  });

  it("given the clipboard refuses > then one line, announced, says to copy each email", async () => {
    const user = userEvent.setup();
    renderPage();
    await table();
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(
      new Error("Write permission denied."),
    );

    await user.click(
      screen.getByRole("button", { name: "Copy all winner emails" }),
    );

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Could not copy the emails. Copy each one from the list.",
    );
  });

  it("pages the list, 25 rows first", async () => {
    const user = userEvent.setup();
    api.fetchQuestLeaderboard.mockResolvedValue(
      leaderboardFor(FIXTURE_FINAL_QUEST, manyRows(30)),
    );
    renderPage();
    const tableEl = await table();

    expect(screen.getByText("Showing 1 to 25 of 30 results")).toBeTruthy();
    expect(within(tableEl).queryByText("Member 26")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Next" }));
    expect(within(await table()).getByText("Member 26")).toBeTruthy();
  });

  it("Show on page 1 draws the rows the size picked says (#5812 review r2, L4)", async () => {
    api.fetchQuestLeaderboard.mockResolvedValue(
      leaderboardFor(FIXTURE_FINAL_QUEST, manyRows(30)),
    );
    renderPage();
    await table();
    const nav = screen.getByRole("navigation", { name: "Winners pages" });
    fireEvent.change(within(nav).getByLabelText("Show"), {
      target: { value: "50" },
    });
    expect(screen.getByText("Showing 1 to 30 of 30 results")).toBeTruthy();
    expect(within(await table()).getByText("Member 26")).toBeTruthy();
    fireEvent.change(within(nav).getByLabelText("Show"), {
      target: { value: "10" },
    });
    expect(screen.getByText("Showing 1 to 10 of 30 results")).toBeTruthy();
    expect(within(await table()).queryByText("Member 11")).toBeNull();
  });

  it("given page 2 of one quest > then another quest opens on page 1", async () => {
    const user = userEvent.setup();
    api.fetchAdminQuests.mockResolvedValue([FIXTURE_FINAL_QUEST, AUGUST_QUEST]);
    api.fetchQuestLeaderboard.mockImplementation(async (id: string) =>
      leaderboardFor(
        id === AUGUST_QUEST._id ? AUGUST_QUEST : FIXTURE_FINAL_QUEST,
        manyRows(30),
      ),
    );
    renderPage();
    await table();
    await user.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByText("Showing 26 to 30 of 30 results")).toBeTruthy();

    await user.selectOptions(
      screen.getByRole("combobox", { name: "Quest" }),
      AUGUST_QUEST._id,
    );

    await waitFor(() =>
      expect(api.fetchQuestLeaderboard).toHaveBeenCalledWith(AUGUST_QUEST._id),
    );
    expect(
      await screen.findByText("Showing 1 to 25 of 30 results"),
    ).toBeTruthy();
  });

  it("given a list from another round's dates > then emails and Pay into wallet stay off", async () => {
    api.fetchQuestLeaderboard.mockResolvedValue({
      ...leaderboardFor(FIXTURE_FINAL_QUEST),
      data_source: "latest_available",
      source_start_date: "2026-08-01",
      source_end_date: "2026-08-31",
    });
    renderPage();
    const tableEl = await table();

    expect(
      screen.getByText(
        "No points in this round's own dates, so this list is from 01/08/2026 to 31/08/2026. Emails and Pay into wallet stay off.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("krit@example.com")).toBeNull();
    // The round is final; the email cells say why they are empty.
    expect(within(tableEl).getAllByText("From another round")).toHaveLength(6);
    expect(within(tableEl).queryByText("Hidden until final")).toBeNull();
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

    expectTone(
      screen.getByText(
        `Not final yet: the order locks on ${formatDateTimeLine(FIXTURE_SETTLING_LOCKS_AT)}. Emails stay hidden until then.`,
      ),
      "rule",
    );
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
  /** Opens Krit's prize and gives the reason, unless `reason` is null. */
  async function openPanel(
    user: ReturnType<typeof userEvent.setup>,
    reason: string | null = PAY_REASON,
  ) {
    renderPage();
    await table();
    await user.click(
      screen.getByRole("button", { name: "Pay into wallet for rank 2, Krit" }),
    );
    const panel = screen.getByRole("dialog", PAY_PANEL);
    if (reason !== null) await giveReason(user, panel, reason);
    return panel;
  }

  it("draws the prize and the reason box, keeps Pay off until a reason is given, and pays with the classic key, the admin header and the trimmed reason (#4368)", async () => {
    const user = userEvent.setup();
    const panel = await openPanel(user, null);

    expect(within(panel).getByText("GGQ September 2026")).toBeTruthy();
    expect(within(panel).getByText(FIXTURE_ROWS[1].user_id)).toBeTruthy();
    expect(
      within(panel).getByRole("button", { name: "Copy user ID of Krit" }),
    ).toBeTruthy();
    expect(within(panel).getByText("800.00 THB")).toBeTruthy();
    expect(within(panel).getByText("Unpaid")).toBeTruthy();
    expect(
      within(panel).getByText(
        "This writes an approved quest conversion into the member's wallet. It cannot be undone from this page.",
      ),
    ).toBeTruthy();
    expect(within(panel).queryByText("Waiting on the server")).toBeNull();
    expect(within(panel).getByText("Saved to Platform activity")).toBeTruthy();
    const reason = within(panel).getByLabelText(/Reason/, {
      selector: "textarea",
    }) as HTMLTextAreaElement;
    expect(reason.disabled).toBe(false);
    expect(reason.closest("[inert]")).toBeNull();

    const tick = within(panel).getByRole("checkbox", {
      name: "I checked that Krit holds rank 2 and the prize is 800.00 THB",
    }) as HTMLInputElement;
    const pay = within(panel).getByRole("button", {
      name: "Pay 800.00 THB into the wallet",
    }) as HTMLButtonElement;
    expect(tick.disabled).toBe(true);
    expect(pay.disabled).toBe(true);
    // Only spaces is no reason.
    await giveReason(user, panel, "   ");
    expect(tick.disabled).toBe(true);
    await giveReason(user, panel, ` ${PAY_REASON} `);
    expect(tick.disabled).toBe(false);
    await user.click(tick);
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
      reason: PAY_REASON,
    });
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

  it("given a reason typed for Krit > then Nok's prize opens with an empty reason and the tick off, so no reason carries over to another winner (#4368)", async () => {
    const user = userEvent.setup();
    const krit = await openPanel(user, "Reason typed for Krit, rank 2");
    await user.click(
      within(krit).getByRole("checkbox", {
        name: "I checked that Krit holds rank 2 and the prize is 800.00 THB",
      }),
    );

    await user.click(
      screen.getByRole("button", { name: "Pay into wallet for rank 3, Nok" }),
    );

    const nok = screen.getByRole("dialog", PAY_PANEL);
    const reason = within(nok).getByLabelText(/Reason/, {
      selector: "textarea",
    }) as HTMLTextAreaElement;
    const tick = within(nok).getByRole("checkbox", {
      name: "I checked that Nok holds rank 3 and the prize is 500.00 THB",
    }) as HTMLInputElement;
    expect(reason.value).toBe("");
    expect(tick.checked).toBe(false);
    expect(tick.disabled).toBe(true);
    expect(
      (
        within(nok).getByRole("button", {
          name: "Pay 500.00 THB into the wallet",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  it("caps the reason at 500 UTF-16 code units, the API's count, and sends an emoji-heavy reason at the limit whole (#4368)", async () => {
    const user = userEvent.setup();
    const panel = await openPanel(user, null);
    const reason = within(panel).getByLabelText(/Reason/, {
      selector: "textarea",
    }) as HTMLTextAreaElement;
    expect(reason.maxLength).toBe(500);

    await user.click(reason);
    await user.paste("\u{1F600}".repeat(251));
    expect(reason.value).toBe("\u{1F600}".repeat(250));
    await user.click(within(panel).getByRole("checkbox"));
    await user.click(
      within(panel).getByRole("button", {
        name: "Pay 800.00 THB into the wallet",
      }),
    );

    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1));
    expect(api.post.mock.calls[0][1]).toMatchObject({
      reason: "\u{1F600}".repeat(250),
    });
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
    // Ticked again once the reloaded list still shows Krit unpaid on rank 2.
    await waitFor(() => expect(tick.disabled).toBe(false));
  });

  it("given a refusal > then Pay stays off while the list reloads, so no second credit goes out on the old list", async () => {
    const user = userEvent.setup();
    api.post.mockRejectedValue(
      refusal(409, ADMIN_V2_QUEST_PRIZE_SETTLING_MESSAGE),
    );
    const panel = await openPanel(user);
    const reload = pending<QuestLeaderboardResponse>();
    api.fetchQuestLeaderboard.mockReturnValueOnce(reload.promise);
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
    await waitFor(() =>
      expect(api.fetchQuestLeaderboard).toHaveBeenCalledTimes(2),
    );

    expect(
      within(panel).getByText("Reading the list again before another go."),
    ).toBeTruthy();
    expect(tick.disabled).toBe(true);
    await user.click(tick);
    expect(tick.checked).toBe(false);
    expect(
      (
        within(panel).getByRole("button", {
          name: "Pay 800.00 THB into the wallet",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(api.post).toHaveBeenCalledTimes(1);

    reload.resolve(leaderboardFor(FIXTURE_FINAL_QUEST));
    await waitFor(() => expect(tick.disabled).toBe(false));
    expect(
      within(panel).queryByText("Reading the list again before another go."),
    ).toBeNull();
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

  it("given a prize of 1234.567 THB > then 1,234.56 THB on screen and the exact prize sent (#3106)", async () => {
    const user = userEvent.setup();
    api.fetchQuestLeaderboard.mockResolvedValue(
      leaderboardFor(FIXTURE_FINAL_QUEST, withKrit({ reward: 1234.567 })),
    );
    const panel = await openPanel(user);

    expect(
      within(rowFor(await table(), "Krit")).getByText("1,234.56 THB"),
    ).toBeTruthy();
    expect(within(panel).getByText("1,234.56 THB")).toBeTruthy();
    await user.click(
      within(panel).getByRole("checkbox", {
        name: "I checked that Krit holds rank 2 and the prize is 1,234.56 THB",
      }),
    );
    await user.click(
      within(panel).getByRole("button", {
        name: "Pay 1,234.56 THB into the wallet",
      }),
    );

    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1));
    expect(api.post.mock.calls[0][1]).toMatchObject({
      expected_amount: 1234.567,
      expected_currency: "THB",
    });
    expect(
      await screen.findByText(
        "Paid 1,234.56 THB into Krit's wallet for rank 2.",
      ),
    ).toBeTruthy();
  });

  it("given a refusal and the reload shows rank 2 held by another member > then the list-changed line and Pay stays off", async () => {
    const user = userEvent.setup();
    api.post.mockRejectedValue(
      refusal(409, ADMIN_V2_QUEST_PRIZE_HOLDER_CHANGED_MESSAGE),
    );
    const panel = await openPanel(user);
    api.fetchQuestLeaderboard.mockResolvedValue(
      leaderboardFor(
        FIXTURE_FINAL_QUEST,
        withKrit({ user_id: "65a0000000000000000000ff" }),
      ),
    );

    await user.click(within(panel).getByRole("checkbox"));
    await user.click(
      within(panel).getByRole("button", {
        name: "Pay 800.00 THB into the wallet",
      }),
    );

    expect(await within(panel).findByText(LIST_CHANGED)).toBeTruthy();
    expect(
      (within(panel).getByRole("checkbox") as HTMLInputElement).disabled,
    ).toBe(true);
    expect(
      (
        within(panel).getByRole("button", {
          name: "Pay 800.00 THB into the wallet",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  it("given a refusal and the reload shows rank 2 already paid > then the list-changed line and Pay stays off", async () => {
    const user = userEvent.setup();
    api.post.mockRejectedValue(
      refusal(409, ADMIN_V2_QUEST_PRIZE_ALREADY_PAID_MESSAGE),
    );
    const panel = await openPanel(user);
    api.fetchQuestLeaderboard.mockResolvedValue(
      leaderboardFor(
        FIXTURE_FINAL_QUEST,
        withKrit({
          payout_status: "paid",
          payout_conversion_id: "c2",
          payout_conversion_number: 9002,
        }),
      ),
    );

    await user.click(within(panel).getByRole("checkbox"));
    await user.click(
      within(panel).getByRole("button", {
        name: "Pay 800.00 THB into the wallet",
      }),
    );

    expect(await within(panel).findByText(LIST_CHANGED)).toBeTruthy();
    expect(
      (within(panel).getByRole("checkbox") as HTMLInputElement).disabled,
    ).toBe(true);
  });

  it.each([
    ["a prize of 900 THB", { reward: 900 }],
    ["a prize in USD", { currency: "USD" }],
  ])(
    "given the prize-changed refusal and the reload shows %s > then the list-changed line, and the old prize is never sent again",
    async (_shows, overrides) => {
      const user = userEvent.setup();
      api.post.mockRejectedValue(
        refusal(409, ADMIN_V2_QUEST_PRIZE_CHANGED_MESSAGE),
      );
      const panel = await openPanel(user);
      api.fetchQuestLeaderboard.mockResolvedValue(
        leaderboardFor(FIXTURE_FINAL_QUEST, withKrit(overrides)),
      );

      await user.click(within(panel).getByRole("checkbox"));
      await user.click(
        within(panel).getByRole("button", {
          name: "Pay 800.00 THB into the wallet",
        }),
      );

      expect((await within(panel).findByRole("alert")).textContent).toBe(
        ADMIN_V2_QUEST_PRIZE_CHANGED_MESSAGE,
      );
      expect(await within(panel).findByText(LIST_CHANGED)).toBeTruthy();
      expect(
        (within(panel).getByRole("checkbox") as HTMLInputElement).disabled,
      ).toBe(true);
      expect(
        (
          within(panel).getByRole("button", {
            name: "Pay 800.00 THB into the wallet",
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(true);
      expect(api.post).toHaveBeenCalledTimes(1);
    },
  );

  it("given a credit in flight > then every row's Pay into wallet is off, so the panel stays on the member being paid", async () => {
    const user = userEvent.setup();
    const credit = pending<{ data: { _id: string; conversion_id: number } }>();
    api.post.mockReturnValue(credit.promise);
    const panel = await openPanel(user);

    await user.click(within(panel).getByRole("checkbox"));
    await user.click(
      within(panel).getByRole("button", {
        name: "Pay 800.00 THB into the wallet",
      }),
    );
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1));

    const rowButtons = screen.getAllByRole("button", {
      name: /^Pay into wallet for rank/,
    }) as HTMLButtonElement[];
    expect(rowButtons).toHaveLength(3);
    expect(rowButtons.every((button) => button.disabled)).toBe(true);
    await user.click(
      screen.getByRole("button", { name: "Pay into wallet for rank 3, Nok" }),
    );
    expect(
      within(screen.getByRole("dialog", PAY_PANEL)).getByRole("checkbox", {
        name: "I checked that Krit holds rank 2 and the prize is 800.00 THB",
      }),
    ).toBeTruthy();

    credit.resolve({ data: { _id: "conv1", conversion_id: 9002 } });
    expect(
      await screen.findByText("Paid 800.00 THB into Krit's wallet for rank 2."),
    ).toBeTruthy();
    expect(
      (
        screen.getByRole("button", {
          name: "Pay into wallet for rank 3, Nok",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
  });

  it("given a credit in flight > then Escape and Close leave the panel open, and the quest picker is off", async () => {
    const user = userEvent.setup();
    const credit = pending<{ data: { _id: string; conversion_id: number } }>();
    api.post.mockReturnValue(credit.promise);
    const panel = await openPanel(user);

    await user.click(within(panel).getByRole("checkbox"));
    await user.click(
      within(panel).getByRole("button", {
        name: "Pay 800.00 THB into the wallet",
      }),
    );
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1));
    expect(within(panel).getByRole("button", { name: "Paying…" })).toBeTruthy();
    expect(
      (screen.getByRole("combobox", { name: "Quest" }) as HTMLSelectElement)
        .disabled,
    ).toBe(true);

    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog", PAY_PANEL)).toBeTruthy();
    await user.click(
      within(panel).getByRole("button", { name: "Close prize" }),
    );
    expect(screen.getByRole("dialog", PAY_PANEL)).toBeTruthy();

    credit.resolve({ data: { _id: "conv1", conversion_id: 9002 } });
    expect(
      await screen.findByText("Paid 800.00 THB into Krit's wallet for rank 2."),
    ).toBeTruthy();
    expect(
      (screen.getByRole("combobox", { name: "Quest" }) as HTMLSelectElement)
        .disabled,
    ).toBe(false);
  });

  it("given the prize is paid > then focus lands on the confirmation, not the page body", async () => {
    const user = userEvent.setup();
    const panel = await openPanel(user);
    api.fetchQuestLeaderboard.mockResolvedValue(
      leaderboardFor(
        FIXTURE_FINAL_QUEST,
        withKrit({
          payout_status: "paid",
          payout_conversion_id: "conv1",
          payout_conversion_number: 9002,
        }),
      ),
    );

    await user.click(within(panel).getByRole("checkbox"));
    await user.click(
      within(panel).getByRole("button", {
        name: "Pay 800.00 THB into the wallet",
      }),
    );

    const confirmation = await screen.findByText(
      "Paid 800.00 THB into Krit's wallet for rank 2.",
    );
    // The reload turns Krit's row Paid, which removes the opener.
    await waitFor(() =>
      expect(
        screen.queryByRole("button", {
          name: "Pay into wallet for rank 2, Krit",
        }),
      ).toBeNull(),
    );
    expect(document.activeElement).toBe(confirmation);
  });

  it("keeps the confirmation on its own quest", async () => {
    const user = userEvent.setup();
    const august = AUGUST_QUEST;
    api.fetchAdminQuests.mockResolvedValue([FIXTURE_FINAL_QUEST, august]);
    api.fetchQuestLeaderboard.mockImplementation(async (id: string) =>
      leaderboardFor(id === august._id ? august : FIXTURE_FINAL_QUEST),
    );
    const panel = await openPanel(user);
    await user.click(within(panel).getByRole("checkbox"));
    await user.click(
      within(panel).getByRole("button", {
        name: "Pay 800.00 THB into the wallet",
      }),
    );
    const paid = "Paid 800.00 THB into Krit's wallet for rank 2.";
    expect(await screen.findByText(paid)).toBeTruthy();

    const picker = screen.getByRole("combobox", { name: "Quest" });
    await user.selectOptions(picker, august._id);
    await waitFor(() =>
      expect(api.fetchQuestLeaderboard).toHaveBeenCalledWith(august._id),
    );
    expect(screen.queryByText(paid)).toBeNull();

    await user.selectOptions(picker, FIXTURE_FINAL_QUEST._id);
    expect(await screen.findByText(paid)).toBeTruthy();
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

describe("No quests yet", () => {
  it("given no quests > then the empty block, and no winners read", async () => {
    api.fetchAdminQuests.mockResolvedValue([]);
    renderPage();
    expect(await screen.findByText("No quests yet")).toBeTruthy();
    expect(
      screen.getByText(
        "Create a quest first; its winners show here once members earn points.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("Nobody has points yet")).toBeNull();
    expect(api.fetchQuestLeaderboard).not.toHaveBeenCalled();
  });

  it("given only a draft revision > then No quests yet, and the draft is never offered", async () => {
    api.fetchAdminQuests.mockResolvedValue([
      {
        ...FIXTURE_FINAL_QUEST,
        _id: "q_sep_2026_draft",
        publication_status: "draft",
      },
    ]);
    renderPage();
    expect(await screen.findByText("No quests yet")).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Quest" })).toBeNull();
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

  it("given a refusal and the reload fails > then the error block and no Copy all winner emails", async () => {
    const user = userEvent.setup();
    api.post.mockRejectedValue(
      refusal(409, ADMIN_V2_QUEST_PRIZE_SETTLING_MESSAGE),
    );
    renderPage();
    await table();
    expect(
      screen.getByRole("button", { name: "Copy all winner emails" }),
    ).toBeTruthy();
    await user.click(
      screen.getByRole("button", { name: "Pay into wallet for rank 2, Krit" }),
    );
    const panel = screen.getByRole("dialog", PAY_PANEL);
    api.fetchQuestLeaderboard.mockRejectedValue(
      refusal(500, "Internal server error"),
    );

    await giveReason(user, panel);
    await user.click(within(panel).getByRole("checkbox"));
    await user.click(
      within(panel).getByRole("button", {
        name: "Pay 800.00 THB into the wallet",
      }),
    );

    expect(await screen.findByText("Could not load winners")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Copy all winner emails" }),
    ).toBeNull();

    // Beside "Could not load winners", the panel offers no second credit.
    expect(
      within(panel).getByText(
        "The list did not load again. Close this panel and pick the row once it loads.",
      ),
    ).toBeTruthy();
    const tick = within(panel).getByRole("checkbox") as HTMLInputElement;
    expect(tick.disabled).toBe(true);
    await user.click(tick);
    expect(
      (
        within(panel).getByRole("button", {
          name: "Pay 800.00 THB into the wallet",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(api.post).toHaveBeenCalledTimes(1);
  });

  it("given the quest list fails > then Could not load quests, and Try again reads it again", async () => {
    const user = userEvent.setup();
    api.fetchAdminQuests.mockRejectedValueOnce(
      refusal(403, "You don't have permission for this action."),
    );
    renderPage();
    expect(await screen.findByText("Could not load quests")).toBeTruthy();
    expect(
      screen.getByText("You don't have permission for this action."),
    ).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await table()).toBeTruthy();
    expect(api.fetchAdminQuests).toHaveBeenCalledTimes(2);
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

  it.each([
    ["a Super Admin", "super_admin", "superadmin"],
    ["the Accountant", "accountant", "accountant"],
  ])(
    "given %s scoped to one country > then Unpaid and no Pay into wallet (the API keeps minting at head office)",
    async (_who, role, apiRole) => {
      who.role = role;
      who.apiRole = apiRole;
      who.isHq = false;
      renderPage();
      const tableEl = await table();
      expect(within(tableEl).getAllByText("Unpaid")).toHaveLength(3);
      expect(
        screen.queryByRole("button", { name: /Pay into wallet/ }),
      ).toBeNull();
    },
  );

  it("given no signed-in admin id > then no Pay into wallet", async () => {
    who.signedIn = false;
    renderPage();
    const tableEl = await table();
    expect(within(tableEl).getAllByText("Unpaid")).toHaveLength(3);
    expect(
      screen.queryByRole("button", { name: /Pay into wallet/ }),
    ).toBeNull();
  });

  it("given a VND prize > then no Pay into wallet on it, and one line says it is paid elsewhere", async () => {
    api.fetchQuestLeaderboard.mockResolvedValue(
      leaderboardFor(FIXTURE_FINAL_QUEST, withKrit({ currency: "VND" })),
    );
    renderPage();
    const krit = rowFor(await table(), "Krit");
    expect(within(krit).getByText("800.00 VND")).toBeTruthy();
    expect(within(krit).getByText("Unpaid")).toBeTruthy();
    expect(
      within(krit).getByText("Prizes in VND are paid outside this page."),
    ).toBeTruthy();
    expect(
      within(krit).queryByRole("button", { name: /Pay into wallet/ }),
    ).toBeNull();
    expect(
      screen.getAllByRole("button", { name: /^Pay into wallet for rank/ }),
    ).toHaveLength(2);
  });

  it.each([
    ["empty", ""],
    ["not a member id", "krit"],
  ])(
    "given a row whose member id is %s > then Unpaid and no Pay into wallet on it",
    async (_kind, userId) => {
      api.fetchQuestLeaderboard.mockResolvedValue(
        leaderboardFor(FIXTURE_FINAL_QUEST, withKrit({ user_id: userId })),
      );
      renderPage();
      const krit = rowFor(await table(), "Krit");
      expect(within(krit).getByText("Unpaid")).toBeTruthy();
      expect(
        within(krit).queryByRole("button", { name: /Pay into wallet/ }),
      ).toBeNull();
      expect(
        screen.getAllByRole("button", { name: /^Pay into wallet for rank/ }),
      ).toHaveLength(2);
    },
  );

  it("given a prize stored as thb > then it reads THB, offers Pay into wallet and sends THB", async () => {
    const user = userEvent.setup();
    api.fetchQuestLeaderboard.mockResolvedValue(
      leaderboardFor(FIXTURE_FINAL_QUEST, withKrit({ currency: "thb" })),
    );
    renderPage();
    const krit = rowFor(await table(), "Krit");
    expect(within(krit).getByText("800.00 THB")).toBeTruthy();

    await user.click(
      within(krit).getByRole("button", {
        name: "Pay into wallet for rank 2, Krit",
      }),
    );
    const panel = screen.getByRole("dialog", PAY_PANEL);
    await giveReason(user, panel);
    await user.click(within(panel).getByRole("checkbox"));
    await user.click(
      within(panel).getByRole("button", {
        name: "Pay 800.00 THB into the wallet",
      }),
    );
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1));
    expect(api.post.mock.calls[0][1]).toMatchObject({
      expected_amount: 800,
      expected_currency: "THB",
    });
  });
});

describe("loading", () => {
  it("given the quest list is still loading > then Loading quests, never No quests yet", async () => {
    api.fetchAdminQuests.mockReturnValue(pending<never>().promise);
    renderPage();
    expect(await screen.findByText("Loading quests")).toBeTruthy();
    expect(screen.queryByText("No quests yet")).toBeNull();
  });

  it("given the winners list is still loading > then Loading winners, never Nobody has points yet", async () => {
    api.fetchQuestLeaderboard.mockReturnValue(pending<never>().promise);
    renderPage();
    expect(await screen.findByText("Loading winners")).toBeTruthy();
    expect(screen.queryByText("Nobody has points yet")).toBeNull();
    expect(screen.queryByRole("table", { name: "Winners" })).toBeNull();
  });
});

describe("the page's clock", () => {
  it("given the page stays open past the lock > then the list is read again, and emails show only from the list read after the lock", async () => {
    api.fetchAdminQuests.mockResolvedValue([FIXTURE_SETTLING_QUEST]);
    api.fetchQuestLeaderboard.mockResolvedValue(
      leaderboardFor(FIXTURE_SETTLING_QUEST),
    );
    renderPage();
    const tableEl = await table();
    expect(within(tableEl).queryByText("krit@example.com")).toBeNull();
    const reread = pending<QuestLeaderboardResponse>();
    api.fetchQuestLeaderboard.mockReturnValueOnce(reread.promise);

    // 08:50 list on screen, and the 30 s clock crosses 09:00.
    moveClockTo(FIXTURE_SETTLING_LOCKS_AT.getTime() + 60_000);

    await waitFor(() =>
      expect(api.fetchQuestLeaderboard).toHaveBeenCalledTimes(2),
    );
    expectTone(
      screen.getByText(
        `The order was fixed on ${formatDateTimeLine(FIXTURE_SETTLING_LOCKS_AT)}, after this list was read. Emails stay hidden until the list is read again.`,
      ),
      "rule",
    );
    expect(screen.queryByText(/^Final: safe to announce/)).toBeNull();
    expect(within(tableEl).queryByText("krit@example.com")).toBeNull();
    expect(
      within(tableEl).getAllByText("Hidden until the list reloads"),
    ).toHaveLength(6);
    expect(
      screen.queryByRole("button", { name: "Copy all winner emails" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: /Pay into wallet/ }),
    ).toBeNull();

    reread.resolve(leaderboardFor(FIXTURE_SETTLING_QUEST));

    expect(
      await screen.findByText(
        `Final: safe to announce. The order was fixed on ${formatDateTimeLine(FIXTURE_SETTLING_LOCKS_AT)}.`,
      ),
    ).toBeTruthy();
    expect(within(await table()).getByText("krit@example.com")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Copy all winner emails" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Pay into wallet for rank 2, Krit" }),
    ).toBeTruthy();
    expect(api.fetchQuestLeaderboard).toHaveBeenCalledTimes(2);
  });

  it("given a list cached before the lock and the admin returns after it > then the page reads it again before any email shows", async () => {
    const lockMs = FIXTURE_SETTLING_LOCKS_AT.getTime();
    // The admin client (makeQueryClient): no refetch on mount, two minute stale time.
    const client = makeTestQueryClient();
    client.setQueryData(questListQueryKey, [FIXTURE_SETTLING_QUEST], {
      updatedAt: lockMs - 10 * 60_000,
    });
    client.setQueryData(
      questLeaderboardQueryKey(FIXTURE_SETTLING_QUEST._id),
      leaderboardFor(FIXTURE_SETTLING_QUEST),
      { updatedAt: lockMs - 10 * 60_000 },
    );
    api.fetchAdminQuests.mockResolvedValue([FIXTURE_SETTLING_QUEST]);
    const reread = pending<QuestLeaderboardResponse>();
    api.fetchQuestLeaderboard.mockReturnValueOnce(reread.promise);
    vi.spyOn(Date, "now").mockReturnValue(lockMs + 60 * 60_000);
    clock.nowMs = lockMs + 60 * 60_000;

    renderPage(client);
    const tableEl = await table();

    expect(within(tableEl).getByText("Krit")).toBeTruthy();
    expect(within(tableEl).queryByText("krit@example.com")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Copy all winner emails" }),
    ).toBeNull();
    await waitFor(() =>
      expect(api.fetchQuestLeaderboard).toHaveBeenCalledTimes(1),
    );

    reread.resolve(leaderboardFor(FIXTURE_SETTLING_QUEST));
    expect(
      await within(await table()).findByText("krit@example.com"),
    ).toBeTruthy();
    expect(
      await screen.findByRole("button", { name: "Copy all winner emails" }),
    ).toBeTruthy();
  });

  it("given the quest cached before its pay date was stored and the admin returns > then the page reads the quest again and the emails wait for that date", async () => {
    // 10:00 on 7 Nov: past the cached 7-day lock, before the stored date.
    const now = FIXTURE_SETTLING_LOCKS_AT.getTime() + 60 * 60_000;
    const client = makeTestQueryClient();
    client.setQueryData(questListQueryKey, [FIXTURE_SETTLING_QUEST], {
      updatedAt: now - 5 * 60_000,
    });
    const fresh = {
      ...FIXTURE_SCHEDULED_QUEST,
      _id: FIXTURE_SETTLING_QUEST._id,
    };
    api.fetchAdminQuests.mockResolvedValue([fresh]);
    api.fetchQuestLeaderboard.mockResolvedValue(leaderboardFor(fresh));
    vi.spyOn(Date, "now").mockReturnValue(now);
    clock.nowMs = now;

    renderPage(client);

    expect(
      await screen.findByText(
        `Not final yet: the order locks on ${formatDateTimeLine(FIXTURE_SCHEDULED_AT)}. Emails stay hidden until then.`,
      ),
    ).toBeTruthy();
    expect(api.fetchAdminQuests).toHaveBeenCalledTimes(1);
    const tableEl = await table();
    expect(within(tableEl).queryByText("krit@example.com")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Copy all winner emails" }),
    ).toBeNull();
  });

  it("given a stored pay date > then the emails wait for it, past the 7-day arithmetic, and show from the list read at it", async () => {
    api.fetchAdminQuests.mockResolvedValue([FIXTURE_SCHEDULED_QUEST]);
    api.fetchQuestLeaderboard.mockResolvedValue(
      leaderboardFor(FIXTURE_SCHEDULED_QUEST),
    );
    // 10:00 on 7 Nov: past the 7-day arithmetic, before the stored date.
    const sevenDays = FIXTURE_SETTLING_LOCKS_AT.getTime() + 60 * 60_000;
    vi.spyOn(Date, "now").mockReturnValue(sevenDays);
    clock.nowMs = sevenDays;
    renderPage();
    const tableEl = await table();

    expect(
      screen.getByText(
        `Not final yet: the order locks on ${formatDateTimeLine(FIXTURE_SCHEDULED_AT)}. Emails stay hidden until then.`,
      ),
    ).toBeTruthy();
    expect(within(tableEl).queryByText("krit@example.com")).toBeNull();

    moveClockTo(FIXTURE_SCHEDULED_AT.getTime());

    expect(
      await within(await table()).findByText("krit@example.com"),
    ).toBeTruthy();
    expect(
      await screen.findByText(
        `Final: safe to announce. The order was fixed on ${formatDateTimeLine(FIXTURE_SCHEDULED_AT)}.`,
      ),
    ).toBeTruthy();
    expect(api.fetchQuestLeaderboard).toHaveBeenCalledTimes(2);
  });

  it("given a new round starts while the page is open > then the page stays on the round it opened on", async () => {
    const december = {
      ...FIXTURE_FINAL_QUEST,
      _id: "q_dec_2026",
      name: "GGQ December 2026",
      start_date: "2026-12-01T00:00:00+07:00",
      end_date: "2026-12-31T23:59:00+07:00",
    };
    api.fetchAdminQuests.mockResolvedValue([FIXTURE_FINAL_QUEST, december]);
    renderPage();
    await table();
    const picker = screen.getByRole("combobox", {
      name: "Quest",
    }) as HTMLSelectElement;
    expect(picker.value).toBe("q_sep_2026");

    act(() => clock.set(Date.parse("2026-12-01T12:00:00+07:00")));

    expect(picker.value).toBe("q_sep_2026");
    expect(api.fetchQuestLeaderboard).not.toHaveBeenCalledWith(december._id);
  });
});

describe("Refresh", () => {
  it("reads the winners list again, and is off while it reads", async () => {
    const user = userEvent.setup();
    renderPage();
    await table();
    const reread = pending<QuestLeaderboardResponse>();
    api.fetchQuestLeaderboard.mockReturnValueOnce(reread.promise);
    const refresh = screen.getByRole("button", {
      name: "Refresh",
    }) as HTMLButtonElement;
    expect(refresh.disabled).toBe(false);

    await user.click(refresh);

    await waitFor(() =>
      expect(api.fetchQuestLeaderboard).toHaveBeenCalledTimes(2),
    );
    expect(refresh.disabled).toBe(true);
    reread.resolve(
      leaderboardFor(
        FIXTURE_FINAL_QUEST,
        withKrit({
          payout_status: "paid",
          payout_conversion_id: "c2",
          payout_conversion_number: 9002,
        }),
      ),
    );
    await waitFor(() => expect(refresh.disabled).toBe(false));
    expect(
      within(rowFor(await table(), "Krit")).getByText("Paid"),
    ).toBeTruthy();
  });
});

describe("D3 (#3667): a winner is named by username, else the user ID", () => {
  /** Rank 2's user ID: the name a winner with no username goes by. */
  const KRIT_ID = FIXTURE_ROWS[1].user_id;

  it.each([
    ["an empty username", ""],
    ["a username of only spaces", "   "],
  ])(
    "given %s > then the Member cell is the user ID alone with Copy user ID, and the row's buttons name the user ID, never the email",
    async (_label, username) => {
      api.fetchQuestLeaderboard.mockResolvedValue(
        leaderboardFor(FIXTURE_FINAL_QUEST, withKrit({ username })),
      );
      renderPage();
      const row = rowFor(await table(), KRIT_ID);

      expect(within(row).getAllByText(KRIT_ID)).toHaveLength(1);
      expect(
        within(row).getByRole("button", { name: "Copy user ID" }),
      ).toBeTruthy();
      expect(
        within(row).queryByRole("button", { name: /^Copy user ID of / }),
      ).toBeNull();
      expect(within(row).queryByText(/Unknown member/)).toBeNull();
      // The email shows once, in its own column, and names nobody.
      expect(within(row).getAllByText(/@/)).toHaveLength(1);
      expect(
        within(row).getByRole("button", { name: `Copy email of ${KRIT_ID}` }),
      ).toBeTruthy();
      expect(
        within(row).getByRole("button", {
          name: `Pay into wallet for rank 2, ${KRIT_ID}`,
        }),
      ).toBeTruthy();
    },
  );

  it.each([
    ["an empty username", ""],
    ["a username of only spaces", "   "],
  ])(
    "given %s > then the pay panel has no Member line, its sentences name the user ID, and the confirmation does too",
    async (_label, username) => {
      const user = userEvent.setup();
      api.fetchQuestLeaderboard.mockResolvedValue(
        leaderboardFor(FIXTURE_FINAL_QUEST, withKrit({ username })),
      );
      renderPage();
      await table();
      await user.click(
        screen.getByRole("button", {
          name: `Pay into wallet for rank 2, ${KRIT_ID}`,
        }),
      );
      const panel = screen.getByRole("dialog", PAY_PANEL);

      expect(within(panel).queryByText("Member")).toBeNull();
      expect(within(panel).queryByText(/Unknown member/)).toBeNull();
      expect(within(panel).getAllByText(KRIT_ID)).toHaveLength(1);
      expect(
        within(panel).getByRole("button", { name: "Copy user ID" }),
      ).toBeTruthy();
      await giveReason(user, panel);
      await user.click(
        within(panel).getByRole("checkbox", {
          name: `I checked that ${KRIT_ID} holds rank 2 and the prize is 800.00 THB`,
        }),
      );
      await user.click(
        within(panel).getByRole("button", {
          name: "Pay 800.00 THB into the wallet",
        }),
      );

      expect(
        await screen.findByText(
          `Paid 800.00 THB into ${KRIT_ID}'s wallet for rank 2.`,
        ),
      ).toBeTruthy();
    },
  );

  it("given a username with spaces around it > then the cell, the panel and the confirmation use it trimmed", async () => {
    const user = userEvent.setup();
    api.fetchQuestLeaderboard.mockResolvedValue(
      leaderboardFor(FIXTURE_FINAL_QUEST, withKrit({ username: "  Krit  " })),
    );
    renderPage();
    const row = rowFor(await table(), "Krit");
    expect(
      within(row).getByRole("button", { name: "Copy user ID of Krit" }),
    ).toBeTruthy();
    await user.click(
      within(row).getByRole("button", {
        name: "Pay into wallet for rank 2, Krit",
      }),
    );
    const panel = screen.getByRole("dialog", PAY_PANEL);
    expect(within(panel).getByText("Member")).toBeTruthy();
    expect(
      within(panel).getByRole("button", { name: "Copy user ID of Krit" }),
    ).toBeTruthy();
    await giveReason(user, panel);
    await user.click(within(panel).getByRole("checkbox"));
    await user.click(
      within(panel).getByRole("button", {
        name: "Pay 800.00 THB into the wallet",
      }),
    );

    const done = await screen.findByText(
      "Paid 800.00 THB into Krit's wallet for rank 2.",
    );
    expect(done.textContent).toBe(
      "Paid 800.00 THB into Krit's wallet for rank 2.",
    );
  });
});

describe("Winners on a phone, below 768px (#5707)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("each winner is a card with the member, email, points, prize and the same Pay action", async () => {
    stubViewport(390);
    const user = userEvent.setup();
    renderPage();
    const list = await screen.findByRole("list", { name: "Winners" });
    expect(screen.queryByRole("table")).toBeNull();
    const items = within(list).getAllByRole("listitem");
    const krit = items.find((item) =>
      within(item).queryByRole("heading", { name: "Rank 2, Krit" }),
    ) as HTMLElement;
    expect(krit).toBeTruthy();
    expect(within(krit).getByText("krit@example.com")).toBeTruthy();
    expect(
      within(krit).getByRole("button", { name: "Copy email of Krit" }),
    ).toBeTruthy();
    expect(within(krit).getByText("2,000")).toBeTruthy();
    expect(within(krit).getByText("800.00 THB")).toBeTruthy();
    expect(within(krit).getByText("Unpaid")).toBeTruthy();
    // Every fact on the card's face (#5707 review round 1, L1). The rank is
    // one of them, so More details holds the member's user ID and its Copy,
    // never only the heading's rank (L5).
    expectOnCardFace(krit, {
      rank: "2",
      email: "krit@example.com",
      points: "2,000",
      prize: "800.00 THB",
    });
    expect(moreDetailsColumns(krit)).toEqual(["member"]);
    const pay = within(krit).getByRole("button", {
      name: "Pay into wallet for rank 2, Krit",
    });
    expect(pay.closest("details")).toBeNull();
    await user.click(pay);
    expect(await screen.findByRole("dialog", PAY_PANEL)).toBeTruthy();

    const ploy = items.find((item) =>
      within(item).queryByText("Ploy"),
    ) as HTMLElement;
    expect(within(ploy).getByText("Paid")).toBeTruthy();
    expect(
      within(ploy).queryByRole("button", { name: /Pay into wallet/ }),
    ).toBeNull();
  });

  it("from 768px it is the table", async () => {
    stubViewport(768);
    renderPage();
    expect(await table()).toBeTruthy();
  });
});
