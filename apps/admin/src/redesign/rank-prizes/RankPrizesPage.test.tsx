// @vitest-environment happy-dom
/**
 * Page 62 · Rank prizes (#4252): boards 1A to 1D, the payout panel, the viewer,
 * and the server's refusals.
 */
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";

const api = vi.hoisted(() => ({
  fetchAdminQuests: vi.fn(),
  fetchQuestEffectiveTasks: vi.fn(),
  saveQuestRewards: vi.fn(),
}));

const perms = vi.hoisted(() => ({ superAdmin: true }));

vi.mock("@/lib/query/questQueries", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/query/questQueries")
  >("@/lib/query/questQueries");
  return {
    ...actual,
    fetchAdminQuests: api.fetchAdminQuests,
    fetchQuestEffectiveTasks: api.fetchQuestEffectiveTasks,
    saveQuestRewards: api.saveQuestRewards,
  };
});

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: () => true,
    canMutateGlobal: perms.superAdmin,
    apiRole: perms.superAdmin ? "superadmin" : "viewer",
    role: perms.superAdmin ? "super_admin" : "viewer",
  }),
}));

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: {
      user: {
        email: perms.superAdmin ? "admin@gogocash.co" : "analyst@gogocash.co",
        role: perms.superAdmin ? "super_admin" : "viewer",
      },
    },
  }),
}));

import RankPrizesPage from "./RankPrizesPage";
import {
  CAPS_BEFORE,
  CAPS_ENDED,
  CAPS_RUNNING,
  FIXTURE_NOW_MS,
  FIXTURE_PRIZES,
  FIXTURE_QUEST_BEFORE,
  FIXTURE_QUEST_ENDED,
  FIXTURE_QUEST_RUNNING,
  effectiveTasks,
} from "./rankPrizesFixtures";
import { makeQueryClient } from "@/lib/query/queryClient";
import { questListQueryKey } from "@/lib/query/questQueries";
import type {
  QuestMutationCapabilities,
  QuestReward,
  ResponseQuestDate,
} from "@/types/quest";

function serve(
  quest: ResponseQuestDate,
  caps: QuestMutationCapabilities,
  workflowEnabled = false,
) {
  api.fetchAdminQuests.mockResolvedValue([quest]);
  api.fetchQuestEffectiveTasks.mockResolvedValue(
    effectiveTasks(quest._id, caps, workflowEnabled),
  );
}

function ranks(count: number): QuestReward[] {
  return Array.from({ length: count }, (_, index) => ({
    rank: index + 1,
    reward: 10,
    currency: "THB",
  }));
}

const CONFLICT = {
  data: {
    code: "QUEST_CONFIG_REVISION_CONFLICT",
    message: "Quest reward configuration changed. Reload and try again.",
  },
};

function renderPage(
  client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  }),
) {
  return render(
    <QueryClientProvider client={client}>
      <RankPrizesPage />
    </QueryClientProvider>,
  );
}

/** Lets the lock read answer, so an absent control is absent for good. */
async function locksRead() {
  await waitFor(() =>
    expect(api.fetchQuestEffectiveTasks).toHaveBeenCalledTimes(1),
  );
  await new Promise((resolve) => setTimeout(resolve, 20));
}

async function openAddRank() {
  const user = userEvent.setup();
  renderPage();
  await user.click(await screen.findByRole("button", { name: "Add a rank" }));
  const panel = await screen.findByRole("dialog", { name: "Add a rank" });
  return { user, panel };
}

let nowSpy: MockInstance<DateConstructor["now"]>;

