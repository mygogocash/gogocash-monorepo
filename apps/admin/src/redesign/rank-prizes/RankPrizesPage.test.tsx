// @vitest-environment happy-dom
/**
 * Page 62 · Rank prizes (#4252): boards 1A to 1D, the payout panel, the viewer,
 * and the server's refusals.
 */
import React from "react";
import { QueryClientProvider } from "@tanstack/react-query";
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

import { DetailPanelLayer } from "../ui/DetailPanelDock";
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
import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import {
  expectOnCardFace,
  stubViewport,
} from "@/redesign/testing/stackedViewport";
import { makeQueryClient } from "@/lib/query/queryClient";
import {
  questEffectiveTasksQueryKey,
  questListQueryKey,
} from "@/lib/query/questQueries";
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

function renderPage(client = makeTestQueryClient()) {
  return render(
    <QueryClientProvider client={client}>
      <RankPrizesPage />
    </QueryClientProvider>,
  );
}

/** A promise the test answers when it chooses. */
function held<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

/** setTimeout's longest wait; a longer one fires at once. */
const MAX_TIMER_MS = 2_147_483_647;

/** Board 1B: the panel is titled with the rank it adds ("Add rank 6"). */
const ADD_PANEL = /^Add rank \d+$/;
/**
 * The classic rank prize editor's banner-artwork warning
 * (`components/quest/QuestTable.tsx`, the live reward-change dialog), word
 * for word. The founder kept it on the running-quest ask that changes the
 * amounts, Add a rank (2 Nov 2026), and dropped it from the payout ask
 * (2 Nov 2026, second batch).
 */
const BANNER_ARTWORK =
  "The banner artwork still shows the previous amounts. Re-upload it separately if the figures are printed on the image.";

/** Board 1C: the ask names the running quest ("GGQ November 2026 is running"). */
const RUNNING_ASK = / is running$/;

