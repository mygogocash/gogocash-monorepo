// @vitest-environment happy-dom
/**
 * Edit quest, Rewards step (leftover-pages canvas board 4, step 3): the
 * stored prizes and payout read in, the locks before and after the start,
 * the ask on a running quest, and every save outcome of
 * `PATCH /point/admin-quest/:id/rewards`.
 */
import React from "react";
import { QueryClientProvider, onlineManager } from "@tanstack/react-query";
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

import { makeQueryClient } from "@/lib/query/queryClient";
import {
  questEffectiveTasksQueryKey,
  questListQueryKey,
} from "@/lib/query/questQueries";
import type {
  QuestEffectiveTasksResponse,
  QuestMutationCapabilities,
  QuestRewardSavePayload,
  ResponseQuestDate,
} from "@/types/quest";

const api = vi.hoisted(() => ({
  list: vi.fn(),
  effective: vi.fn(),
  saveCampaign: vi.fn(),
  saveTasks: vi.fn(),
  saveRewards: vi.fn(),
}));

const perms = vi.hoisted(() => ({
  canManage: true,
  apiRole: "superadmin" as string,
  canMutateGlobal: true,
  canChangeGlobalSetting: true,
}));

vi.mock("@/lib/query/questQueries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/query/questQueries")>()),
  fetchAdminQuests: api.list,
  // Each read answers with the revision of that moment, as the real route
  // does: a later list never changes an answer already given (#7489 review).
  fetchQuestEffectiveTasks: (questId: string) =>
    Promise.resolve(api.effective(questId)).then(answerNow),
  saveQuestCampaign: api.saveCampaign,
  saveQuestTasks: api.saveTasks,
  saveQuestRewards: api.saveRewards,
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: () => perms.canManage,
    canMutateGlobal: perms.canMutateGlobal,
    canChangeGlobalSetting: perms.canChangeGlobalSetting,
    apiRole: perms.apiRole,
  }),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: React.ComponentProps<"a">) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

import EditQuestPage from "./EditQuestPage";
import { clearUnsure, settleWrites } from "./editQuestHeld";

/** The tests' clock: 3 Dec 2026, noon in Bangkok. */
const NOW = new Date("2026-12-03T05:00:00.000Z");

/** Starts in 2030: before the start, whatever day the tests run. */
const BEFORE = {
  start_date: "2030-01-31T17:00:00.000Z",
  end_date: "2030-02-28T16:59:00.000Z",
  reward_distribution_scheduled_at: "2030-03-07T16:59:00.000Z",
};
/** Started in 2020 and ends in 2099: running, whatever day the tests run. */
const RUNNING = {
  start_date: "2020-01-01T00:00:00.000Z",
  end_date: "2099-12-31T16:59:00.000Z",
  reward_distribution_scheduled_at: "2100-01-07T16:59:00.000Z",
};

function quest(over: Partial<ResponseQuestDate> = {}): ResponseQuestDate {
  return {
    _id: "q1",
    name: "GGQ March 2030",
    quest_type: "ggq",
    campaign_revision: 3,
    config_revision: 7,
    reward_model: "legacy_v1",
    tasks: [],
    rewards: [
      { rank: 1, reward: 5000, currency: "THB" },
      { rank: 2, reward: 3000, currency: "THB" },
      { rank: 3, reward: 1500, currency: "THB" },
    ],
    reward_distribution_mode: "after_days",
    reward_distribution_delay_days: 7,
    status: "scheduled",
    __v: 0,
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
    ...BEFORE,
    facebook_page: "",
    facebook_post: "",
    line: "",
    banner_en: "",
    banner_th: "",
    sub_banner_en: "",
    sub_banner_th: "",
    ...over,
  } as ResponseQuestDate;
}

/** The capabilities answer in the API's own shape, checked by TypeScript. */
/** The quest's revision in the fake server's latest list answer. */
function serverRevision(): number {
  const settled = [...api.list.mock.settledResults].reverse();
  for (const result of settled) {
    if (result.type !== "fulfilled" || !Array.isArray(result.value)) continue;
    const row = (result.value as ResponseQuestDate[]).find(
      (item) => item._id === "q1",
    );
    if (row) return row.config_revision ?? 0;
  }
  return 7;
}

/**
 * The answer a read gets: a copy whose `config_revision` is the fake
 * server's when the read answers, so the list and the capabilities agree as
 * one server's would, and the answer never changes after it is given.
 */
function answerNow(
  answer: QuestEffectiveTasksResponse,
): QuestEffectiveTasksResponse {
  return {
    ...answer,
    config_revision: followsServer.has(answer)
      ? serverRevision()
      : answer.config_revision,
  };
}

/** Answers from caps(): a test that names a revision builds its own copy. */
const followsServer = new WeakSet<QuestEffectiveTasksResponse>();

/** A capabilities answer in the API's shape (its revision: see answerNow). */
function caps(
  over: Partial<QuestMutationCapabilities> = {},
): QuestEffectiveTasksResponse {
  const answer: QuestEffectiveTasksResponse = {
    contract_version: 1,
    quest_id: "q1",
    config_revision: 0,
    catalog_source: "canonical",
    stored_task_count: 0,
    effective_task_count: 0,
    capabilities: {
      can_edit_campaign_economics: true,
      can_edit_task_economics: true,
      can_edit_rewards: true,
      can_edit_rewards_live: false,
      can_edit_presentation: true,
      can_create_revision: false,
      freeze_reason: null,
      ...over,
    },
    revision_workflow: {
      workflow_enabled: false,
      task_v2_enabled: false,
      publish_ready: false,
      can_create_revision: false,
      can_publish: false,
      blockers: [],
    },
    tasks: [],
  };
  followsServer.add(answer);
  return answer;
}

const RUNNING_CAPS = {
  can_edit_campaign_economics: false,
  can_edit_task_economics: false,
  can_edit_rewards: false,
  can_edit_rewards_live: true,
};