beforeEach(() => {
  perms.superAdmin = true;
  nowSpy = vi.spyOn(Date, "now").mockReturnValue(FIXTURE_NOW_MS);
  serve(FIXTURE_QUEST_BEFORE, CAPS_BEFORE);
  api.saveQuestRewards.mockImplementation(async (_id, payload) => ({
    ...FIXTURE_QUEST_BEFORE,
    rewards: payload.rewards,
  }));
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("RankPrizesPage: drawn states (#4252)", () => {
  it("1A Rank prizes: quest picker, how prizes are paid, the prize list and the pool", async () => {
    renderPage();
    expect(
      await screen.findByRole("heading", { name: "Rank prizes", level: 1 }),
    ).toBeTruthy();
    const picker = await screen.findByLabelText("Quest");
    expect((picker as HTMLSelectElement).value).toBe(FIXTURE_QUEST_BEFORE._id);

    const paid = screen.getByRole("region", { name: "How prizes are paid" });
    expect(within(paid).getByText("By itself into wallets")).toBeTruthy();
    expect(within(paid).getByText("7 days after the end")).toBeTruthy();
    // The server pays at the end time plus 7 full days, not at 09:00.
    expect(within(paid).getByText("07/01/2027 · 23:59")).toBeTruthy();

    const table = screen.getByRole("table", { name: "Prizes" });
    for (const amount of [
      "1,200.00 THB",
      "800.00 THB",
      "500.00 THB",
      "300.00 THB",
      "200.00 THB",
    ]) {
      expect(within(table).getByText(amount)).toBeTruthy();
    }
    expect(within(table).queryByText("Locked")).toBeNull();
    expect(screen.getByText("3,000.00 THB")).toBeTruthy();
    // Edits wait for the server's lock read.
    expect(
      await screen.findByRole("button", { name: "Add a rank" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Edit how prizes are paid" }),
    ).toBeTruthy();
  });

  it("1A on a running quest: every saved prize shows its lock, and a rank can still be added", async () => {
    serve(FIXTURE_QUEST_RUNNING, CAPS_RUNNING);
    renderPage();
    const table = await screen.findByRole("table", { name: "Prizes" });
    await waitFor(() =>
      expect(within(table).getAllByText("Locked")).toHaveLength(5),
    );
    expect(
      screen.getByText(/Saved prizes are locked while the quest runs/),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add a rank" })).toBeTruthy();
    expect(
      within(table).queryByRole("button", { name: /Edit rank/ }),
    ).toBeNull();
  });

  it("1B Add a rank: the next rank and a prize in THB; the save sends the classic body", async () => {
    const { user, panel } = await openAddRank();
    expect(within(panel).getByText("6")).toBeTruthy();
    const prize = within(panel).getByLabelText("Prize (THB)");
    await user.type(prize, "150");
    expect(within(panel).getByText("3,150.00 THB")).toBeTruthy();
    await user.click(within(panel).getByRole("button", { name: "Add rank" }));

    await waitFor(() => expect(api.saveQuestRewards).toHaveBeenCalledTimes(1));
    expect(api.saveQuestRewards).toHaveBeenCalledWith(
      FIXTURE_QUEST_BEFORE._id,
      {
        rewards: [...FIXTURE_PRIZES, { rank: 6, reward: 150, currency: "THB" }],
        reward_distribution_mode: "after_days",
        reward_distribution_delay_days: 7,
        expected_config_revision: 4,
      },
    );
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Add a rank" })).toBeNull(),
    );
    expect(await screen.findByText("Rank 6 added: 150.00 THB.")).toBeTruthy();
    // A save reads the list and the locks again.
    await waitFor(() => expect(api.fetchAdminQuests).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(api.fetchQuestEffectiveTasks).toHaveBeenCalledTimes(2),
    );
  });

  it("1B a prize that is not a number keeps the save off and says why", async () => {
    const { user, panel } = await openAddRank();
    await user.type(within(panel).getByLabelText("Prize (THB)"), "-5");
    await user.click(within(panel).getByRole("button", { name: "Add rank" }));
    expect(
      within(panel).getByText("The prize must be a number, 0 or more."),
    ).toBeTruthy();
    expect(api.saveQuestRewards).not.toHaveBeenCalled();
  });

  it("1C Add a rank to a running quest: it asks first, with the pool before and after, then sends consent", async () => {
    serve(FIXTURE_QUEST_RUNNING, CAPS_RUNNING);
    const { user, panel } = await openAddRank();
    await user.type(within(panel).getByLabelText("Prize (THB)"), "150");
    await user.click(within(panel).getByRole("button", { name: "Add rank" }));

    const ask = await screen.findByRole("dialog", {
      name: "Add a rank to a running quest?",
    });
    expect(api.saveQuestRewards).not.toHaveBeenCalled();
    expect(within(ask).getByText(/Saved prizes stay locked/)).toBeTruthy();
    expect(
      within(ask).getByText(/3,000\.00 THB to 3,150\.00 THB/),
    ).toBeTruthy();

    await user.click(within(ask).getByRole("button", { name: "Add rank 6" }));
    await waitFor(() => expect(api.saveQuestRewards).toHaveBeenCalledTimes(1));
    expect(api.saveQuestRewards.mock.calls[0][1]).toMatchObject({
      expected_config_revision: 9,
      acknowledge_live_reward_change: true,
    });
  });

  it("1C Cancel sends nothing and keeps the typed prize", async () => {
    serve(FIXTURE_QUEST_RUNNING, CAPS_RUNNING);
    const { user, panel } = await openAddRank();
    await user.type(within(panel).getByLabelText("Prize (THB)"), "150");
    await user.click(within(panel).getByRole("button", { name: "Add rank" }));
    const ask = await screen.findByRole("dialog", {
      name: "Add a rank to a running quest?",
    });
    await user.click(within(ask).getByRole("button", { name: "Cancel" }));
    expect(api.saveQuestRewards).not.toHaveBeenCalled();
    expect(
      (within(panel).getByLabelText("Prize (THB)") as HTMLInputElement).value,
    ).toBe("150");
  });

  it("1D Could not save: the server's words show, the typed prize stays, and the locks are read again", async () => {
    api.saveQuestRewards.mockRejectedValue({
      data: { message: "Prize amount must be between 0 and 1,000,000." },
    });
    const { user, panel } = await openAddRank();
    await user.type(within(panel).getByLabelText("Prize (THB)"), "150");
    await user.click(within(panel).getByRole("button", { name: "Add rank" }));

    const alert = await within(panel).findByRole("alert");
    expect(alert.textContent).toContain(
      "Prize amount must be between 0 and 1,000,000.",
    );
    expect(
      (within(panel).getByLabelText("Prize (THB)") as HTMLInputElement).value,
    ).toBe("150");
    expect(screen.getByRole("dialog", { name: "Add a rank" })).toBeTruthy();
    // The quest may have started meanwhile: the next try must know.
    await waitFor(() =>
      expect(api.fetchQuestEffectiveTasks).toHaveBeenCalledTimes(2),
    );
  });

  it("1D the quest started meanwhile: the server's consent refusal opens the 1C ask instead of its API words", async () => {
    api.saveQuestRewards.mockRejectedValueOnce({
      data: {
        code: "QUEST_REWARD_LIVE_CHANGE_UNCONFIRMED",
        message:
          "This campaign is running. Changing reward tiers now changes what entrants are competing for, and the banner artwork will still show the previous amounts. Re-submit with acknowledge_live_reward_change to proceed.",
      },
    });
    const { user, panel } = await openAddRank();
    await user.type(within(panel).getByLabelText("Prize (THB)"), "150");
    await user.click(within(panel).getByRole("button", { name: "Add rank" }));

    const ask = await screen.findByRole("dialog", {
      name: "Add a rank to a running quest?",
    });
    expect(document.body.textContent).not.toContain(
      "acknowledge_live_reward_change",
    );
    await user.click(within(ask).getByRole("button", { name: "Add rank 6" }));
    await waitFor(() => expect(api.saveQuestRewards).toHaveBeenCalledTimes(2));
    expect(api.saveQuestRewards.mock.calls[0][1]).not.toHaveProperty(
      "acknowledge_live_reward_change",
    );
    expect(api.saveQuestRewards.mock.calls[1][1]).toMatchObject({
      acknowledge_live_reward_change: true,
      expected_config_revision: 4,
    });
  });
});

describe("RankPrizesPage: editing", () => {
  it("before the start, a saved prize opens for editing and saves only that rank's change", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Edit rank 2" }),
    );
    const panel = await screen.findByRole("dialog", { name: "Rank 2" });
    const prize = within(panel).getByLabelText("Prize (THB)");
    expect((prize as HTMLInputElement).value).toBe("800");
    await user.clear(prize);
    await user.type(prize, "900");
    await user.click(within(panel).getByRole("button", { name: "Save prize" }));
    await waitFor(() => expect(api.saveQuestRewards).toHaveBeenCalledTimes(1));
    const sent = api.saveQuestRewards.mock.calls[0][1].rewards;
    expect(sent[1]).toEqual({ rank: 2, reward: 900, currency: "THB" });
    expect(sent).toHaveLength(5);
  });

  it("before the start, a rank can be removed", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Edit rank 5" }),
    );
    const panel = await screen.findByRole("dialog", { name: "Rank 5" });
    await user.click(
      within(panel).getByRole("button", { name: "Remove rank" }),
    );
    await waitFor(() => expect(api.saveQuestRewards).toHaveBeenCalledTimes(1));
    expect(api.saveQuestRewards.mock.calls[0][1].rewards).toEqual(
      FIXTURE_PRIZES.slice(0, 4),
    );
  });

  it("Edit how prizes are paid: by hand sends no delay and leaves every prize as saved", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Edit how prizes are paid" }),
    );
    const panel = await screen.findByRole("dialog", {
      name: "How prizes are paid",
    });
    await user.selectOptions(within(panel).getByLabelText("Paid"), "manual");
    expect(within(panel).queryByLabelText("Days after the end")).toBeNull();
    await user.click(within(panel).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.saveQuestRewards).toHaveBeenCalledTimes(1));
    expect(api.saveQuestRewards.mock.calls[0][1]).toEqual({
      rewards: FIXTURE_PRIZES,
      reward_distribution_mode: "manual",
      reward_distribution_delay_days: 0,
      expected_config_revision: 4,
    });
  });

  it("Edit how prizes are paid: the days and the worked-out payout time follow what is typed", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Edit how prizes are paid" }),
    );
    const panel = await screen.findByRole("dialog", {
      name: "How prizes are paid",
    });
    const days = within(panel).getByLabelText("Days after the end");
    await user.clear(days);
    await user.type(days, "10");
    expect(within(panel).getByText("10/01/2027 · 23:59")).toBeTruthy();
    expect(within(panel).queryByText(/09:00/)).toBeNull();
    await user.click(within(panel).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.saveQuestRewards).toHaveBeenCalledTimes(1));
    expect(
      api.saveQuestRewards.mock.calls[0][1].reward_distribution_delay_days,
    ).toBe(10);
  });

  it("Esc closes the panel and focus goes back to Add a rank", async () => {
    const { user } = await openAddRank();
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Add a rank" })).toBeNull(),
    );
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Add a rank" }),
    );
  });
});

