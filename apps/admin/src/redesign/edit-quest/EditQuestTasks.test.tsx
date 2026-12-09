// @vitest-environment happy-dom
/**
 * Edit quest, Tasks step (leftover-pages canvas board 4, step 2): the stored
 * tasks, audience and caps read in, the capability locks, and every save
 * outcome of `PATCH /point/admin-quest/:id/tasks`.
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
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";

import {
  questEffectiveTasksQueryKey,
  questListQueryKey,
} from "@/lib/query/questQueries";
import { makeQueryClient } from "@/lib/query/queryClient";
import type { Offer } from "@/types/api";
import type {
  QuestEffectiveTasksResponse,
  QuestMutationCapabilities,
  QuestTaskConfigSavePayload,
  ResponseQuestDate,
} from "@/types/quest";

const api = vi.hoisted(() => ({
  list: vi.fn(),
  effective: vi.fn(),
  saveCampaign: vi.fn(),
  saveTasks: vi.fn(),
  offers: vi.fn(),
  tiers: vi.fn(),
}));

const perms = vi.hoisted(() => ({
  apiRole: "superadmin" as string,
  canMutateGlobal: true,
  canChangeGlobalSetting: true,
}));

vi.mock("@/lib/query/questQueries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/query/questQueries")>()),
  fetchAdminQuests: api.list,
  // Each read answers with the revision of that moment, as the real route
  // does: a later list never changes an answer already given (#7485 review).
  fetchQuestEffectiveTasks: (questId: string) =>
    Promise.resolve(api.effective(questId)).then(answerNow),
  saveQuestCampaign: api.saveCampaign,
  saveQuestTasks: api.saveTasks,
}));

vi.mock("@/lib/query/offersQueries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/query/offersQueries")>()),
  fetchOffersList: api.offers,
}));

vi.mock("@/lib/api/adminModulesApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/adminModulesApi")>()),
  getMembershipTiers: api.tiers,
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: () => true,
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
import { settleWrites } from "./editQuestHeld";

function offer(id: string, name: string): Offer {
  return { _id: id, offer_name_display: name } as unknown as Offer;
}

const LAZADA = offer("o1", "Lazada TH");
const SHOPEE = offer("o2", "Shopee TH");
// Stored on the extra tasks only, so the brands a new task picks stay free.
const BIG_C = offer("o5", "Big C TH");
const TOPS = offer("o6", "Tops TH");

// 15/12/2026 12:00 in Bangkok: before the fixture's end (31/01/2027), so a
// start set ten minutes after it is always a valid, future start.
const FIXED_NOW = Date.parse("2026-12-15T05:00:00.000Z");

function quest(over: Partial<ResponseQuestDate> = {}): ResponseQuestDate {
  return {
    _id: "q1",
    name: "GGQ January 2027",
    quest_type: "ggq",
    campaign_revision: 3,
    config_revision: 7,
    reward_model: "task_v2",
    audience: { kind: "all" },
    reward_caps: { max_awards_per_user: null, max_referrals_per_user: 10 },
    hidden_backup_offer_ids: ["o9"],
    tasks: [
      {
        task_key: "k1",
        task_type: "brand_purchase",
        points: 200,
        sort_order: 0,
        enabled: true,
        offer: LAZADA,
        wording_en: "Shop Lazada once this month",
        wording_th: "",
      },
      {
        task_key: "k2",
        task_type: "spend_target",
        points: 500,
        sort_order: 1,
        enabled: true,
        spend_scope: "any_shop_via_ggc",
        target_thb_minor: 100_000,
        wording_en: "Spend 1,000.00 THB in the month",
        wording_th: "",
      },
      {
        task_key: "k3",
        task_type: "friend_referral",
        points: 300,
        sort_order: 2,
        enabled: true,
        completion_rule: "account_created",
        wording_en: "Invite a friend",
        wording_th: "",
      },
      // The API needs five enabled tasks on a quest that has not started.
      {
        task_key: "k4",
        task_type: "brand_purchase",
        points: 150,
        sort_order: 3,
        enabled: true,
        offer: BIG_C,
        wording_en: "Shop Big C once this month",
        wording_th: "",
      },
      {
        task_key: "k5",
        task_type: "brand_purchase",
        points: 120,
        sort_order: 4,
        enabled: true,
        offer: TOPS,
        wording_en: "Shop Tops once this month",
        wording_th: "",
      },
    ],
    status: "scheduled",
    __v: 0,
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
    start_date: "2026-12-31T17:00:00.000Z",
    end_date: "2027-01-31T16:59:00.000Z",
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

/**
 * The quest's config revision on the fake server: the one in the list's
 * latest answer, as the real effective-tasks route reads the same quest.
 */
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

/** Answers whose revision is the fake server's when the read answers. */
const followsServer = new WeakSet<QuestEffectiveTasksResponse>();

/** The answer a read gets: a copy, with the revision fixed at that moment. */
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

/**
 * A capabilities answer in the API's shape. Its `config_revision` is the
 * fake server's when each read answers, unless a test names one.
 */
function caps(
  over: Partial<QuestMutationCapabilities> = {},
  configRevision?: number,
): QuestEffectiveTasksResponse {
  const answer: QuestEffectiveTasksResponse = {
    contract_version: 1,
    quest_id: "q1",
    config_revision: configRevision ?? 0,
    catalog_source: "canonical",
    stored_task_count: quest().tasks?.length ?? 0,
    // The customer-facing list is not drawn here: none is sent.
    effective_task_count: 0,
    revision_workflow: {
      workflow_enabled: false,
      task_v2_enabled: false,
      publish_ready: false,
      can_create_revision: false,
      can_publish: false,
      blockers: [],
    },
    tasks: [],
    capabilities: {
      can_edit_campaign_economics: true,
      can_edit_task_economics: true,
      can_edit_rewards: true,
      can_edit_presentation: true,
      can_create_revision: false,
      freeze_reason: null,
      ...over,
    },
  };
  if (configRevision === undefined) followsServer.add(answer);
  return answer;
}