const JANUARY: ResponseQuestDate = {
  ...FIXTURE_QUEST_BEFORE,
  _id: "q_jan_2027",
  name: "GGQ January 2027",
  config_revision: 2,
  start_date: "2027-01-01T00:00:00+07:00",
  end_date: "2027-01-31T23:59:59+07:00",
  rewards: [
    { rank: 1, reward: 10, currency: "THB" },
    { rank: 2, reward: 20, currency: "THB" },
  ],
};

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
  const panel = await screen.findByRole("dialog", { name: ADD_PANEL });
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

    expect(
      screen.getByText(
        "How much each winning rank gets when the quest ends, and when it is paid.",
      ),
    ).toBeTruthy();
    const paid = screen.getByRole("region", { name: "How prizes are paid" });
    expect(within(paid).getByText("Who pays")).toBeTruthy();
    expect(
      within(paid).getByText("By itself, into each winner wallet"),
    ).toBeTruthy();
    expect(within(paid).getByText("7 days after the quest ends")).toBeTruthy();
    // The server pays at the end time plus 7 full days, not at 09:00.
    expect(within(paid).getByText("07/01/2027 · 23:59")).toBeTruthy();

    const table = screen.getByRole("table", { name: "Rank prizes" });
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
    const edit = within(paid).getByRole("button", {
      name: "Edit how prizes are paid",
    });
    expect(edit.textContent).toBe("Edit");
    expect(
      screen.getByRole("heading", {
        name: "Prizes in GGQ December 2026",
        level: 2,
      }),
    ).toBeTruthy();
  });

  it("1A on a running quest: every saved prize shows its lock, and a rank can still be added", async () => {
    serve(FIXTURE_QUEST_RUNNING, CAPS_RUNNING);
    renderPage();
    const table = await screen.findByRole("table", { name: "Rank prizes" });
    await waitFor(() =>
      expect(within(table).getAllByText("Locked")).toHaveLength(5),
    );
    expect(
      screen.getByText(
        "The quest has started, so saved prizes are locked. You can still add a rank.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByRole("heading", { name: "Prizes in GGQ November 2026" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add a rank" })).toBeTruthy();
    expect(
      within(table).queryByRole("button", { name: /Edit rank/ }),
    ).toBeNull();
  });

  it("1B Add a rank: the next rank and a prize in THB; the save sends the classic body", async () => {
    const { user, panel } = await openAddRank();
    expect(screen.getByRole("dialog", { name: "Add rank 6" }) === panel).toBe(
      true,
    );
    expect(
      within(panel).getByText("GGQ December 2026 · starts 01/12/2026."),
    ).toBeTruthy();
    expect(
      within(panel).getByText("Ranks are paid in the country's money (THB)."),
    ).toBeTruthy();
    expect(within(panel).queryByText("Prize pool after")).toBeNull();
    const prize = within(panel).getByLabelText("Prize");
    await user.type(prize, "150");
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
      expect(screen.queryByRole("dialog", { name: ADD_PANEL })).toBeNull(),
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
    await user.type(within(panel).getByLabelText("Prize"), "-5");
    await user.click(within(panel).getByRole("button", { name: "Add rank" }));
    expect(
      within(panel).getByText("The prize must be a number, 0 or more."),
    ).toBeTruthy();
    expect(api.saveQuestRewards).not.toHaveBeenCalled();
  });

  it("1C Add a rank to a running quest: it asks first, with the pool before and after, then sends consent", async () => {
    serve(FIXTURE_QUEST_RUNNING, CAPS_RUNNING);
    const { user, panel } = await openAddRank();
    await user.type(within(panel).getByLabelText("Prize"), "150");
    await user.click(within(panel).getByRole("button", { name: "Add rank" }));

    const ask = await screen.findByRole("dialog", {
      name: "GGQ November 2026 is running",
    });
    expect(api.saveQuestRewards).not.toHaveBeenCalled();
    expect(
      within(ask).getByText(
        `Members are competing for these prizes. Prizes already saved cannot be changed or removed while the quest runs. You can still add a new rank. Prize pool now 3,000.00 THB; after adding rank 6 (150.00 THB), 3,150.00 THB. ${BANNER_ARTWORK}`,
      ),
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
    await user.type(within(panel).getByLabelText("Prize"), "150");
    await user.click(within(panel).getByRole("button", { name: "Add rank" }));
    const ask = await screen.findByRole("dialog", {
      name: RUNNING_ASK,
    });
    await user.click(within(ask).getByRole("button", { name: "Cancel" }));
    expect(api.saveQuestRewards).not.toHaveBeenCalled();
    expect(
      (within(panel).getByLabelText("Prize") as HTMLInputElement).value,
    ).toBe("150");
  });

  it("1D Could not save: the server's words show, the typed prize stays, and the locks are read again", async () => {
    api.saveQuestRewards.mockRejectedValue({
      status: 400,
      data: { message: "Prize amount must be between 0 and 1,000,000." },
    });
    const { user, panel } = await openAddRank();
    await user.type(within(panel).getByLabelText("Prize"), "150");
    await user.click(within(panel).getByRole("button", { name: "Add rank" }));

    const alert = await within(panel).findByRole("alert");
    expect(alert.textContent).toBe(
      "Prizes were not saved. Nothing changed. Prize amount must be between 0 and 1,000,000.",
    );
    expect(
      (within(panel).getByLabelText("Prize") as HTMLInputElement).value,
    ).toBe("150");
    expect(screen.getByRole("dialog", { name: ADD_PANEL })).toBeTruthy();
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
    await user.type(within(panel).getByLabelText("Prize"), "150");
    await user.click(within(panel).getByRole("button", { name: "Add rank" }));

    const ask = await screen.findByRole("dialog", {
      name: RUNNING_ASK,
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
    const prize = within(panel).getByLabelText("Prize");
    expect((prize as HTMLInputElement).value).toBe("800");
    await user.clear(prize);
    await user.type(prize, "900");
    await user.click(within(panel).getByRole("button", { name: "Save prize" }));
    await waitFor(() => expect(api.saveQuestRewards).toHaveBeenCalledTimes(1));
    const sent = api.saveQuestRewards.mock.calls[0][1].rewards;
    expect(sent[1]).toEqual({ rank: 2, reward: 900, currency: "THB" });
    expect(sent).toHaveLength(5);
  });

  it("before the start, a rank can be removed once the admin agrees", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Edit rank 5" }),
    );
    const panel = await screen.findByRole("dialog", { name: "Rank 5" });
    await user.click(
      within(panel).getByRole("button", { name: "Remove rank" }),
    );
    const ask = await screen.findByRole("dialog", { name: "Remove rank 5?" });
    expect(api.saveQuestRewards).not.toHaveBeenCalled();
    // Not a running-quest ask: members are not competing yet, so no banner
    // warning (founder, 2 Nov 2026).
    expect(within(ask).queryByText(/banner artwork/)).toBeNull();
    await user.click(
      within(ask).getByRole("button", { name: "Remove rank 5" }),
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
    await user.selectOptions(
      within(panel).getByLabelText("Who pays"),
      "manual",
    );
    expect(
      within(panel).queryByLabelText("Days after the quest ends"),
    ).toBeNull();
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
    const days = within(panel).getByLabelText("Days after the quest ends");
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
      expect(screen.queryByRole("dialog", { name: ADD_PANEL })).toBeNull(),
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
    const table = screen.getByRole("table", { name: "Rank prizes" });
    expect(within(table).getAllByText("Locked")).toHaveLength(5);
    expect(screen.queryByRole("button", { name: "Add a rank" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Edit how prizes are paid" }),
    ).toBeNull();
  });

  it("viewer analyst@gogocash.co sees the page and no edit or decision control", async () => {
    perms.superAdmin = false;
    renderPage();
    expect(
      await screen.findByRole("table", { name: "Rank prizes" }),
    ).toBeTruthy();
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
    await user.type(within(panel).getByLabelText("Prize"), "150");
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
    const panel = await screen.findByRole("dialog", { name: ADD_PANEL });
    await user.type(within(panel).getByLabelText("Prize"), "150");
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
    await user.type(within(panel).getByLabelText("Prize"), "150");
    await user.click(within(panel).getByRole("button", { name: "Add rank" }));

    expect((await within(panel).findByRole("alert")).textContent).toContain(
      "Quest reward configuration changed.",
    );
    await waitFor(() => expect(api.fetchAdminQuests).toHaveBeenCalledTimes(2));
    // The other admin's rank 6 is on the page now, so this one is rank 7.
    // The panel says so and starts again empty (review round 5, M-2): the
    // typed 150 was meant for rank 6, which now wins 90.
    expect(await screen.findByRole("dialog", { name: "Add rank 7" })).toBe(
      panel,
    );
    expect(
      within(panel).getByText(
        "The prize list changed while this panel was open: it now adds rank 7, not rank 6. Check the list, then type the prize again.",
      ),
    ).toBeTruthy();
    expect(
      (within(panel).getByLabelText("Prize") as HTMLInputElement).value,
    ).toBe("");

    await user.type(within(panel).getByLabelText("Prize"), "150");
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
    await user.type(within(panel).getByLabelText("Prize"), "150");
    await user.click(within(panel).getByRole("button", { name: "Add rank" }));
    const ask = await screen.findByRole("dialog", {
      name: RUNNING_ASK,
    });
    await user.click(within(ask).getByRole("button", { name: "Add rank 6" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", {
          name: RUNNING_ASK,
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
    const table = await screen.findByRole("table", { name: "Rank prizes" });
    expect(within(table).getByText("100.00 USD")).toBeTruthy();
    expect(within(table).getByText("50.00 THB")).toBeTruthy();
    expect(screen.getByText("100.00 USD + 50.00 THB")).toBeTruthy();

    await user.click(
      await screen.findByRole("button", { name: "Edit rank 1" }),
    );
    const panel = await screen.findByRole("dialog", { name: "Rank 1" });
    expect(
      within(panel).getByText(
        "This prize was saved in USD, so it stays in USD.",
      ),
    ).toBeTruthy();
    const prize = within(panel).getByLabelText("Prize");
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
    await user.type(within(panel).getByLabelText("Prize"), "150");
    // The quest starts while the panel is open.
    nowSpy.mockReturnValue(Date.parse("2026-12-01T00:00:01+07:00"));
    await user.click(within(panel).getByRole("button", { name: "Add rank" }));
    expect(
      await screen.findByRole("dialog", {
        name: RUNNING_ASK,
      }),
    ).toBeTruthy();
    expect(api.saveQuestRewards).not.toHaveBeenCalled();
  });

  it("M-4 a refusal after consent shows in the ask dialog", async () => {
    serve(FIXTURE_QUEST_RUNNING, CAPS_RUNNING);
    api.saveQuestRewards.mockRejectedValue({
      status: 400,
      data: { message: "Prize place must be between 1 and 100." },
    });
    const { user, panel } = await openAddRank();
    await user.type(within(panel).getByLabelText("Prize"), "150");
    await user.click(within(panel).getByRole("button", { name: "Add rank" }));
    const ask = await screen.findByRole("dialog", {
      name: RUNNING_ASK,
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
    expect(await screen.findByText(/so saved prizes are locked/)).toBeTruthy();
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
    await screen.findByRole("dialog", { name: ADD_PANEL });
    await user.selectOptions(screen.getByLabelText("Quest"), "q_jan_2027");
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: ADD_PANEL })).toBeNull(),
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
    expect(screen.queryByText(/so saved prizes are locked/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Add a rank" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Edit how prizes are paid" }),
    ).toBeNull();
    const table = screen.getByRole("table", { name: "Rank prizes" });
    expect(within(table).getAllByText("Locked")).toHaveLength(5);
  });

  it("L-3 an open panel stops saving once the lock read fails", async () => {
    api.fetchQuestEffectiveTasks
      .mockResolvedValueOnce(
        effectiveTasks(FIXTURE_QUEST_BEFORE._id, CAPS_BEFORE),
      )
      .mockRejectedValue({ data: { message: "Lock service down" } });
    api.saveQuestRewards.mockRejectedValue({
      status: 400,
      data: { message: "Prize amount must be between 0 and 1,000,000." },
    });
    const { user, panel } = await openAddRank();
    await user.type(within(panel).getByLabelText("Prize"), "150");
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
    const table = screen.getByRole("table", { name: "Rank prizes" });
    await waitFor(() =>
      expect(within(table).getAllByText("Locked")).toHaveLength(5),
    );
    expect(
      screen.getByText(/The quest has started, so saved prizes are locked/),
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

describe("RankPrizesPage: review round 2 (#4252)", () => {
  async function openEdit(rank: number) {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: `Edit rank ${rank}` }),
    );
    const panel = await screen.findByRole("dialog", { name: `Rank ${rank}` });
    return { user, panel };
  }

  async function openPayout() {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Edit how prizes are paid" }),
    );
    const panel = await screen.findByRole("dialog", {
      name: "How prizes are paid",
    });
    return { user, panel };
  }

  it("M-1 removing a middle rank asks first, says what moves up, and sends a ladder with no gap", async () => {
    const { user, panel } = await openEdit(2);
    await user.click(
      within(panel).getByRole("button", { name: "Remove rank" }),
    );
    const ask = await screen.findByRole("dialog", { name: "Remove rank 2?" });
    expect(api.saveQuestRewards).not.toHaveBeenCalled();
    expect(
      within(ask).getByText(
        "Rank 2 (800.00 THB) is removed. Ranks 3 to 5 become ranks 2 to 4, so rank 2 now wins 500.00 THB. The prize pool goes from 3,000.00 THB to 2,200.00 THB.",
      ),
    ).toBeTruthy();

    await user.click(
      within(ask).getByRole("button", { name: "Remove rank 2" }),
    );
    await waitFor(() => expect(api.saveQuestRewards).toHaveBeenCalledTimes(1));
    expect(api.saveQuestRewards.mock.calls[0][1]).toEqual({
      rewards: [
        { rank: 1, reward: 1200, currency: "THB" },
        { rank: 2, reward: 500, currency: "THB" },
        { rank: 3, reward: 300, currency: "THB" },
        { rank: 4, reward: 200, currency: "THB" },
      ],
      reward_distribution_mode: "after_days",
      reward_distribution_delay_days: 7,
      expected_config_revision: 4,
    });
    expect(
      await screen.findByText("Rank 2 removed; ranks 3 to 5 moved up."),
    ).toBeTruthy();
  });

  it("M-1 Cancel on the removal ask sends nothing and leaves the rank open", async () => {
    const { user, panel } = await openEdit(2);
    await user.click(
      within(panel).getByRole("button", { name: "Remove rank" }),
    );
    const ask = await screen.findByRole("dialog", { name: "Remove rank 2?" });
    await user.click(within(ask).getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Remove rank 2?" }),
      ).toBeNull(),
    );
    expect(api.saveQuestRewards).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Rank 2" })).toBeTruthy();
  });

  it("M-2 on a running quest, changing how prizes are paid asks first, then sends consent", async () => {
    serve(FIXTURE_QUEST_RUNNING, CAPS_RUNNING);
    const { user, panel } = await openPayout();
    const days = within(panel).getByLabelText("Days after the quest ends");
    await user.clear(days);
    await user.type(days, "10");
    await user.click(within(panel).getByRole("button", { name: "Save" }));

    const ask = await screen.findByRole("dialog", {
      name: "GGQ November 2026 is running",
    });
    expect(api.saveQuestRewards).not.toHaveBeenCalled();
    expect(
      within(ask).getByText(/the prize pool stays at 3,000\.00 THB/),
    ).toBeTruthy();
    await user.click(
      within(ask).getByRole("button", { name: "Change how prizes are paid" }),
    );
    await waitFor(() => expect(api.saveQuestRewards).toHaveBeenCalledTimes(1));
    expect(api.saveQuestRewards.mock.calls[0][1]).toEqual({
      rewards: FIXTURE_PRIZES,
      reward_distribution_mode: "after_days",
      reward_distribution_delay_days: 10,
      expected_config_revision: 9,
      acknowledge_live_reward_change: true,
    });
  });

  it("M-2 a refused prize edit shows the server's words in the edit panel and keeps the typed prize", async () => {
    api.saveQuestRewards.mockRejectedValue({
      status: 400,
      data: {
        message: "Prize rank 2 cannot be changed once the quest has started.",
      },
    });
    const { user, panel } = await openEdit(2);
    const prize = within(panel).getByLabelText("Prize");
    await user.clear(prize);
    await user.type(prize, "900");
    await user.click(within(panel).getByRole("button", { name: "Save prize" }));

    expect((await within(panel).findByRole("alert")).textContent).toContain(
      "Prize rank 2 cannot be changed once the quest has started.",
    );
    expect(
      (within(panel).getByLabelText("Prize") as HTMLInputElement).value,
    ).toBe("900");
  });

  it("M-2 a refused payout change shows the server's words in the payout panel and keeps the choice", async () => {
    api.saveQuestRewards.mockRejectedValue({
      status: 400,
      data: { message: "Quest reward distribution mode is invalid" },
    });
    const { user, panel } = await openPayout();
    await user.selectOptions(
      within(panel).getByLabelText("Who pays"),
      "manual",
    );
    await user.click(within(panel).getByRole("button", { name: "Save" }));

    expect((await within(panel).findByRole("alert")).textContent).toContain(
      "Quest reward distribution mode is invalid",
    );
    expect(
      (within(panel).getByLabelText("Who pays") as HTMLSelectElement).value,
    ).toBe("manual");
  });

  it("L-1 a published revision that runs is frozen: no Add a rank, no payout edit, and the revision words", async () => {
    serve(
      {
        ...FIXTURE_QUEST_RUNNING,
        revision_of: "q_oct_2026",
        revision_number: 2,
        publication_status: "published",
      },
      // Points are recorded too, so the server names effects first.
      { ...CAPS_RUNNING, freeze_reason: "QUEST_HAS_EFFECTS" },
      true,
    );
    renderPage();
    expect(
      await screen.findByText(
        "These prizes are frozen: this quest is a published revision. To change prizes, create a future revision of this quest.",
      ),
    ).toBeTruthy();
    await locksRead();
    expect(screen.queryByText(/so saved prizes are locked/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Add a rank" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Edit how prizes are paid" }),
    ).toBeNull();
  });

  it("L-2 the picked quest drops out of the list while a panel is open: the page says so and never saves to another quest", async () => {
    api.fetchAdminQuests
      .mockResolvedValueOnce([FIXTURE_QUEST_BEFORE, JANUARY])
      .mockResolvedValue([FIXTURE_QUEST_BEFORE]);
    api.saveQuestRewards.mockRejectedValue({
      status: 404,
      data: { message: "Quest not found" },
    });
    const user = userEvent.setup();
    renderPage();
    await user.selectOptions(
      await screen.findByLabelText("Quest"),
      JANUARY._id,
    );
    await user.click(
      await screen.findByRole("button", { name: "Edit rank 2" }),
    );
    const panel = await screen.findByRole("dialog", { name: "Rank 2" });
    await user.clear(within(panel).getByLabelText("Prize"));
    await user.type(within(panel).getByLabelText("Prize"), "25");
    await user.click(within(panel).getByRole("button", { name: "Save prize" }));

    expect(
      await screen.findByText(
        "That quest is no longer in your list. Pick another quest to see its prizes.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "Rank 2" })).toBeNull();
    expect((screen.getByLabelText("Quest") as HTMLSelectElement).value).toBe(
      "",
    );
    expect(screen.queryByRole("table", { name: "Rank prizes" })).toBeNull();
    expect(api.saveQuestRewards).toHaveBeenCalledTimes(1);
  });

  it("L-2 the quest the page opened on drops out while a panel is open: no jump to another quest", async () => {
    // December is the next to start, so the page opens on it.
    api.fetchAdminQuests
      .mockResolvedValueOnce([FIXTURE_QUEST_BEFORE, JANUARY])
      .mockResolvedValue([JANUARY]);
    api.saveQuestRewards.mockRejectedValue({
      status: 404,
      data: { message: "Quest not found" },
    });
    const { user, panel } = await openEdit(2);
    await user.clear(within(panel).getByLabelText("Prize"));
    await user.type(within(panel).getByLabelText("Prize"), "900");
    await user.click(within(panel).getByRole("button", { name: "Save prize" }));

    expect(
      await screen.findByText(/That quest is no longer in your list/),
    ).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "Rank 2" })).toBeNull();
    // Picking a quest again opens it as usual.
    await user.selectOptions(screen.getByLabelText("Quest"), JANUARY._id);
    const table = await screen.findByRole("table", { name: "Rank prizes" });
    expect(within(table).getByText("20.00 THB")).toBeTruthy();
  });

  it("L-3 a failed list read after a refusal keeps the page, the typed prize and the refusal, and keeps saves off", async () => {
    api.fetchAdminQuests
      .mockResolvedValueOnce([FIXTURE_QUEST_BEFORE])
      .mockRejectedValue({ data: { message: "Bad gateway" } });
    api.saveQuestRewards.mockRejectedValue({
      status: 400,
      data: { message: "Prize amount must be between 0 and 1,000,000." },
    });
    const { user, panel } = await openAddRank();
    await user.type(within(panel).getByLabelText("Prize"), "150");
    await user.click(within(panel).getByRole("button", { name: "Add rank" }));
    await waitFor(() => expect(api.fetchAdminQuests).toHaveBeenCalledTimes(2));

    expect(
      await screen.findByText("Could not load the latest quest list"),
    ).toBeTruthy();
    expect(screen.getByText("Bad gateway")).toBeTruthy();
    expect(screen.getByRole("table", { name: "Rank prizes" })).toBeTruthy();
    expect(screen.getByRole("dialog", { name: ADD_PANEL })).toBe(panel);
    expect(
      (within(panel).getByLabelText("Prize") as HTMLInputElement).value,
    ).toBe("150");
    expect(within(panel).getByRole("alert").textContent).toContain(
      "Prize amount must be between 0 and 1,000,000.",
    );
    expect(
      within(panel).getByText(
        "Saves are off until the quest list loads again.",
      ),
    ).toBeTruthy();
    const save = within(panel).getByRole("button", { name: "Add rank" });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    await user.click(save);
    expect(api.saveQuestRewards).toHaveBeenCalledTimes(1);
    // The page behind the panel offers no new edit until the list loads.
    expect(
      screen.queryByRole("button", { name: "Add a rank", hidden: true }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Edit rank 2", hidden: true }),
    ).toBeNull();
  });

  it("L-4 edits wait for this page's own list read, even with a list another page cached", async () => {
    const client = makeQueryClient();
    client.setQueryData(questListQueryKey, [FIXTURE_QUEST_BEFORE]);
    const list = held<ResponseQuestDate[]>();
    api.fetchAdminQuests.mockReturnValue(list.promise);
    renderPage(client);
    expect(
      await screen.findByRole("table", { name: "Rank prizes" }),
    ).toBeTruthy();
    await locksRead();
    expect(screen.queryByRole("button", { name: "Add a rank" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit rank 2" })).toBeNull();

    list.resolve([FIXTURE_QUEST_BEFORE]);
    expect(
      await screen.findByRole("button", { name: "Add a rank" }),
    ).toBeTruthy();
  });

  it("L-4 a lock read another page cached is read again when the page opens", async () => {
    const client = makeQueryClient();
    client.setQueryData(questListQueryKey, [FIXTURE_QUEST_BEFORE]);
    client.setQueryData(
      questEffectiveTasksQueryKey(FIXTURE_QUEST_BEFORE._id),
      effectiveTasks(FIXTURE_QUEST_BEFORE._id, CAPS_BEFORE),
    );
    // Since then, points were recorded: the server has frozen the prizes.
    api.fetchQuestEffectiveTasks.mockResolvedValue(
      effectiveTasks(FIXTURE_QUEST_BEFORE._id, {
        ...CAPS_BEFORE,
        can_edit_rewards: false,
        freeze_reason: "QUEST_HAS_EFFECTS",
      }),
    );
    renderPage(client);
    expect(await screen.findByText(/These prizes are frozen/)).toBeTruthy();
    expect(api.fetchQuestEffectiveTasks).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Add a rank" })).toBeNull();
  });

  it("L-4 a rank that locked while its panel was open turns Save and Remove off and says why", async () => {
    api.saveQuestRewards.mockRejectedValue({
      status: 400,
      data: {
        message: "Prize rank 2 cannot be changed once the quest has started.",
      },
    });
    const { user, panel } = await openEdit(2);
    // The quest started meanwhile: the lock read after the refusal says so.
    api.fetchQuestEffectiveTasks.mockResolvedValue(
      effectiveTasks(FIXTURE_QUEST_BEFORE._id, CAPS_RUNNING),
    );
    const prize = within(panel).getByLabelText("Prize");
    await user.clear(prize);
    await user.type(prize, "900");
    await user.click(within(panel).getByRole("button", { name: "Save prize" }));

    expect(
      await within(panel).findByText(
        "Rank 2 is locked: the quest has started.",
      ),
    ).toBeTruthy();
    const save = within(panel).getByRole("button", { name: "Save prize" });
    const remove = within(panel).getByRole("button", { name: "Remove rank" });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    expect((remove as HTMLButtonElement).disabled).toBe(true);
    expect((prize as HTMLInputElement).value).toBe("900");
    await user.click(save);
    expect(api.saveQuestRewards).toHaveBeenCalledTimes(1);
  });

  it("L-4 a quest that ended while the payout panel was open turns Save off and says why", async () => {
    api.saveQuestRewards.mockRejectedValue({
      status: 400,
      data: {
        message: "Quest rewards are frozen once the earning window closes.",
      },
    });
    const { user, panel } = await openPayout();
    api.fetchQuestEffectiveTasks.mockResolvedValue(
      effectiveTasks(FIXTURE_QUEST_BEFORE._id, CAPS_ENDED),
    );
    await user.selectOptions(
      within(panel).getByLabelText("Who pays"),
      "manual",
    );
    await user.click(within(panel).getByRole("button", { name: "Save" }));

    expect(
      await within(panel).findByText(
        "This quest has ended, so nothing here can change.",
      ),
    ).toBeTruthy();
    const save = within(panel).getByRole("button", { name: "Save" });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    await user.click(save);
    expect(api.saveQuestRewards).toHaveBeenCalledTimes(1);
  });

  it("L-4 prizes that froze while Add a rank was open turn Save off and say why", async () => {
    api.saveQuestRewards.mockRejectedValue({
      status: 400,
      data: { message: "Quest economics are frozen." },
    });
    const { user, panel } = await openAddRank();
    api.fetchQuestEffectiveTasks.mockResolvedValue(
      effectiveTasks(FIXTURE_QUEST_BEFORE._id, {
        ...CAPS_BEFORE,
        can_edit_rewards: false,
        freeze_reason: "QUEST_HAS_EFFECTS",
      }),
    );
    await user.type(within(panel).getByLabelText("Prize"), "150");
    await user.click(within(panel).getByRole("button", { name: "Add rank" }));

    expect(
      await within(panel).findByText(
        "These prizes are frozen: points or payouts are already recorded for this quest. To change prizes, create a new quest.",
      ),
    ).toBeTruthy();
    const save = within(panel).getByRole("button", { name: "Add rank" });
    expect((save as HTMLButtonElement).disabled).toBe(true);
  });

  it("L-4 0 days after the end is refused in the panel and nothing is sent", async () => {
    const { user, panel } = await openPayout();
    const days = within(panel).getByLabelText("Days after the quest ends");
    await user.clear(days);
    await user.type(days, "0");
    await user.click(within(panel).getByRole("button", { name: "Save" }));
    expect(
      within(panel).getByText(
        "Days after the quest ends must be a whole number from 1 to 365.",
      ),
    ).toBeTruthy();
    expect(api.saveQuestRewards).not.toHaveBeenCalled();
  });

  it("L-4 a viewer is not told about a failed lock read", async () => {
    perms.superAdmin = false;
    api.fetchQuestEffectiveTasks.mockRejectedValue({
      data: { message: "Lock service down" },
    });
    renderPage();
    expect(
      await screen.findByRole("table", { name: "Rank prizes" }),
    ).toBeTruthy();
    await locksRead();
    expect(screen.queryByText(/Could not load edit locks/i)).toBeNull();
    expect(screen.queryByText("Lock service down")).toBeNull();
  });

  it("L-4 consent refused again after the admin agreed shows plain words in the ask, not a second ask", async () => {
    serve(FIXTURE_QUEST_RUNNING, CAPS_RUNNING);
    api.saveQuestRewards.mockRejectedValue({
      data: {
        code: "QUEST_REWARD_LIVE_CHANGE_UNCONFIRMED",
        message:
          "This campaign is running. Re-submit with acknowledge_live_reward_change to proceed.",
      },
    });
    const { user, panel } = await openAddRank();
    await user.type(within(panel).getByLabelText("Prize"), "150");
    await user.click(within(panel).getByRole("button", { name: "Add rank" }));
    const ask = await screen.findByRole("dialog", {
      name: RUNNING_ASK,
    });
    await user.click(within(ask).getByRole("button", { name: "Add rank 6" }));
    expect((await within(ask).findByRole("alert")).textContent).toContain(
      "The quest started while you were editing, so its prizes locked.",
    );
    expect(document.body.textContent).not.toContain(
      "acknowledge_live_reward_change",
    );
    expect(api.saveQuestRewards).toHaveBeenCalledTimes(1);
  });

  it("L-4 a saved rank shows at once, before the list is read again", async () => {
    const relist = held<ResponseQuestDate[]>();
    api.fetchAdminQuests
      .mockResolvedValueOnce([FIXTURE_QUEST_BEFORE])
      .mockReturnValue(relist.promise);
    const { user, panel } = await openAddRank();
    await user.type(within(panel).getByLabelText("Prize"), "150");
    await user.click(within(panel).getByRole("button", { name: "Add rank" }));
    const table = screen.getByRole("table", { name: "Rank prizes" });
    expect(await within(table).findByText("150.00 THB")).toBeTruthy();
    expect(screen.getByText("3,150.00 THB")).toBeTruthy();
    expect(api.fetchAdminQuests).toHaveBeenCalledTimes(2);
  });

  it("L-4 Save stays off while a save is on its way, so one click sends one save", async () => {
    const save = held<ResponseQuestDate>();
    api.saveQuestRewards.mockReturnValue(save.promise);
    const { user, panel } = await openAddRank();
    const prize = within(panel).getByLabelText("Prize");
    await user.type(prize, "150");
    await user.click(within(panel).getByRole("button", { name: "Add rank" }));
    await waitFor(() =>
      expect(
        (
          within(panel).getByRole("button", {
            name: "Add rank",
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(true),
    );
    await user.type(prize, "{Enter}");
    expect(api.saveQuestRewards).toHaveBeenCalledTimes(1);
    save.resolve({
      ...FIXTURE_QUEST_BEFORE,
      rewards: [...FIXTURE_PRIZES, { rank: 6, reward: 150, currency: "THB" }],
    });
    expect(await screen.findByText("Rank 6 added: 150.00 THB.")).toBeTruthy();
  });

  it("L-4 a quest that starts in 60 days never sets a timer longer than the browser holds, and waits again when it fires early", async () => {
    const later = {
      ...FIXTURE_QUEST_BEFORE,
      start_date: new Date(FIXTURE_NOW_MS + 60 * 86_400_000).toISOString(),
      end_date: new Date(FIXTURE_NOW_MS + 90 * 86_400_000).toISOString(),
    };
    serve(later, CAPS_BEFORE);
    const timers = vi.spyOn(globalThis, "setTimeout");
    renderPage();
    expect(
      await screen.findByRole("button", { name: "Add a rank" }),
    ).toBeTruthy();
    const longest = () =>
      timers.mock.calls.filter(([, ms]) => Number(ms) === MAX_TIMER_MS);
    expect(
      Math.max(...timers.mock.calls.map(([, ms]) => Number(ms ?? 0))),
    ).toBeLessThanOrEqual(MAX_TIMER_MS);
    expect(longest()).toHaveLength(1);

    // 24.8 days pass and the quest has still not started: wait again.
    act(() => {
      (longest()[0][0] as () => void)();
    });
    await waitFor(() => expect(longest()).toHaveLength(2));
    expect(api.fetchQuestEffectiveTasks).toHaveBeenCalledTimes(1);
  });

  it("L-5 an ended quest with no prizes says none were set, and does not invite Add a rank", async () => {
    serve({ ...FIXTURE_QUEST_ENDED, rewards: [] }, CAPS_ENDED);
    renderPage();
    expect(
      await screen.findByText("No prizes were set for this quest."),
    ).toBeTruthy();
    await locksRead();
    expect(screen.queryByText(/Add a rank so/)).toBeNull();
    expect(screen.getByText("No prizes were set for this quest.")).toBeTruthy();
  });

  it("L-5 a quest to come with no prizes invites Add a rank, with the button there", async () => {
    serve({ ...FIXTURE_QUEST_BEFORE, rewards: [] }, CAPS_BEFORE);
    renderPage();
    expect(
      await screen.findByText(
        "Add a rank so the winners have something to win.",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add a rank" })).toBeTruthy();
  });
});

describe("RankPrizesPage: review round 3 (#4252)", () => {
  function freshClient() {
    return makeTestQueryClient();
  }

  async function openEdit(rank: number) {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: `Edit rank ${rank}` }),
    );
    const panel = await screen.findByRole("dialog", { name: `Rank ${rank}` });
    return { user, panel };
  }

  async function openPayout() {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Edit how prizes are paid" }),
    );
    const panel = await screen.findByRole("dialog", {
      name: "How prizes are paid",
    });
    return { user, panel };
  }

  /**
   * December's save is on its way when the list is read again without
   * December; the admin then picks January and opens Add a rank there.
   */
  async function decemberSaveThenJanuary() {
    const client = freshClient();
    api.fetchAdminQuests
      .mockResolvedValueOnce([FIXTURE_QUEST_BEFORE, JANUARY])
      .mockResolvedValue([JANUARY]);
    const save = held<ResponseQuestDate>();
    api.saveQuestRewards.mockReturnValueOnce(save.promise);
    const user = userEvent.setup();
    renderPage(client);
    await user.click(await screen.findByRole("button", { name: "Add a rank" }));
    const december = await screen.findByRole("dialog", { name: "Add rank 6" });
    await user.type(within(december).getByLabelText("Prize"), "150");
    await user.click(
      within(december).getByRole("button", { name: "Add rank" }),
    );
    await waitFor(() => expect(api.saveQuestRewards).toHaveBeenCalledTimes(1));
    expect(api.saveQuestRewards.mock.calls[0][0]).toBe(
      FIXTURE_QUEST_BEFORE._id,
    );

    await act(async () => {
      await client.invalidateQueries({ queryKey: questListQueryKey });
    });
    expect(
      await screen.findByText(/That quest is no longer in your list/),
    ).toBeTruthy();
    await user.selectOptions(screen.getByLabelText("Quest"), JANUARY._id);
    await user.click(await screen.findByRole("button", { name: "Add a rank" }));
    const january = await screen.findByRole("dialog", { name: "Add rank 3" });
    await user.type(within(january).getByLabelText("Prize"), "999");
    return { user, save, january };
  }

  it("L-1 the quest picker is off while a save is on its way, so a save cannot land on another quest", async () => {
    const save = held<ResponseQuestDate>();
    api.saveQuestRewards.mockReturnValueOnce(save.promise);
    const { user, panel } = await openAddRank();
    await user.type(within(panel).getByLabelText("Prize"), "150");
    await user.click(within(panel).getByRole("button", { name: "Add rank" }));
    await waitFor(() =>
      expect(
        (screen.getByLabelText("Quest") as HTMLSelectElement).disabled,
      ).toBe(true),
    );
    save.resolve({
      ...FIXTURE_QUEST_BEFORE,
      rewards: [...FIXTURE_PRIZES, { rank: 6, reward: 150, currency: "THB" }],
    });
    await waitFor(() =>
      expect(
        (screen.getByLabelText("Quest") as HTMLSelectElement).disabled,
      ).toBe(false),
    );
  });

  it("L-1 a save that succeeds after its quest left the screen leaves the shown quest's panel and typed prize alone, and names the quest it saved", async () => {
    const { save, january } = await decemberSaveThenJanuary();
    save.resolve({
      ...FIXTURE_QUEST_BEFORE,
      rewards: [...FIXTURE_PRIZES, { rank: 6, reward: 150, currency: "THB" }],
    });
    expect(
      await screen.findByText(
        "In GGQ December 2026, rank 6 added: 150.00 THB.",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "Add rank 3" })).toBe(january);
    expect(
      (within(january).getByLabelText("Prize") as HTMLInputElement).value,
    ).toBe("999");
  });

  it("L-1 a consent refusal for a quest no longer on screen opens no ask over another quest, and names the quest", async () => {
    const { save, january } = await decemberSaveThenJanuary();
    save.reject({
      data: {
        code: "QUEST_REWARD_LIVE_CHANGE_UNCONFIRMED",
        message: "Re-submit with acknowledge_live_reward_change to proceed.",
      },
    });
    const alert = await screen.findByText(
      /^Prizes in GGQ December 2026 were not saved\. Nothing changed\./,
    );
    expect(alert.getAttribute("role")).toBe("alert");
    expect(screen.queryByRole("dialog", { name: RUNNING_ASK })).toBeNull();
    expect(screen.getByRole("dialog", { name: "Add rank 3" })).toBe(january);
    expect(within(january).queryByRole("alert")).toBeNull();
    expect(api.saveQuestRewards).toHaveBeenCalledTimes(1);
  });

  it("L-4 a conflict re-read that renumbers the ladder resets the open rank to what it holds now, says so, and saves that rank", async () => {
    const renumbered = {
      ...FIXTURE_QUEST_BEFORE,
      config_revision: 5,
      // Another admin removed rank 2: the old rank 4 (300) is rank 3 now.
      rewards: [
        { rank: 1, reward: 1200, currency: "THB" },
        { rank: 2, reward: 500, currency: "THB" },
        { rank: 3, reward: 300, currency: "THB" },
        { rank: 4, reward: 200, currency: "THB" },
      ],
    };
    api.fetchAdminQuests
      .mockResolvedValueOnce([FIXTURE_QUEST_BEFORE])
      .mockResolvedValue([renumbered]);
    api.saveQuestRewards.mockRejectedValueOnce(CONFLICT);
    const { user, panel } = await openEdit(3);
    const prize = within(panel).getByLabelText("Prize") as HTMLInputElement;
    expect(prize.value).toBe("500");
    await user.clear(prize);
    await user.type(prize, "550");
    await user.click(within(panel).getByRole("button", { name: "Save prize" }));

    expect(
      await within(panel).findByText(
        "Rank 3 changed while you were editing: it is now 300.00 THB. Check it, then save again.",
      ),
    ).toBeTruthy();
    expect(prize.value).toBe("300");
    expect(within(panel).getByRole("alert").textContent).toContain(
      "The page has read the latest prizes",
    );

    await user.clear(prize);
    await user.type(prize, "350");
    await user.click(within(panel).getByRole("button", { name: "Save prize" }));
    await waitFor(() => expect(api.saveQuestRewards).toHaveBeenCalledTimes(2));
    expect(api.saveQuestRewards.mock.calls[1][1]).toMatchObject({
      expected_config_revision: 5,
      rewards: [
        { rank: 1, reward: 1200, currency: "THB" },
        { rank: 2, reward: 500, currency: "THB" },
        { rank: 3, reward: 350, currency: "THB" },
        { rank: 4, reward: 200, currency: "THB" },
      ],
    });
  });

  it("L-4 a conflict re-read where the open rank is gone closes its panel and keeps the refusal on the page", async () => {
    api.fetchAdminQuests
      .mockResolvedValueOnce([FIXTURE_QUEST_BEFORE])
      .mockResolvedValue([
        {
          ...FIXTURE_QUEST_BEFORE,
          config_revision: 5,
          rewards: FIXTURE_PRIZES.slice(0, 4),
        },
      ]);
    api.saveQuestRewards.mockRejectedValueOnce(CONFLICT);
    const { user, panel } = await openEdit(5);
    await user.clear(within(panel).getByLabelText("Prize"));
    await user.type(within(panel).getByLabelText("Prize"), "250");
    await user.click(within(panel).getByRole("button", { name: "Save prize" }));

    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Rank 5" })).toBeNull(),
    );
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain(
      "Rank 5 is no longer in this quest's prizes.",
    );
    expect(alert.textContent).toContain(
      "Quest reward configuration changed. Reload and try again.",
    );
  });

  it("L-5 a viewer with no quests is not told to create one", async () => {
    perms.superAdmin = false;
    api.fetchAdminQuests.mockResolvedValue([]);
    renderPage();
    expect(await screen.findByText("No quests to show")).toBeTruthy();
    expect(screen.queryByText(/Create a quest first/)).toBeNull();
  });

  it("L-5 a Super Admin with no quests is told to create one first", async () => {
    api.fetchAdminQuests.mockResolvedValue([]);
    renderPage();
    expect(await screen.findByText("No quests yet")).toBeTruthy();
    expect(
      screen.getByText(
        "Create a quest first, then come back to set its prizes.",
      ),
    ).toBeTruthy();
  });

  it("L-3 99 ranks still offer Add a rank, and rank 100 saves", async () => {
    serve({ ...FIXTURE_QUEST_BEFORE, rewards: ranks(99) }, CAPS_BEFORE);
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Add a rank" }));
    const panel = await screen.findByRole("dialog", { name: "Add rank 100" });
    await user.type(within(panel).getByLabelText("Prize"), "5");
    await user.click(within(panel).getByRole("button", { name: "Add rank" }));
    await waitFor(() => expect(api.saveQuestRewards).toHaveBeenCalledTimes(1));
    const sent = api.saveQuestRewards.mock.calls[0][1].rewards;
    expect(sent).toHaveLength(100);
    expect(sent[99]).toEqual({ rank: 100, reward: 5, currency: "THB" });
  });

  it("L-3 Enter in the prize box saves", async () => {
    const { user, panel } = await openAddRank();
    await user.type(within(panel).getByLabelText("Prize"), "150{Enter}");
    await waitFor(() => expect(api.saveQuestRewards).toHaveBeenCalledTimes(1));
    expect(api.saveQuestRewards.mock.calls[0][1].rewards[5]).toEqual({
      rank: 6,
      reward: 150,
      currency: "THB",
    });
  });

  it("L-3 a quest paid some days after the end is not offered 'when the quest ends'; a quest saved that way keeps the option", async () => {
    const { panel } = await openPayout();
    expect(
      [
        ...(within(panel).getByLabelText("Who pays") as HTMLSelectElement)
          .options,
      ].map((option) => [option.value, option.textContent]),
    ).toEqual([
      ["after_days", "By itself, into each winner wallet"],
      ["manual", "By hand"],
    ]);
    cleanup();

    serve(
      { ...FIXTURE_QUEST_BEFORE, reward_distribution_mode: "campaign_end" },
      CAPS_BEFORE,
    );
    const again = await openPayout();
    expect(
      [
        ...(within(again.panel).getByLabelText("Who pays") as HTMLSelectElement)
          .options,
      ].map((option) => option.value),
    ).toEqual(["after_days", "campaign_end", "manual"]);
  });

  it("L-3 days that cannot be read show no payout time, not the end", async () => {
    const { user, panel } = await openPayout();
    const days = within(panel).getByLabelText("Days after the quest ends");
    await user.clear(days);
    await user.type(days, "abc");
    expect(within(panel).getAllByText("—")).toHaveLength(2);
    expect(within(panel).queryByText("31/12/2026 · 23:59")).toBeNull();
  });

  it("L-3 the removal ask is drawn in the danger tone; the running-quest ask is not", async () => {
    const { user, panel } = await openEdit(2);
    await user.click(
      within(panel).getByRole("button", { name: "Remove rank" }),
    );
    const ask = await screen.findByRole("dialog", { name: "Remove rank 2?" });
    expect(
      within(ask).getByRole("button", { name: "Remove rank 2" }).className,
    ).toContain("bg-ggc-danger");
    cleanup();

    serve(FIXTURE_QUEST_RUNNING, CAPS_RUNNING);
    const added = await openAddRank();
    await added.user.type(within(added.panel).getByLabelText("Prize"), "150");
    await added.user.click(
      within(added.panel).getByRole("button", { name: "Add rank" }),
    );
    const running = await screen.findByRole("dialog", { name: RUNNING_ASK });
    expect(
      within(running).getByRole("button", { name: "Add rank 6" }).className,
    ).not.toContain("bg-ggc-danger");
  });

  it("L-3 picking another quest clears the last save's notice", async () => {
    api.fetchAdminQuests.mockResolvedValue([FIXTURE_QUEST_BEFORE, JANUARY]);
    const { user, panel } = await openAddRank();
    await user.type(within(panel).getByLabelText("Prize"), "150");
    await user.click(within(panel).getByRole("button", { name: "Add rank" }));
    expect(await screen.findByText("Rank 6 added: 150.00 THB.")).toBeTruthy();
    await waitFor(() =>
      expect(
        (screen.getByLabelText("Quest") as HTMLSelectElement).disabled,
      ).toBe(false),
    );
    await user.selectOptions(screen.getByLabelText("Quest"), JANUARY._id);
    await waitFor(() =>
      expect(screen.queryByText("Rank 6 added: 150.00 THB.")).toBeNull(),
    );
  });

  // Founder decision, 2 Nov 2026 (second batch, item 2): no amount changes
  // here, so the ask drops the banner-artwork warning; the add-rank ask
  // keeps it (1C above).
  it("M-1 the running-quest payout ask names the quest and keeps the pool, with no banner warning", async () => {
    serve(FIXTURE_QUEST_RUNNING, CAPS_RUNNING);
    const { user, panel } = await openPayout();
    await user.selectOptions(
      within(panel).getByLabelText("Who pays"),
      "manual",
    );
    await user.click(within(panel).getByRole("button", { name: "Save" }));
    const ask = await screen.findByRole("dialog", {
      name: "GGQ November 2026 is running",
    });
    expect(
      within(ask).getByText(
        "Members are competing for these prizes. Every prize stays as saved, and the prize pool stays at 3,000.00 THB; only how and when the prizes are paid changes.",
      ),
    ).toBeTruthy();
    expect(ask.textContent).not.toContain(BANNER_ARTWORK);
    expect(ask.textContent).not.toContain("banner artwork");
  });
});

describe("RankPrizesPage: review round 4 (#4252)", () => {
  const REFUSED_400 = {
    status: 400,
    data: {
      statusCode: 400,
      message: "Prize amount must be between 0 and 1,000,000.",
    },
  };

  function freshClient() {
    return makeTestQueryClient();
  }

  function isOff(name: string): boolean {
    return (screen.getByRole("button", { name }) as HTMLButtonElement).disabled;
  }

  /** Add rank 6 → Save, with the save held until the test answers it. */
  async function addSaveOnItsWay() {
    const save = held<ResponseQuestDate>();
    api.saveQuestRewards.mockReturnValueOnce(save.promise);
    const { user, panel } = await openAddRank();
    await user.type(within(panel).getByLabelText("Prize"), "150");
    await user.click(within(panel).getByRole("button", { name: "Add rank" }));
    await waitFor(() => expect(api.saveQuestRewards).toHaveBeenCalledTimes(1));
    return { user, panel, save };
  }

  it("L-1 Esc while a save is on its way keeps the panel, so its refusal shows where it was made", async () => {
    const { user, panel, save } = await addSaveOnItsWay();
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog", { name: "Add rank 6" })).toBe(panel);

    await act(async () => {
      save.reject(REFUSED_400);
    });
    const alert = await within(panel).findByRole("alert");
    expect(alert.textContent).toContain(
      "Prizes were not saved. Nothing changed.",
    );
    expect(alert.textContent).toContain(
      "Prize amount must be between 0 and 1,000,000.",
    );
    expect(
      (within(panel).getByLabelText("Prize") as HTMLInputElement).value,
    ).toBe("150");
  });

  it("L-1 the panel's close button does nothing while a save is on its way, and closes once it is back", async () => {
    const { user, panel, save } = await addSaveOnItsWay();
    await user.click(
      within(panel).getByRole("button", { name: "Close add rank 6" }),
    );
    expect(screen.getByRole("dialog", { name: "Add rank 6" })).toBe(panel);

    await act(async () => {
      save.reject(REFUSED_400);
    });
    await within(panel).findByRole("alert");
    await user.click(
      within(panel).getByRole("button", { name: "Close add rank 6" }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Add rank 6" })).toBeNull(),
    );
  });

  it("L-1 no other panel opens while a save is on its way, so its answer never lands in another rank's panel", async () => {
    const { save } = await addSaveOnItsWay();
    await waitFor(() => expect(isOff("Edit rank 2")).toBe(true));
    expect(isOff("Edit how prizes are paid")).toBe(true);
    expect(isOff("Add a rank")).toBe(true);
    expect(screen.queryByRole("dialog", { name: "Rank 2" })).toBeNull();

    await act(async () => {
      save.reject(REFUSED_400);
    });
    const panel = screen.getByRole("dialog", { name: "Add rank 6" });
    expect((await within(panel).findByRole("alert")).textContent).toContain(
      "Prizes were not saved. Nothing changed.",
    );
    expect(isOff("Edit rank 2")).toBe(false);
    expect(isOff("Edit how prizes are paid")).toBe(false);
    expect(isOff("Add a rank")).toBe(false);
  });

  it("L-1 a refusal whose panel closed under it (its quest left the list and came back mid-save) shows on the page", async () => {
    const client = freshClient();
    api.fetchAdminQuests
      .mockResolvedValueOnce([FIXTURE_QUEST_BEFORE, JANUARY])
      .mockResolvedValueOnce([JANUARY])
      .mockResolvedValue([FIXTURE_QUEST_BEFORE, JANUARY]);
    const save = held<ResponseQuestDate>();
    api.saveQuestRewards.mockReturnValueOnce(save.promise);
    const user = userEvent.setup();
    renderPage(client);
    await user.click(await screen.findByRole("button", { name: "Add a rank" }));
    const panel = await screen.findByRole("dialog", { name: "Add rank 6" });
    await user.type(within(panel).getByLabelText("Prize"), "150");
    await user.click(within(panel).getByRole("button", { name: "Add rank" }));
    await waitFor(() => expect(api.saveQuestRewards).toHaveBeenCalledTimes(1));

    await act(async () => {
      await client.invalidateQueries({ queryKey: questListQueryKey });
    });
    expect(
      await screen.findByText(/That quest is no longer in your list/),
    ).toBeTruthy();
    await act(async () => {
      await client.invalidateQueries({ queryKey: questListQueryKey });
    });
    await screen.findByRole("table", { name: "Rank prizes" });
    expect(screen.queryByRole("dialog", { name: "Add rank 6" })).toBeNull();

    await act(async () => {
      save.reject(REFUSED_400);
    });
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(
      "Prizes were not saved. Nothing changed. Prize amount must be between 0 and 1,000,000.",
    );
  });

  it("L-2 an ended quest says its prizes are fixed, not settled, so it never reads as paid", async () => {
    serve(FIXTURE_QUEST_ENDED, CAPS_ENDED);
    renderPage();
    expect(
      await screen.findByText(
        "This quest has ended. The prizes are fixed, so nothing here can change.",
      ),
    ).toBeTruthy();
    expect(document.body.textContent).not.toContain("settled");
  });

  it("L-3 a rank whose currency alone changed under an open edit says so", async () => {
    api.fetchAdminQuests
      .mockResolvedValueOnce([FIXTURE_QUEST_BEFORE])
      .mockResolvedValue([
        {
          ...FIXTURE_QUEST_BEFORE,
          config_revision: 5,
          rewards: FIXTURE_PRIZES.map((prize) =>
            prize.rank === 3 ? { ...prize, currency: "USD" } : prize,
          ),
        },
      ]);
    api.saveQuestRewards.mockRejectedValueOnce(CONFLICT);
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Edit rank 3" }),
    );
    const panel = await screen.findByRole("dialog", { name: "Rank 3" });
    await user.clear(within(panel).getByLabelText("Prize"));
    await user.type(within(panel).getByLabelText("Prize"), "550");
    await user.click(within(panel).getByRole("button", { name: "Save prize" }));

    expect(
      await within(panel).findByText(
        "Rank 3 changed while you were editing: it is now 500.00 USD. Check it, then save again.",
      ),
    ).toBeTruthy();
  });

  it("L-3 a quest that leaves the list and comes back does not bring back the panel that was open on it", async () => {
    const client = freshClient();
    api.fetchAdminQuests
      .mockResolvedValueOnce([FIXTURE_QUEST_BEFORE, JANUARY])
      .mockResolvedValueOnce([JANUARY])
      .mockResolvedValue([FIXTURE_QUEST_BEFORE, JANUARY]);
    const user = userEvent.setup();
    renderPage(client);
    await user.click(
      await screen.findByRole("button", { name: "Edit rank 2" }),
    );
    const panel = await screen.findByRole("dialog", { name: "Rank 2" });
    await user.clear(within(panel).getByLabelText("Prize"));
    await user.type(within(panel).getByLabelText("Prize"), "999");

    await act(async () => {
      await client.invalidateQueries({ queryKey: questListQueryKey });
    });
    expect(
      await screen.findByText(/That quest is no longer in your list/),
    ).toBeTruthy();

    await act(async () => {
      await client.invalidateQueries({ queryKey: questListQueryKey });
    });
    expect(
      await screen.findByRole("table", { name: "Rank prizes" }),
    ).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "Rank 2" })).toBeNull();
    expect(api.saveQuestRewards).not.toHaveBeenCalled();
  });

  describe("L-3 the running-quest ask after a refusal", () => {
    async function askRefusedOnce() {
      serve(FIXTURE_QUEST_RUNNING, CAPS_RUNNING);
      api.saveQuestRewards.mockRejectedValueOnce(REFUSED_400);
      const { user, panel } = await openAddRank();
      await user.type(within(panel).getByLabelText("Prize"), "150");
      await user.click(within(panel).getByRole("button", { name: "Add rank" }));
      const ask = await screen.findByRole("dialog", { name: RUNNING_ASK });
      await user.click(within(ask).getByRole("button", { name: "Add rank 6" }));
      expect((await within(ask).findByRole("alert")).textContent).toContain(
        "Prize amount must be between 0 and 1,000,000.",
      );
      return { user, panel, ask };
    }

    it("Confirm again clears the last refusal while the new try is on its way", async () => {
      const { user, ask } = await askRefusedOnce();
      const save = held<ResponseQuestDate>();
      api.saveQuestRewards.mockReturnValueOnce(save.promise);
      await user.click(within(ask).getByRole("button", { name: "Add rank 6" }));
      await waitFor(() =>
        expect(api.saveQuestRewards).toHaveBeenCalledTimes(2),
      );
      expect(within(ask).queryByRole("alert")).toBeNull();
      await act(async () => {
        save.resolve({
          ...FIXTURE_QUEST_RUNNING,
          rewards: [
            ...FIXTURE_PRIZES,
            { rank: 6, reward: 150, currency: "THB" },
          ],
        });
      });
      expect(await screen.findByText("Rank 6 added: 150.00 THB.")).toBeTruthy();
    });

    it("Cancel drops the refusal with the ask, so it never moves into the panel under it", async () => {
      const { user, panel, ask } = await askRefusedOnce();
      await user.click(within(ask).getByRole("button", { name: "Cancel" }));
      await waitFor(() =>
        expect(screen.queryByRole("dialog", { name: RUNNING_ASK })).toBeNull(),
      );
      expect(within(panel).queryByRole("alert")).toBeNull();
      expect(
        (within(panel).getByLabelText("Prize") as HTMLInputElement).value,
      ).toBe("150");
    });
  });
});

describe("RankPrizesPage: review round 5 (#4252)", () => {
  const REFUSED_400 = {
    status: 400,
    data: {
      statusCode: 400,
      message: "Prize amount must be between 0 and 1,000,000.",
    },
  };
  const TIMEOUT_MESSAGE =
    "Request timed out. The server may still be processing the upload — try again or check API connectivity.";
  const UNKNOWN_NEXT =
    "The page reads the saved prizes again: check them before you try again.";
  const REREAD_OFF = "Saves are off until the saved prizes are read again.";
  const READING_LOCKS =
    "Reading the edit locks: the edit controls show once that is done.";

  const FEBRUARY: ResponseQuestDate = {
    ...JANUARY,
    _id: "q_feb_2027",
    name: "GGQ February 2027",
    start_date: "2027-02-01T00:00:00+07:00",
    end_date: "2027-02-28T23:59:59+07:00",
  };

  function freshClient() {
    return makeTestQueryClient();
  }

  function isOff(button: HTMLElement): boolean {
    return (button as HTMLButtonElement).disabled;
  }

  function rowOf(table: HTMLElement, amount: string): HTMLElement | null {
    return within(table).getByText(amount).closest('[role="row"]');
  }

  it("H-1 in the frame, only the side panel docks in the panel layer; the page body stays in the page column, so it scrolls", async () => {
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={freshClient()}>
        <DetailPanelLayer>
          <div data-testid="page-column">
            <RankPrizesPage />
          </div>
        </DetailPanelLayer>
      </QueryClientProvider>,
    );
    const layer = screen.getByTestId("detail-panel-layer");
    const column = screen.getByTestId("page-column");
    const table = await screen.findByRole("table", { name: "Rank prizes" });
    for (const part of [
      screen.getByRole("heading", { name: "Rank prizes", level: 1 }),
      screen.getByLabelText("Quest"),
      table,
      screen.getByText("3,000.00 THB"),
    ]) {
      expect(column.contains(part)).toBe(true);
      expect(layer.contains(part)).toBe(false);
    }

    await user.click(
      await screen.findByRole("button", { name: "Edit rank 2" }),
    );
    const panel = await screen.findByRole("dialog", { name: "Rank 2" });
    expect(layer.contains(panel)).toBe(true);
    expect(column.contains(panel)).toBe(false);
  });

  it("M-1 the prize table fits the list's 640px cap, so the lock icons and each row's Edit show without a sideways scroll", async () => {
    renderPage();
    const table = await screen.findByRole("table", { name: "Rank prizes" });
    let cap: HTMLElement | null = table.parentElement;
    while (cap && !cap.className.split(/\s+/).includes("max-w-[640px]")) {
      cap = cap.parentElement;
    }
    expect(cap).not.toBeNull();
    const minWidth = Number.parseFloat(table.style.minWidth);
    expect(Number.isFinite(minWidth)).toBe(true);
    // The cap less the table frame's 1px borders.
    expect(minWidth).toBeLessThanOrEqual(638);
  });

  it("M-2 a save that timed out may have landed: the words say so, no retry goes before the list is read again, and the add panel never renumbers with the typed prize", async () => {
    const committed: ResponseQuestDate = {
      ...FIXTURE_QUEST_BEFORE,
      config_revision: 5,
      rewards: [...FIXTURE_PRIZES, { rank: 6, reward: 150, currency: "THB" }],
    };
    const reread = held<ResponseQuestDate[]>();
    api.fetchAdminQuests
      .mockResolvedValueOnce([FIXTURE_QUEST_BEFORE])
      .mockReturnValueOnce(reread.promise)
      .mockResolvedValue([committed]);
    api.saveQuestRewards.mockRejectedValueOnce(new Error(TIMEOUT_MESSAGE));
    const { user, panel } = await openAddRank();
    await user.type(within(panel).getByLabelText("Prize"), "150");
    await user.click(within(panel).getByRole("button", { name: "Add rank" }));

    const alert = await within(panel).findByRole("alert");
    expect(alert.textContent).toBe(
      `Prizes may have been saved: no clear answer came back. ${TIMEOUT_MESSAGE} ${UNKNOWN_NEXT}`,
    );
    expect(within(panel).getByText(REREAD_OFF)).toBeTruthy();
    expect(isOff(within(panel).getByRole("button", { name: "Add rank" }))).toBe(
      true,
    );

    await act(async () => {
      reread.resolve([committed]);
    });
    const moved = await screen.findByRole("dialog", { name: "Add rank 7" });
    expect(
      within(moved).getByText(
        "The prize list changed while this panel was open: it now adds rank 7, not rank 6. Check the list, then type the prize again.",
      ),
    ).toBeTruthy();
    expect(
      (within(moved).getByLabelText("Prize") as HTMLInputElement).value,
    ).toBe("");
    expect(within(moved).queryByText(REREAD_OFF)).toBeNull();
    const table = screen.getByRole("table", { name: "Rank prizes" });
    expect(within(table).getByText("150.00 THB")).toBeTruthy();
    // One more click adds nothing: the typed 150 is gone with rank 6.
    await user.click(within(moved).getByRole("button", { name: "Add rank" }));
    expect(api.saveQuestRewards).toHaveBeenCalledTimes(1);
  });

  it("M-2 a 5xx after the admin agreed closes the ask and says the prizes may have saved, so the next try is built from the list read again", async () => {
    serve(FIXTURE_QUEST_RUNNING, CAPS_RUNNING);
    api.saveQuestRewards.mockRejectedValueOnce({
      status: 500,
      data: { statusCode: 500, message: "Internal server error" },
    });
    const { user, panel } = await openAddRank();
    await user.type(within(panel).getByLabelText("Prize"), "150");
    await user.click(within(panel).getByRole("button", { name: "Add rank" }));
    const ask = await screen.findByRole("dialog", { name: RUNNING_ASK });
    await user.click(within(ask).getByRole("button", { name: "Add rank 6" }));

    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: RUNNING_ASK })).toBeNull(),
    );
    const alert = await within(panel).findByRole("alert");
    expect(alert.textContent).toBe(
      `Prizes may have been saved: no clear answer came back. Internal server error ${UNKNOWN_NEXT}`,
    );
    await waitFor(() => expect(api.fetchAdminQuests).toHaveBeenCalledTimes(2));
  });

  it("M-2 a 4xx refusal still says nothing changed and keeps the typed prize on the same rank", async () => {
    api.saveQuestRewards.mockRejectedValueOnce(REFUSED_400);
    const { user, panel } = await openAddRank();
    await user.type(within(panel).getByLabelText("Prize"), "150");
    await user.click(within(panel).getByRole("button", { name: "Add rank" }));
    expect((await within(panel).findByRole("alert")).textContent).toBe(
      "Prizes were not saved. Nothing changed. Prize amount must be between 0 and 1,000,000.",
    );
    await waitFor(() => expect(api.fetchAdminQuests).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("dialog", { name: "Add rank 6" })).toBe(panel);
    expect(
      (within(panel).getByLabelText("Prize") as HTMLInputElement).value,
    ).toBe("150");
  });

  describe("L-1 an open ask while saves are off", () => {
    async function askRefused() {
      api.saveQuestRewards.mockRejectedValueOnce(REFUSED_400);
      const { user, panel } = await openAddRank();
      await user.type(within(panel).getByLabelText("Prize"), "150");
      await user.click(within(panel).getByRole("button", { name: "Add rank" }));
      const ask = await screen.findByRole("dialog", { name: RUNNING_ASK });
      await user.click(within(ask).getByRole("button", { name: "Add rank 6" }));
      await within(ask).findByRole("alert");
      return { user, ask };
    }

    it("sends nothing after the lock read fails, and says why", async () => {
      serve(FIXTURE_QUEST_RUNNING, CAPS_RUNNING);
      api.fetchQuestEffectiveTasks
        .mockResolvedValueOnce(
          effectiveTasks(FIXTURE_QUEST_RUNNING._id, CAPS_RUNNING),
        )
        .mockRejectedValue({
          status: 503,
          data: { message: "Lock read down" },
        });
      const { user, ask } = await askRefused();
      await waitFor(() =>
        expect(within(ask).getByRole("alert").textContent).toContain(
          "Saves are off until the lock read works.",
        ),
      );
      expect(within(ask).getByRole("alert").textContent).toContain(
        "Prize amount must be between 0 and 1,000,000.",
      );
      await user.click(within(ask).getByRole("button", { name: "Add rank 6" }));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(api.saveQuestRewards).toHaveBeenCalledTimes(1);
    });

    it("sends nothing after the quest list cannot be read again, and says why", async () => {
      serve(FIXTURE_QUEST_RUNNING, CAPS_RUNNING);
      api.fetchAdminQuests
        .mockResolvedValueOnce([FIXTURE_QUEST_RUNNING])
        .mockRejectedValue({ status: 503, data: { message: "List down" } });
      const { user, ask } = await askRefused();
      await waitFor(() =>
        expect(within(ask).getByRole("alert").textContent).toContain(
          "Saves are off until the quest list loads again.",
        ),
      );
      await user.click(within(ask).getByRole("button", { name: "Add rank 6" }));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(api.saveQuestRewards).toHaveBeenCalledTimes(1);
    });
  });

  it("L-2 a viewer on frozen prizes is told why, not to create a revision or a quest", async () => {
    perms.superAdmin = false;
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
        "These prizes are frozen: this quest is a published revision.",
      ),
    ).toBeTruthy();
    expect(document.body.textContent).not.toContain("create a future revision");
    expect(document.body.textContent).not.toContain("create a new quest");
  });

  it("L-3 while the edit locks are read, a Super Admin is told why the edit controls are not there yet", async () => {
    const locks = held<ReturnType<typeof effectiveTasks>>();
    api.fetchQuestEffectiveTasks.mockReturnValueOnce(locks.promise);
    renderPage();
    expect(await screen.findByText(READING_LOCKS)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add a rank" })).toBeNull();

    await act(async () => {
      locks.resolve(effectiveTasks(FIXTURE_QUEST_BEFORE._id, CAPS_BEFORE));
    });
    expect(
      await screen.findByRole("button", { name: "Add a rank" }),
    ).toBeTruthy();
    expect(screen.queryByText(READING_LOCKS)).toBeNull();
  });

  it("L-3 a viewer, who gets no edit controls, is not told about the lock read", async () => {
    perms.superAdmin = false;
    const locks = held<ReturnType<typeof effectiveTasks>>();
    api.fetchQuestEffectiveTasks.mockReturnValueOnce(locks.promise);
    renderPage();
    await screen.findByRole("table", { name: "Rank prizes" });
    expect(screen.queryByText(READING_LOCKS)).toBeNull();
  });

  describe("L-4 saves on their way", () => {
    it("A1 the ask is busy while its save is on its way, so Confirm cannot send twice", async () => {
      serve(FIXTURE_QUEST_RUNNING, CAPS_RUNNING);
      const save = held<ResponseQuestDate>();
      api.saveQuestRewards.mockReturnValueOnce(save.promise);
      const { user, panel } = await openAddRank();
      await user.type(within(panel).getByLabelText("Prize"), "150");
      await user.click(within(panel).getByRole("button", { name: "Add rank" }));
      const ask = await screen.findByRole("dialog", { name: RUNNING_ASK });
      const confirm = within(ask).getByRole("button", { name: "Add rank 6" });
      await user.click(confirm);
      await waitFor(() =>
        expect(api.saveQuestRewards).toHaveBeenCalledTimes(1),
      );
      await waitFor(() => expect(isOff(confirm)).toBe(true));
      expect(ask.getAttribute("aria-busy")).toBe("true");
      await user.click(confirm);
      expect(api.saveQuestRewards).toHaveBeenCalledTimes(1);
      await act(async () => {
        save.resolve({
          ...FIXTURE_QUEST_RUNNING,
          rewards: [
            ...FIXTURE_PRIZES,
            { rank: 6, reward: 150, currency: "THB" },
          ],
        });
      });
    });

    it("A2 Remove rank is off while a save from its panel is on its way", async () => {
      const save = held<ResponseQuestDate>();
      api.saveQuestRewards.mockReturnValueOnce(save.promise);
      const user = userEvent.setup();
      renderPage();
      await user.click(
        await screen.findByRole("button", { name: "Edit rank 2" }),
      );
      const panel = await screen.findByRole("dialog", { name: "Rank 2" });
      const prize = within(panel).getByLabelText("Prize");
      await user.clear(prize);
      await user.type(prize, "900");
      await user.click(
        within(panel).getByRole("button", { name: "Save prize" }),
      );
      await waitFor(() =>
        expect(api.saveQuestRewards).toHaveBeenCalledTimes(1),
      );
      expect(
        isOff(within(panel).getByRole("button", { name: "Remove rank" })),
      ).toBe(true);
      await act(async () => {
        save.resolve(FIXTURE_QUEST_BEFORE);
      });
    });

    it("A3 the payout Save is off while its save is on its way", async () => {
      const save = held<ResponseQuestDate>();
      api.saveQuestRewards.mockReturnValueOnce(save.promise);
      const user = userEvent.setup();
      renderPage();
      await user.click(
        await screen.findByRole("button", { name: "Edit how prizes are paid" }),
      );
      const panel = await screen.findByRole("dialog", {
        name: "How prizes are paid",
      });
      const saveButton = within(panel).getByRole("button", { name: "Save" });
      await user.click(saveButton);
      await waitFor(() =>
        expect(api.saveQuestRewards).toHaveBeenCalledTimes(1),
      );
      expect(isOff(saveButton)).toBe(true);
      await user.click(saveButton);
      expect(api.saveQuestRewards).toHaveBeenCalledTimes(1);
      await act(async () => {
        save.resolve(FIXTURE_QUEST_BEFORE);
      });
    });
  });

  describe("L-4 page messages", () => {
    /**
     * December's add is on its way when December leaves the list; the admin
     * picks January, and December's save is then refused: the refusal names
     * December on January's page.
     */
    async function decemberRefusedOnJanuary() {
      const client = freshClient();
      api.fetchAdminQuests
        .mockResolvedValueOnce([FIXTURE_QUEST_BEFORE, JANUARY, FEBRUARY])
        .mockResolvedValue([JANUARY, FEBRUARY]);
      const save = held<ResponseQuestDate>();
      api.saveQuestRewards.mockReturnValueOnce(save.promise);
      const user = userEvent.setup();
      renderPage(client);
      await user.click(
        await screen.findByRole("button", { name: "Add a rank" }),
      );
      const december = await screen.findByRole("dialog", {
        name: "Add rank 6",
      });
      await user.type(within(december).getByLabelText("Prize"), "150");
      await user.click(
        within(december).getByRole("button", { name: "Add rank" }),
      );
      await waitFor(() =>
        expect(api.saveQuestRewards).toHaveBeenCalledTimes(1),
      );
      await act(async () => {
        await client.invalidateQueries({ queryKey: questListQueryKey });
      });
      await screen.findByText(/That quest is no longer in your list/);
      await user.selectOptions(screen.getByLabelText("Quest"), JANUARY._id);
      await screen.findByRole("table", { name: "Rank prizes" });
      await act(async () => {
        save.reject(REFUSED_400);
      });
      expect(
        await screen.findByText(
          /^Prizes in GGQ December 2026 were not saved\. Nothing changed\./,
        ),
      ).toBeTruthy();
      return { user };
    }

    it("B2 picking another quest clears the refusal of a quest no longer on screen", async () => {
      const { user } = await decemberRefusedOnJanuary();
      await user.selectOptions(screen.getByLabelText("Quest"), FEBRUARY._id);
      await waitFor(() =>
        expect(screen.queryByText(/were not saved/)).toBeNull(),
      );
    });

    it("B3 opening a panel clears the refusal of a quest no longer on screen", async () => {
      const { user } = await decemberRefusedOnJanuary();
      await user.click(
        await screen.findByRole("button", { name: "Add a rank" }),
      );
      await screen.findByRole("dialog", { name: "Add rank 3" });
      expect(screen.queryByText(/were not saved/)).toBeNull();
    });

    it("B4 a refusal in the removal ask is not shown again on the page behind it when its rank leaves the list", async () => {
      api.fetchAdminQuests
        .mockResolvedValueOnce([FIXTURE_QUEST_BEFORE])
        .mockResolvedValue([
          {
            ...FIXTURE_QUEST_BEFORE,
            config_revision: 5,
            rewards: FIXTURE_PRIZES.slice(0, 4),
          },
        ]);
      api.saveQuestRewards.mockRejectedValueOnce(REFUSED_400);
      const user = userEvent.setup();
      renderPage();
      await user.click(
        await screen.findByRole("button", { name: "Edit rank 5" }),
      );
      const panel = await screen.findByRole("dialog", { name: "Rank 5" });
      await user.click(
        within(panel).getByRole("button", { name: "Remove rank" }),
      );
      const ask = await screen.findByRole("dialog", { name: "Remove rank 5?" });
      await user.click(
        within(ask).getByRole("button", { name: "Remove rank 5" }),
      );
      await within(ask).findByRole("alert");
      // The list read again no longer has rank 5: its panel closes.
      await waitFor(() =>
        expect(screen.queryByRole("dialog", { name: "Rank 5" })).toBeNull(),
      );
      const alerts = screen.getAllByRole("alert");
      expect(alerts).toHaveLength(1);
      expect(ask.contains(alerts[0])).toBe(true);
    });

    it("B5 the running-quest ask closes when its quest leaves the list, and does not come back with the quest", async () => {
      const client = freshClient();
      api.fetchAdminQuests
        .mockResolvedValueOnce([FIXTURE_QUEST_RUNNING, JANUARY])
        .mockResolvedValueOnce([JANUARY])
        .mockResolvedValue([FIXTURE_QUEST_RUNNING, JANUARY]);
      api.fetchQuestEffectiveTasks.mockResolvedValue(
        effectiveTasks(FIXTURE_QUEST_RUNNING._id, CAPS_RUNNING),
      );
      const user = userEvent.setup();
      renderPage(client);
      await user.click(
        await screen.findByRole("button", { name: "Add a rank" }),
      );
      const panel = await screen.findByRole("dialog", { name: "Add rank 6" });
      await user.type(within(panel).getByLabelText("Prize"), "150");
      await user.click(within(panel).getByRole("button", { name: "Add rank" }));
      await screen.findByRole("dialog", { name: RUNNING_ASK });

      await act(async () => {
        await client.invalidateQueries({ queryKey: questListQueryKey });
      });
      await screen.findByText(/That quest is no longer in your list/);
      expect(screen.queryByRole("dialog", { name: RUNNING_ASK })).toBeNull();

      await act(async () => {
        await client.invalidateQueries({ queryKey: questListQueryKey });
      });
      await screen.findByRole("table", { name: "Rank prizes" });
      expect(screen.queryByRole("dialog", { name: RUNNING_ASK })).toBeNull();
      expect(api.saveQuestRewards).not.toHaveBeenCalled();
    });
  });

  it("L-4 (C6) the rank open in the side panel is marked in the list", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Edit rank 2" }),
    );
    await screen.findByRole("dialog", { name: "Rank 2" });
    const table = screen.getByRole("table", { name: "Rank prizes" });
    expect(rowOf(table, "800.00 THB")?.getAttribute("aria-current")).toBe(
      "true",
    );
    expect(rowOf(table, "500.00 THB")?.getAttribute("aria-current")).toBeNull();
  });

  it("L-4 (F3) a list read again with no quests at all says so, not that the picked quest left the list", async () => {
    const client = freshClient();
    api.fetchAdminQuests
      .mockResolvedValueOnce([FIXTURE_QUEST_BEFORE, JANUARY])
      .mockResolvedValue([]);
    const user = userEvent.setup();
    renderPage(client);
    await screen.findByRole("table", { name: "Rank prizes" });
    await user.selectOptions(screen.getByLabelText("Quest"), JANUARY._id);
    await act(async () => {
      await client.invalidateQueries({ queryKey: questListQueryKey });
    });
    expect(await screen.findByText("No quests yet")).toBeTruthy();
    expect(
      screen.queryByText(/That quest is no longer in your list/),
    ).toBeNull();
  });
});

