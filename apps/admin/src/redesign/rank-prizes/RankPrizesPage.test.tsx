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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
import type {
  QuestMutationCapabilities,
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

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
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

beforeEach(() => {
  perms.superAdmin = true;
  vi.spyOn(Date, "now").mockReturnValue(FIXTURE_NOW_MS);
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
    expect(within(paid).getByText("07/01/2027 · 09:00")).toBeTruthy();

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

  it("1D Could not save: the quest started meanwhile, so the server's words show and the typed prize stays", async () => {
    api.saveQuestRewards.mockRejectedValue({
      data: {
        code: "QUEST_REWARD_LIVE_CHANGE_UNCONFIRMED",
        message:
          "This campaign is running. Changing reward tiers now changes what entrants are competing for.",
      },
    });
    const { user, panel } = await openAddRank();
    await user.type(within(panel).getByLabelText("Prize (THB)"), "150");
    await user.click(within(panel).getByRole("button", { name: "Add rank" }));

    const alert = await within(panel).findByRole("alert");
    expect(alert.textContent).toContain(
      "This campaign is running. Changing reward tiers now changes what entrants are competing for.",
    );
    expect(
      (within(panel).getByLabelText("Prize (THB)") as HTMLInputElement).value,
    ).toBe("150");
    expect(screen.getByRole("dialog", { name: "Add a rank" })).toBeTruthy();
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
    expect(within(panel).getByText("10/01/2027 · 09:00")).toBeTruthy();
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