function httpError(status: number, message: string, code?: string) {
  return Object.assign(new Error(message), {
    isAxiosError: true,
    response: {
      status,
      data: code === undefined ? { message } : { message, code },
      headers: {},
    },
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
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

async function tasksForm() {
  return screen.findByRole("form", { name: "Tasks" });
}

/** The Tasks form once the quest's capabilities have answered and it is open. */
async function openForm() {
  const form = await tasksForm();
  await within(form).findByRole("button", { name: "Add task" });
  return form;
}

function sentTasks(call = 0): QuestTaskConfigSavePayload {
  return api.saveTasks.mock.calls[call]?.[1] as QuestTaskConfigSavePayload;
}

const saveTasks = (form: HTMLElement) =>
  within(form).getByRole("button", {
    name: /^(Save tasks|Saving…)$/,
  }) as HTMLButtonElement;

/** Save tasks is off: greyed, or not drawn while the step cannot write. */
function saveOff(form: HTMLElement): boolean {
  const button = within(form).queryByRole("button", {
    name: /^(Save tasks|Saving…)$/,
  }) as HTMLButtonElement | null;
  return button === null || button.disabled;
}

function rows(form: HTMLElement) {
  return within(
    within(form).getByRole("list", {
      name: "Tasks, in the order members see them",
    }),
  ).getAllByRole("listitem");
}

async function editTask(form: HTMLElement, index: number) {
  const row = rows(form)[index] as HTMLElement;
  // Each row's buttons name their task, so a list of them can be told apart.
  await userEvent.click(
    within(row).getByRole("button", {
      name: new RegExp(`^Edit task ${index + 1}, `),
    }),
  );
  return within(form).getByRole("region", { name: `Task ${index + 1}` });
}

beforeEach(() => {
  // Only Date is faked, at a moment before the fixture's start, so the
  // stage the save is judged on never follows the day the tests run
  // (#7489 review round 5). The clock still moves with real time, so a
  // rate-limit wait ends; timers, promises and user events run as usual.
  vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
  vi.setSystemTime(FIXED_NOW);
  api.list.mockReset().mockResolvedValue([quest()]);
  api.effective.mockReset().mockResolvedValue(caps());
  api.saveCampaign.mockReset();
  api.saveTasks.mockReset();
  api.offers
    .mockReset()
    .mockResolvedValue({ data: [LAZADA, SHOPEE], total: 2 });
  api.tiers.mockReset().mockResolvedValue([
    { id: "silver", name: "Silver", isActive: true },
    { id: "gold", name: "Gold", isActive: true },
  ]);
  perms.apiRole = "superadmin";
  perms.canMutateGlobal = true;
  perms.canChangeGlobalSetting = true;
});

afterEach(() => {
  cleanup();
  settleWrites("q1");
  vi.useRealTimers();
});

describe("EditQuestTasks: the tests' clock (#7489 review round 5)", () => {
  it("reads a moment before the fixture's start, whatever the day", () => {
    expect(Date.now()).toBeGreaterThanOrEqual(FIXED_NOW);
    expect(Date.now()).toBeLessThan(FIXED_NOW + 60_000);
    expect(Date.now()).toBeLessThan(Date.parse(quest().start_date as string));
  });
});

describe("EditQuestPage: Tasks, the stored list", () => {
  it("reads the tasks in order with brand, points and what members see, and the caps", async () => {
    renderPage();
    const form = await openForm();
    const list = rows(form);
    expect(list).toHaveLength(5);
    expect(list[0]?.textContent).toContain("Push on brand");
    expect(list[0]?.textContent).toContain("Lazada TH");
    expect(list[0]?.textContent).toContain("200 points");
    expect(list[0]?.textContent).toContain("Shop Lazada once this month");
    expect(list[1]?.textContent).toContain("Reach spend amount");
    expect(list[2]?.textContent).toContain("Friend referral");
    expect(
      (within(form).getByLabelText("Audience") as HTMLSelectElement).value,
    ).toBe("all");
    expect(
      (
        within(form).getByLabelText(
          /^Max awards per member/,
        ) as HTMLInputElement
      ).value,
    ).toBe("");
    expect(
      (
        within(form).getByLabelText(
          /^Max referrals per member/,
        ) as HTMLInputElement
      ).value,
    ).toBe("10");
    expect(saveTasks(form).disabled).toBe(true);
  });
});

describe("EditQuestPage: Tasks, who can change what", () => {
  it("given an admin below Super Admin > reads only, no Edit and no Save", async () => {
    perms.apiRole = "approver";
    renderPage();
    const form = await tasksForm();
    expect(rows(form)).toHaveLength(5);
    expect(
      within(form).queryByRole("button", { name: /^Edit task / }),
    ).toBeNull();
    expect(within(form).queryByRole("button", { name: "Add task" })).toBeNull();
    expect(
      within(form).queryByRole("button", { name: "Save tasks" }),
    ).toBeNull();
    expect(
      (within(form).getByLabelText("Audience") as HTMLSelectElement).disabled,
    ).toBe(true);
  });

  it("given a running quest > tasks still change, the audience and caps are locked", async () => {
    api.effective.mockResolvedValue(
      caps({
        can_edit_task_economics: false,
        can_edit_task_economics_live: true,
      }),
    );
    renderPage();
    const form = await tasksForm();
    await within(form).findByText(/who can join and the per-user caps are/);
    expect(
      (within(form).getByLabelText("Audience") as HTMLSelectElement).disabled,
    ).toBe(true);
    expect(
      (
        within(form).getByLabelText(
          /^Max referrals per member/,
        ) as HTMLInputElement
      ).disabled,
    ).toBe(true);
    expect(within(form).getByRole("button", { name: "Add task" })).toBeTruthy();
  });

  it("given a closed earning window > the tasks are locked too", async () => {
    api.effective.mockResolvedValue(
      caps({
        can_edit_task_economics: false,
        can_edit_task_economics_live: false,
      }),
    );
    renderPage();
    const form = await tasksForm();
    await within(form).findByText(/earning window has closed/);
    expect(
      within(form).queryByRole("button", { name: /^Edit task / }),
    ).toBeNull();
    expect(within(form).queryByRole("button", { name: "Add task" })).toBeNull();
  });

  it("given no answer about the capabilities > nothing can be changed", async () => {
    api.effective.mockRejectedValue(httpError(500, "Down"));
    renderPage();
    const form = await tasksForm();
    await screen.findAllByText(
      /Could not load what this quest lets you change/,
    );
    expect(
      within(form).queryByRole("button", { name: /^Edit task / }),
    ).toBeNull();
    expect(
      within(form).queryByRole("button", { name: "Save tasks" }),
    ).toBeNull();
  });
});

describe("EditQuestPage: Tasks, Save", () => {
  it("saves the whole list once on a double click, on the revision it started from, then reads again and says so", async () => {
    const reply = deferred<ResponseQuestDate>();
    api.saveTasks.mockReturnValue(reply.promise);
    renderPage();
    const form = await openForm();
    const editor = await editTask(form, 0);
    const points = within(editor).getByLabelText("Points");
    await userEvent.clear(points);
    await userEvent.type(points, "250");
    await userEvent.click(saveTasks(form));
    await userEvent.click(saveTasks(form));
    expect(api.saveTasks).toHaveBeenCalledTimes(1);
    expect(api.saveTasks.mock.calls[0]?.[0]).toBe("q1");
    const body = sentTasks();
    expect(body.expected_config_revision).toBe(7);
    expect(body.reward_model).toBe("task_v2");
    expect(body.timezone).toBe("Asia/Bangkok");
    expect(body.audience).toEqual({ kind: "all" });
    expect(body.reward_caps).toEqual({
      max_awards_per_user: null,
      max_referrals_per_user: 10,
    });
    // Backup brands switched off are sent back as stored.
    expect(body.hidden_backup_offer_ids).toEqual(["o9"]);
    expect(body.tasks.map((task) => task.task_key)).toEqual([
      "k1",
      "k2",
      "k3",
      "k4",
      "k5",
    ]);
    expect(body.tasks[0]).toMatchObject({
      task_type: "brand_purchase",
      offer: "o1",
      points: 250,
    });
    expect(body.tasks[1]).toMatchObject({ target_thb_minor: 100_000 });

    // The re-read is held: nothing is claimed until it answers.
    const saved = quest({ config_revision: 8 });
    saved.tasks = saved.tasks?.map((task, index) =>
      index === 0 ? { ...task, points: 250 } : task,
    );
    const reread = deferred<ResponseQuestDate[]>();
    api.list.mockReturnValue(reread.promise);
    await act(async () => {
      reply.resolve(saved);
    });
    expect(within(form).queryByText(/tasks saved/)).toBeNull();
    await act(async () => {
      reread.resolve([saved]);
    });
    const done = await within(form).findByText(
      "GGQ January 2027: tasks saved. The quest has 5 tasks.",
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(done.closest("[tabindex]")),
    );
    expect(rows(form)[0]?.textContent).toContain("250 points");
    expect(saveTasks(form).disabled).toBe(true);
  });

  it("removes a task and adds a new one with a brand", async () => {
    api.saveTasks.mockResolvedValue(quest({ config_revision: 8 }));
    renderPage();
    const form = await openForm();
    await userEvent.click(
      within(rows(form)[1] as HTMLElement).getByRole("button", {
        name: "Remove task 2, Reach spend amount",
      }),
    );
    expect(rows(form)).toHaveLength(4);
    expect(document.activeElement?.textContent).toBe("4 tasks");
    expect(document.activeElement).toHaveAttribute("tabindex", "-1");
    await userEvent.click(
      within(form).getByRole("button", { name: "Add task" }),
    );
    const editor = within(form).getByRole("region", { name: "Task 5" });
    await within(editor).findByRole("option", { name: "Shopee TH" });
    await userEvent.selectOptions(within(editor).getByLabelText("Brand"), "o2");
    await userEvent.click(saveTasks(form));
    await waitFor(() => expect(api.saveTasks).toHaveBeenCalledTimes(1));
    const body = sentTasks();
    expect(body.tasks.map((task) => task.task_key ?? "new")).toEqual([
      "k1",
      "k3",
      "k4",
      "k5",
      "new",
    ]);
    // A blank line on a brand task takes the brand's default.
    expect(body.tasks[4]).toMatchObject({
      task_type: "brand_purchase",
      offer: "o2",
      points: 50,
      wording_en: "Make an order on Shopee TH",
    });
  });

  it("given a new task with no brand > says why on the task, opens it, sends nothing", async () => {
    renderPage();
    const form = await openForm();
    await userEvent.click(
      within(form).getByRole("button", { name: "Add task" }),
    );
    await userEvent.click(within(form).getByRole("button", { name: "Done" }));
    await userEvent.click(saveTasks(form));
    const editor = await within(form).findByRole("region", { name: "Task 6" });
    expect(
      within(editor).getByText("Every push-on-brand task needs a brand."),
    ).toBeTruthy();
    expect(document.activeElement).toBe(editor);
    expect(api.saveTasks).not.toHaveBeenCalled();
  });

  it("given a cap that is not a whole number > says why on the field, focuses it, sends nothing", async () => {
    renderPage();
    const form = await openForm();
    const cap = within(form).getByLabelText(/^Max awards per member/);
    await userEvent.type(cap, "0");
    await userEvent.click(saveTasks(form));
    expect(document.activeElement).toBe(cap);
    expect(
      within(form).getByText(/whole number from 1 to 1,000,000/),
    ).toBeTruthy();
    expect(api.saveTasks).not.toHaveBeenCalled();
  });

  it("given points and a spend target that are not numbers > reopening the task shows what was typed", async () => {
    renderPage();
    const form = await openForm();
    let editor = await editTask(form, 1);
    const target = within(editor).getByLabelText("Spend target (THB)");
    await userEvent.clear(target);
    await userEvent.type(target, "12.345");
    const points = within(editor).getByLabelText("Points");
    await userEvent.clear(points);
    await userEvent.type(points, "2.5");
    await userEvent.click(within(form).getByRole("button", { name: "Done" }));
    editor = await editTask(form, 1);
    expect(
      (within(editor).getByLabelText("Points") as HTMLInputElement).value,
    ).toBe("2.5");
    expect(
      (within(editor).getByLabelText("Spend target (THB)") as HTMLInputElement)
        .value,
    ).toBe("12.345");
    await userEvent.click(saveTasks(form));
    expect(api.saveTasks).not.toHaveBeenCalled();
  });

  it("sends a spend target typed in THB as whole satang", async () => {
    api.saveTasks.mockResolvedValue(quest({ config_revision: 8 }));
    renderPage();
    const form = await openForm();
    const editor = await editTask(form, 1);
    const target = within(editor).getByLabelText("Spend target (THB)");
    expect((target as HTMLInputElement).value).toBe("1000");
    await userEvent.clear(target);
    await userEvent.type(target, "1250.5");
    await userEvent.click(saveTasks(form));
    await waitFor(() => expect(api.saveTasks).toHaveBeenCalledTimes(1));
    expect(sentTasks().tasks[1]).toMatchObject({ target_thb_minor: 125_050 });
  });

  // 19.99 * 100 is 1998.9999999999998 and 0.29 * 100 is 28.999999999999996
  // in floating point: a float-and-floor conversion loses a satang.
  it.each([
    ["19.99", 1999],
    ["0.29", 29],
  ])(
    "sends a spend target of %s THB as exactly %i satang, with no float error",
    async (typedThb, minor) => {
      api.saveTasks.mockResolvedValue(quest({ config_revision: 8 }));
      renderPage();
      const form = await openForm();
      const editor = await editTask(form, 1);
      const target = within(editor).getByLabelText("Spend target (THB)");
      await userEvent.clear(target);
      await userEvent.type(target, typedThb);
      await userEvent.click(saveTasks(form));
      await waitFor(() => expect(api.saveTasks).toHaveBeenCalledTimes(1));
      expect(sentTasks().tasks[1]).toMatchObject({ target_thb_minor: minor });
    },
  );

  it("limits the quest to the ticked membership tiers, and asks for one", async () => {
    api.saveTasks.mockResolvedValue(quest({ config_revision: 8 }));
    renderPage();
    const form = await openForm();
    await userEvent.selectOptions(
      within(form).getByLabelText("Audience"),
      "membership_tiers",
    );
    await userEvent.click(saveTasks(form));
    expect(document.activeElement).toBe(
      within(form).getByLabelText("Audience"),
    );
    expect(api.saveTasks).not.toHaveBeenCalled();
    await userEvent.click(await within(form).findByLabelText("Gold"));
    await userEvent.click(saveTasks(form));
    await waitFor(() => expect(api.saveTasks).toHaveBeenCalledTimes(1));
    expect(sentTasks().audience).toEqual({
      kind: "membership_tiers",
      tier_ids: ["gold"],
    });
  });

  it("reads the membership tiers again on the next visit > a tier removed since is never offered (#7485 review)", async () => {
    const client = appClient();
    const view = renderPage(client);
    let form = await openForm();
    await userEvent.selectOptions(
      within(form).getByLabelText("Audience"),
      "membership_tiers",
    );
    await within(form).findByLabelText("Gold");
    view.unmount();
    // Gold is removed while the operator is away; the next read is slow.
    const tiers = deferred<{ id: string; name: string; isActive: boolean }[]>();
    api.tiers.mockReturnValue(tiers.promise);
    renderPage(client);
    form = await openForm();
    await userEvent.selectOptions(
      within(form).getByLabelText("Audience"),
      "membership_tiers",
    );
    await waitFor(() => expect(api.tiers).toHaveBeenCalledTimes(2));
    // The cached list is not offered while the fresh one is out.
    expect(within(form).queryByLabelText("Gold")).toBeNull();
    await act(async () => {
      tiers.resolve([{ id: "silver", name: "Silver", isActive: true }]);
    });
    expect(await within(form).findByLabelText("Silver")).toBeTruthy();
    expect(within(form).queryByLabelText("Gold")).toBeNull();
  });

  it("moves a task with the keyboard, and sends the new order", async () => {
    api.saveTasks.mockResolvedValue(quest({ config_revision: 8 }));
    renderPage();
    const form = await openForm();
    const handles = within(
      within(form).getByRole("list", {
        name: "Tasks, in the order members see them",
      }),
    ).getAllByRole("button", { name: /^Move/ });
    (handles[2] as HTMLElement).focus();
    await userEvent.keyboard("{Home}");
    await userEvent.click(saveTasks(form));
    await waitFor(() => expect(api.saveTasks).toHaveBeenCalledTimes(1));
    expect(sentTasks().tasks.map((task) => task.task_key)).toEqual([
      "k3",
      "k1",
      "k2",
      "k4",
      "k5",
    ]);
  });

  it("while the tasks save, General's Save waits too (one write at a time), and General's edit carries on after", async () => {
    const reply = deferred<ResponseQuestDate>();
    api.saveTasks.mockReturnValue(reply.promise);
    renderPage();
    const form = await openForm();
    await userEvent.type(
      within(form).getByLabelText(/^Max awards per member/),
      "3",
    );
    // General has an edit of its own waiting.
    const general = screen.getByRole("form", { name: "General" });
    await userEvent.type(within(general).getByLabelText("Name"), " edit");
    await userEvent.click(saveTasks(form));
    expect(
      (within(general).getByLabelText("Name") as HTMLInputElement).disabled,
    ).toBe(true);
    expect(
      (
        within(general).getByRole("button", {
          name: "Save",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    // The tasks save sends the cap typed above, and the server keeps it.
    expect(sentTasks().reward_caps.max_awards_per_user).toBe(3);
    const capped = quest({
      config_revision: 8,
      reward_caps: { max_awards_per_user: 3, max_referrals_per_user: 10 },
    });
    api.list.mockResolvedValue([capped]);
    await act(async () => {
      reply.resolve(capped);
    });
    await within(form).findByText(/tasks saved/);
    await waitFor(() =>
      expect(
        (
          within(general).getByRole("button", {
            name: "Save",
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(false),
    );
    // The tasks save moved only the revisions: General's edit is kept.
    expect(
      (within(general).getByLabelText("Name") as HTMLInputElement).value,
    ).toBe("GGQ January 2027 edit");
    expect(
      within(general).queryByText(/saved this quest while you were editing/),
    ).toBeNull();
    expect(
      (
        within(form).getByLabelText(
          /^Max awards per member/,
        ) as HTMLInputElement
      ).value,
    ).toBe("3");
    // General's next save goes on the revision the tasks save made.
    api.saveCampaign.mockResolvedValue(
      quest({
        name: "GGQ January 2027 edit",
        config_revision: 8,
        reward_caps: { max_awards_per_user: 3, max_referrals_per_user: 10 },
      }),
    );
    await userEvent.click(
      within(general).getByRole("button", { name: "Save" }),
    );
    await waitFor(() => expect(api.saveCampaign).toHaveBeenCalledTimes(1));
    const body = api.saveCampaign.mock.calls[0]?.[0] as FormData;
    expect(body.get("expected_config_revision")).toBe("8");
  });

  it("given your own save still finishing > its read never says someone else saved (#7489 review)", async () => {
    const saved = quest({
      config_revision: 8,
      reward_caps: { max_awards_per_user: 3, max_referrals_per_user: null },
    });
    api.saveTasks.mockResolvedValue(saved);
    renderPage();
    const form = await openForm();
    await userEvent.type(
      within(form).getByLabelText(/^Max awards per member/),
      "3",
    );
    // The save's follow-up list read shows the new copy; the capabilities
    // read after it is still out.
    api.list.mockResolvedValue([saved]);
    const later = deferred<QuestEffectiveTasksResponse>();
    api.effective.mockReturnValue(later.promise);
    const capsReads = api.effective.mock.calls.length;
    await userEvent.click(saveTasks(form));
    await waitFor(() =>
      expect(api.effective.mock.calls.length).toBeGreaterThan(capsReads),
    );
    await act(async () => {});
    expect(
      within(form).queryByText(
        /saved this quest.s tasks while you were editing/,
      ),
    ).toBeNull();
    expect(
      within(form).queryByRole("button", {
        name: "Start again from the latest",
      }),
    ).toBeNull();
    // The save is still out: no notice yet (#7489 review).
    expect(within(form).queryByText(/tasks saved/i)).toBeNull();
    await act(async () => {
      later.resolve(caps());
    });
    await within(form).findByText(/tasks saved/i);
    expect(
      within(form).queryByText(
        /saved this quest.s tasks while you were editing/,
      ),
    ).toBeNull();
  });

  it("given someone else's save while editing > says so and saves nothing until starting again", async () => {
    const client = appClient();
    renderPage(client);
    const form = await openForm();
    await userEvent.type(
      within(form).getByLabelText(/^Max awards per member/),
      "3",
    );
    // Another admin changed the referral cap.
    api.list.mockResolvedValue([
      quest({
        config_revision: 9,
        reward_caps: { max_awards_per_user: null, max_referrals_per_user: 20 },
      }),
    ]);
    await act(async () => {
      await client.refetchQueries();
    });
    expect(
      await within(form).findByText(
        /saved this quest.s tasks while you were editing/,
      ),
    ).toBeTruthy();
    expect(saveTasks(form).disabled).toBe(true);
    await userEvent.click(
      within(form).getByRole("button", { name: "Start again from the latest" }),
    );
    expect(
      (
        within(form).getByLabelText(
          /^Max awards per member/,
        ) as HTMLInputElement
      ).value,
    ).toBe("");
    // The button is gone: focus lands on the task list's heading.
    expect(document.activeElement?.tagName).toMatch(/^H[1-6]$/);
    expect(document.activeElement).toHaveAttribute("tabindex", "-1");
    expect(api.saveTasks).not.toHaveBeenCalled();
  });

  it("given a conflict > the server's words and Reload, which reads again", async () => {
    api.saveTasks.mockRejectedValue(
      httpError(
        409,
        "Quest task configuration changed. Reload and try again.",
        "QUEST_CONFIG_REVISION_CONFLICT",
      ),
    );
    renderPage();
    const form = await openForm();
    await userEvent.type(
      within(form).getByLabelText(/^Max awards per member/),
      "3",
    );
    await userEvent.click(saveTasks(form));
    const reload = await within(form).findByRole("button", { name: "Reload" });
    expect(
      within(form).getByText(
        /Quest task configuration changed\. Reload and try again\./,
      ),
    ).toBeTruthy();
    // The same copy would be refused the same way: Save stays off (#7489
    // review).
    expect((saveTasks(form) as HTMLButtonElement).disabled).toBe(true);
    // The first read moves only the campaign revision, which a Tasks save
    // does not check: the conflict stays and Reload is offered again
    // (#7485 review).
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
    expect(within(form).getByRole("button", { name: "Reload" })).toBeTruthy();
    // Once the server answers the newer copy, the conflict clears.
    api.list.mockResolvedValue([quest({ config_revision: 8 })]);
    await userEvent.click(within(form).getByRole("button", { name: "Reload" }));
    await waitFor(() =>
      expect(within(form).queryByRole("button", { name: "Reload" })).toBeNull(),
    );
    expect(within(form).queryByText(/tasks saved/)).toBeNull();
    expect(api.saveTasks).toHaveBeenCalledTimes(1);
    expect((saveTasks(form) as HTMLButtonElement).disabled).toBe(false);
  });

  it("given a 409 that refuses the change itself (settings frozen) > Save is not held for a newer copy, and Reload clears it (#7485 review)", async () => {
    api.saveTasks.mockRejectedValue(
      httpError(
        409,
        "Quest economics became frozen while saving. Reload and create a new revision.",
        "QUEST_TASK_CONFIG_FROZEN",
      ),
    );
    renderPage();
    const form = await openForm();
    await userEvent.type(
      within(form).getByLabelText(/^Max awards per member/),
      "3",
    );
    await userEvent.click(saveTasks(form));
    const reload = await within(form).findByRole("button", { name: "Reload" });
    // Nothing about the copy was wrong: Save waits only on the change.
    expect((saveTasks(form) as HTMLButtonElement).disabled).toBe(false);
    await userEvent.click(reload);
    await waitFor(() =>
      expect(within(form).queryByRole("button", { name: "Reload" })).toBeNull(),
    );
    expect(
      within(form).queryByText(/still the copy the save was refused on/),
    ).toBeNull();
  });

  it("given a conflict and Reload's read fails > the conflict stays and says why", async () => {
    api.saveTasks.mockRejectedValue(
      httpError(
        409,
        "Quest task configuration changed. Reload and try again.",
        "QUEST_CONFIG_REVISION_CONFLICT",
      ),
    );
    renderPage();
    const form = await openForm();
    await userEvent.type(
      within(form).getByLabelText(/^Max awards per member/),
      "3",
    );
    await userEvent.click(saveTasks(form));
    const reload = await within(form).findByRole("button", { name: "Reload" });
    api.list.mockRejectedValue(httpError(503, "Down"));
    await userEvent.click(reload);
    const words = await within(form).findByText(
      /could not be read, so the tasks are still the older copy/,
    );
    // Announced, and where focus lands.
    expect(words.closest("[role='status']")).not.toBeNull();
    expect(document.activeElement).toBe(words.closest("[tabindex]"));
    expect(within(form).getByRole("button", { name: "Reload" })).toBeTruthy();
    expect(api.saveTasks).toHaveBeenCalledTimes(1);
  });

  it("given a conflict and Reload's read is refused > the server's words, no Reload, the conflict stays", async () => {
    api.saveTasks.mockRejectedValue(
      httpError(
        409,
        "Quest task configuration changed. Reload and try again.",
        "QUEST_CONFIG_REVISION_CONFLICT",
      ),
    );
    renderPage();
    const form = await openForm();
    await userEvent.type(
      within(form).getByLabelText(/^Max awards per member/),
      "3",
    );
    await userEvent.click(saveTasks(form));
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
    expect(document.activeElement).toBe(refusal);
    // The conflict is still said: the refusal saved and read nothing.
    expect(
      within(form).getByText(/Quest task configuration changed\./),
    ).toBeTruthy();
    expect(api.saveTasks).toHaveBeenCalledTimes(1);
  });

  it("given a brand picked from one search > keeps its name when a later search does not list it", async () => {
    renderPage();
    const form = await openForm();
    await userEvent.click(
      within(form).getByRole("button", { name: "Add task" }),
    );
    const editor = within(form).getByRole("region", { name: "Task 6" });
    await within(editor).findByRole("option", { name: "Shopee TH" });
    await userEvent.selectOptions(within(editor).getByLabelText("Brand"), "o2");
    api.offers.mockResolvedValue({
      data: [LAZADA, offer("o9", "Lazada Mall")],
      total: 2,
    });
    await userEvent.type(within(editor).getByLabelText(/^Find a brand/), "laz");
    // Wait for the new search's own answer: only a brand it alone lists
    // proves it has landed.
    await within(editor).findByRole("option", { name: "Lazada Mall" });
    expect(api.offers).toHaveBeenLastCalledWith(
      expect.objectContaining({ search: "laz" }),
    );
    expect(
      within(editor).getByRole("option", { name: "Shopee TH" }),
    ).toBeTruthy();
    expect(within(editor).queryByText("Brand not in the list")).toBeNull();
    expect(rows(form)[5]?.textContent).toContain("Shopee TH");
  });

  it("given the brand list is refused > the server's words, with no search again", async () => {
    api.offers.mockRejectedValue(
      httpError(403, "Your role cannot read the shop catalogue."),
    );
    renderPage();
    const form = await openForm();
    await userEvent.click(
      within(form).getByRole("button", { name: "Add task" }),
    );
    const editor = within(form).getByRole("region", { name: "Task 6" });
    expect(
      await within(editor).findByText(
        "Your role cannot read the shop catalogue.",
      ),
    ).toBeTruthy();
    expect(within(editor).queryByText(/search again/)).toBeNull();
  });

  it("given a brand task switched to a spend target > the box shows the target it will send", async () => {
    api.saveTasks.mockResolvedValue(quest({ config_revision: 8 }));
    renderPage();
    const form = await openForm();
    const editor = await editTask(form, 0);
    await userEvent.selectOptions(
      within(editor).getByLabelText("Task type"),
      "spend_target",
    );
    const box = within(editor).getByLabelText(
      /^Spend target/,
    ) as HTMLInputElement;
    expect(box.value).not.toBe("");
    await userEvent.click(saveTasks(form));
    await waitFor(() => expect(api.saveTasks).toHaveBeenCalledTimes(1));
    const minor = (sentTasks().tasks[0] as { target_thb_minor?: number })
      .target_thb_minor;
    expect(Number(box.value) * 100).toBe(minor);
  });

  it("given a refusal > nothing saved, the edit kept", async () => {
    api.saveTasks.mockRejectedValue(
      httpError(403, "Only a Super Admin can change quest tasks."),
    );
    renderPage();
    const form = await openForm();
    await userEvent.type(
      within(form).getByLabelText(/^Max awards per member/),
      "3",
    );
    await userEvent.click(saveTasks(form));
    expect(
      await within(form).findByText(
        /Only a Super Admin can change quest tasks\./,
      ),
    ).toBeTruthy();
    expect(
      (
        within(form).getByLabelText(
          /^Max awards per member/,
        ) as HTMLInputElement
      ).value,
    ).toBe("3");
    expect(document.activeElement).not.toBe(document.body);
    // Sending the same draft again cannot change a refusal: Save stays off,
    // by button and by Enter, until the draft changes (#7489 review).
    expect(saveTasks(form).disabled).toBe(true);
    fireEvent.submit(form);
    // Let a save the submit might have started reach the API before counting.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(api.saveTasks).toHaveBeenCalledTimes(1);
    await userEvent.type(
      within(form).getByLabelText(/^Max awards per member/),
      "4",
    );
    expect(saveTasks(form).disabled).toBe(false);
  });
});

describe("EditQuestPage: Tasks, a save with no clear answer", () => {
  async function saveWithNoAnswer(client = appClient()) {
    api.saveTasks.mockRejectedValueOnce(
      new Error("timeout of 30000ms exceeded"),
    );
    const view = renderPage(client);
    const form = await openForm();
    const editor = await editTask(form, 0);
    const points = within(editor).getByLabelText("Points");
    await userEvent.clear(points);
    await userEvent.type(points, "250");
    await userEvent.click(saveTasks(form));
    await within(form).findByRole("button", { name: /try again/i });
    return { view, client };
  }

  async function remount(client: ReturnType<typeof appClient>) {
    renderPage(client);
    return tasksForm();
  }

  it("keeps the tasks as sent and every write off, General's too, across a revisit", async () => {
    const { view, client } = await saveWithNoAnswer();
    view.unmount();
    const form = await remount(client);
    expect(await within(form).findByText(/no clear answer/)).toBeTruthy();
    await waitFor(() => expect(api.effective).toHaveBeenCalledTimes(2));
    // The fields show what was sent, not the stored 120.
    expect(rows(form)[0]?.textContent).toContain("250 points");
    expect(saveTasks(form).disabled).toBe(true);
    expect(
      (within(form).getByLabelText(/Max awards per member/) as HTMLInputElement)
        .disabled,
    ).toBe(true);
    const general = screen.getByRole("form", { name: "General" });
    expect(
      (within(general).getByLabelText("Name") as HTMLInputElement).disabled,
    ).toBe(true);
  });

  it("Send the tasks again sends what was sent, on the same revision", async () => {
    const { view, client } = await saveWithNoAnswer();
    view.unmount();
    const form = await remount(client);
    api.saveTasks.mockResolvedValueOnce(quest({ config_revision: 8 }));
    await userEvent.click(
      await within(form).findByRole("button", { name: "Send the tasks again" }),
    );
    await waitFor(() => expect(api.saveTasks).toHaveBeenCalledTimes(2));
    expect(sentTasks(1)).toEqual(sentTasks(0));
  });

  it("Send the tasks again repeats a new brand task's filled-in wording, though the brand list is gone", async () => {
    api.saveTasks.mockRejectedValueOnce(
      new Error("timeout of 30000ms exceeded"),
    );
    const client = appClient();
    const view = renderPage(client);
    const form = await openForm();
    await userEvent.click(
      within(form).getByRole("button", { name: "Add task" }),
    );
    const editor = within(form).getByRole("region", { name: "Task 6" });
    await within(editor).findByRole("option", { name: "Shopee TH" });
    await userEvent.selectOptions(within(editor).getByLabelText("Brand"), "o2");
    await userEvent.click(saveTasks(form));
    await within(form).findByRole("button", { name: /try again/i });
    expect(sentTasks(0).tasks[5]?.wording_en).toBe(
      "Make an order on Shopee TH",
    );
    view.unmount();
    // Back on the page later, the brand list is no longer in memory.
    client.removeQueries({ queryKey: ["offers"] });
    api.offers.mockResolvedValue({ data: [], total: 0 });
    const again = await remount(client);
    api.saveTasks.mockResolvedValueOnce(quest({ config_revision: 8 }));
    await userEvent.click(
      await within(again).findByRole("button", {
        name: "Send the tasks again",
      }),
    );
    await waitFor(() => expect(api.saveTasks).toHaveBeenCalledTimes(2));
    expect(sentTasks(1)).toEqual(sentTasks(0));
  });

  it("given the admin lost Super Admin before coming back > Check stays, Send again is gone", async () => {
    const { view, client } = await saveWithNoAnswer();
    view.unmount();
    perms.apiRole = "admin";
    const form = await remount(client);
    expect(
      await within(form).findByRole("button", {
        name: "Check if the tasks were saved",
      }),
    ).toBeTruthy();
    expect(
      within(form).queryByRole("button", { name: "Send the tasks again" }),
    ).toBeNull();
    expect(
      within(form).queryByRole("button", { name: /try again/i }),
    ).toBeNull();
    expect(api.saveTasks).toHaveBeenCalledTimes(1);
  });

  it("Check, and nothing moved > not saved: the change is kept and the fields open", async () => {
    const { view, client } = await saveWithNoAnswer();
    view.unmount();
    const form = await remount(client);
    await userEvent.click(
      await within(form).findByRole("button", {
        name: "Check if the tasks were saved",
      }),
    );
    const words = await within(form).findByText(
      /Your save was not in the quest just read\./,
    );
    expect(document.activeElement).toBe(words.closest("[tabindex]"));
    expect(words.closest("[role='status']")).not.toBeNull();
    await waitFor(() => expect(saveTasks(form).disabled).toBe(false));
  });

  it("Check, after someone else's date save that moved only the task keys > not saved, said with focus, and Save sends on the new keys (fresh review round 2)", async () => {
    const { view, client } = await saveWithNoAnswer();
    view.unmount();
    // Someone else moved the dates: every task has a new key, nothing else.
    const rekeyed = quest({
      campaign_revision: 4,
      config_revision: 8,
      start_date: "2027-01-01T17:00:00.000Z",
    });
    rekeyed.tasks = rekeyed.tasks?.map((task) => ({
      ...task,
      task_key: `${task.task_key}-r8`,
    }));
    api.list.mockResolvedValue([rekeyed]);
    const form = await remount(client);
    await userEvent.click(
      await within(form).findByRole("button", {
        name: "Check if the tasks were saved",
      }),
    );
    const words = await within(form).findByText(
      /Your save was not in the quest just read\./,
    );
    expect(document.activeElement).toBe(words.closest("[tabindex]"));
    await waitFor(() => expect(saveTasks(form).disabled).toBe(false));
    api.saveTasks.mockResolvedValueOnce(quest({ config_revision: 9 }));
    await userEvent.click(saveTasks(form));
    await waitFor(() => expect(api.saveTasks).toHaveBeenCalledTimes(2));
    expect(sentTasks(1).expected_config_revision).toBe(8);
    expect(sentTasks(1).tasks.map((task) => task.task_key)).toEqual([
      "k1-r8",
      "k2-r8",
      "k3-r8",
      "k4-r8",
      "k5-r8",
    ]);
    expect(sentTasks(1).tasks[0]?.points).toBe(250);
  });

  it.each([
    ["left on the line > the task list's heading takes it", false],
    ["moved elsewhere > it stays there", true],
  ])(
    "Check finds someone else's save, then a read takes the stale line away, focus %s; a later stale line never takes it (#7485 review)",
    async (_label, movedAway) => {
      const { view, client } = await saveWithNoAnswer();
      view.unmount();
      const form = await remount(client);
      const check = await within(form).findByRole("button", {
        name: "Check if the tasks were saved",
      });
      // The Check read: someone else changed a task.
      const other = quest({ campaign_revision: 4, config_revision: 8 });
      other.tasks = other.tasks?.map((task, index) => ({
        ...task,
        task_key: `${task.task_key}-r8`,
        ...(index === 1 ? { points: 900 } : {}),
      }));
      api.list.mockResolvedValue([other]);
      check.focus();
      await userEvent.click(check);
      const line = await within(form).findByText(
        /Someone else saved this quest's tasks/,
      );
      expect(document.activeElement).toBe(line.closest("[tabindex]"));
      // Somewhere the admin moved focus, outside the line.
      const elsewhere = document.createElement("button");
      document.body.append(elsewhere);
      onTestFinished(() => elsewhere.remove());
      if (movedAway) elsewhere.focus();
      // The next read: that change undone with a date move, so only the keys
      // differ from the copy the held save was built on. The edit carries on
      // and the focused line goes.
      const rekeyed = quest({ campaign_revision: 5, config_revision: 9 });
      rekeyed.tasks = rekeyed.tasks?.map((task) => ({
        ...task,
        task_key: `${task.task_key}-r9`,
      }));
      api.list.mockResolvedValue([rekeyed]);
      await act(async () => {
        await client.invalidateQueries({ queryKey: questListQueryKey });
      });
      await waitFor(() => expect(saveOff(form)).toBe(false));
      expect(
        within(form).queryByText(/Someone else saved this quest's tasks/),
      ).toBeNull();
      // Focus is on the list's heading, not lost on the page, or where the
      // admin put it.
      expect(document.activeElement).toBe(
        movedAway
          ? elsewhere
          : within(form).getByRole("heading", { name: "5 tasks" }),
      );
      expect(rows(form)[0]?.textContent).toContain("250 points");

      // The admin moves on. A later read with someone else's real change
      // draws the stale line, which never takes focus unasked.
      const cap = within(form).getByLabelText(/^Max awards per member/);
      cap.focus();
      const changed = quest({ campaign_revision: 6, config_revision: 10 });
      changed.tasks = changed.tasks?.map((task, index) => ({
        ...task,
        task_key: `${task.task_key}-r10`,
        ...(index === 1 ? { points: 900 } : {}),
      }));
      api.list.mockResolvedValue([changed]);
      await act(async () => {
        await client.invalidateQueries({ queryKey: questListQueryKey });
      });
      expect(
        await within(form).findByText(/Someone else saved this quest's tasks/),
      ).toBeTruthy();
      expect(document.activeElement).toBe(cap);
    },
  );

  it("Check, and the tasks hold the change, new keys and all > says they are saved", async () => {
    const { view, client } = await saveWithNoAnswer();
    view.unmount();
    const form = await remount(client);
    const stored = quest({ config_revision: 8 });
    // The save rotated the stored keys; the content is what was sent.
    stored.tasks = stored.tasks?.map((task, index) => ({
      ...task,
      task_key: `${task.task_key}-r8`,
      ...(index === 0 ? { points: 250 } : {}),
    }));
    api.list.mockResolvedValue([stored]);
    await userEvent.click(
      await within(form).findByRole("button", {
        name: "Check if the tasks were saved",
      }),
    );
    const notice = await within(form).findByText(/tasks saved/);
    expect(document.activeElement).toBe(notice.closest("[tabindex]"));
    expect(within(form).queryByText(/while you were editing/)).toBeNull();
  });

  it("Check, and the read is refused > the server's words, no Check again, still held", async () => {
    const { view, client } = await saveWithNoAnswer();
    view.unmount();
    const form = await remount(client);
    const check = await within(form).findByRole("button", {
      name: "Check if the tasks were saved",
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
        name: "Check if the tasks were saved",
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
      name: "Check if the tasks were saved",
    });
    api.list.mockRejectedValue(httpError(403, "Super Admin only."));
    await userEvent.click(check);
    await screen.findByText(/Super Admin only\./, {
      selector: "[role='alert']",
    });
    expect(
      within(form).queryByRole("button", {
        name: "Check if the tasks were saved",
      }),
    ).toBeNull();
    // Access is back and the list reads again.
    api.list.mockResolvedValue([quest()]);
    await act(async () => {
      await client.invalidateQueries({ queryKey: questListQueryKey });
    });
    expect(
      await within(form).findByRole("button", {
        name: "Check if the tasks were saved",
      }),
    ).toBeTruthy();
    expect(within(form).getByText(/no clear answer/)).toBeTruthy();
    expect(saveOff(form)).toBe(true);
    expect(api.saveTasks).toHaveBeenCalledTimes(1);
  });

  it("Check, and the read fails > still held", async () => {
    const { view, client } = await saveWithNoAnswer();
    view.unmount();
    const form = await remount(client);
    const check = await within(form).findByRole("button", {
      name: "Check if the tasks were saved",
    });
    api.list.mockRejectedValue(httpError(503, "Down"));
    await userEvent.click(check);
    expect(
      await within(form).findByText(
        /still not known whether the save went through/,
      ),
    ).toBeTruthy();
    expect(saveOff(form)).toBe(true);
    // The list is back: the hold, not the list error, is what keeps the
    // writes off, and Check is still there to settle it (#7485 review).
    api.list.mockResolvedValue([quest()]);
    await act(async () => {
      await client.invalidateQueries({ queryKey: questListQueryKey });
    });
    expect(
      within(form).getByRole("button", {
        name: "Check if the tasks were saved",
      }),
    ).toBeTruthy();
    expect(saveOff(form)).toBe(true);
    expect(api.saveTasks).toHaveBeenCalledTimes(1);
  });

  it("given the save answered but the read after it failed > the answer stands", async () => {
    renderPage();
    const form = await openForm();
    const editor = await editTask(form, 0);
    const points = within(editor).getByLabelText("Points");
    await userEvent.clear(points);
    await userEvent.type(points, "250");
    const saved = quest({ config_revision: 8 });
    saved.tasks = saved.tasks?.map((task, index) =>
      index === 0 ? { ...task, points: 250 } : task,
    );
    api.saveTasks.mockResolvedValue(saved);
    api.list.mockRejectedValue(httpError(503, "Down"));
    await userEvent.click(saveTasks(form));
    expect(
      await within(form).findByText(/The quest could not be read again/),
    ).toBeTruthy();
    expect(saveOff(form)).toBe(true);
    expect(within(form).getByText(/250/)).toBeTruthy();
    // The page's own read: the list only, never the save again. Until it
    // is back, every write on the quest stays off.
    api.list.mockResolvedValue([saved]);
    await userEvent.click(
      screen.getByRole("button", { name: "Read the quest again" }),
    );
    const read = await screen.findByText(/The quest was read again\./);
    expect(document.activeElement).toBe(read.closest("[tabindex]"));
    expect(api.saveTasks).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(
        within(form).getByRole("button", { name: "Add task" }),
      ).toBeTruthy(),
    );
  });

  it("given the read after a save held offline > tasks stay off until a read comes back", async () => {
    renderPage();
    const form = await openForm();
    const editor = await editTask(form, 0);
    const points = within(editor).getByLabelText("Points");
    await userEvent.clear(points);
    await userEvent.type(points, "250");
    const saved = quest({ config_revision: 8 });
    saved.tasks = saved.tasks?.map((task, index) =>
      index === 0 ? { ...task, points: 250 } : task,
    );
    api.saveTasks.mockImplementation(async () => {
      onlineManager.setOnline(false);
      return saved;
    });
    try {
      await userEvent.click(saveTasks(form));
      await within(form).findByText(/The quest could not be read again/);
      expect(saveOff(form)).toBe(true);
      expect(
        within(form).queryByRole("button", { name: "Add task" }),
      ).toBeNull();
    } finally {
      onlineManager.setOnline(true);
    }
    api.list.mockResolvedValue([saved]);
    await waitFor(() =>
      expect(
        within(form).getByRole("button", { name: "Add task" }),
      ).toBeTruthy(),
    );
  });
});

describe("EditQuestTasks: review round 5", () => {
  it("given a save that fails after a revisit > the tasks take what it sent", async () => {
    let fail: (error: Error) => void = () => undefined;
    api.saveTasks.mockReturnValueOnce(
      new Promise((_, reject) => {
        fail = reject;
      }),
    );
    const client = appClient();
    const view = renderPage(client);
    let form = await openForm();
    const editor = await editTask(form, 0);
    const points = within(editor).getByLabelText("Points");
    await userEvent.clear(points);
    await userEvent.type(points, "250");
    await userEvent.click(saveTasks(form));
    view.unmount();
    renderPage(client);
    form = await tasksForm();
    await waitFor(() => expect(api.effective).toHaveBeenCalledTimes(2));
    expect(rows(form)[0]?.textContent).toContain("200 points");
    await act(async () => {
      fail(new Error("timeout of 30000ms exceeded"));
    });
    await within(form).findByText(/no clear answer/);
    expect(rows(form)[0]?.textContent).toContain("250 points");
  });

  it("given the task capabilities locked after an edit > Save tasks sends nothing", async () => {
    const client = appClient();
    renderPage(client);
    const form = await openForm();
    const editor = await editTask(form, 0);
    const points = within(editor).getByLabelText("Points");
    await userEvent.clear(points);
    await userEvent.type(points, "250");
    expect(saveTasks(form).disabled).toBe(false);
    api.effective.mockResolvedValue(
      caps({
        can_edit_task_economics: false,
        can_edit_task_economics_live: false,
      }),
    );
    await act(async () => {
      await client.invalidateQueries({
        queryKey: questEffectiveTasksQueryKey("q1"),
      });
    });
    await within(form).findByText(/its tasks are locked/);
    expect(saveTasks(form).disabled).toBe(true);
    await userEvent.click(saveTasks(form));
    // The form's own submit is guarded too, not only the button.
    fireEvent.submit(form);
    expect(api.saveTasks).not.toHaveBeenCalled();
  });

  it("Check, and the list lacks the quest > still held: a missing row says nothing", async () => {
    api.saveTasks.mockRejectedValueOnce(
      new Error("timeout of 30000ms exceeded"),
    );
    const client = appClient();
    const view = renderPage(client);
    let form = await openForm();
    const editor = await editTask(form, 0);
    const points = within(editor).getByLabelText("Points");
    await userEvent.clear(points);
    await userEvent.type(points, "250");
    await userEvent.click(saveTasks(form));
    await within(form).findByRole("button", { name: /try again/i });
    view.unmount();
    const again = renderPage(client);
    form = await tasksForm();
    api.list.mockResolvedValue([quest({ _id: "other" })]);
    await userEvent.click(
      await within(form).findByRole("button", {
        name: "Check if the tasks were saved",
      }),
    );
    // Never the empty state, which reads as a removed quest: the held save
    // stays said, with a read (#7489 review).
    await screen.findByText(
      /Your last task save got no clear answer.*The quest is not in the list just read/,
    );
    expect(screen.queryByText("This quest is not in the list")).toBeNull();
    await userEvent.click(
      screen.getByRole("button", { name: "Read the quest again" }),
    );
    await screen.findByText(/The quest was still not in the list just read/);
    api.list.mockResolvedValue([quest()]);
    await userEvent.click(
      screen.getByRole("button", { name: "Read the quest again" }),
    );
    await waitFor(() =>
      expect(document.activeElement?.textContent).toBe(
        "Check if the tasks were saved",
      ),
    );
    again.unmount();
    api.list.mockResolvedValue([quest()]);
    renderPage(client);
    form = await tasksForm();
    expect(await within(form).findByText(/no clear answer/)).toBeTruthy();
    expect(rows(form)[0]?.textContent).toContain("250 points");
  });

  it("given a reread that changes an untouched spend task > its box shows the new target", async () => {
    const client = appClient();
    renderPage(client);
    const form = await openForm();
    const editor = await editTask(form, 1);
    expect(
      (within(editor).getByLabelText("Spend target (THB)") as HTMLInputElement)
        .value,
    ).toBe("1000");
    const next = quest({ config_revision: 8 });
    next.tasks = next.tasks?.map((task, index) =>
      index === 1 ? { ...task, target_thb_minor: 200_000 } : task,
    );
    api.list.mockResolvedValue([next]);
    await act(async () => {
      await client.invalidateQueries({ queryKey: questListQueryKey });
    });
    await waitFor(() =>
      expect(
        (
          within(
            within(form).getByRole("region", { name: "Task 2" }),
          ).getByLabelText("Spend target (THB)") as HTMLInputElement
        ).value,
      ).toBe("2000"),
    );
  });

  it("given a rate limit, then someone else's save > the wait ends without sending", async () => {
    const client = appClient();
    renderPage(client);
    const form = await openForm();
    const editor = await editTask(form, 0);
    const points = within(editor).getByLabelText("Points");
    await userEvent.clear(points);
    await userEvent.type(points, "250");
    api.saveTasks.mockRejectedValueOnce(
      Object.assign(new Error("Too many requests"), {
        isAxiosError: true,
        response: {
          status: 429,
          data: { message: "Too many requests" },
          headers: { "retry-after": "1" },
        },
      }),
    );
    await userEvent.click(saveTasks(form));
    await waitFor(() => expect(api.saveTasks).toHaveBeenCalledTimes(1));
    const next = quest({ config_revision: 8 });
    next.tasks = next.tasks?.map((task, index) =>
      index === 0 ? { ...task, points: 900 } : task,
    );
    api.list.mockResolvedValue([next]);
    await act(async () => {
      await client.invalidateQueries({ queryKey: questListQueryKey });
    });
    expect(
      await within(form).findByText(/Someone else saved this quest's tasks/, {
        exact: false,
      }),
    ).toBeTruthy();
    // The wait ends, and the fields open again, without sending the older
    // copy over the newer one (#7485 review).
    await waitFor(
      () =>
        expect(
          (
            within(form).getByRole("button", {
              name: "Add task",
            }) as HTMLButtonElement
          ).disabled,
        ).toBe(false),
      { timeout: 3000 },
    );
    expect(api.saveTasks).toHaveBeenCalledTimes(1);
  });

  it("given the role lost in place after no clear answer > Check stays, no Try again", async () => {
    api.saveTasks.mockRejectedValueOnce(
      new Error("timeout of 30000ms exceeded"),
    );
    const client = appClient();
    const view = renderPage(client);
    const form = await openForm();
    const editor = await editTask(form, 0);
    const points = within(editor).getByLabelText("Points");
    await userEvent.clear(points);
    await userEvent.type(points, "250");
    await userEvent.click(saveTasks(form));
    await within(form).findByRole("button", { name: /try again/i });
    perms.canChangeGlobalSetting = false;
    view.rerender(
      <QueryClientProvider client={client}>
        <main>
          <EditQuestPage questId="q1" />
        </main>
      </QueryClientProvider>,
    );
    expect(
      within(form).queryByRole("button", { name: /try again/i }),
    ).toBeNull();
    expect(within(form).getByRole("button", { name: /check/i })).toBeTruthy();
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
        "Quest task configuration changed. Reload and try again.",
        "QUEST_CONFIG_REVISION_CONFLICT",
      ),
      /Quest task configuration changed\./,
    ],
  ])(
    "given a resend %s > the first save's Check stays, and Send again never comes back",
    async (_what, refusal, words) => {
      api.saveTasks.mockRejectedValueOnce(
        new Error("timeout of 30000ms exceeded"),
      );
      const client = appClient();
      const view = renderPage(client);
      let form = await openForm();
      const editor = await editTask(form, 0);
      const points = within(editor).getByLabelText("Points");
      await userEvent.clear(points);
      await userEvent.type(points, "250");
      await userEvent.click(saveTasks(form));
      await within(form).findByRole("button", { name: /try again/i });
      view.unmount();
      const again = renderPage(client);
      form = await tasksForm();
      api.saveTasks.mockRejectedValueOnce(refusal);
      await userEvent.click(
        await within(form).findByRole("button", {
          name: "Send the tasks again",
        }),
      );
      await within(form).findAllByText(words);
      expect(within(form).getByText(/no clear answer/)).toBeTruthy();
      expect(
        within(form).getByRole("button", {
          name: "Check if the tasks were saved",
        }),
      ).toBeTruthy();
      // Sending a refused save again cannot change the answer (#7489 review).
      expect(
        within(form).queryByRole("button", { name: "Send the tasks again" }),
      ).toBeNull();
      expect(
        within(form).queryByRole("button", { name: /try again/i }),
      ).toBeNull();
      // Nor after leaving and coming back (#7485 review).
      again.unmount();
      renderPage(client);
      form = await tasksForm();
      await within(form).findByRole("button", {
        name: "Check if the tasks were saved",
      });
      // Wait until this visit's reads have opened the step: only then would
      // a forgotten refusal offer the resend again (#7489 review).
      const save = await within(form).findByRole("button", {
        name: "Save tasks",
      });
      // The hold keeps Save off.
      expect((save as HTMLButtonElement).disabled).toBe(true);
      expect(
        within(form).queryByRole("button", { name: "Send the tasks again" }),
      ).toBeNull();
      expect(api.saveTasks).toHaveBeenCalledTimes(2);
    },
  );
});

describe("EditQuestTasks: review round 6", () => {
  function busy() {
    return Object.assign(new Error("Too many requests"), {
      isAxiosError: true,
      response: {
        status: 429,
        data: { message: "Too many requests" },
        headers: { "retry-after": "1" },
      },
    });
  }

  it("given points typed as 2.5 > the box keeps it and nothing is sent; 25 sends 25", async () => {
    api.saveTasks.mockResolvedValue(quest({ config_revision: 8 }));
    renderPage();
    const form = await openForm();
    const editor = await editTask(form, 0);
    const points = within(editor).getByLabelText("Points") as HTMLInputElement;
    await userEvent.clear(points);
    await userEvent.type(points, "2.5");
    expect(points.value).toBe("2.5");
    await userEvent.click(saveTasks(form));
    expect(api.saveTasks).not.toHaveBeenCalled();
    const again = within(
      within(form).getByRole("region", { name: "Task 1" }),
    ).getByLabelText("Points") as HTMLInputElement;
    expect(again.value).toBe("2.5");
    // Number("1e3") is 1000: only a whole number typed as digits is points.
    await userEvent.clear(again);
    await userEvent.type(again, "1e3");
    await userEvent.click(saveTasks(form));
    expect(api.saveTasks).not.toHaveBeenCalled();
    const third = within(
      within(form).getByRole("region", { name: "Task 1" }),
    ).getByLabelText("Points") as HTMLInputElement;
    expect(third.value).toBe("1e3");
    await userEvent.clear(third);
    await userEvent.type(third, "25");
    await userEvent.click(saveTasks(form));
    await waitFor(() => expect(api.saveTasks).toHaveBeenCalledTimes(1));
    expect(sentTasks().tasks[0]?.points).toBe(25);
  });

  it("given a brand search, then the editor closed and opened again > the whole list, the box empty", async () => {
    const central = offer("o3", "Central Online");
    api.offers.mockImplementation(async ({ search }: { search: string }) =>
      search
        ? { data: [SHOPEE], total: 1 }
        : { data: [LAZADA, SHOPEE, central], total: 3 },
    );
    renderPage();
    const form = await openForm();
    let editor = await editTask(form, 0);
    await within(editor).findByRole("option", { name: "Shopee TH" });
    await userEvent.type(within(editor).getByLabelText(/^Find a brand/), "sho");
    await waitFor(() =>
      expect(api.offers).toHaveBeenLastCalledWith(
        expect.objectContaining({ search: "sho" }),
      ),
    );
    // Close it, then open it again.
    await userEvent.click(
      within(rows(form)[0] as HTMLElement).getByRole("button", {
        name: /^(Edit|Close) task 1, /,
      }),
    );
    editor = await editTask(form, 0);
    expect(
      (within(editor).getByLabelText(/^Find a brand/) as HTMLInputElement)
        .value,
    ).toBe("");
    // The whole list again: a brand the search left out is back.
    await within(editor).findByRole("option", { name: "Central Online" });
    expect(
      (within(editor).getByLabelText("Brand") as HTMLSelectElement).value,
    ).toBe("o1");
  });

  it("given a cap changed, then the quest started > Save waits until the cap change is undone, task edits kept", async () => {
    api.saveTasks.mockResolvedValue(quest({ config_revision: 8 }));
    const client = appClient();
    renderPage(client);
    const form = await openForm();
    await userEvent.type(
      within(form).getByLabelText(/^Max awards per member/),
      "3",
    );
    const editor = await editTask(form, 0);
    const points = within(editor).getByLabelText("Points");
    await userEvent.clear(points);
    await userEvent.type(points, "250");
    api.effective.mockResolvedValue(
      caps({
        can_edit_task_economics: false,
        can_edit_task_economics_live: true,
      }),
    );
    await act(async () => {
      await client.invalidateQueries({
        queryKey: questEffectiveTasksQueryKey("q1"),
      });
    });
    const words = await within(form).findByText(
      /your changes to them cannot be saved/,
    );
    expect(saveTasks(form).disabled).toBe(true);
    // The form's own submit is guarded too, not only the button.
    fireEvent.submit(form);
    expect(api.saveTasks).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(words);
    expect(words).toHaveAttribute("tabindex", "-1");
    await userEvent.click(
      within(form).getByRole("button", {
        name: "Undo the audience and cap changes",
      }),
    );
    expect(
      (
        within(form).getByLabelText(
          /^Max awards per member/,
        ) as HTMLInputElement
      ).value,
    ).toBe("");
    expect(document.activeElement).not.toBe(document.body);
    await userEvent.click(saveTasks(form));
    await waitFor(() => expect(api.saveTasks).toHaveBeenCalledTimes(1));
    expect(sentTasks().reward_caps.max_awards_per_user).toBeNull();
    expect(sentTasks().tasks[0]?.points).toBe(250);
  });

  it("given a held save that changed a cap, then the quest started > Check stays, no Send again", async () => {
    api.saveTasks.mockRejectedValueOnce(
      new Error("timeout of 30000ms exceeded"),
    );
    const client = appClient();
    const view = renderPage(client);
    let form = await openForm();
    await userEvent.type(
      within(form).getByLabelText(/^Max awards per member/),
      "3",
    );
    await userEvent.click(saveTasks(form));
    await within(form).findByRole("button", { name: /try again/i });
    view.unmount();
    api.effective.mockResolvedValue(
      caps({
        can_edit_task_economics: false,
        can_edit_task_economics_live: true,
      }),
    );
    renderPage(client);
    form = await tasksForm();
    expect(
      await within(form).findByRole("button", {
        name: "Check if the tasks were saved",
      }),
    ).toBeTruthy();
    // The live capabilities have landed: Save is drawn again, held off by
    // the hold, so only the eligibility guard can hide Send again (#7485
    // review).
    await waitFor(() =>
      expect(
        within(form).queryByRole("button", { name: /^(Save tasks|Saving…)$/ }),
      ).not.toBeNull(),
    );
    expect(saveOff(form)).toBe(true);
    expect(
      within(form).queryByRole("button", { name: "Send the tasks again" }),
    ).toBeNull();
  });

  it("given a rate limit, then another step's save > the wait ends without the old revision; Save sends on the new one", async () => {
    const client = appClient();
    renderPage(client);
    const form = await openForm();
    const editor = await editTask(form, 0);
    const points = within(editor).getByLabelText("Points");
    await userEvent.clear(points);
    await userEvent.type(points, "250");
    api.saveTasks.mockRejectedValueOnce(busy());
    await userEvent.click(saveTasks(form));
    await waitFor(() => expect(api.saveTasks).toHaveBeenCalledTimes(1));
    // General saved meanwhile: a new name, the tasks untouched.
    api.list.mockResolvedValue([
      quest({ name: "Renamed", campaign_revision: 4, config_revision: 8 }),
    ]);
    await act(async () => {
      await client.invalidateQueries({ queryKey: questListQueryKey });
    });
    await waitFor(() => expect(saveTasks(form).disabled).toBe(false), {
      timeout: 3000,
    });
    expect(api.saveTasks).toHaveBeenCalledTimes(1);
    api.saveTasks.mockResolvedValueOnce(quest({ config_revision: 9 }));
    await userEvent.click(saveTasks(form));
    await waitFor(() => expect(api.saveTasks).toHaveBeenCalledTimes(2));
    expect(sentTasks(1).expected_config_revision).toBe(8);
    expect(sentTasks(1).tasks[0]?.points).toBe(250);
  });

  it("given General rate-limited, then the Tasks step's save > the wait ends without the old revision", async () => {
    const client = appClient();
    renderPage(client);
    await openForm();
    const general = screen.getByRole("form", { name: "General" });
    const name = within(general).getByLabelText("Name") as HTMLInputElement;
    await waitFor(() => expect(name.disabled).toBe(false));
    await userEvent.type(name, "!");
    api.saveCampaign.mockRejectedValueOnce(busy());
    await userEvent.click(
      within(general).getByRole("button", { name: "Save" }),
    );
    await waitFor(() => expect(api.saveCampaign).toHaveBeenCalledTimes(1));
    const next = quest({ config_revision: 8 });
    next.tasks = next.tasks?.map((task, index) =>
      index === 0 ? { ...task, points: 900 } : task,
    );
    api.list.mockResolvedValue([next]);
    await act(async () => {
      await client.invalidateQueries({ queryKey: questListQueryKey });
    });
    await waitFor(
      () =>
        expect(
          (
            within(general).getByRole("button", {
              name: "Save",
            }) as HTMLButtonElement
          ).disabled,
        ).toBe(false),
      { timeout: 3000 },
    );
    expect(api.saveCampaign).toHaveBeenCalledTimes(1);
    expect(name.value).toBe("GGQ January 2027!");
  });

  it("given a read that brings a newer revision > nothing is writable until the capabilities are read for it", async () => {
    const client = appClient();
    renderPage(client);
    const form = await openForm();
    const later = deferred<QuestEffectiveTasksResponse>();
    api.effective.mockReturnValue(later.promise);
    api.list.mockResolvedValue([quest({ config_revision: 8 })]);
    await act(async () => {
      await client.invalidateQueries({ queryKey: questListQueryKey });
    });
    await waitFor(() => expect(api.effective).toHaveBeenCalledTimes(2));
    await act(async () => {});
    expect(saveOff(form)).toBe(true);
    expect(within(form).queryByRole("button", { name: "Add task" })).toBeNull();
    await act(async () => {
      later.resolve(caps());
    });
    await within(form).findByRole("button", { name: "Add task" });
  });
});

describe("EditQuestTasks: review round 7", () => {
  it("given capabilities answered for an older revision than the list > they are read again, and nothing opens until they match (#7485 review)", async () => {
    api.list.mockResolvedValue([quest({ config_revision: 8 })]);
    api.effective.mockResolvedValue(caps({}, 7));
    const client = appClient();
    renderPage(client);
    const form = await tasksForm();
    await waitFor(() =>
      expect(api.effective.mock.calls.length).toBeGreaterThan(1),
    );
    await act(async () => {});
    expect(within(form).queryByRole("button", { name: "Add task" })).toBeNull();
    expect(
      (
        within(screen.getByRole("form", { name: "General" })).getByLabelText(
          "Name",
        ) as HTMLInputElement
      ).disabled,
    ).toBe(true);
    // Once the automatic reads stop, the page says so and offers a read.
    const again = await screen.findByRole("button", {
      name: "Read the quest and its settings again",
    });
    expect(
      screen.getByText(/read at different moments, so nothing can be saved/),
    ).toBeTruthy();
    api.effective.mockResolvedValue(caps({}, 8));
    await userEvent.click(again);
    await within(form).findByRole("button", { name: "Add task" });
    // The button went; its words stay, say what happened and hold focus.
    const words = screen.getByText(
      "The quest and its settings were read again.",
    );
    expect(document.activeElement).toBe(words);
    expect(
      screen.queryByRole("button", {
        name: "Read the quest and its settings again",
      }),
    ).toBeNull();
  });

  it("given capabilities answered for a newer revision than the list > the list is read again, and nothing opens until it catches up", async () => {
    api.effective.mockResolvedValue(caps({}, 8));
    const client = appClient();
    renderPage(client);
    const form = await tasksForm();
    await waitFor(() => expect(api.list.mock.calls.length).toBeGreaterThan(1));
    await act(async () => {});
    expect(within(form).queryByRole("button", { name: "Add task" })).toBeNull();
    // The automatic read of the list has been made once: the page offers
    // another, without leaving it (#7489 review).
    const again = await screen.findByRole("button", {
      name: "Read the quest and its settings again",
    });
    api.list.mockResolvedValue([quest({ config_revision: 8 })]);
    await userEvent.click(again);
    await within(form).findByRole("button", { name: "Add task" });
  });

  it("given a list row with no settings revision and capabilities for revision 1 > the row reads as 0, so nothing opens and the list is read again (#7489 review)", async () => {
    const row = quest();
    delete row.config_revision;
    api.list.mockResolvedValue([row]);
    api.effective.mockResolvedValue(caps({}, 1));
    renderPage();
    const form = await tasksForm();
    await waitFor(() => expect(api.list.mock.calls.length).toBeGreaterThan(1));
    await act(async () => {});
    expect(within(form).queryByRole("button", { name: "Add task" })).toBeNull();
    await screen.findByRole("button", {
      name: "Read the quest and its settings again",
    });
  });

  it("given the quest starts while the page is open > the capabilities are read again, and Save waits for them", async () => {
    // The clock is the test's: the start passes only when the test moves
    // it, after the cap edit and the deferred answer are ready, however slow
    // the runner is. Time still runs, so the page's own reads go on.
    vi.useFakeTimers({
      shouldAdvanceTime: true,
      toFake: ["setTimeout", "clearTimeout", "Date"],
    });
    // A fixed day inside the fixture's run, so the test never reads today.
    vi.setSystemTime(FIXED_NOW);
    onTestFinished(() => {
      vi.useRealTimers();
    });
    api.list.mockResolvedValue([
      quest({ start_date: new Date(FIXED_NOW + 600_000).toISOString() }),
    ]);
    renderPage();
    const form = await openForm();
    await userEvent.type(
      within(form).getByLabelText(/^Max awards per member/),
      "3",
    );
    await waitFor(() => expect(saveTasks(form).disabled).toBe(false));
    const later = deferred<QuestEffectiveTasksResponse>();
    api.effective.mockReturnValue(later.promise);
    const reads = api.effective.mock.calls.length;
    // Before the start passes, the edit is still open to Save.
    expect(api.effective.mock.calls.length).toBe(reads);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(601_000);
    });
    await waitFor(() =>
      expect(api.effective.mock.calls.length).toBeGreaterThan(reads),
    );
    // While the read after the start is out, the cap change cannot go.
    await waitFor(() => expect(saveOff(form)).toBe(true));
    fireEvent.submit(form);
    expect(api.saveTasks).not.toHaveBeenCalled();
    await act(async () => {
      later.resolve(
        caps({
          can_edit_task_economics: false,
          can_edit_task_economics_live: true,
        }),
      );
    });
    expect(
      await within(form).findByRole("button", {
        name: "Undo the audience and cap changes",
      }),
    ).toBeTruthy();
    expect(saveTasks(form).disabled).toBe(true);
    expect(api.saveTasks).not.toHaveBeenCalled();
  });

  it("given the first capabilities read is out when the quest starts > its answer opens nothing; a read sent after the start does", async () => {
    // The test moves the clock past the start only once the first read is
    // out, however slow the runner is.
    vi.useFakeTimers({
      shouldAdvanceTime: true,
      toFake: ["setTimeout", "clearTimeout", "Date"],
    });
    // A fixed day inside the fixture's run, so the test never reads today.
    vi.setSystemTime(FIXED_NOW);
    onTestFinished(() => {
      vi.useRealTimers();
    });
    api.list.mockResolvedValue([
      quest({ start_date: new Date(FIXED_NOW + 600_000).toISOString() }),
    ]);
    const first = deferred<QuestEffectiveTasksResponse>();
    const second = deferred<QuestEffectiveTasksResponse>();
    api.effective
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    renderPage();
    const form = await tasksForm();
    await waitFor(() => expect(api.effective).toHaveBeenCalledTimes(1));
    // The start passes while the first read is still out.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(601_000);
    });
    await act(async () => {
      first.resolve(caps());
    });
    // Its answer was asked for before the start: a new read goes out, and
    // nothing opens on the old one.
    await waitFor(() => expect(api.effective).toHaveBeenCalledTimes(2));
    const general = screen.getByRole("form", { name: "General" });
    const name = () =>
      within(general).getByLabelText("Name") as HTMLInputElement;
    expect(name().disabled).toBe(true);
    expect(saveOff(form)).toBe(true);
    await act(async () => {
      second.resolve(caps());
    });
    await waitFor(() => expect(name().disabled).toBe(false));
    expect(api.effective).toHaveBeenCalledTimes(2);
  });

  it("given the read after a save returns an older copy > every write waits for a read that has the save", async () => {
    const saved = quest({ config_revision: 8 });
    saved.tasks = saved.tasks?.map((task, index) =>
      index === 0 ? { ...task, points: 250 } : task,
    );
    api.saveTasks.mockResolvedValue(saved);
    renderPage();
    const form = await openForm();
    const editor = await editTask(form, 0);
    const points = within(editor).getByLabelText("Points");
    await userEvent.clear(points);
    await userEvent.type(points, "250");
    // The list still answers with revision 7.
    await userEvent.click(saveTasks(form));
    expect(
      await within(form).findByText(
        /The quest just read does not show this save yet/,
      ),
    ).toBeTruthy();
    const general = screen.getByRole("form", { name: "General" });
    const name = () =>
      within(general).getByLabelText("Name") as HTMLInputElement;
    expect(name().disabled).toBe(true);
    expect(saveOff(form)).toBe(true);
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
    expect(name().disabled).toBe(true);
    expect(saveOff(form)).toBe(true);
    // A read that holds the save ends the wait.
    api.list.mockResolvedValue([saved]);
    await userEvent.click(
      screen.getAllByRole("button", { name: "Read the quest again" })[0]!,
    );
    await waitFor(() => expect(name().disabled).toBe(false));
    // The save's notice stays; the ask to read again goes (#7485 review).
    expect(within(form).queryByText(/does not show this save yet/)).toBeNull();
  });

  it("given the read after a save leaves the quest out > the confirmed save and Read again stay, every write off", async () => {
    const saved = quest({ config_revision: 8 });
    api.saveTasks.mockImplementation(async () => {
      api.list.mockResolvedValue([quest({ _id: "other" })]);
      return saved;
    });
    renderPage();
    const form = await openForm();
    await userEvent.type(
      within(form).getByLabelText(/^Max awards per member/),
      "3",
    );
    await userEvent.click(saveTasks(form));
    expect(await within(form).findByText(/tasks saved/i)).toBeTruthy();
    expect(screen.queryByText("This quest is not in the list")).toBeNull();
    // The capabilities are not read in a loop while the quest is missing.
    const capsReads = api.effective.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(api.effective.mock.calls.length - capsReads).toBeLessThanOrEqual(1);
    const general = screen.getByRole("form", { name: "General" });
    const name = () =>
      within(general).getByLabelText("Name") as HTMLInputElement;
    expect(name().disabled).toBe(true);
    expect(saveOff(form)).toBe(true);
    // A read that lists the quest at the saved copy ends the wait.
    api.list.mockResolvedValue([saved]);
    await userEvent.click(
      screen.getAllByRole("button", { name: "Read the quest again" })[0]!,
    );
    await waitFor(() => expect(name().disabled).toBe(false));
    expect(api.saveTasks).toHaveBeenCalledTimes(1);
  });

  it("Check, not saved, but a brand picked last visit is no longer known > says what to fix, not that Save sends it", async () => {
    api.saveTasks.mockRejectedValueOnce(
      new Error("timeout of 30000ms exceeded"),
    );
    const client = appClient();
    const view = renderPage(client);
    let form = await openForm();
    await userEvent.click(
      within(form).getByRole("button", { name: "Add task" }),
    );
    const editor = within(form).getByRole("region", { name: "Task 6" });
    await within(editor).findByRole("option", { name: "Shopee TH" });
    await userEvent.selectOptions(within(editor).getByLabelText("Brand"), "o2");
    await userEvent.click(saveTasks(form));
    await within(form).findByRole("button", { name: /try again/i });
    view.unmount();
    // Long enough away that the brand list left the cache.
    client.removeQueries();
    renderPage(client);
    form = await tasksForm();
    await userEvent.click(
      await within(form).findByRole("button", {
        name: "Check if the tasks were saved",
      }),
    );
    expect(
      await within(form).findByText(/some need fixing before Save tasks/),
    ).toBeTruthy();
    expect(within(form).queryByText(/and Save tasks sends them/)).toBeNull();
  });
});

describe("EditQuestPage: Tasks, fresh review round 1", () => {
  it("given your own General date save that rotates the task keys > the open task edit carries on, on the new keys", async () => {
    renderPage();
    const form = await openForm();
    const editor = await editTask(form, 0);
    const points = within(editor).getByLabelText("Points");
    await userEvent.clear(points);
    await userEvent.type(points, "250");
    // General moves the start a day: the server gives every task a new key
    // and changes nothing else about them.
    const general = screen.getByRole("form", { name: "General" });
    fireEvent.change(within(general).getByLabelText("Starts"), {
      target: { value: "2027-01-02T00:00" },
    });
    const moved = quest({
      campaign_revision: 4,
      config_revision: 8,
      start_date: "2027-01-01T17:00:00.000Z",
    });
    moved.tasks = moved.tasks?.map((task) => ({
      ...task,
      task_key: `${task.task_key}-r8`,
    }));
    api.saveCampaign.mockResolvedValue(moved);
    api.list.mockResolvedValue([moved]);
    await userEvent.click(
      within(general).getByRole("button", { name: "Save" }),
    );
    await within(general).findByText(/is saved\./);
    await waitFor(() => expect(saveOff(form)).toBe(false));
    expect(
      within(form).queryByText(/Someone else saved this quest's tasks/),
    ).toBeNull();
    expect(
      within(form).queryByRole("button", {
        name: "Start again from the latest",
      }),
    ).toBeNull();
    // The open edit is kept as typed.
    expect(
      (
        within(
          within(form).getByRole("region", { name: "Task 1" }),
        ).getByLabelText("Points") as HTMLInputElement
      ).value,
    ).toBe("250");
    api.saveTasks.mockResolvedValue(moved);
    await userEvent.click(saveTasks(form));
    await waitFor(() => expect(api.saveTasks).toHaveBeenCalledTimes(1));
    const body = sentTasks();
    expect(body.expected_config_revision).toBe(8);
    // The keys the quest holds now: the API refuses one it no longer has.
    expect(body.tasks.map((task) => task.task_key)).toEqual([
      "k1-r8",
      "k2-r8",
      "k3-r8",
      "k4-r8",
      "k5-r8",
    ]);
    expect(body.tasks[0]).toMatchObject({ points: 250 });
  });

  it("given someone else's save that rotated the keys and changed a task > still says so, Save off", async () => {
    const client = appClient();
    renderPage(client);
    const form = await openForm();
    const editor = await editTask(form, 0);
    const points = within(editor).getByLabelText("Points");
    await userEvent.clear(points);
    await userEvent.type(points, "250");
    const next = quest({ campaign_revision: 4, config_revision: 8 });
    next.tasks = next.tasks?.map((task, index) => ({
      ...task,
      task_key: `${task.task_key}-r8`,
      ...(index === 1 ? { points: 900 } : {}),
    }));
    api.list.mockResolvedValue([next]);
    await act(async () => {
      await client.invalidateQueries({ queryKey: questListQueryKey });
    });
    expect(
      await within(form).findByText(/Someone else saved this quest's tasks/, {
        exact: false,
      }),
    ).toBeTruthy();
    expect(saveOff(form)).toBe(true);
  });
});

describe("EditQuestTasks: CodeRabbit round on #7485", () => {
  const running = () =>
    caps({
      can_edit_task_economics: false,
      can_edit_task_economics_live: true,
    });

  it("never offers Partner action as a task type: the task save refuses it", async () => {
    renderPage();
    const form = await openForm();
    const editor = await editTask(form, 0);
    const names = within(within(editor).getByLabelText("Task type"))
      .getAllByRole("option")
      .map((option) => option.textContent);
    expect(names).not.toContain("Partner action");
    expect(names).toContain("Reach spend amount");
  });

  it("given four tasks switched on before the start > says the API's minimum, focuses it, sends nothing", async () => {
    renderPage();
    const form = await openForm();
    await userEvent.click(
      within(rows(form)[4] as HTMLElement).getByRole("button", {
        name: /^Remove task 5, /,
      }),
    );
    await userEvent.click(saveTasks(form));
    const alert = within(form).getByText(
      "A quest needs at least 5 tasks switched on before it starts. This list has 4; switched-off tasks do not count.",
    );
    expect(alert).toHaveAttribute("role", "alert");
    expect(document.activeElement).toBe(alert);
    expect(api.saveTasks).not.toHaveBeenCalled();
  });

  it("given a referral task with its cap cleared before the start > asks for the cap, sends nothing", async () => {
    renderPage();
    const form = await openForm();
    const cap = within(form).getByLabelText(/^Max referrals per member/);
    await userEvent.clear(cap);
    await userEvent.click(saveTasks(form));
    expect(
      await within(form).findByText(
        "A friend referral task needs a limit on how many friends each member can score. Enter 1 or more, or switch the referral task off.",
      ),
    ).toBeTruthy();
    expect(document.activeElement).toBe(cap);
    expect(api.saveTasks).not.toHaveBeenCalled();
  });

  it("given a running brand-only quest > a spend task is refused here, as the API would", async () => {
    // Running by its dates: the save judges the stage as the API does.
    const legacy = quest({
      reward_model: "legacy_v1",
      reward_caps: { max_awards_per_user: null, max_referrals_per_user: null },
      start_date: "2020-01-01T00:00:00.000Z",
      end_date: "2099-01-01T00:00:00.000Z",
    });
    legacy.tasks = legacy.tasks?.filter(
      (task) => task.task_type === "brand_purchase",
    );
    api.list.mockResolvedValue([legacy]);
    api.effective.mockResolvedValue(running());
    renderPage();
    const form = await openForm();
    const editor = await editTask(form, 1);
    await userEvent.selectOptions(
      within(editor).getByLabelText("Task type"),
      "spend_target",
    );
    await userEvent.click(saveTasks(form));
    expect(
      await within(form).findByText(
        /^This quest started with brand tasks only, so it cannot take a spend/,
      ),
    ).toBeTruthy();
    expect(api.saveTasks).not.toHaveBeenCalled();
  });

  it("given an unclear save that moved a brand-only quest to task_v2, then the quest started > Send again is gone, Check stays", async () => {
    const legacy = quest({
      reward_model: "legacy_v1",
      reward_caps: { max_awards_per_user: null, max_referrals_per_user: null },
    });
    legacy.tasks = legacy.tasks?.filter(
      (task) => task.task_type === "brand_purchase",
    );
    // Five brand tasks: the minimum before the start.
    legacy.tasks = [
      ...(legacy.tasks ?? []),
      ...[7, 8].map((n) => ({
        task_key: `k${n}`,
        task_type: "brand_purchase" as const,
        points: 100,
        sort_order: n,
        enabled: true,
        offer: offer(`o${n}`, `Brand ${n}`),
        wording_en: `Shop ${n}`,
        wording_th: "",
      })),
    ];
    api.list.mockResolvedValue([legacy]);
    api.saveTasks.mockRejectedValueOnce(
      new Error("timeout of 30000ms exceeded"),
    );
    const client = appClient();
    const view = renderPage(client);
    let form = await openForm();
    const editor = await editTask(form, 1);
    await userEvent.selectOptions(
      within(editor).getByLabelText("Task type"),
      "spend_target",
    );
    await userEvent.click(saveTasks(form));
    await within(form).findByRole("button", { name: /try again/i });
    expect(sentTasks(0).reward_model).toBe("task_v2");
    view.unmount();
    api.effective.mockResolvedValue(running());
    renderPage(client);
    form = await tasksForm();
    expect(
      await within(form).findByRole("button", {
        name: "Check if the tasks were saved",
      }),
    ).toBeTruthy();
    await waitFor(() =>
      expect(
        within(form).queryByRole("button", { name: /^(Save tasks|Saving…)$/ }),
      ).not.toBeNull(),
    );
    expect(
      within(form).queryByRole("button", { name: "Send the tasks again" }),
    ).toBeNull();
  });

  it("given the read again fails for the settings > never says they were read again", async () => {
    // The list is behind the capabilities: the read again brings it level,
    // but the capabilities' own read fails.
    api.effective.mockResolvedValue(caps({}, 8));
    renderPage();
    const again = await screen.findByRole("button", {
      name: "Read the quest and its settings again",
    });
    api.list.mockResolvedValue([quest({ config_revision: 8 })]);
    api.effective.mockRejectedValue(httpError(500, "Server error"));
    await userEvent.click(again);
    expect(
      await screen.findByText(
        "The quest or its settings could not be read again.",
      ),
    ).toBeTruthy();
    expect(
      screen.queryByText("The quest and its settings were read again."),
    ).toBeNull();
  });

  it("given a rate-limited save that moves a brand-only quest to task_v2, and the quest starts during the wait > the wait ends without sending", async () => {
    const legacy = quest({
      reward_model: "legacy_v1",
      reward_caps: { max_awards_per_user: null, max_referrals_per_user: null },
    });
    legacy.tasks = [
      ...(legacy.tasks ?? []).filter(
        (task) => task.task_type === "brand_purchase",
      ),
      ...[7, 8].map((n) => ({
        task_key: `k${n}`,
        task_type: "brand_purchase" as const,
        points: 100,
        sort_order: n,
        enabled: true,
        offer: offer(`o${n}`, `Brand ${n}`),
        wording_en: `Shop ${n}`,
        wording_th: "",
      })),
    ];
    api.list.mockResolvedValue([legacy]);
    const client = appClient();
    renderPage(client);
    const form = await openForm();
    const editor = await editTask(form, 1);
    await userEvent.selectOptions(
      within(editor).getByLabelText("Task type"),
      "spend_target",
    );
    api.saveTasks.mockRejectedValueOnce(
      Object.assign(new Error("Too many requests"), {
        isAxiosError: true,
        response: {
          status: 429,
          data: { message: "Too many requests" },
          headers: { "retry-after": "1" },
        },
      }),
    );
    await userEvent.click(saveTasks(form));
    await waitFor(() => expect(api.saveTasks).toHaveBeenCalledTimes(1));
    expect(sentTasks(0).reward_model).toBe("task_v2");
    // The quest starts during the wait.
    api.effective.mockResolvedValue(running());
    await act(async () => {
      await client.invalidateQueries({
        queryKey: questEffectiveTasksQueryKey("q1"),
      });
    });
    await waitFor(
      () =>
        expect(
          (
            within(form).getByRole("button", {
              name: "Add task",
            }) as HTMLButtonElement
          ).disabled,
        ).toBe(false),
      { timeout: 3000 },
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    expect(api.saveTasks).toHaveBeenCalledTimes(1);
  });

  it("offers only active tiers; a switched-off tier already picked shows as such", async () => {
    api.tiers.mockResolvedValue([
      { id: "silver", name: "Silver", isActive: true },
      { id: "gold", name: "Gold", isActive: false },
      { id: "bronze", name: "Bronze", isActive: false },
    ]);
    api.list.mockResolvedValue([
      quest({ audience: { kind: "membership_tiers", tier_ids: ["bronze"] } }),
    ]);
    renderPage();
    const form = await openForm();
    expect(await within(form).findByLabelText("Silver")).toBeTruthy();
    // Not offered at all, not even marked as switched off.
    expect(within(form).queryByLabelText(/^Gold/)).toBeNull();
    expect(within(form).getByLabelText("Bronze (switched off)")).toBeChecked();
  });

  it("reads the brand list again each time the picker opens, never from the cache", async () => {
    renderPage();
    const form = await openForm();
    await userEvent.click(
      within(form).getByRole("button", { name: "Add task" }),
    );
    let editor = within(form).getByRole("region", { name: "Task 6" });
    await within(editor).findByRole("option", { name: "Shopee TH" });
    expect(api.offers).toHaveBeenCalledTimes(1);
    await userEvent.click(within(editor).getByRole("button", { name: "Done" }));
    await userEvent.click(
      within(rows(form)[5] as HTMLElement).getByRole("button", {
        name: /^Remove task 6/,
      }),
    );
    await userEvent.click(
      within(form).getByRole("button", { name: "Add task" }),
    );
    editor = within(form).getByRole("region", { name: "Task 6" });
    await waitFor(() => expect(api.offers).toHaveBeenCalledTimes(2));
  });

  it("given the picker reopened while the fresh brand list is slow > the cached brands are not offered, only the task's own", async () => {
    renderPage();
    const form = await openForm();
    await userEvent.click(
      within(form).getByRole("button", { name: "Add task" }),
    );
    let editor = within(form).getByRole("region", { name: "Task 6" });
    await within(editor).findByRole("option", { name: "Lazada TH" });
    await userEvent.selectOptions(within(editor).getByLabelText("Brand"), "o2");
    await userEvent.click(within(editor).getByRole("button", { name: "Done" }));
    // Lazada is switched off meanwhile; the next read is slow.
    const fresh = deferred<{ data: Offer[]; total: number }>();
    api.offers.mockReturnValue(fresh.promise);
    await userEvent.click(
      within(rows(form)[5] as HTMLElement).getByRole("button", {
        name: /^Edit task 6, /,
      }),
    );
    editor = within(form).getByRole("region", { name: "Task 6" });
    await waitFor(() => expect(api.offers).toHaveBeenCalledTimes(2));
    expect(
      within(editor).queryByRole("option", { name: "Lazada TH" }),
    ).toBeNull();
    expect(
      within(editor).getByRole("option", { name: "Shopee TH" }),
    ).toBeTruthy();
    await act(async () => {
      fresh.resolve({ data: [SHOPEE], total: 1 });
    });
    await waitFor(() =>
      expect(
        within(editor).queryByRole("option", { name: "Lazada TH" }),
      ).toBeNull(),
    );
    expect(
      (within(editor).getByLabelText("Brand") as HTMLSelectElement).value,
    ).toBe("o2");
  });

  it("given the picker reopened and the fresh brand list fails > the cached brands are not offered, only the task's own", async () => {
    renderPage();
    const form = await openForm();
    await userEvent.click(
      within(form).getByRole("button", { name: "Add task" }),
    );
    let editor = within(form).getByRole("region", { name: "Task 6" });
    await within(editor).findByRole("option", { name: "Lazada TH" });
    await userEvent.selectOptions(within(editor).getByLabelText("Brand"), "o2");
    await userEvent.click(within(editor).getByRole("button", { name: "Done" }));
    // Every try of the next read fails; the cache keeps the older rows.
    api.offers.mockRejectedValue(httpError(500, "Server error"));
    await userEvent.click(
      within(rows(form)[5] as HTMLElement).getByRole("button", {
        name: /^Edit task 6, /,
      }),
    );
    editor = within(form).getByRole("region", { name: "Task 6" });
    await within(editor).findByText(/Server error|could not|couldn/i);
    expect(
      within(editor).queryByRole("option", { name: "Lazada TH" }),
    ).toBeNull();
    expect(
      (within(editor).getByLabelText("Brand") as HTMLSelectElement).value,
    ).toBe("o2");
  });

  it("while a new search is out, the last search's brands are not offered", async () => {
    renderPage();
    const form = await openForm();
    await userEvent.click(
      within(form).getByRole("button", { name: "Add task" }),
    );
    const editor = within(form).getByRole("region", { name: "Task 6" });
    await within(editor).findByRole("option", { name: "Lazada TH" });
    const next = deferred<{ data: Offer[]; total: number }>();
    api.offers.mockReturnValue(next.promise);
    await userEvent.type(within(editor).getByLabelText(/^Find a brand/), "x");
    await waitFor(() =>
      expect(api.offers).toHaveBeenLastCalledWith(
        expect.objectContaining({ search: "x" }),
      ),
    );
    expect(
      within(editor).queryByRole("option", { name: "Lazada TH" }),
    ).toBeNull();
    await act(async () => {
      next.resolve({ data: [LAZADA], total: 1 });
    });
    expect(
      await within(editor).findByRole("option", { name: "Lazada TH" }),
    ).toBeTruthy();
  });
});

describe("EditQuestTasks: KunanonJ round 3 on #7485", () => {
  const frozen = () =>
    caps({
      can_edit_task_economics: false,
      can_edit_task_economics_live: true,
    });
  const RUNNING_DATES = {
    start_date: "2020-01-01T00:00:00.000Z",
    end_date: "2099-01-01T00:00:00.000Z",
  };

  it("given a frozen quest that has not started > judged by its dates: the minimum before the start, never 'started'", async () => {
    api.effective.mockResolvedValue(frozen());
    renderPage();
    const form = await openForm();
    await userEvent.click(
      within(rows(form)[4] as HTMLElement).getByRole("button", {
        name: /^Remove task 5, /,
      }),
    );
    await userEvent.click(saveTasks(form));
    const alert = await within(form).findByText(
      "A quest needs at least 5 tasks switched on before it starts. This list has 4; switched-off tasks do not count.",
    );
    expect(document.activeElement).toBe(alert);
    expect(within(form).queryByText(/must keep at least one task/)).toBeNull();
    expect(api.saveTasks).not.toHaveBeenCalled();
  });

  it("given a running quest with the caps locked and a repriced uncapped referral task > said on the list's line, which takes focus", async () => {
    api.list.mockResolvedValue([
      quest({
        ...RUNNING_DATES,
        reward_caps: {
          max_awards_per_user: null,
          max_referrals_per_user: null,
        },
      }),
    ]);
    api.effective.mockResolvedValue(frozen());
    renderPage();
    const form = await openForm();
    const cap = within(form).getByLabelText(
      /^Max referrals per member/,
    ) as HTMLInputElement;
    expect(cap.disabled).toBe(true);
    const editor = await editTask(form, 2);
    const points = within(editor).getByLabelText("Points");
    await userEvent.clear(points);
    await userEvent.type(points, "400");
    await userEvent.click(saveTasks(form));
    const alert = await within(form).findByText(
      "A new or changed friend referral task needs a limit on friends per member, and the limit cannot change once the quest has started. Switch the referral task off or undo its change.",
    );
    expect(alert).toHaveAttribute("role", "alert");
    expect(document.activeElement).toBe(alert);
    expect(document.activeElement).not.toBe(cap);
    expect(api.saveTasks).not.toHaveBeenCalled();
  });

  it("given a ticked tier switched off and a save that changes the points > says so on the audience, sends nothing", async () => {
    api.list.mockResolvedValue([
      quest({ audience: { kind: "membership_tiers", tier_ids: ["gold"] } }),
    ]);
    api.tiers.mockResolvedValue([
      { id: "silver", name: "Silver", isActive: true },
      { id: "gold", name: "Gold", isActive: false },
    ]);
    renderPage();
    const form = await openForm();
    await within(form).findByLabelText("Gold (switched off)");
    const editor = await editTask(form, 0);
    const points = within(editor).getByLabelText("Points");
    await userEvent.clear(points);
    await userEvent.type(points, "250");
    await userEvent.click(saveTasks(form));
    expect(
      await within(form).findByText(
        "A membership tier ticked here is switched off or gone, so the save would be refused. Untick it.",
      ),
    ).toBeTruthy();
    expect(api.saveTasks).not.toHaveBeenCalled();
  });

  async function keepTwoTasks(form: HTMLElement) {
    for (const n of [5, 4, 3]) {
      await userEvent.click(
        within(rows(form)[n - 1] as HTMLElement).getByRole("button", {
          name: new RegExp(`^Remove task ${n}, `),
        }),
      );
    }
  }

  it("given the server says the quest started and the page clock is 60 s behind > two tasks go, never the five-task minimum (round 5)", async () => {
    api.list.mockResolvedValue([
      quest({ start_date: new Date(Date.now() + 60_000).toISOString() }),
    ]);
    api.effective.mockResolvedValue(
      caps({
        can_edit_task_economics: false,
        can_edit_task_economics_live: true,
        freeze_reason: "QUEST_ALREADY_STARTED",
      }),
    );
    api.saveTasks.mockResolvedValue(quest({ config_revision: 8 }));
    renderPage();
    const form = await openForm();
    await keepTwoTasks(form);
    await userEvent.click(saveTasks(form));
    await waitFor(() => expect(api.saveTasks).toHaveBeenCalledTimes(1));
    expect(sentTasks().tasks).toHaveLength(2);
    expect(within(form).queryByText(/at least 5 tasks/)).toBeNull();
  });

  it("given the server says before the start and the page clock is 60 s past > the save goes, and the server judges it (round 5)", async () => {
    api.list.mockResolvedValue([
      quest({ start_date: new Date(Date.now() - 60_000).toISOString() }),
    ]);
    api.saveTasks.mockResolvedValue(quest({ config_revision: 8 }));
    renderPage();
    const form = await openForm();
    await keepTwoTasks(form);
    await userEvent.click(saveTasks(form));
    await waitFor(() => expect(api.saveTasks).toHaveBeenCalledTimes(1));
    expect(within(form).queryByText(/at least 5 tasks/)).toBeNull();
  });

  it("Check, not saved, and the capabilities no longer tell the stage > judged by the dates: an uncapped referral task needs work before the start (round 5)", async () => {
    api.list.mockResolvedValue([
      quest({
        reward_caps: {
          max_awards_per_user: null,
          max_referrals_per_user: null,
        },
      }),
    ]);
    // Sent while the server said the quest had started: only a new or
    // repriced referral term needs the cap then.
    api.effective.mockResolvedValue(
      caps({
        can_edit_task_economics: false,
        can_edit_task_economics_live: true,
        freeze_reason: "QUEST_ALREADY_STARTED",
      }),
    );
    api.saveTasks.mockRejectedValueOnce(
      new Error("timeout of 30000ms exceeded"),
    );
    const client = appClient();
    const view = renderPage(client);
    let form = await openForm();
    const editor = await editTask(form, 0);
    const points = within(editor).getByLabelText("Points");
    await userEvent.clear(points);
    await userEvent.type(points, "250");
    await userEvent.click(saveTasks(form));
    await within(form).findByRole("button", { name: /try again/i });
    view.unmount();
    // Frozen now for its effects: the capabilities cannot say the stage, and
    // the dates say before, where any economic save needs the cap.
    api.effective.mockResolvedValue(
      caps({
        can_edit_task_economics: false,
        can_edit_task_economics_live: true,
        freeze_reason: "QUEST_HAS_EFFECTS",
      }),
    );
    renderPage(client);
    form = await tasksForm();
    await userEvent.click(
      await within(form).findByRole("button", {
        name: "Check if the tasks were saved",
      }),
    );
    expect(
      await within(form).findByText(/some need fixing before Save tasks/),
    ).toBeTruthy();
    expect(within(form).queryByText(/and Save tasks sends them/)).toBeNull();
  });

  it("Check, not saved, and the server still says started on a page clock 60 s behind > judged as Save judges it: Save tasks sends them (round 5)", async () => {
    api.list.mockResolvedValue([
      quest({ start_date: new Date(Date.now() + 60_000).toISOString() }),
    ]);
    api.effective.mockResolvedValue(
      caps({
        can_edit_task_economics: false,
        can_edit_task_economics_live: true,
        freeze_reason: "QUEST_ALREADY_STARTED",
      }),
    );
    api.saveTasks.mockRejectedValueOnce(
      new Error("timeout of 30000ms exceeded"),
    );
    const client = appClient();
    const view = renderPage(client);
    let form = await openForm();
    await keepTwoTasks(form);
    await userEvent.click(saveTasks(form));
    await within(form).findByRole("button", { name: /try again/i });
    expect(sentTasks().tasks).toHaveLength(2);
    view.unmount();
    // The capabilities still say started: Check reads them as Save did, so
    // the page clock alone never calls for the five-task minimum.
    renderPage(client);
    form = await tasksForm();
    await userEvent.click(
      await within(form).findByRole("button", {
        name: "Check if the tasks were saved",
      }),
    );
    expect(
      await within(form).findByText(/and Save tasks sends them/),
    ).toBeTruthy();
    expect(within(form).queryByText(/some need fixing/)).toBeNull();
  });

  it("Check, not saved, and a tier the held save ticks was switched off since > says what to fix, not that Save sends it", async () => {
    api.list.mockResolvedValue([
      quest({ audience: { kind: "membership_tiers", tier_ids: ["gold"] } }),
    ]);
    api.saveTasks.mockRejectedValueOnce(
      new Error("timeout of 30000ms exceeded"),
    );
    const client = appClient();
    const view = renderPage(client);
    let form = await openForm();
    const editor = await editTask(form, 0);
    const points = within(editor).getByLabelText("Points");
    await userEvent.clear(points);
    await userEvent.type(points, "250");
    await userEvent.click(saveTasks(form));
    await within(form).findByRole("button", { name: /try again/i });
    view.unmount();
    api.tiers.mockResolvedValue([
      { id: "silver", name: "Silver", isActive: true },
      { id: "gold", name: "Gold", isActive: false },
    ]);
    renderPage(client);
    form = await tasksForm();
    await within(form).findByLabelText("Gold (switched off)");
    await userEvent.click(
      await within(form).findByRole("button", {
        name: "Check if the tasks were saved",
      }),
    );
    expect(
      await within(form).findByText(/some need fixing before Save tasks/),
    ).toBeTruthy();
    expect(within(form).queryByText(/and Save tasks sends them/)).toBeNull();
  });
});