describe("RankPrizesPage: on a phone, below 768px (#5707)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("each rank is a card with its prize and Edit, and Edit opens the same panel", async () => {
    stubViewport(390);
    const user = userEvent.setup();
    renderPage();
    const list = await screen.findByRole("list", { name: "Rank prizes" });
    expect(screen.queryByRole("table")).toBeNull();
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(5);
    expect(
      within(items[0]).getByRole("heading", { name: "Rank 1 prize" }),
    ).toBeTruthy();
    expect(within(items[0]).getByText("1,200.00 THB")).toBeTruthy();
    // Both facts on the card's face, never under More details (#5707 review
    // round 1, L1).
    expectOnCardFace(items[0], { rank: "1", prize: "1,200.00 THB" });
    const edit = await within(items[0]).findByRole("button", {
      name: "Edit rank 1",
    });
    expect(edit.closest("details")).toBeNull();
    await user.click(edit);
    expect(await screen.findByRole("dialog")).toBeTruthy();
  });

  it("a running quest's cards show the lock, not Edit", async () => {
    stubViewport(390);
    serve(FIXTURE_QUEST_RUNNING, CAPS_RUNNING);
    renderPage();
    const list = await screen.findByRole("list", { name: "Rank prizes" });
    await waitFor(() =>
      expect(within(list).getAllByText("Locked")).toHaveLength(5),
    );
    expect(
      within(list).queryByRole("button", { name: /^Edit rank/ }),
    ).toBeNull();
  });

  it("from 768px it is the table", async () => {
    stubViewport(768);
    renderPage();
    expect(
      await screen.findByRole("table", { name: "Rank prizes" }),
    ).toBeTruthy();
  });
});