describe("RankPrizesPage: locks, viewers and refusals", () => {
  it("an ended quest shows its prizes with nothing to change", async () => {
    serve(FIXTURE_QUEST_ENDED, CAPS_ENDED);
    renderPage();
    expect(await screen.findByText(/This quest has ended/)).toBeTruthy();
    await locksRead();
    expect(screen.getByText("3,000.00 THB")).toBeTruthy();
    const table = screen.getByRole("table", { name: "Prizes" });
    expect(within(table).getAllByText("Locked")).toHaveLength(5);
    expect(screen.queryByRole("button", { name: "Add a rank" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Edit how prizes are paid" }),
    ).toBeNull();
  });

  it("viewer analyst@gogocash.co sees the page and no edit or decision control", async () => {
    perms.superAdmin = false;
    renderPage();
    expect(await screen.findByRole("table", { name: "Prizes" })).toBeTruthy();
    await locksRead();
    expect(screen.getByText("3,000.00 THB")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add a rank" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Edit how prizes are paid" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: /Edit rank/ })).toBeNull();
  });

  it("a refused quest list shows the server's words and a retry", async () => {
    api.fetchAdminQuests.mockRejectedValue({
      data: { message: "Forbidden resource" },
    });
    renderPage();
    expect(await screen.findByText(/Could not load quests/i)).toBeTruthy();
    expect(screen.getByText("Forbidden resource")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Try again/i })).toBeTruthy();
  });

  it("a failed lock read keeps every save off and says why", async () => {
    api.fetchQuestEffectiveTasks.mockRejectedValue({
      data: { message: "Lock service down" },
    });
    renderPage();
    expect(await screen.findByText(/Could not load edit locks/i)).toBeTruthy();
    expect(screen.getByText("Lock service down")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add a rank" })).toBeNull();
  });

  it("frozen prizes with the revision switch on point to a future revision", async () => {
    serve(FIXTURE_QUEST_BEFORE, CAPS_BEFORE, true);
    api.saveQuestRewards.mockRejectedValue({
      data: {
        code: "QUEST_TASK_CONFIG_FROZEN",
        message: "Quest economics are frozen.",
      },
    });
    const { user, panel } = await openAddRank();
    await user.type(within(panel).getByLabelText("Prize (THB)"), "150");
    await user.click(within(panel).getByRole("button", { name: "Add rank" }));
    expect((await within(panel).findByRole("alert")).textContent).toContain(
      "Quest economics are frozen. To change prizes, create a future revision of this quest.",
    );
  });

  it("no quests yet says so", async () => {
    api.fetchAdminQuests.mockResolvedValue([]);
    renderPage();
    expect(await screen.findByText("No quests yet")).toBeTruthy();
  });
});