function httpError(
  status: number,
  message: string,
  code?: string,
): Error & { response: unknown } {
  return Object.assign(new Error(message), {
    isAxiosError: true,
    response: {
      status,
      data: code ? { message, code } : { message },
      headers: {},
    },
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** The app's own client, retries and all, with only the wait zeroed. */
function appClient() {
  const client = makeQueryClient();
  client.setDefaultOptions({
    queries: { ...client.getDefaultOptions().queries, retryDelay: 0 },
  });
  return client;
}

function renderPage(client = appClient()) {
  return render(
    <QueryClientProvider client={client}>
      <main>
        <EditQuestPage questId="q1" />
      </main>
    </QueryClientProvider>,
  );
}

async function rewardsForm() {
  return screen.findByRole("form", { name: "Rewards" });
}

/** The Rewards form once the quest's capabilities have answered. */
async function openForm() {
  const form = await rewardsForm();
  await waitFor(() => expect(api.effective).toHaveBeenCalled());
  await waitFor(() =>
    expect(
      (within(form).getByLabelText("How prizes are paid") as HTMLSelectElement)
        .disabled,
    ).toBe(false),
  );
  return form;
}

function sent(call = 0): QuestRewardSavePayload {
  return api.saveRewards.mock.calls[call]?.[1] as QuestRewardSavePayload;
}

const saveRewards = (form: HTMLElement) =>
  within(form).getByRole("button", {
    name: /^(Save rewards|Saving…)$/,
  }) as HTMLButtonElement;

/** Save is off: drawn and disabled, or not drawn at all (read only). */
function saveOff(form: HTMLElement): boolean {
  const button = within(form).queryByRole("button", {
    name: /^(Save rewards|Saving…)$/,
  }) as HTMLButtonElement | null;
  return button === null || button.disabled;
}

const amountBox = (form: HTMLElement, rank: number) =>
  within(form).getByLabelText(`Reward for rank ${rank}`) as HTMLInputElement;

async function typeAmount(form: HTMLElement, rank: number, text: string) {
  const box = amountBox(form, rank);
  await userEvent.clear(box);
  if (text) await userEvent.type(box, text);
}

beforeEach(() => {
  // Only Date is faked, so every lock reads one fixed moment while timers,
  // promises and user events run as usual (#7489 review).
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  api.list.mockReset().mockResolvedValue([quest()]);
  api.effective.mockReset().mockResolvedValue(caps());
  api.saveCampaign.mockReset();
  api.saveTasks.mockReset();
  api.saveRewards.mockReset();
  perms.canManage = true;
  perms.apiRole = "superadmin";
  perms.canMutateGlobal = true;
  perms.canChangeGlobalSetting = true;
});

afterEach(() => {
  cleanup();
  settleWrites("q1");
  clearUnsure("q1", "rewards");
  vi.useRealTimers();
});

describe("EditQuestPage: Rewards, the stored prizes", () => {
  it("reads the ranks, the payout on the Bangkok clock and the prize pool", async () => {
    // A stored moment unlike the end date plus 7 days (07/03/2030 23:59), so
    // the shown payout can only come from the server (#7489 review).
    api.list.mockResolvedValue([
      quest({ reward_distribution_scheduled_at: "2030-03-09T05:30:00.000Z" }),
    ]);
    renderPage();
    const form = await openForm();
    expect(amountBox(form, 1).value).toBe("5000");
    expect(amountBox(form, 2).value).toBe("3000");
    expect(amountBox(form, 3).value).toBe("1500");
    expect(
      (within(form).getByLabelText("How prizes are paid") as HTMLSelectElement)
        .value,
    ).toBe("after_days");
    expect(
      (
        within(form).getByLabelText(
          "Days after the quest ends",
        ) as HTMLInputElement
      ).value,
    ).toBe("7");
    // The server's stored payout moment, read on the Bangkok clock.
    expect(within(form).getByText("09/03/2030")).toBeTruthy();
    expect(within(form).getByText("12:30")).toBeTruthy();
    expect(within(form).getByText("Scheduled")).toBeTruthy();
    expect(within(form).getByText("9,500.00 THB")).toBeTruthy();
    expect(saveRewards(form).disabled).toBe(true);
  });

  it("adds each currency on its own, never into one figure, and cuts to 2 decimals", async () => {
    api.list.mockResolvedValue([
      quest({
        rewards: [
          { rank: 1, reward: 125.509, currency: "usd" },
          { rank: 2, reward: 50, currency: "THB" },
        ],
      }),
    ]);
    renderPage();
    const form = await openForm();
    expect(within(form).getByText("125.50 USD + 50.00 THB")).toBeTruthy();
  });

  it("given prizes paid by hand > no payout date or time", async () => {
    api.list.mockResolvedValue([
      quest({
        reward_distribution_mode: "manual",
        reward_distribution_scheduled_at: null,
      }),
    ]);
    renderPage();
    const form = await openForm();
    expect(
      within(form).queryByLabelText("Days after the quest ends"),
    ).toBeNull();
    expect(within(form).getAllByText("—")).toHaveLength(2);
    expect(
      within(form).getByText("By hand", { selector: "span" }),
    ).toBeTruthy();
    // No payout date, so no promise of one (#7489 review).
    expect(
      within(form).getByText(
        "What each rank wins when the quest ends. Paid by hand, so there is no payout date.",
      ),
    ).toBeTruthy();
    expect(within(form).queryByText(/winner's wallet/)).toBeNull();
  });
});

describe("EditQuestPage: Rewards, who can change what", () => {
  it("given an admin below Super Admin > reads only, no Save", async () => {
    perms.apiRole = "admin";
    renderPage();
    const form = await rewardsForm();
    expect(amountBox(form, 1).disabled).toBe(true);
    expect(
      (
        within(form).getByRole("button", {
          name: "Add a rank",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(
      within(form).queryByRole("button", { name: "Save rewards" }),
    ).toBeNull();
    expect(api.effective).not.toHaveBeenCalled();
  });

  it("given a running quest > saved ranks are locked, a rank can still be added", async () => {
    api.list.mockResolvedValue([quest(RUNNING)]);
    api.effective.mockResolvedValue(caps(RUNNING_CAPS));
    renderPage();
    const form = await openForm();
    expect(within(form).getAllByText("Locked")).toHaveLength(3);
    expect(amountBox(form, 1).disabled).toBe(true);
    expect(
      within(form).queryByRole("button", { name: /^Remove rank/ }),
    ).toBeNull();
    await userEvent.click(
      within(form).getByRole("button", { name: "Add a rank" }),
    );
    expect(amountBox(form, 4).disabled).toBe(false);
    expect(
      within(form).getByRole("button", { name: "Remove rank 4" }),
    ).toBeTruthy();
  });

  it("given an ended quest > nothing can change, and it says why", async () => {
    api.list.mockResolvedValue([
      quest({
        start_date: "2020-01-01T00:00:00.000Z",
        end_date: "2020-01-31T16:59:00.000Z",
      }),
    ]);
    api.effective.mockResolvedValue(
      caps({ ...RUNNING_CAPS, can_edit_rewards_live: false }),
    );
    renderPage();
    const form = await rewardsForm();
    expect(await within(form).findByText(/This quest has ended/)).toBeTruthy();
    expect(
      (within(form).getByLabelText("How prizes are paid") as HTMLSelectElement)
        .disabled,
    ).toBe(true);
    expect(saveRewards(form).disabled).toBe(true);
  });

  it("given frozen prizes > says why and the way out", async () => {
    api.effective.mockResolvedValue(
      caps({ freeze_reason: "QUEST_HAS_EFFECTS" }),
    );
    renderPage();
    const form = await rewardsForm();
    expect(
      await within(form).findByText(
        /These prizes are frozen: points or payouts are already recorded for this quest\. To change prizes, create a new quest\./,
      ),
    ).toBeTruthy();
    expect(amountBox(form, 1).disabled).toBe(true);
  });

  it("given no answer about the capabilities > nothing can be changed", async () => {
    api.effective.mockResolvedValue({});
    renderPage();
    const form = await rewardsForm();
    expect(
      await screen.findByText(/did not say what this quest lets you change/),
    ).toBeTruthy();
    expect(amountBox(form, 1).disabled).toBe(true);
    expect(
      within(form).queryByRole("button", { name: "Save rewards" }),
    ).toBeNull();
  });
});

describe("EditQuestPage: Rewards, Save", () => {
  it("saves the whole list once on a double click, on the revision it started from, then reads again and says so", async () => {
    const reply = deferred<ResponseQuestDate>();
    api.saveRewards.mockReturnValue(reply.promise);
    renderPage();
    const form = await openForm();
    await typeAmount(form, 1, "6,000.509");
    await userEvent.click(saveRewards(form));
    await userEvent.click(saveRewards(form));
    expect(api.saveRewards).toHaveBeenCalledTimes(1);
    expect(api.saveRewards.mock.calls[0]?.[0]).toBe("q1");
    expect(sent()).toEqual({
      rewards: [
        { rank: 1, reward: 6000.5, currency: "THB" },
        { rank: 2, reward: 3000, currency: "THB" },
        { rank: 3, reward: 1500, currency: "THB" },
      ],
      reward_distribution_mode: "after_days",
      reward_distribution_delay_days: 7,
      expected_config_revision: 7,
    });

    const saved = quest({
      config_revision: 8,
      rewards: [
        { rank: 1, reward: 6000.5, currency: "THB" },
        { rank: 2, reward: 3000, currency: "THB" },
        { rank: 3, reward: 1500, currency: "THB" },
      ],
    });
    const reread = deferred<ResponseQuestDate[]>();
    api.list.mockReturnValue(reread.promise);
    await act(async () => {
      reply.resolve(saved);
    });
    expect(within(form).queryByText(/Rewards saved/)).toBeNull();
    await act(async () => {
      reread.resolve([saved]);
    });
    const done = await within(form).findByText(
      "Rewards saved: 3 ranks, 10,500.50 THB in all.",
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(done.closest("[tabindex]")),
    );
    expect(saveRewards(form).disabled).toBe(true);
  });

  it("sends a saved prize exactly as stored, never re-cut, when another rank changes", async () => {
    api.list.mockResolvedValue([
      quest({
        rewards: [
          { rank: 1, reward: 1000.129, currency: "thb" },
          { rank: 2, reward: 500, currency: "USD" },
        ],
      }),
    ]);
    api.saveRewards.mockResolvedValue(quest({ config_revision: 8 }));
    renderPage();
    const form = await openForm();
    await typeAmount(form, 2, "600");
    await userEvent.click(saveRewards(form));
    await waitFor(() => expect(api.saveRewards).toHaveBeenCalledTimes(1));
    expect(sent().rewards).toEqual([
      { rank: 1, reward: 1000.129, currency: "THB" },
      { rank: 2, reward: 600, currency: "USD" },
    ]);
  });

  it("given a prize typed with one decimal place > sends tenths, never hundredths (#7489 review)", async () => {
    api.saveRewards.mockResolvedValue(quest({ config_revision: 8 }));
    renderPage();
    const form = await openForm();
    await typeAmount(form, 3, "1500.5");
    await userEvent.click(saveRewards(form));
    await waitFor(() => expect(api.saveRewards).toHaveBeenCalledTimes(1));
    expect(sent().rewards).toEqual([
      { rank: 1, reward: 5000, currency: "THB" },
      { rank: 2, reward: 3000, currency: "THB" },
      { rank: 3, reward: 1500.5, currency: "THB" },
    ]);
  });

  it("removes a rank, moves the ranks after it up, and adds a new one at the end", async () => {
    api.saveRewards.mockResolvedValue(quest({ config_revision: 8 }));
    renderPage();
    const form = await openForm();
    await userEvent.click(
      within(form).getByRole("button", { name: "Remove rank 2" }),
    );
    expect(document.activeElement?.textContent).toBe("2 ranks");
    expect(document.activeElement).toHaveAttribute("tabindex", "-1");
    expect(amountBox(form, 2).value).toBe("1500");
    expect(within(form).getByText("6,500.00 THB")).toBeTruthy();
    await userEvent.click(
      within(form).getByRole("button", { name: "Add a rank" }),
    );
    await typeAmount(form, 3, "250");
    await userEvent.click(saveRewards(form));
    await waitFor(() => expect(api.saveRewards).toHaveBeenCalledTimes(1));
    expect(sent().rewards).toEqual([
      { rank: 1, reward: 5000, currency: "THB" },
      { rank: 2, reward: 1500, currency: "THB" },
      { rank: 3, reward: 250, currency: "THB" },
    ]);
  });

  it("changes when prizes are paid: when the quest ends sends no days", async () => {
    api.saveRewards.mockResolvedValue(quest({ config_revision: 8 }));
    renderPage();
    const form = await openForm();
    await userEvent.selectOptions(
      within(form).getByLabelText("How prizes are paid"),
      "campaign_end",
    );
    // Paid at the end itself, on the Bangkok clock.
    expect(within(form).getByText("28/02/2030")).toBeTruthy();
    await userEvent.click(saveRewards(form));
    await waitFor(() => expect(api.saveRewards).toHaveBeenCalledTimes(1));
    expect(sent()).toMatchObject({
      reward_distribution_mode: "campaign_end",
      reward_distribution_delay_days: 0,
    });
  });

  it("given a prize that is not a number > says why on it, focuses it, sends nothing", async () => {
    renderPage();
    const form = await openForm();
    await typeAmount(form, 2, "abc");
    await userEvent.click(saveRewards(form));
    expect(
      within(form).getByText("The prize must be a number, 0 or more."),
    ).toBeTruthy();
    expect(document.activeElement).toBe(amountBox(form, 2));
    expect(api.saveRewards).not.toHaveBeenCalled();
  });

  it("given days out of range > says why on the field, focuses it, sends nothing", async () => {
    renderPage();
    const form = await openForm();
    const days = within(form).getByLabelText("Days after the quest ends");
    await userEvent.clear(days);
    await userEvent.type(days, "400");
    await userEvent.click(saveRewards(form));
    expect(
      within(form).getByText(
        "Days after the quest ends must be a whole number from 1 to 365.",
      ),
    ).toBeTruthy();
    expect(document.activeElement).toBe(days);
    expect(api.saveRewards).not.toHaveBeenCalled();
  });

  it("given every rank removed > asks for one, sends nothing", async () => {
    renderPage();
    const form = await openForm();
    for (const rank of [3, 2, 1]) {
      await userEvent.click(
        within(form).getByRole("button", { name: `Remove rank ${rank}` }),
      );
    }
    await userEvent.click(saveRewards(form));
    expect(
      within(form).getByText(
        "A quest needs at least one prize. Add a rank before saving.",
      ),
    ).toBeTruthy();
    expect(api.saveRewards).not.toHaveBeenCalled();
  });

  it("given a running quest > asks first, and sends the consent only once agreed", async () => {
    api.list.mockResolvedValue([quest(RUNNING)]);
    api.effective.mockResolvedValue(caps(RUNNING_CAPS));
    api.saveRewards.mockResolvedValue(
      quest({ ...RUNNING, config_revision: 8 }),
    );
    renderPage();
    const form = await openForm();
    await userEvent.click(
      within(form).getByRole("button", { name: "Add a rank" }),
    );
    await typeAmount(form, 4, "500");
    await userEvent.click(saveRewards(form));
    const ask = await screen.findByRole("dialog");
    expect(ask.textContent).toContain("GGQ March 2030 is running");
    expect(ask.textContent).toContain(
      "Prize pool now 9,500.00 THB; after this save, 10,000.00 THB.",
    );
    expect(ask.textContent).toContain("The banner artwork still shows");
    expect(api.saveRewards).not.toHaveBeenCalled();
    await userEvent.click(
      within(ask).getByRole("button", { name: "Save rewards" }),
    );
    await waitFor(() => expect(api.saveRewards).toHaveBeenCalledTimes(1));
    expect(sent()).toMatchObject({
      acknowledge_live_reward_change: true,
      rewards: [
        { rank: 1, reward: 5000, currency: "THB" },
        { rank: 2, reward: 3000, currency: "THB" },
        { rank: 3, reward: 1500, currency: "THB" },
        { rank: 4, reward: 500, currency: "THB" },
      ],
    });
  });

  it("given the quest started between the read and the save > asks first, then sends the consent", async () => {
    api.saveRewards
      .mockRejectedValueOnce(
        httpError(
          409,
          "This campaign is running.",
          "QUEST_REWARD_LIVE_CHANGE_UNCONFIRMED",
        ),
      )
      .mockResolvedValueOnce(quest({ config_revision: 8 }));
    renderPage();
    const form = await openForm();
    // A new rank: still allowed once it runs, so the consent can carry it.
    await userEvent.click(
      within(form).getByRole("button", { name: "Add a rank" }),
    );
    await typeAmount(form, 4, "500");
    await userEvent.click(saveRewards(form));
    const ask = await screen.findByRole("dialog");
    expect(sent(0).acknowledge_live_reward_change).toBeUndefined();
    expect(within(form).queryByText("This campaign is running.")).toBeNull();
    await userEvent.click(
      within(ask).getByRole("button", { name: "Save rewards" }),
    );
    await waitFor(() => expect(api.saveRewards).toHaveBeenCalledTimes(2));
    expect(sent(1).acknowledge_live_reward_change).toBe(true);
  });

  it("given a conflict > the server's words and Reload, which reads again", async () => {
    api.saveRewards.mockRejectedValue(
      httpError(
        409,
        "Quest reward configuration changed. Reload and try again.",
        "QUEST_CONFIG_REVISION_CONFLICT",
      ),
    );
    renderPage();
    const form = await openForm();
    await typeAmount(form, 1, "5500");
    await userEvent.click(saveRewards(form));
    const reload = await within(form).findByRole("button", { name: "Reload" });
    // The server's own reason, not a generic line (#7489 review).
    expect(
      within(form).getByText(
        /Quest reward configuration changed\. Reload and try again\./,
      ),
    ).toBeTruthy();
    // The same copy would be refused the same way: Save stays off (#7489
    // review).
    expect((saveRewards(form) as HTMLButtonElement).disabled).toBe(true);
    // The first read moves only the campaign revision, which a Rewards save
    // does not check: the conflict stays and Reload is offered again.
    api.list.mockResolvedValue([
      quest({ campaign_revision: (quest().campaign_revision ?? 0) + 1 }),
    ]);
    const reads = api.list.mock.calls.length;
    await userEvent.click(reload);
    await waitFor(() =>
      expect(api.list.mock.calls.length).toBeGreaterThan(reads),
    );
    const still = await within(form).findByText(
      /still the copy the save was refused on/,
    );
    expect(document.activeElement).toBe(still.closest("[tabindex]"));
    // Once the server answers the newer copy, the conflict clears.
    api.list.mockResolvedValue([quest({ config_revision: 8 })]);
    await userEvent.click(within(form).getByRole("button", { name: "Reload" }));
    await waitFor(() =>
      expect(within(form).queryByRole("button", { name: "Reload" })).toBeNull(),
    );
    expect(within(form).queryByText(/Rewards saved/)).toBeNull();
    expect(api.saveRewards).toHaveBeenCalledTimes(1);
    expect((saveRewards(form) as HTMLButtonElement).disabled).toBe(false);
  });

  it("given a conflict and Reload's read fails > the conflict stays and says why", async () => {
    api.saveRewards.mockRejectedValue(
      httpError(
        409,
        "Quest reward configuration changed. Reload and try again.",
        "QUEST_CONFIG_REVISION_CONFLICT",
      ),
    );
    renderPage();
    const form = await openForm();
    await typeAmount(form, 1, "5500");
    await userEvent.click(saveRewards(form));
    const reload = await within(form).findByRole("button", { name: "Reload" });
    api.list.mockRejectedValue(httpError(503, "Down"));
    await userEvent.click(reload);
    const words = await within(form).findByText(
      /could not be read, so the rewards are still the older copy/,
    );
    expect(words.closest("[role='status']")).not.toBeNull();
    expect(document.activeElement).toBe(words.closest("[tabindex]"));
    expect(within(form).getByRole("button", { name: "Reload" })).toBeTruthy();
    expect(api.saveRewards).toHaveBeenCalledTimes(1);
  });

  it("given a conflict and Reload's read is refused > the server's words, no Reload, the conflict stays", async () => {
    api.saveRewards.mockRejectedValue(
      httpError(
        409,
        "Quest reward configuration changed. Reload and try again.",
        "QUEST_CONFIG_REVISION_CONFLICT",
      ),
    );
    renderPage();
    const form = await openForm();
    await typeAmount(form, 1, "5500");
    await userEvent.click(saveRewards(form));
    const reload = await within(form).findByRole("button", { name: "Reload" });
    api.list.mockRejectedValue(httpError(403, "Super Admin only."));
    await userEvent.click(reload);
    const refusal = await screen.findByText(/Super Admin only\./, {
      selector: "[role='alert']",
    });
    // Said once, by the page's own list line (#7485 review).
    expect(
      screen.getAllByText(/Super Admin only\./, { selector: "[role='alert']" }),
    ).toHaveLength(1);
    // Reloading again cannot change a refusal (#7489 review).
    expect(within(form).queryByRole("button", { name: "Reload" })).toBeNull();
    // The conflict itself stays: a refused read settles nothing (#7489 review).
    expect(
      within(form).getByText(/Quest reward configuration changed\./),
    ).toBeTruthy();
    expect(document.activeElement).toBe(refusal);
    expect(api.saveRewards).toHaveBeenCalledTimes(1);
  });

  it("given a refusal > nothing saved, the edit kept", async () => {
    api.saveRewards.mockRejectedValue(
      httpError(403, "Only a Super Admin can change quest prizes."),
    );
    renderPage();
    const form = await openForm();
    await typeAmount(form, 1, "5500");
    await userEvent.click(saveRewards(form));
    expect(
      await within(form).findByText(
        /Only a Super Admin can change quest prizes\./,
      ),
    ).toBeTruthy();
    expect(amountBox(form, 1).value).toBe("5500");
    expect(document.activeElement).not.toBe(document.body);
    // Sending the same draft again cannot change a refusal: Save stays off,
    // by button and by Enter, until the draft changes (#7489 review).
    expect(saveRewards(form).disabled).toBe(true);
    fireEvent.submit(form);
    await act(async () => {});
    expect(api.saveRewards).toHaveBeenCalledTimes(1);
    await typeAmount(form, 1, "5600");
    expect(saveRewards(form).disabled).toBe(false);
  });

  it("given your own save still finishing > its read never says someone else saved (#7489 review)", async () => {
    const saved = quest({
      config_revision: 8,
      rewards: [
        { rank: 1, reward: 5500, currency: "THB" },
        { rank: 2, reward: 3000, currency: "THB" },
        { rank: 3, reward: 1500, currency: "THB" },
      ],
    });
    api.saveRewards.mockResolvedValue(saved);
    renderPage();
    const form = await openForm();
    await typeAmount(form, 1, "5500");
    // The save's follow-up list read shows the new copy; the capabilities
    // read after it is still out.
    api.list.mockResolvedValue([saved]);
    const later = deferred<QuestEffectiveTasksResponse>();
    api.effective.mockReturnValue(later.promise);
    const capsReads = api.effective.mock.calls.length;
    await userEvent.click(saveRewards(form));
    await waitFor(() =>
      expect(api.effective.mock.calls.length).toBeGreaterThan(capsReads),
    );
    await act(async () => {});
    expect(
      within(form).queryByText(
        /saved this quest.s rewards while you were editing/,
      ),
    ).toBeNull();
    expect(
      within(form).queryByRole("button", {
        name: "Start again from the latest",
      }),
    ).toBeNull();
    // The save is still out: no notice yet (#7489 review).
    expect(within(form).queryByText(/Rewards saved/)).toBeNull();
    await act(async () => {
      later.resolve(caps());
    });
    await within(form).findByText(/Rewards saved/);
    expect(
      within(form).queryByText(
        /saved this quest.s rewards while you were editing/,
      ),
    ).toBeNull();
  });

  it("given someone else's save while editing > says so and saves nothing until starting again", async () => {
    const client = appClient();
    renderPage(client);
    const form = await openForm();
    await typeAmount(form, 1, "5500");
    api.list.mockResolvedValue([
      quest({
        config_revision: 8,
        rewards: [{ rank: 1, reward: 9000, currency: "THB" }],
      }),
    ]);
    await act(async () => {
      await client.invalidateQueries();
    });
    expect(
      await within(form).findByText(
        /saved this quest.s rewards while you were editing/,
      ),
    ).toBeTruthy();
    expect(saveRewards(form).disabled).toBe(true);
    await userEvent.click(
      within(form).getByRole("button", { name: "Start again from the latest" }),
    );
    expect(amountBox(form, 1).value).toBe("9000");
    // The button is gone: focus lands on the rank list's heading (#7489
    // review).
    expect(document.activeElement?.tagName).toMatch(/^H[1-6]$/);
    expect(document.activeElement).toHaveAttribute("tabindex", "-1");
  });

  it("while the rewards save, the other steps' Save waits too (one write at a time)", async () => {
    const reply = deferred<ResponseQuestDate>();
    api.saveRewards.mockReturnValue(reply.promise);
    renderPage();
    const form = await openForm();
    await typeAmount(form, 1, "5500");
    await userEvent.click(saveRewards(form));
    const general = screen.getByRole("form", { name: "General" });
    expect(
      (within(general).getByLabelText("Name") as HTMLInputElement).disabled,
    ).toBe(true);
    await act(async () => {
      reply.resolve(quest({ config_revision: 8 }));
    });
  });
});

describe("EditQuestPage: Rewards, a save with no clear answer", () => {
  async function saveWithNoAnswer(client = appClient()) {
    api.saveRewards.mockRejectedValueOnce(
      new Error("timeout of 30000ms exceeded"),
    );
    const view = renderPage(client);
    const form = await openForm();
    await typeAmount(form, 1, "5500");
    await userEvent.click(saveRewards(form));
    await within(form).findByRole("button", { name: /try again/i });
    return { view, client };
  }

  async function remount(client: ReturnType<typeof appClient>) {
    renderPage(client);
    return rewardsForm();
  }

  it("keeps the rewards as sent and every write off, General's too, across a revisit", async () => {
    const { view, client } = await saveWithNoAnswer();
    view.unmount();
    const form = await remount(client);
    expect(await within(form).findByText(/no clear answer/)).toBeTruthy();
    expect(amountBox(form, 1).value).toBe("5500");
    expect(amountBox(form, 1).disabled).toBe(true);
    expect(saveRewards(form).disabled).toBe(true);
    const general = screen.getByRole("form", { name: "General" });
    expect(
      (within(general).getByLabelText("Name") as HTMLInputElement).disabled,
    ).toBe(true);
  });

  it("Send the rewards again sends what was sent, on the same revision", async () => {
    const { view, client } = await saveWithNoAnswer();
    view.unmount();
    const form = await remount(client);
    api.saveRewards.mockResolvedValueOnce(quest({ config_revision: 8 }));
    await userEvent.click(
      await within(form).findByRole("button", {
        name: "Send the rewards again",
      }),
    );
    await waitFor(() => expect(api.saveRewards).toHaveBeenCalledTimes(2));
    expect(sent(1)).toEqual(sent(0));
  });

  it("given the admin lost Super Admin before coming back > Check stays, Send again is gone", async () => {
    const { view, client } = await saveWithNoAnswer();
    view.unmount();
    perms.apiRole = "admin";
    const form = await remount(client);
    expect(
      await within(form).findByRole("button", {
        name: "Check if the rewards were saved",
      }),
    ).toBeTruthy();
    expect(
      within(form).queryByRole("button", { name: "Send the rewards again" }),
    ).toBeNull();
    expect(api.saveRewards).toHaveBeenCalledTimes(1);
  });

  it("Check, and nothing moved > not saved, the hold stays until Edit the rewards again (#7489 security review)", async () => {
    const { view, client } = await saveWithNoAnswer();
    view.unmount();
    const form = await remount(client);
    await userEvent.click(
      await within(form).findByRole("button", {
        name: "Check if the rewards were saved",
      }),
    );
    const words = await within(form).findByText(
      /Your save was not in the quest just read, but it may still land/,
    );
    expect(document.activeElement).toBe(words.closest("[tabindex]"));
    expect(words.closest("[role='status']")).not.toBeNull();
    // The first save can still land: every write stays off, General's too.
    await act(async () => {});
    expect(saveRewards(form).disabled).toBe(true);
    const general = screen.getByRole("form", { name: "General" });
    expect(
      (within(general).getByLabelText("Name") as HTMLInputElement).disabled,
    ).toBe(true);
    expect(amountBox(form, 1).value).toBe("5500");
    // The admin's own choice opens the edit again.
    await userEvent.click(
      within(form).getByRole("button", { name: "Edit the rewards again" }),
    );
    const again = await within(form).findByText(
      /Your changes are still here, and Save rewards sends them/,
    );
    expect(document.activeElement).toBe(again.closest("[tabindex]"));
    await waitFor(() => expect(saveRewards(form).disabled).toBe(false));
    expect(amountBox(form, 1).value).toBe("5500");
  });

  it("Check, and the prizes hold the change > says they are saved", async () => {
    const { view, client } = await saveWithNoAnswer();
    view.unmount();
    const form = await remount(client);
    api.list.mockResolvedValue([
      quest({
        config_revision: 8,
        rewards: [
          { rank: 1, reward: 5500, currency: "THB" },
          { rank: 2, reward: 3000, currency: "THB" },
          { rank: 3, reward: 1500, currency: "THB" },
        ],
      }),
    ]);
    await userEvent.click(
      await within(form).findByRole("button", {
        name: "Check if the rewards were saved",
      }),
    );
    // A read, never the save's own answer: it says what is stored, not
    // whose save stored it (#7489 security review).
    const notice = await within(form).findByText(
      /The quest just read has the rewards you sent: 3 ranks/,
    );
    expect(notice.textContent).toMatch(/not whose save stored it/);
    expect(within(form).queryByText(/Rewards saved/)).toBeNull();
    expect(document.activeElement).toBe(notice.closest("[tabindex]"));
    expect(within(form).queryByText(/while you were editing/)).toBeNull();
  });

  it("Check, and someone else's prizes are stored > says so", async () => {
    const { view, client } = await saveWithNoAnswer();
    view.unmount();
    const form = await remount(client);
    api.list.mockResolvedValue([
      quest({
        config_revision: 8,
        rewards: [{ rank: 1, reward: 9000, currency: "THB" }],
      }),
    ]);
    await userEvent.click(
      await within(form).findByRole("button", {
        name: "Check if the rewards were saved",
      }),
    );
    const line = await within(form).findByText(/while you were editing/);
    await waitFor(() => expect(document.activeElement).toBe(line));
    expect(line).toHaveAttribute("tabindex", "-1");
  });

  it("Check, and someone else's prizes are stored, then a revisit > the attempt and the doubt stay until Start again from the latest (#7489 security review)", async () => {
    const { view, client } = await saveWithNoAnswer();
    view.unmount();
    let form = await remount(client);
    api.list.mockResolvedValue([
      quest({
        config_revision: 8,
        rewards: [{ rank: 1, reward: 9000, currency: "THB" }],
      }),
    ]);
    await userEvent.click(
      await within(form).findByRole("button", {
        name: "Check if the rewards were saved",
      }),
    );
    await within(form).findByText(/while you were editing/);
    cleanup();
    form = await remount(client);
    // Back on the page: the attempt is still drawn, with the doubt, never
    // the stored terms in its place.
    expect(
      await within(form).findByText(/while you were editing/),
    ).toBeTruthy();
    expect(amountBox(form, 1).value).toBe("5500");
    expect(saveRewards(form).disabled).toBe(true);
    await userEvent.click(
      within(form).getByRole("button", { name: "Start again from the latest" }),
    );
    expect(amountBox(form, 1).value).toBe("9000");
    cleanup();
    form = await remount(client);
    await waitFor(() => expect(amountBox(form, 1).value).toBe("9000"));
    expect(within(form).queryByText(/while you were editing/)).toBeNull();
  });

  it("given a held save sent before the start, and the quest now runs > Send again asks, then sends the same body with consent (#7489 security review)", async () => {
    api.saveRewards.mockRejectedValueOnce(
      new Error("timeout of 30000ms exceeded"),
    );
    renderPage();
    const form = await openForm();
    // A new rank: still allowed once the quest runs.
    await userEvent.click(
      within(form).getByRole("button", { name: "Add a rank" }),
    );
    await typeAmount(form, 4, "500");
    await userEvent.click(saveRewards(form));
    const retry = await within(form).findByRole("button", {
      name: /try again/i,
    });
    // The quest has started since; the server refuses the body without
    // consent and writes nothing.
    api.saveRewards
      .mockRejectedValueOnce(
        httpError(
          409,
          "This campaign is running.",
          "QUEST_REWARD_LIVE_CHANGE_UNCONFIRMED",
        ),
      )
      .mockResolvedValueOnce(quest({ config_revision: 8 }));
    await userEvent.click(retry);
    const ask = await screen.findByRole("dialog");
    expect(sent(1).acknowledge_live_reward_change).toBeUndefined();
    await userEvent.click(
      within(ask).getByRole("button", { name: "Save rewards" }),
    );
    await waitFor(() => expect(api.saveRewards).toHaveBeenCalledTimes(3));
    expect(sent(2).acknowledge_live_reward_change).toBe(true);
    expect(sent(2).expected_config_revision).toBe(
      sent(0).expected_config_revision,
    );
    expect(sent(2).rewards).toEqual(sent(0).rewards);
    await within(form).findByText(/Rewards saved/);
  });

  it("given a held save sent before the start, and a revisit once the quest runs > Send again asks before anything goes (#7489 security review)", async () => {
    api.saveRewards.mockRejectedValueOnce(
      new Error("timeout of 30000ms exceeded"),
    );
    const client = appClient();
    const view = renderPage(client);
    let form = await openForm();
    await userEvent.click(
      within(form).getByRole("button", { name: "Add a rank" }),
    );
    await typeAmount(form, 4, "500");
    await userEvent.click(saveRewards(form));
    await within(form).findByRole("button", { name: /try again/i });
    view.unmount();
    // The quest has started since, and this page knows it.
    api.list.mockResolvedValue([quest(RUNNING)]);
    api.effective.mockResolvedValue(caps(RUNNING_CAPS));
    api.saveRewards.mockResolvedValueOnce(
      quest({ ...RUNNING, config_revision: 8 }),
    );
    form = await remount(client);
    await userEvent.click(
      await within(form).findByRole("button", {
        name: "Send the rewards again",
      }),
    );
    const ask = await screen.findByRole("dialog");
    expect(api.saveRewards).toHaveBeenCalledTimes(1);
    await userEvent.click(
      within(ask).getByRole("button", { name: "Save rewards" }),
    );
    await waitFor(() => expect(api.saveRewards).toHaveBeenCalledTimes(2));
    expect(sent(1).acknowledge_live_reward_change).toBe(true);
    expect(sent(1).rewards).toEqual(sent(0).rewards);
  });

  // A held save that changed a saved rank, sent again after a revisit and
  // after the start: the server refuses it for want of consent, and the rank
  // has locked since. Nothing more goes, the ask never opens, and the step
  // says why where focus lands (#7489 review, round 3).
  async function resendRefusedOnLockedRank(
    afterRead: QuestEffectiveTasksResponse,
  ) {
    const { view, client } = await saveWithNoAnswer();
    view.unmount();
    const form = await remount(client);
    const again = await within(form).findByRole("button", {
      name: "Send the rewards again",
    });
    // Nothing was tried on this visit, so no problem is drawn yet.
    expect(within(form).queryByText(/Rank 1 differs/)).toBeNull();
    api.saveRewards.mockRejectedValueOnce(
      httpError(
        409,
        "This campaign is running.",
        "QUEST_REWARD_LIVE_CHANGE_UNCONFIRMED",
      ),
    );
    const reads = api.effective.mock.calls.length;
    api.effective.mockResolvedValue(afterRead);
    await userEvent.click(again);
    await waitFor(() => expect(api.saveRewards).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(api.effective.mock.calls.length).toBeGreaterThan(reads),
    );
    return form;
  }

  async function expectLockedRankSaid(form: HTMLElement) {
    const words = await within(form).findByText(
      /Rank 1 differs from what is saved/,
    );
    expect(words.closest("[role='alert']")).not.toBeNull();
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(form).getByRole("heading", { name: "3 ranks" }),
      ),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      within(form).queryByRole("button", { name: "Send the rewards again" }),
    ).toBeNull();
    // Still held: Check stays, and nothing else was sent.
    expect(
      within(form).getByRole("button", {
        name: "Check if the rewards were saved",
      }),
    ).toBeTruthy();
    expect(api.saveRewards).toHaveBeenCalledTimes(2);
  }

  it("given a held save that changed a saved rank, resent and refused as the quest started, while the read still says before > no ask, the locked rank is named and focused (#7489 review)", async () => {
    // A fresh answer that differs from the one before it: the server's word
    // that the quest runs must be carried onto it (#7489 review round 4).
    const form = await resendRefusedOnLockedRank(
      caps({ can_create_revision: true }),
    );
    await expectLockedRankSaid(form);
  });

  it("given a held save that changed a saved rank, resent and refused as the quest started, and the read says it runs > the locked rank is named and focused (#7489 review)", async () => {
    const form = await resendRefusedOnLockedRank(caps(RUNNING_CAPS));
    await expectLockedRankSaid(form);
  });

  it("Check, and the read is refused > the server's words, no Check again, still held", async () => {
    const { view, client } = await saveWithNoAnswer();
    view.unmount();
    const form = await remount(client);
    const check = await within(form).findByRole("button", {
      name: "Check if the rewards were saved",
    });
    api.list.mockRejectedValue(httpError(403, "Super Admin only."));
    await userEvent.click(check);
    const refusal = await screen.findByText(/Super Admin only\./, {
      selector: "[role='alert']",
    });
    // Said once, by the page's own list line (#7485 review).
    expect(
      screen.getAllByText(/Super Admin only\./, { selector: "[role='alert']" }),
    ).toHaveLength(1);
    // Checking again cannot change a refusal (#7489 review).
    expect(
      within(form).queryByRole("button", {
        name: "Check if the rewards were saved",
      }),
    ).toBeNull();
    expect(document.activeElement).toBe(refusal);
    expect(within(form).getByText(/no clear answer/)).toBeTruthy();
    expect(saveOff(form)).toBe(true);
  });

  it("Check refused, then a list read lands > Check is back, the save still held, no resend (#7485 review)", async () => {
    const { view, client } = await saveWithNoAnswer();
    view.unmount();
    const form = await remount(client);
    const check = await within(form).findByRole("button", {
      name: "Check if the rewards were saved",
    });
    api.list.mockRejectedValue(httpError(403, "Super Admin only."));
    await userEvent.click(check);
    await screen.findByText(/Super Admin only\./, {
      selector: "[role='alert']",
    });
    expect(
      within(form).queryByRole("button", {
        name: "Check if the rewards were saved",
      }),
    ).toBeNull();
    // Access is back and the list reads again.
    api.list.mockResolvedValue([quest()]);
    await act(async () => {
      await client.invalidateQueries({ queryKey: questListQueryKey });
    });
    expect(
      await within(form).findByRole("button", {
        name: "Check if the rewards were saved",
      }),
    ).toBeTruthy();
    expect(within(form).getByText(/no clear answer/)).toBeTruthy();
    expect(saveOff(form)).toBe(true);
    expect(api.saveRewards).toHaveBeenCalledTimes(1);
  });

  it("Check from the error line, in place, and the read is refused > the server's words, no Check again, still held", async () => {
    const { view, client } = await saveWithNoAnswer();
    const form = await rewardsForm();
    const check = within(form).getByRole("button", {
      name: "Check if it was saved",
    });
    api.list.mockRejectedValue(httpError(403, "Super Admin only."));
    await userEvent.click(check);
    const refusal = await screen.findByText(/Super Admin only\./, {
      selector: "[role='alert']",
    });
    expect(
      screen.getAllByText(/Super Admin only\./, { selector: "[role='alert']" }),
    ).toHaveLength(1);
    // Checking again cannot change a refusal, from either place (#7489
    // review).
    expect(
      within(form).queryByRole("button", { name: /^Check if/ }),
    ).toBeNull();
    expect(document.activeElement).toBe(refusal);
    expect(amountBox(form, 1).value).toBe("5500");
    expect(saveOff(form)).toBe(true);
    expect(api.saveRewards).toHaveBeenCalledTimes(1);
    // The write is still held, not just the draft: back with a list that
    // reads, the held notice and the rewards as sent return.
    api.list.mockResolvedValue([quest()]);
    view.unmount();
    const again = await remount(client);
    expect(await within(again).findByText(/no clear answer/)).toBeTruthy();
    expect(amountBox(again, 1).value).toBe("5500");
  });

  it("Check, and the read fails > still held", async () => {
    const { view, client } = await saveWithNoAnswer();
    view.unmount();
    const form = await remount(client);
    const check = await within(form).findByRole("button", {
      name: "Check if the rewards were saved",
    });
    api.list.mockRejectedValue(httpError(503, "Down"));
    await userEvent.click(check);
    expect(
      await within(form).findByText(
        /still not known whether the save went through/,
      ),
    ).toBeTruthy();
    expect(saveOff(form)).toBe(true);
    // Still held: the Check is drawn, and can be pressed again (#7489
    // review).
    const again = within(form).getByRole("button", {
      name: "Check if the rewards were saved",
    }) as HTMLButtonElement;
    expect(again.disabled).toBe(false);
  });

  it("given the save answered but the read after it failed > the answer stands", async () => {
    renderPage();
    const form = await openForm();
    await typeAmount(form, 1, "5500");
    api.saveRewards.mockResolvedValue(
      quest({
        config_revision: 8,
        rewards: [{ rank: 1, reward: 5500, currency: "THB" }],
      }),
    );
    api.list.mockRejectedValue(httpError(503, "Down"));
    await userEvent.click(saveRewards(form));
    expect(
      await within(form).findByText(/The quest could not be read again/),
    ).toBeTruthy();
    expect(amountBox(form, 1).value).toBe("5500");
    expect(within(form).queryByLabelText("Reward for rank 2")).toBeNull();
    // Its own read: the list only, never the save again.
    api.list.mockResolvedValue([
      quest({
        config_revision: 8,
        rewards: [{ rank: 1, reward: 5500, currency: "THB" }],
      }),
    ]);
    // The page-wide control, above the steps.
    await userEvent.click(
      screen.getByRole("button", { name: "Read the quest again" }),
    );
    const read = await screen.findByText(/The quest was read again\./);
    await waitFor(() =>
      expect(document.activeElement).toBe(read.closest("[tabindex]")),
    );
    expect(
      screen.queryByRole("button", { name: "Read the quest again" }),
    ).toBeNull();
    await waitFor(() => expect(amountBox(form, 1).disabled).toBe(false));
    expect(api.saveRewards).toHaveBeenCalledTimes(1);
  });
});

describe("EditQuestPage: Rewards, review round 5", () => {
  /** Starts an hour after the tests' clock and ends a day after that. */
  const SOON = {
    start_date: "2026-12-03T06:00:00.000Z",
    end_date: "2026-12-04T06:00:00.000Z",
    reward_distribution_scheduled_at: "2026-12-11T06:00:00.000Z",
  };
  const AFTER_START = new Date("2026-12-03T07:00:00.000Z");
  const AFTER_END = new Date("2026-12-04T07:00:00.000Z");

  it("given the quest started under a save that changed a saved rank > the ask's Save sends nothing", async () => {
    api.list.mockResolvedValue([quest(SOON)]);
    api.saveRewards.mockImplementationOnce(() => {
      vi.setSystemTime(AFTER_START);
      return Promise.reject(
        httpError(
          409,
          "This campaign is running.",
          "QUEST_REWARD_LIVE_CHANGE_UNCONFIRMED",
        ),
      );
    });
    renderPage();
    const form = await openForm();
    await typeAmount(form, 1, "5500");
    await userEvent.click(saveRewards(form));
    // Once the read after the refusal answers, the saved rank is locked:
    // the step says so, and no ask opens (#7489 review).
    expect(
      await within(form).findByText(/Rank 1 differs from what is saved/),
    ).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.saveRewards).toHaveBeenCalledTimes(1);
  });

  it("given the quest started while the page was open > Save waits for a read sent after the start, then asks first", async () => {
    api.list.mockResolvedValue([quest(SOON)]);
    api.saveRewards.mockReturnValue(new Promise(() => {}));
    renderPage();
    const form = await openForm();
    await userEvent.click(
      within(form).getByRole("button", { name: "Add a rank" }),
    );
    await typeAmount(form, 4, "500");
    const reads = api.effective.mock.calls.length;
    // The read the start brings is held open (#7489 review).
    const afterStart = deferred<QuestEffectiveTasksResponse>();
    api.effective.mockReturnValueOnce(afterStart.promise);
    vi.setSystemTime(AFTER_START);
    await userEvent.click(saveRewards(form));
    // The click moved the step on, so it reads the capabilities the start
    // timer would have read (#7489 review).
    await waitFor(() =>
      expect(api.effective.mock.calls.length).toBeGreaterThan(reads),
    );
    const reading = await within(form).findByText(
      /start or end has just passed, so what it allows is being read again/,
    );
    await waitFor(() => expect(document.activeElement).toBe(reading));
    expect(reading).toHaveAttribute("tabindex", "-1");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(saveOff(form)).toBe(true);
    // Pressing Save again, by keyboard, cannot send while the read is out.
    fireEvent.submit(form);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.saveRewards).not.toHaveBeenCalled();

    afterStart.resolve(caps(RUNNING_CAPS));
    await waitFor(() => expect(saveOff(form)).toBe(false));
    expect(within(form).queryByText(/is being read again/)).toBeNull();
    expect(document.activeElement).toBe(saveRewards(form));
    await userEvent.click(saveRewards(form));
    const ask = await screen.findByRole("dialog");
    expect(api.saveRewards).not.toHaveBeenCalled();
    await userEvent.click(
      within(ask).getByRole("button", { name: "Save rewards" }),
    );
    await waitFor(() => expect(api.saveRewards).toHaveBeenCalledTimes(1));
  });

  it("given the server says the quest started > no ask and no save until the read after it answers, then the ask (#7489 review)", async () => {
    api.saveRewards
      .mockRejectedValueOnce(
        httpError(
          409,
          "This campaign is running.",
          "QUEST_REWARD_LIVE_CHANGE_UNCONFIRMED",
        ),
      )
      .mockResolvedValueOnce(quest({ config_revision: 8 }));
    renderPage();
    const form = await openForm();
    await userEvent.click(
      within(form).getByRole("button", { name: "Add a rank" }),
    );
    await typeAmount(form, 4, "500");
    const fresh = deferred<QuestEffectiveTasksResponse>();
    api.effective.mockReturnValueOnce(fresh.promise);
    await userEvent.click(saveRewards(form));
    const reading = await within(form).findByText(/is being read again/);
    expect(document.activeElement).toBe(reading);
    fireEvent.submit(form);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.saveRewards).toHaveBeenCalledTimes(1);
    await act(async () => {
      fresh.resolve(caps());
    });
    const ask = await screen.findByRole("dialog");
    await userEvent.click(
      within(ask).getByRole("button", { name: "Save rewards" }),
    );
    await waitFor(() => expect(api.saveRewards).toHaveBeenCalledTimes(2));
    expect(sent(1)).toMatchObject({ acknowledge_live_reward_change: true });
  });

  it("given the read after the start fails > focus lands on its error, never the page body (#7489 review)", async () => {
    api.saveRewards.mockRejectedValueOnce(
      httpError(
        409,
        "This campaign is running.",
        "QUEST_REWARD_LIVE_CHANGE_UNCONFIRMED",
      ),
    );
    renderPage();
    const form = await openForm();
    await userEvent.click(
      within(form).getByRole("button", { name: "Add a rank" }),
    );
    await typeAmount(form, 4, "500");
    const fresh = deferred<QuestEffectiveTasksResponse>();
    api.effective.mockReturnValueOnce(fresh.promise);
    await userEvent.click(saveRewards(form));
    const reading = await within(form).findByText(/is being read again/);
    expect(document.activeElement).toBe(reading);
    api.effective.mockRejectedValue(httpError(503, "Down"));
    await act(async () => {
      fresh.reject(httpError(503, "Down"));
    });
    await waitFor(() =>
      expect(within(form).queryByText(/is being read again/)).toBeNull(),
    );
    // The failed read's words hold focus: visible, and they say why.
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.textContent).toMatch(
      /Could not load what this quest lets you change/,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.saveRewards).toHaveBeenCalledTimes(1);
  });

  it("given an older capabilities read that answers in the same moment the start is seen > Save still waits for the step's own read", async () => {
    api.list.mockResolvedValue([quest(SOON)]);
    api.saveRewards.mockReturnValue(new Promise(() => {}));
    const client = appClient();
    renderPage(client);
    const form = await openForm();
    await userEvent.click(
      within(form).getByRole("button", { name: "Add a rank" }),
    );
    await typeAmount(form, 4, "500");
    const reads = api.effective.mock.calls.length;
    // A read the step did not send goes out before the start. The clock
    // passes the start, and that older read answers at that very moment,
    // before the step has seen the start (#7489 review).
    const older = deferred<QuestEffectiveTasksResponse>();
    api.effective.mockReturnValueOnce(older.promise);
    let olderRead: Promise<void> = Promise.resolve();
    act(() => {
      olderRead = client.refetchQueries({
        queryKey: questEffectiveTasksQueryKey("q1"),
      });
    });
    await waitFor(() => expect(api.effective).toHaveBeenCalledTimes(reads + 1));
    vi.setSystemTime(AFTER_START);
    await act(async () => {
      older.resolve(caps());
      await olderRead;
    });
    const own = deferred<QuestEffectiveTasksResponse>();
    api.effective.mockReturnValueOnce(own.promise);
    await userEvent.click(saveRewards(form));
    await within(form).findByText(/is being read again/);
    fireEvent.submit(form);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.saveRewards).not.toHaveBeenCalled();
    own.resolve(caps(RUNNING_CAPS));
    await waitFor(() => expect(saveOff(form)).toBe(false));
    await userEvent.click(saveRewards(form));
    expect(await screen.findByRole("dialog")).toBeTruthy();
  });

  it("given the step's own read after the start is replaced by a later one > Save waits for the later one too", async () => {
    api.list.mockResolvedValue([quest(SOON)]);
    api.saveRewards.mockReturnValue(new Promise(() => {}));
    const client = appClient();
    renderPage(client);
    const form = await openForm();
    await userEvent.click(
      within(form).getByRole("button", { name: "Add a rank" }),
    );
    await typeAmount(form, 4, "500");
    const own = deferred<QuestEffectiveTasksResponse>();
    const later = deferred<QuestEffectiveTasksResponse>();
    api.effective
      .mockReturnValueOnce(own.promise)
      .mockReturnValueOnce(later.promise);
    vi.setSystemTime(AFTER_START);
    await userEvent.click(saveRewards(form));
    await within(form).findByText(/is being read again/);
    // Another read replaces the step's own (it is cancelled, so it settles).
    void client.refetchQueries({
      queryKey: questEffectiveTasksQueryKey("q1"),
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(within(form).getByText(/is being read again/)).toBeTruthy();
    fireEvent.submit(form);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    later.resolve(caps(RUNNING_CAPS));
    await waitFor(() => expect(saveOff(form)).toBe(false));
    expect(api.saveRewards).not.toHaveBeenCalled();
  });

  it("given the operator moves on while the read after the start is out > focus stays where they put it", async () => {
    api.list.mockResolvedValue([quest(SOON)]);
    renderPage();
    const form = await openForm();
    await userEvent.click(
      within(form).getByRole("button", { name: "Add a rank" }),
    );
    await typeAmount(form, 4, "500");
    const own = deferred<QuestEffectiveTasksResponse>();
    api.effective.mockReturnValueOnce(own.promise);
    vi.setSystemTime(AFTER_START);
    await userEvent.click(saveRewards(form));
    const reading = await within(form).findByText(/is being read again/);
    await waitFor(() => expect(document.activeElement).toBe(reading));
    // A link stays on while the step waits.
    const elsewhere = screen.getAllByRole("link")[0];
    act(() => elsewhere.focus());
    expect(document.activeElement).toBe(elsewhere);
    own.resolve(caps(RUNNING_CAPS));
    await waitFor(() => expect(saveOff(form)).toBe(false));
    expect(document.activeElement).toBe(elsewhere);
  });

  it("given the read after the start says nothing can change > focus lands on the notice, not the disabled Save", async () => {
    api.list.mockResolvedValue([quest(SOON)]);
    renderPage();
    const form = await openForm();
    await userEvent.click(
      within(form).getByRole("button", { name: "Add a rank" }),
    );
    await typeAmount(form, 4, "500");
    const afterStart = deferred<QuestEffectiveTasksResponse>();
    api.effective.mockReturnValueOnce(afterStart.promise);
    vi.setSystemTime(AFTER_START);
    await userEvent.click(saveRewards(form));
    const reading = await within(form).findByText(/is being read again/);
    await waitFor(() => expect(document.activeElement).toBe(reading));
    expect(reading).toHaveAttribute("tabindex", "-1");
    afterStart.resolve(caps({ ...RUNNING_CAPS, can_edit_rewards_live: false }));
    const locked = await within(form).findByText(/This quest has ended/);
    await waitFor(() => expect(document.activeElement).toBe(locked));
    expect(locked).toHaveAttribute("tabindex", "-1");
    // Announced as it appears, whoever found the end (#7489 review).
    expect(locked.closest("[role='status']")).not.toBeNull();
    expect(saveOff(form)).toBe(true);
    expect(api.saveRewards).not.toHaveBeenCalled();
  });

  it("given a save with no clear answer and the quest starts > Try again waits for a read sent after the start", async () => {
    api.list.mockResolvedValue([quest(SOON)]);
    api.saveRewards
      .mockRejectedValueOnce(new Error("timeout of 30000ms exceeded"))
      .mockReturnValue(new Promise(() => {}));
    renderPage();
    const form = await openForm();
    await userEvent.click(
      within(form).getByRole("button", { name: "Add a rank" }),
    );
    await typeAmount(form, 4, "500");
    await userEvent.click(saveRewards(form));
    const again = await within(form).findByRole("button", {
      name: /try again/i,
    });
    expect(api.saveRewards).toHaveBeenCalledTimes(1);
    const afterStart = deferred<QuestEffectiveTasksResponse>();
    api.effective.mockReturnValueOnce(afterStart.promise);
    vi.setSystemTime(AFTER_START);
    await userEvent.click(again);
    await within(form).findByText(/is being read again/);
    expect(api.saveRewards).toHaveBeenCalledTimes(1);
    afterStart.resolve(caps(RUNNING_CAPS));
    await waitFor(() =>
      expect(within(form).queryByText(/is being read again/)).toBeNull(),
    );
    expect(api.saveRewards).toHaveBeenCalledTimes(1);
  });

  it("given the quest ended while the page was open > Save sends nothing, and the ended notice takes focus", async () => {
    api.list.mockResolvedValue([
      quest({ ...SOON, start_date: "2026-12-01T00:00:00.000Z" }),
    ]);
    api.effective.mockResolvedValue(caps(RUNNING_CAPS));
    renderPage();
    const form = await openForm();
    await userEvent.click(
      within(form).getByRole("button", { name: "Add a rank" }),
    );
    await typeAmount(form, 4, "500");
    vi.setSystemTime(AFTER_END);
    await userEvent.click(saveRewards(form));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.saveRewards).not.toHaveBeenCalled();
    const ended = await within(form).findByText(/This quest has ended/);
    await waitFor(() => expect(document.activeElement).toBe(ended));
    expect(ended).toHaveAttribute("tabindex", "-1");
    // Announced as it appears, whoever found the end (#7489 review).
    expect(ended.closest("[role='status']")).not.toBeNull();
  });

  it("given the ask is open and the quest ends under it > its Save sends nothing, and the ended notice takes focus", async () => {
    api.list.mockResolvedValue([
      quest({ ...SOON, start_date: "2026-12-01T00:00:00.000Z" }),
    ]);
    api.effective.mockResolvedValue(caps(RUNNING_CAPS));
    renderPage();
    const form = await openForm();
    await userEvent.click(
      within(form).getByRole("button", { name: "Add a rank" }),
    );
    await typeAmount(form, 4, "500");
    await userEvent.click(saveRewards(form));
    const ask = await screen.findByRole("dialog");
    vi.setSystemTime(AFTER_END);
    await userEvent.click(
      within(ask).getByRole("button", { name: "Save rewards" }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.saveRewards).not.toHaveBeenCalled();
    const ended = await within(form).findByText(/This quest has ended/);
    await waitFor(() => expect(document.activeElement).toBe(ended));
    expect(ended).toHaveAttribute("tabindex", "-1");
    // Announced as it appears, whoever found the end (#7489 review).
    expect(ended.closest("[role='status']")).not.toBeNull();
  });

  it("given a country Super Admin > reads the rewards, never saves them", async () => {
    perms.canChangeGlobalSetting = false;
    renderPage();
    // The head-office gate itself, not a capabilities read still out.
    expect(
      await screen.findByText(
        "Only a Super Admin with head-office scope can change a quest. You can read it here.",
      ),
    ).toBeTruthy();
    const form = await rewardsForm();
    await waitFor(() => expect(amountBox(form, 1).value).toBe("5000"));
    expect(amountBox(form, 1).disabled).toBe(true);
    expect(saveOff(form)).toBe(true);
    expect(api.saveRewards).not.toHaveBeenCalled();
  });

  it("says what the save stored, from its own answer, when the list already holds a later change", async () => {
    api.saveRewards.mockResolvedValue(
      quest({
        config_revision: 8,
        rewards: [
          { rank: 1, reward: 5500, currency: "THB" },
          { rank: 2, reward: 3000, currency: "THB" },
          { rank: 3, reward: 1500, currency: "THB" },
        ],
      }),
    );
    renderPage();
    const form = await openForm();
    await typeAmount(form, 1, "5500");
    api.list.mockResolvedValue([
      quest({
        config_revision: 9,
        rewards: [{ rank: 1, reward: 9000, currency: "THB" }],
      }),
    ]);
    await userEvent.click(saveRewards(form));
    expect(
      await within(form).findByText(
        "Rewards saved: 3 ranks, 10,000.00 THB in all.",
      ),
    ).toBeTruthy();
  });

  it("given a save that fails after a revisit > the rewards take what it sent", async () => {
    let fail: (error: Error) => void = () => undefined;
    api.saveRewards.mockReturnValueOnce(
      new Promise((_, reject) => {
        fail = reject;
      }),
    );
    const client = appClient();
    const view = renderPage(client);
    let form = await openForm();
    await typeAmount(form, 1, "5500");
    await userEvent.click(saveRewards(form));
    view.unmount();
    renderPage(client);
    form = await rewardsForm();
    await waitFor(() => expect(api.effective).toHaveBeenCalledTimes(2));
    expect(amountBox(form, 1).value).toBe("5000");
    await act(async () => {
      fail(new Error("timeout of 30000ms exceeded"));
    });
    await within(form).findByText(/no clear answer/);
    expect(amountBox(form, 1).value).toBe("5500");
  });

  it.each([
    [
      "refused (403)",
      httpError(403, "Super Admin only."),
      /Super Admin only\./,
    ],
    [
      "refused as built on an older copy (409)",
      httpError(
        409,
        "Quest reward configuration changed. Reload and try again.",
        "QUEST_CONFIG_REVISION_CONFLICT",
      ),
      /Quest reward configuration changed\./,
    ],
  ])(
    "given a resend %s > the first save's Check stays, and Send again never comes back",
    async (_what, refusal, words) => {
      api.saveRewards.mockRejectedValueOnce(
        new Error("timeout of 30000ms exceeded"),
      );
      const client = appClient();
      const view = renderPage(client);
      let form = await openForm();
      await typeAmount(form, 1, "5500");
      await userEvent.click(saveRewards(form));
      await within(form).findByRole("button", { name: /try again/i });
      view.unmount();
      const again = renderPage(client);
      form = await rewardsForm();
      api.saveRewards.mockRejectedValueOnce(refusal);
      await userEvent.click(
        await within(form).findByRole("button", {
          name: "Send the rewards again",
        }),
      );
      await within(form).findAllByText(words);
      expect(within(form).getByText(/no clear answer/)).toBeTruthy();
      expect(
        within(form).getByRole("button", {
          name: "Check if the rewards were saved",
        }),
      ).toBeTruthy();
      // Sending a refused save again cannot change the answer (#7489 review).
      expect(
        within(form).queryByRole("button", { name: "Send the rewards again" }),
      ).toBeNull();
      expect(
        within(form).queryByRole("button", { name: /try again/i }),
      ).toBeNull();
      // Nor after leaving and coming back (#7485 review).
      again.unmount();
      renderPage(client);
      form = await rewardsForm();
      await within(form).findByRole("button", {
        name: "Check if the rewards were saved",
      });
      // Wait until this visit's reads have opened the step: only then would
      // a forgotten refusal offer the resend again (#7489 review).
      const save = await within(form).findByRole("button", {
        name: "Save rewards",
      });
      // The hold keeps Save off.
      expect((save as HTMLButtonElement).disabled).toBe(true);
      expect(
        within(form).queryByRole("button", { name: "Send the rewards again" }),
      ).toBeNull();
      expect(api.saveRewards).toHaveBeenCalledTimes(2);
    },
  );

  it("Check, and the list lacks the quest > still held: a missing row says nothing", async () => {
    const { view, client } = await (async () => {
      api.saveRewards.mockRejectedValueOnce(
        new Error("timeout of 30000ms exceeded"),
      );
      const c = appClient();
      const v = renderPage(c);
      const f = await openForm();
      await typeAmount(f, 1, "5500");
      await userEvent.click(saveRewards(f));
      await within(f).findByRole("button", { name: /try again/i });
      return { view: v, client: c };
    })();
    view.unmount();
    const again = renderPage(client);
    let form = await rewardsForm();
    api.list.mockResolvedValue([quest({ _id: "other" })]);
    await userEvent.click(
      await within(form).findByRole("button", {
        name: "Check if the rewards were saved",
      }),
    );
    // Never the empty state, which reads as a removed quest: the held save
    // stays said, with a read (#7489 review).
    await screen.findByText(
      /Your last rewards save got no clear answer.*The quest is not in the list just read/,
    );
    expect(screen.queryByText("This quest is not in the list")).toBeNull();
    api.list.mockResolvedValue([quest()]);
    await userEvent.click(
      screen.getByRole("button", { name: "Read the quest again" }),
    );
    await waitFor(() =>
      expect(document.activeElement?.textContent).toBe(
        "Check if the rewards were saved",
      ),
    );
    again.unmount();
    api.list.mockResolvedValue([quest()]);
    renderPage(client);
    form = await rewardsForm();
    expect(await within(form).findByText(/no clear answer/)).toBeTruthy();
    expect(amountBox(form, 1).value).toBe("5500");
  });

  it("given the read after a save held offline > every write stays off until a read comes back", async () => {
    const saved = quest({
      config_revision: 8,
      rewards: [
        { rank: 1, reward: 5500, currency: "THB" },
        { rank: 2, reward: 3000, currency: "THB" },
        { rank: 3, reward: 1500, currency: "THB" },
      ],
    });
    renderPage();
    const form = await openForm();
    await typeAmount(form, 1, "5500");
    api.saveRewards.mockImplementation(async () => {
      onlineManager.setOnline(false);
      return saved;
    });
    try {
      await userEvent.click(saveRewards(form));
      await within(form).findByText(/The quest could not be read again/);
      expect(amountBox(form, 1).disabled).toBe(true);
      expect(
        (
          within(form).getByRole("button", {
            name: "Add a rank",
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(true);
      const general = screen.getByRole("form", { name: "General" });
      expect(
        (within(general).getByLabelText("Name") as HTMLInputElement).disabled,
      ).toBe(true);
    } finally {
      onlineManager.setOnline(true);
    }
    api.list.mockResolvedValue([saved]);
    await waitFor(() => expect(amountBox(form, 1).disabled).toBe(false));
  });

  it("given no clear answer in place > one notice: Try again, not a second Check", async () => {
    api.saveRewards.mockRejectedValueOnce(
      new Error("timeout of 30000ms exceeded"),
    );
    renderPage();
    const form = await openForm();
    await typeAmount(form, 1, "5500");
    await userEvent.click(saveRewards(form));
    await within(form).findByRole("button", { name: /try again/i });
    expect(
      within(form).queryByRole("button", {
        name: "Check if the rewards were saved",
      }),
    ).toBeNull();
  });

  it("given a rate limit, then another step's save > the wait ends without the old revision; Save sends on the new one", async () => {
    const client = appClient();
    renderPage(client);
    const form = await openForm();
    await typeAmount(form, 1, "5500");
    api.saveRewards.mockRejectedValueOnce(
      Object.assign(new Error("Too many requests"), {
        isAxiosError: true,
        response: {
          status: 429,
          data: { message: "Too many requests" },
          headers: { "retry-after": "1" },
        },
      }),
    );
    await userEvent.click(saveRewards(form));
    await waitFor(() => expect(api.saveRewards).toHaveBeenCalledTimes(1));
    // General saved meanwhile: a new name, the prizes untouched.
    api.list.mockResolvedValue([
      quest({ name: "Renamed", campaign_revision: 4, config_revision: 8 }),
    ]);
    await act(async () => {
      await client.invalidateQueries();
    });
    // The rate limit's wait runs on the clock, which these tests hold still.
    vi.setSystemTime(new Date(NOW.getTime() + 2000));
    await waitFor(() => expect(saveRewards(form).disabled).toBe(false), {
      timeout: 3000,
    });
    expect(api.saveRewards).toHaveBeenCalledTimes(1);
    api.saveRewards.mockResolvedValueOnce(quest({ config_revision: 9 }));
    await userEvent.click(saveRewards(form));
    await waitFor(() => expect(api.saveRewards).toHaveBeenCalledTimes(2));
    expect(sent(1).expected_config_revision).toBe(8);
    expect(sent(1).rewards[0]).toMatchObject({ reward: 5500 });
  });

  it("given the server says the quest runs while the clock and capabilities say not yet > the ask's Save sends no change to a saved rank", async () => {
    api.saveRewards.mockRejectedValueOnce(
      httpError(
        409,
        "This campaign is running.",
        "QUEST_REWARD_LIVE_CHANGE_UNCONFIRMED",
      ),
    );
    renderPage();
    const form = await openForm();
    await typeAmount(form, 1, "5500");
    // The read after the refusal answers with different capabilities: the
    // server's word that the quest runs still holds (#7489 review).
    api.effective.mockResolvedValue(
      caps({ can_edit_campaign_economics: false }),
    );
    await userEvent.click(saveRewards(form));
    // Once the read after the refusal answers, the saved rank is locked:
    // the step says so, and no ask opens (#7489 review).
    expect(
      await within(form).findByText(/Rank 1 differs from what is saved/),
    ).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.saveRewards).toHaveBeenCalledTimes(1);
    // Save again: the saved rank is still locked, and nothing is sent.
    fireEvent.submit(form);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.saveRewards).toHaveBeenCalledTimes(1);
  });

  it("given a locked rank changed > Put back the saved prizes keeps the new rank, which then saves", async () => {
    api.saveRewards
      .mockRejectedValueOnce(
        httpError(
          409,
          "This campaign is running.",
          "QUEST_REWARD_LIVE_CHANGE_UNCONFIRMED",
        ),
      )
      .mockResolvedValueOnce(quest({ config_revision: 8 }));
    renderPage();
    const form = await openForm();
    await typeAmount(form, 1, "5500");
    await userEvent.click(
      within(form).getByRole("button", { name: "Add a rank" }),
    );
    await typeAmount(form, 4, "500");
    await userEvent.click(saveRewards(form));
    await within(form).findByText(/Rank 1 differs from what is saved/);
    expect(screen.queryByRole("dialog")).toBeNull();
    await userEvent.click(
      within(form).getByRole("button", { name: "Put back the saved prizes" }),
    );
    expect(amountBox(form, 1).value).toBe("5000");
    expect(amountBox(form, 4).value).toBe("500");
    expect(document.activeElement).not.toBe(document.body);
    await userEvent.click(saveRewards(form));
    await userEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Save rewards",
      }),
    );
    await waitFor(() => expect(api.saveRewards).toHaveBeenCalledTimes(2));
    expect(sent(1)).toMatchObject({
      acknowledge_live_reward_change: true,
      rewards: [
        { rank: 1, reward: 5000, currency: "THB" },
        { rank: 2, reward: 3000, currency: "THB" },
        { rank: 3, reward: 1500, currency: "THB" },
        { rank: 4, reward: 500, currency: "THB" },
      ],
    });
  });

  it("names the prize table for screen readers", async () => {
    renderPage();
    const form = await rewardsForm();
    expect(
      await within(form).findByRole("table", { name: "Rank prizes" }),
    ).toBeTruthy();
  });

  it("given the read after a save returns an older copy > says so, and every write waits for a read that has the save", async () => {
    const saved = quest({
      config_revision: 8,
      rewards: [
        { rank: 1, reward: 5500, currency: "THB" },
        { rank: 2, reward: 3000, currency: "THB" },
        { rank: 3, reward: 1500, currency: "THB" },
      ],
    });
    api.saveRewards.mockResolvedValue(saved);
    renderPage();
    const form = await openForm();
    await typeAmount(form, 1, "5500");
    // The list still answers with revision 7.
    await userEvent.click(saveRewards(form));
    expect(
      await within(form).findByText(
        /The quest just read does not show this save yet/,
      ),
    ).toBeTruthy();
    expect(amountBox(form, 1).disabled).toBe(true);
    // A second read that still holds revision 7 keeps every write off.
    const reads = api.list.mock.calls.length;
    await userEvent.click(
      screen.getAllByRole("button", { name: "Read the quest again" })[0]!,
    );
    await waitFor(() =>
      expect(api.list.mock.calls.length).toBeGreaterThan(reads),
    );
    await waitFor(() =>
      expect(
        screen.getAllByRole("button", { name: "Read the quest again" })[0],
      ).not.toBeDisabled(),
    );
    expect(amountBox(form, 1).disabled).toBe(true);
    // A read that holds the save ends the wait.
    api.list.mockResolvedValue([saved]);
    await userEvent.click(
      screen.getAllByRole("button", { name: "Read the quest again" })[0]!,
    );
    await waitFor(() => expect(amountBox(form, 1).disabled).toBe(false));
    // The save's notice stays; the ask to read again goes (#7485 review).
    expect(within(form).getByText(/Rewards saved/)).toBeTruthy();
    expect(within(form).queryByText(/does not show this save yet/)).toBeNull();
  });

  it("given a head-office Super Admin without quest management > reads the rewards, never saves them", async () => {
    perms.canManage = false;
    renderPage();
    expect(
      await screen.findByText(
        "Only a Super Admin with head-office scope can change a quest. You can read it here.",
      ),
    ).toBeTruthy();
    const form = await rewardsForm();
    await waitFor(() => expect(amountBox(form, 1).value).toBe("5000"));
    expect(saveOff(form)).toBe(true);
    expect(api.effective).not.toHaveBeenCalled();
  });

  it("given capabilities answered for a newer revision than the list > the rewards stay closed until the list catches up", async () => {
    api.effective.mockResolvedValue({ ...caps(), config_revision: 8 });
    const client = appClient();
    renderPage(client);
    const form = await rewardsForm();
    await waitFor(() => expect(api.list.mock.calls.length).toBeGreaterThan(1));
    await act(async () => {});
    expect(saveOff(form)).toBe(true);
    expect(amountBox(form, 1).disabled).toBe(true);
    api.list.mockResolvedValue([quest({ config_revision: 8 })]);
    await act(async () => {
      await client.invalidateQueries();
    });
    await waitFor(() => expect(amountBox(form, 1).disabled).toBe(false));
  });
});