describe("RankPrizesPage: review round 1 (#4252)", () => {
  it("M-1 a stored payout time is the one shown", async () => {
    serve(
      {
        ...FIXTURE_QUEST_BEFORE,
        reward_distribution_scheduled_at: "2027-01-15T05:00:00.000Z",
      },
      CAPS_BEFORE,
    );
    renderPage();
    const paid = await screen.findByRole("region", {
      name: "How prizes are paid",
    });
    expect(within(paid).getByText("15/01/2027 · 12:00")).toBeTruthy();
  });

  it("M-2 a quest list another page cached is read again when the page opens", async () => {
    // The app's own client: refetchOnMount false, 2 minute staleTime.
    const client = makeQueryClient();
    client.setQueryData(
      questListQueryKey,
      [{ ...FIXTURE_QUEST_BEFORE, config_revision: 3 }],
      { updatedAt: FIXTURE_NOW_MS - 20 * 60 * 1000 },
    );
    const user = userEvent.setup();
    renderPage(client);
    await waitFor(() => expect(api.fetchAdminQuests).toHaveBeenCalledTimes(1));
    await user.click(await screen.findByRole("button", { name: "Add a rank" }));
    const panel = await screen.findByRole("dialog", { name: "Add a rank" });
    await user.type(within(panel).getByLabelText("Prize (THB)"), "150");
    await user.click(within(panel).getByRole("button", { name: "Add rank" }));
    await waitFor(() => expect(api.saveQuestRewards).toHaveBeenCalledTimes(1));
    expect(api.saveQuestRewards.mock.calls[0][1].expected_config_revision).toBe(
      4,
    );
  });

  it("M-2 after another admin saved first, the list is read again and the retry carries the new revision", async () => {
    const theirs = {
      ...FIXTURE_QUEST_BEFORE,
      config_revision: 5,
      rewards: [...FIXTURE_PRIZES, { rank: 6, reward: 90, currency: "THB" }],
    };
    api.fetchAdminQuests
      .mockResolvedValueOnce([FIXTURE_QUEST_BEFORE])
      .mockResolvedValue([theirs]);
    api.saveQuestRewards.mockRejectedValueOnce(CONFLICT);
    const { user, panel } = await openAddRank();
    await user.type(within(panel).getByLabelText("Prize (THB)"), "150");
    await user.click(within(panel).getByRole("button", { name: "Add rank" }));

    expect((await within(panel).findByRole("alert")).textContent).toContain(
      "Quest reward configuration changed.",
    );
    await waitFor(() => expect(api.fetchAdminQuests).toHaveBeenCalledTimes(2));
    // The other admin's rank 6 is on the page now, so this one is rank 7.
    expect(await within(panel).findByText("7")).toBeTruthy();
    expect(
      (within(panel).getByLabelText("Prize (THB)") as HTMLInputElement).value,
    ).toBe("150");

    await user.click(within(panel).getByRole("button", { name: "Add rank" }));
    await waitFor(() => expect(api.saveQuestRewards).toHaveBeenCalledTimes(2));
    const retry = api.saveQuestRewards.mock.calls[1][1];
    expect(retry.expected_config_revision).toBe(5);
    expect(retry.rewards).toEqual([
      ...theirs.rewards,
      { rank: 7, reward: 150, currency: "THB" },
    ]);
  });

  it("M-2 a revision conflict after consent closes the ask, so the retry is built from the list read again", async () => {
    serve(FIXTURE_QUEST_RUNNING, CAPS_RUNNING);
    api.saveQuestRewards.mockRejectedValueOnce(CONFLICT);
    const { user, panel } = await openAddRank();
    await user.type(within(panel).getByLabelText("Prize (THB)"), "150");
    await user.click(within(panel).getByRole("button", { name: "Add rank" }));
    const ask = await screen.findByRole("dialog", {
      name: "Add a rank to a running quest?",
    });
    await user.click(within(ask).getByRole("button", { name: "Add rank 6" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", {
          name: "Add a rank to a running quest?",
        }),
      ).toBeNull(),
    );
    expect((await within(panel).findByRole("alert")).textContent).toContain(
      "The page has read the latest prizes",
    );
  });

  it("M-3 a prize saved in USD prints as USD, the pool adds up per currency, and an edit keeps USD", async () => {
    serve(
      {
        ...FIXTURE_QUEST_BEFORE,
        rewards: [
          { rank: 1, reward: 100, currency: "USD" },
          { rank: 2, reward: 50, currency: "THB" },
        ],
      },
      CAPS_BEFORE,
    );
    const user = userEvent.setup();
    renderPage();
    const table = await screen.findByRole("table", { name: "Prizes" });
    expect(within(table).getByText("100.00 USD")).toBeTruthy();
    expect(within(table).getByText("50.00 THB")).toBeTruthy();
    expect(screen.getByText("100.00 USD + 50.00 THB")).toBeTruthy();

    await user.click(
      await screen.findByRole("button", { name: "Edit rank 1" }),
    );
    const panel = await screen.findByRole("dialog", { name: "Rank 1" });
    const prize = within(panel).getByLabelText("Prize (USD)");
    await user.clear(prize);
    await user.type(prize, "120");
    await user.click(within(panel).getByRole("button", { name: "Save prize" }));
    await waitFor(() => expect(api.saveQuestRewards).toHaveBeenCalledTimes(1));
    expect(api.saveQuestRewards.mock.calls[0][1].rewards).toEqual([
      { rank: 1, reward: 120, currency: "USD" },
      { rank: 2, reward: 50, currency: "THB" },
    ]);
  });

  it("M-4 a page opened before the start reads the stage again at the click, and asks first", async () => {
    const { user, panel } = await openAddRank();
    await user.type(within(panel).getByLabelText("Prize (THB)"), "150");
    // The quest starts while the panel is open.
    nowSpy.mockReturnValue(Date.parse("2026-12-01T00:00:01+07:00"));
    await user.click(within(panel).getByRole("button", { name: "Add rank" }));
    expect(
      await screen.findByRole("dialog", {
        name: "Add a rank to a running quest?",
      }),
    ).toBeTruthy();
    expect(api.saveQuestRewards).not.toHaveBeenCalled();
  });

  it("M-4 a refusal after consent shows in the ask dialog", async () => {
    serve(FIXTURE_QUEST_RUNNING, CAPS_RUNNING);
    api.saveQuestRewards.mockRejectedValue({
      data: { message: "Prize place must be between 1 and 100." },
    });
    const { user, panel } = await openAddRank();
    await user.type(within(panel).getByLabelText("Prize (THB)"), "150");
    await user.click(within(panel).getByRole("button", { name: "Add rank" }));
    const ask = await screen.findByRole("dialog", {
      name: "Add a rank to a running quest?",
    });
    await user.click(within(ask).getByRole("button", { name: "Add rank 6" }));
    expect((await within(ask).findByRole("alert")).textContent).toContain(
      "Prize place must be between 1 and 100.",
    );
    expect(within(panel).queryByRole("alert")).toBeNull();
  });

  it("L-1 100 ranks: no Add a rank, and the running notice does not offer one", async () => {
    serve({ ...FIXTURE_QUEST_RUNNING, rewards: ranks(100) }, CAPS_RUNNING);
    renderPage();
    expect(await screen.findByText(/Saved prizes are locked/)).toBeTruthy();
    await locksRead();
    expect(screen.queryByRole("button", { name: "Add a rank" })).toBeNull();
    expect(screen.queryByText(/You can still add a rank/)).toBeNull();
  });

  it("L-1 picking another quest closes the open panel", async () => {
    api.fetchAdminQuests.mockResolvedValue([
      FIXTURE_QUEST_BEFORE,
      { ...FIXTURE_QUEST_BEFORE, _id: "q_jan_2027", name: "GGQ January 2027" },
    ]);
    const user = userEvent.setup();
    renderPage();
    await user.selectOptions(
      await screen.findByLabelText("Quest"),
      FIXTURE_QUEST_BEFORE._id,
    );
    await user.click(await screen.findByRole("button", { name: "Add a rank" }));
    await screen.findByRole("dialog", { name: "Add a rank" });
    await user.selectOptions(screen.getByLabelText("Quest"), "q_jan_2027");
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Add a rank" })).toBeNull(),
    );
  });

  it("L-2 a published revision that has not started reads as frozen, not running, and points to a revision", async () => {
    serve(
      FIXTURE_QUEST_BEFORE,
      {
        ...CAPS_BEFORE,
        can_edit_rewards: false,
        freeze_reason: "QUEST_REVISION_PUBLISHED",
      },
      true,
    );
    renderPage();
    expect(
      await screen.findByText(
        "These prizes are frozen: this quest is a published revision. To change prizes, create a future revision of this quest.",
      ),
    ).toBeTruthy();
    await locksRead();
    expect(screen.queryByText(/locked while the quest runs/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Add a rank" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Edit how prizes are paid" }),
    ).toBeNull();
    const table = screen.getByRole("table", { name: "Prizes" });
    expect(within(table).getAllByText("Locked")).toHaveLength(5);
  });

  it("L-3 an open panel stops saving once the lock read fails", async () => {
    api.fetchQuestEffectiveTasks
      .mockResolvedValueOnce(
        effectiveTasks(FIXTURE_QUEST_BEFORE._id, CAPS_BEFORE),
      )
      .mockRejectedValue({ data: { message: "Lock service down" } });
    api.saveQuestRewards.mockRejectedValue({
      data: { message: "Prize amount must be between 0 and 1,000,000." },
    });
    const { user, panel } = await openAddRank();
    await user.type(within(panel).getByLabelText("Prize (THB)"), "150");
    await user.click(within(panel).getByRole("button", { name: "Add rank" }));
    await waitFor(() => expect(api.saveQuestRewards).toHaveBeenCalledTimes(1));

    expect(
      await within(panel).findByText(
        "Saves are off until the lock read works.",
      ),
    ).toBeTruthy();
    const save = within(panel).getByRole("button", { name: "Add rank" });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    await user.click(save);
    expect(api.saveQuestRewards).toHaveBeenCalledTimes(1);
  });

  it("L-4 the only prize cannot be removed, and the panel says why", async () => {
    serve({ ...FIXTURE_QUEST_BEFORE, rewards: ranks(1) }, CAPS_BEFORE);
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Edit rank 1" }),
    );
    const panel = await screen.findByRole("dialog", { name: "Rank 1" });
    const remove = within(panel).getByRole("button", { name: "Remove rank" });
    expect((remove as HTMLButtonElement).disabled).toBe(true);
    expect(
      within(panel).getByText(
        "A quest needs at least one prize, so its only rank stays.",
      ),
    ).toBeTruthy();
    await user.click(remove);
    expect(api.saveQuestRewards).not.toHaveBeenCalled();
  });

  it("L-5 a page left open across the start locks the saved prizes then and reads the locks again", async () => {
    const soon = {
      ...FIXTURE_QUEST_BEFORE,
      start_date: new Date(FIXTURE_NOW_MS + 150).toISOString(),
    };
    serve(soon, CAPS_BEFORE);
    renderPage();
    expect(
      await screen.findByRole("button", { name: "Edit rank 2" }),
    ).toBeTruthy();
    nowSpy.mockReturnValue(FIXTURE_NOW_MS + 1000);
    api.fetchQuestEffectiveTasks.mockResolvedValue(
      effectiveTasks(soon._id, CAPS_RUNNING),
    );
    const table = screen.getByRole("table", { name: "Prizes" });
    await waitFor(() =>
      expect(within(table).getAllByText("Locked")).toHaveLength(5),
    );
    expect(
      screen.getByText(/Saved prizes are locked while the quest runs/),
    ).toBeTruthy();
    await waitFor(() =>
      expect(api.fetchQuestEffectiveTasks).toHaveBeenCalledTimes(2),
    );
  });

  it("L-6 the picker lists the newest first and opens on the running quest", async () => {
    api.fetchAdminQuests.mockResolvedValue([
      FIXTURE_QUEST_ENDED,
      FIXTURE_QUEST_RUNNING,
      FIXTURE_QUEST_BEFORE,
    ]);
    api.fetchQuestEffectiveTasks.mockResolvedValue(
      effectiveTasks(FIXTURE_QUEST_RUNNING._id, CAPS_RUNNING),
    );
    renderPage();
    const picker = (await screen.findByLabelText("Quest")) as HTMLSelectElement;
    expect(picker.value).toBe(FIXTURE_QUEST_RUNNING._id);
    expect([...picker.options].map((option) => option.value)).toEqual([
      FIXTURE_QUEST_BEFORE._id,
      FIXTURE_QUEST_RUNNING._id,
      FIXTURE_QUEST_ENDED._id,
    ]);
  });
});
