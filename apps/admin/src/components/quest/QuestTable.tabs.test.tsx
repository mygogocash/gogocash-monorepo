// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import QuestTable from "./QuestTable";
import type { Offer } from "@/types/api";
import type { ResponseQuestDate } from "@/types/quest";
import { QUEST_MEDIA_SLOTS } from "@gogocash/contracts";

const questQueries = vi.hoisted(() => ({
  createQuestRevision: vi.fn(),
  fetchAdminQuests: vi.fn(),
  fetchQuestEffectiveTasks: vi.fn(),
  fetchQuestLeaderboard: vi.fn(),
  fetchQuestManagementCapabilities: vi.fn(),
  fetchQuestTaskDeeplinkSummary: vi.fn(),
  fetchQuestTaskInsights: vi.fn(),
  // #2586 — the referral earnings panel. Switched off here, as in every
  // environment where REFERRAL_V2_ENABLED is not set, so it renders nothing.
  fetchQuestReferralEarnings: vi.fn(async () => ({
    has_referral_task: true,
    rules: { referral_v2_enabled: false },
  })),
  publishQuestRevision: vi.fn(),
  saveQuestCampaign: vi.fn(),
  saveQuestRewards: vi.fn(),
  saveQuestTasks: vi.fn(),
}));

const offersQueries = vi.hoisted(() => ({
  fetchOffersList: vi.fn(),
}));

const membershipApi = vi.hoisted(() => ({
  getMembershipTiers: vi.fn(),
}));

const permissions = vi.hoisted(() => ({
  role: "super_admin",
}));

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: { user: { id: "admin-1" } },
    status: "authenticated",
  }),
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    role: permissions.role,
    can: () => true,
  }),
}));

vi.mock("@/lib/query/offersQueries", () => ({
  fetchOffersList: offersQueries.fetchOffersList,
  offersListQueryKey: () => ["offers", "list", "quest-test"],
}));

vi.mock("@/lib/api/adminModulesApi", () => ({
  getMembershipTiers: membershipApi.getMembershipTiers,
}));

vi.mock("@/components/form/date-picker", () => ({
  default: ({
    ariaLabel,
    disabled,
    hint,
    id,
    label,
    onValueChange,
    required,
    value,
  }: {
    ariaLabel?: string;
    disabled?: boolean;
    hint?: string;
    id: string;
    label?: string;
    onValueChange?: (value: string) => void;
    required?: boolean;
    value?: string;
  }) => (
    <label>
      {label}
      {required ? <span>*</span> : null}
      <input
        aria-label={ariaLabel}
        data-datepicker-component="true"
        data-testid={id}
        data-required={required ? "true" : "false"}
        disabled={disabled}
        value={value ?? ""}
        onChange={(event) => onValueChange?.(event.currentTarget.value)}
      />
      {hint && <span>{hint}</span>}
    </label>
  ),
}));

vi.mock("./QuestTaskBrandSelect", () => ({
  QuestTaskBrandSelect: ({
    id,
    disabled,
    onSelect,
    selectedOffer,
    valueOfferId,
  }: {
    id: string;
    disabled?: boolean;
    onSelect: (offer: Offer) => void;
    selectedOffer: Offer | null | undefined;
    valueOfferId: string;
  }) => {
    const option =
      selectedOffer ??
      ({
        _id: "offer-1",
        disabled: false,
        extra_point: 50,
        logo: "",
        logo_circle: "",
        logo_desktop: "",
        logo_mobile: "",
        merchant_id: 700101,
        offer_id: 900101,
        offer_name: "Klook Travel - CPS",
        offer_name_display: "Klook Travel",
      } as Offer);
    return (
      <select
        id={id}
        aria-label="Brand"
        disabled={disabled}
        value={valueOfferId}
        onChange={(event) => {
          if (event.currentTarget.value === option._id) onSelect(option);
        }}
      >
        <option value="">Select a brand</option>
        <option value={option._id}>
          {option.offer_name_display || option.offer_name}
        </option>
      </select>
    );
  },
}));

vi.mock("./QuestTaskWordingFields", () => ({
  QuestTaskWordingFields: ({
    idPrefix,
    disabled,
    onChange,
    value,
  }: {
    idPrefix: string;
    disabled?: boolean;
    onChange: (next: { wording_en: string; wording_th: string }) => void;
    value: { wording_en: string; wording_th: string };
  }) => (
    <div>
      <label htmlFor={`${idPrefix}-wording-th`}>Thai title</label>
      <input
        id={`${idPrefix}-wording-th`}
        aria-label="Thai title"
        disabled={disabled}
        value={value.wording_th}
        onChange={(event) =>
          onChange({ ...value, wording_th: event.currentTarget.value })
        }
      />
      <label htmlFor={`${idPrefix}-wording-en`}>English title</label>
      <input
        id={`${idPrefix}-wording-en`}
        aria-label="English title"
        disabled={disabled}
        value={value.wording_en}
        onChange={(event) =>
          onChange({ ...value, wording_en: event.currentTarget.value })
        }
      />
    </div>
  ),
}));

vi.mock("@/lib/query/questQueries", () => ({
  createQuestRevision: questQueries.createQuestRevision,
  fetchAdminQuests: questQueries.fetchAdminQuests,
  fetchQuestEffectiveTasks: questQueries.fetchQuestEffectiveTasks,
  fetchQuestLeaderboard: questQueries.fetchQuestLeaderboard,
  distributeQuestRank: vi.fn(),
  fetchQuestManagementCapabilities:
    questQueries.fetchQuestManagementCapabilities,
  fetchQuestTaskDeeplinkSummary: questQueries.fetchQuestTaskDeeplinkSummary,
  fetchQuestTaskInsights: questQueries.fetchQuestTaskInsights,
  fetchQuestReferralEarnings: questQueries.fetchQuestReferralEarnings,
  questReferralEarningsQueryKey: (questId: string) => [
    "quest",
    questId,
    "referral-earnings",
  ],
  questLeaderboardQueryKey: (questId: string) => [
    "quest",
    questId,
    "leaderboard",
  ],
  questEffectiveTasksQueryKey: (questId: string) => [
    "quest",
    questId,
    "effective-tasks",
  ],
  questListQueryKey: ["quest", "list"],
  questManagementCapabilitiesQueryKey: ["quest", "management-capabilities"],
  questTaskDeeplinkSummaryQueryKey: (questId: string) => [
    "quest",
    questId,
    "task-deeplinks",
  ],
  questTaskInsightsQueryKey: (questId: string) => [
    "quest",
    questId,
    "task-insights",
  ],
  publishQuestRevision: questQueries.publishQuestRevision,
  saveQuestCampaign: questQueries.saveQuestCampaign,
  saveQuestRewards: questQueries.saveQuestRewards,
  saveQuestTasks: questQueries.saveQuestTasks,
}));

const offer = {
  _id: "offer-1",
  disabled: false,
  extra_point: 50,
  logo: "",
  logo_circle: "",
  logo_desktop: "",
  logo_mobile: "",
  merchant_id: 700101,
  offer_id: 900101,
  offer_name: "Klook Travel - CPS",
  offer_name_display: "Klook Travel",
} as Offer;

const activeTierId = "6942b79d7b9f8214ada6eed5";
const inactiveTierId = "5942b79d7b9f8214ada6eed5";
const membershipTiers = [
  {
    id: activeTierId,
    name: "GoGoPass Plus",
    description: "",
    monthlyPrice: 199,
    annualPrice: 0,
    color: "#16a34a",
    icon: "star",
    benefits: [],
    cashbackRate: 5,
    maxCashbackPerMonth: 0,
    isActive: true,
    memberCount: 3,
  },
  {
    id: inactiveTierId,
    name: "Legacy VIP",
    description: "",
    monthlyPrice: 0,
    annualPrice: 0,
    color: "#64748b",
    icon: "star",
    benefits: [],
    cashbackRate: 0,
    maxCashbackPerMonth: 0,
    isActive: false,
    memberCount: 0,
  },
];

const quest = {
  _id: "quest-1",
  __v: 0,
  banner_en: "",
  banner_th: "",
  createdAt: "2026-06-01T00:00:00.000Z",
  end_date: "2026-06-30T00:00:00.000Z",
  facebook_page: "https://facebook.example/page",
  facebook_post: "https://facebook.example/post",
  line: "line-demo",
  config_revision: 0,
  reward_model: "legacy_v1",
  timezone: "Asia/Bangkok",
  audience: { kind: "all" },
  reward_caps: {
    max_awards_per_user: null,
    max_referrals_per_user: null,
  },
  reward_distribution_delay_days: 7,
  reward_distribution_mode: "after_days",
  reward_distribution_scheduled_at: "2026-07-07T00:00:00.000Z",
  reward_status: false,
  rewards: [{ rank: 1, reward: 1200, currency: "THB" }],
  start_date: "2026-06-01T00:00:00.000Z",
  status: "open",
  sub_banner_en: "",
  sub_banner_th: "",
  tasks: [
    {
      enabled: true,
      extra_point: 50,
      points: 50,
      merchant_id: 700101,
      notes: "",
      offer,
      offer_id: 900101,
      sort_order: 0,
      task_key: "task_brand_existing_1234",
      task_type: "brand_purchase",
      wording: "Make an order on Klook Travel",
    },
  ],
  updatedAt: "2026-06-02T00:00:00.000Z",
} satisfies ResponseQuestDate;

const closedQuest = {
  ...quest,
  _id: "quest-closed",
  end_date: "2026-05-31T00:00:00.000Z",
  start_date: "2026-05-01T00:00:00.000Z",
  status: "close",
  tasks: [],
} satisfies ResponseQuestDate;

const newQuest = {
  ...quest,
  _id: "quest-2",
  createdAt: "2026-07-01T00:00:00.000Z",
  end_date: "2026-07-31T00:00:00.000Z",
  facebook_page: "",
  facebook_post: "",
  line: "",
  reward_model: "task_v2",
  reward_distribution_delay_days: 0,
  reward_distribution_mode: "campaign_end",
  reward_distribution_scheduled_at: "2026-07-31T15:15:00.000Z",
  rewards: [],
  start_date: "2026-07-01T00:00:00.000Z",
  tasks: [],
  updatedAt: "2026-07-01T00:00:00.000Z",
} satisfies ResponseQuestDate;

const revisionDraftQuest = {
  ...quest,
  _id: "quest-draft-1",
  banner_en: "banner-en.png",
  banner_th: "banner-th.png",
  campaign_revision: 0,
  config_revision: 0,
  end_date: "2030-08-31T16:59:00.000Z",
  publication_status: "draft",
  revision_number: 1,
  revision_of: "quest-1",
  revision_reason: "Prepare the August campaign.",
  reward_model: "task_v2",
  start_date: "2030-07-31T17:00:00.000Z",
  status: "scheduled",
  sub_banner_en: "sub-banner-en.png",
  sub_banner_th: "sub-banner-th.png",
  updatedAt: "2026-07-23T00:00:00.000Z",
} satisfies ResponseQuestDate;

function effectiveCatalogFor(
  sourceQuest: ResponseQuestDate,
  capabilities: {
    can_edit_campaign_economics?: boolean;
    can_edit_task_economics?: boolean;
    can_edit_task_economics_live?: boolean;
    can_edit_rewards?: boolean;
    can_edit_rewards_live?: boolean;
    can_edit_presentation?: boolean;
    can_create_revision?: boolean;
    freeze_reason?: string | null;
  } = {},
) {
  const tasks = (sourceQuest.tasks ?? []).map((task) => {
    const taskOffer =
      task.offer && typeof task.offer === "object" ? task.offer : undefined;
    return {
      task_key: task.task_key,
      task_kind: task.task_type,
      points: task.points,
      sort_order: task.sort_order,
      wording_en: task.wording_en ?? task.wording ?? "",
      wording_th: task.wording_th ?? "",
      offer: taskOffer
        ? {
            id: taskOffer._id,
            name: taskOffer.offer_name_display || taskOffer.offer_name,
          }
        : undefined,
      source: "quest_task" as const,
      editable_fields: ["wording_en", "wording_th", "notes"],
    };
  });
  return {
    contract_version: 1 as const,
    quest_id: sourceQuest._id,
    config_revision: Number(sourceQuest.config_revision ?? 0),
    catalog_source:
      tasks.length > 0 ? ("canonical" as const) : ("none" as const),
    stored_task_count: tasks.length,
    effective_task_count: tasks.length,
    capabilities: {
      can_edit_campaign_economics: true,
      can_edit_task_economics: true,
      can_edit_task_economics_live: true,
      can_edit_rewards: true,
      can_edit_rewards_live: true,
      can_edit_presentation: true,
      can_create_revision: false,
      freeze_reason: null as
        | "QUEST_ALREADY_STARTED"
        | "QUEST_HAS_EFFECTS"
        | "QUEST_REVISION_PUBLISHED"
        | "QUEST_ECONOMICS_WINDOW_CLOSED"
        | null,
      ...capabilities,
    },
    revision_workflow: {
      workflow_enabled: true,
      task_v2_enabled: true,
      publish_ready: false,
      can_create_revision: true,
      can_publish: false,
      blockers: [
        "QUEST_REVISION_PUBLISH_NOT_READY",
        "QUEST_REVISION_NOT_DRAFT",
      ],
    },
    tasks,
  };
}

function renderQuestTable(
  view: "list" | "create" | "edit" = "edit",
  questId = "quest-1",
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const result = render(
    <QueryClientProvider client={queryClient}>
      <QuestTable view={view} questId={view === "edit" ? questId : undefined} />
    </QueryClientProvider>,
  );
  return { ...result, queryClient };
}

/**
 * The server's catalogue has landed.
 *
 * It used to be signalled by a provenance note above a separate read-only
 * panel. That panel is gone — backup rows now sit in the one task list — so
 * the signal is the count of what customers actually see, which only the
 * catalogue can supply.
 */
async function waitForEffectiveCatalog() {
  await screen.findByText(/Customers see:/i);
}

/**
 * These cases predate the three-step editor and exercise the SAVE CHAIN —
 * campaign, tasks, rewards, revision fences, partial-save retries. That chain
 * lives in the parent component's state and is layout-independent, so it is
 * tested here against the single-page layout on purpose.
 *
 * Retrofitting step navigation into 55 cases was tried and abandoned: it moved
 * the failure count 39 -> 30 -> 28 -> 32 without converging, and every edit to
 * a case that guards a prize payload is a chance to weaken what it asserts. A
 * green suite that no longer checks the amount someone gets paid is worse than
 * a red one.
 *
 * The stepper's own behaviour — navigation, readiness, and that a save through
 * it sends the same payloads — is covered by QuestTable.stepper.test.tsx.
 */
beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_QUEST_STEPPER_ENABLED", "false");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

/**
 * Reorder tasks the way the UI now allows: grab the handle, drop on a row.
 *
 * Up / Down buttons were removed in favour of dragging, so tests that used to
 * click them drive the same native drag events the component listens for. For
 * neighbouring rows a lift-and-insert lands exactly where a swap did, so the
 * expectations these tests were written against still hold.
 */
const dragTask = (from: number, to: number) => {
  const dataTransfer = {
    effectAllowed: "",
    dropEffect: "",
    setData: vi.fn(),
    getData: vi.fn(),
  };
  const handles = screen.getAllByRole("button", {
    name: /Drag to reorder task/,
  });
  const rowOf = (index: number) => handles[index].closest("article")!;

  fireEvent.dragStart(handles[from], { dataTransfer });
  fireEvent.dragOver(rowOf(to), { dataTransfer });
  fireEvent.drop(rowOf(to), { dataTransfer });
};

describe("QuestTable management tabs", () => {
  beforeEach(() => {
    permissions.role = "super_admin";
    questQueries.fetchAdminQuests.mockResolvedValue([quest]);
    questQueries.fetchQuestManagementCapabilities.mockResolvedValue({
      revision_workflow_enabled: false,
      direct_create_enabled: true,
    });
    questQueries.fetchQuestEffectiveTasks.mockResolvedValue(
      effectiveCatalogFor(quest),
    );
    questQueries.fetchQuestTaskDeeplinkSummary.mockResolvedValue({
      data: [
        {
          customer_path: "/shop/offer-1",
          extra_point: 50,
          generated_count: 2,
          latest_click: "2026-06-17T00:00:00.000Z",
          merchant_id: 700101,
          offer: "offer-1",
          offer_id: 900101,
          offer_name: "Klook Travel",
          sample_deeplink: "",
          sort_order: 0,
          tracking_link: "https://tracking.example/klook",
          wording: "Make an order on Klook Travel",
        },
      ],
    });
    questQueries.fetchQuestTaskInsights.mockResolvedValue({
      tasks: [
        {
          taskKey: "task_brand_existing_1234",
          taskType: "brand_purchase",
          clicks: 3,
          clickPeople: 2,
          clickPeopleAuthed: 1,
          views: 10,
          viewPeople: 5,
          clickThroughRatePct: 30,
        },
      ],
      totals: {
        clicks: 3,
        clickPeople: 2,
        clickPeopleAuthed: 1,
        views: 10,
        viewPeople: 5,
        clickThroughRatePct: 30,
      },
    });
    questQueries.fetchQuestLeaderboard.mockResolvedValue({
      data_source: "quest_range",
      data: [
        {
          bonus_over_300_received: 0,
          currency: "THB",
          email: "leader@example.com",
          extra_point_received: 50,
          extra_point_referral: 0,
          point: 450,
          point_social_reward: 0,
          rank: 1,
          reward: 1200,
          user_id: "user-1",
          username: "Leader One",
        },
      ],
      quest: {
        _id: "quest-1",
        end_date: quest.end_date,
        reward_distribution_delay_days: 7,
        reward_distribution_mode: "after_days",
        reward_distribution_scheduled_at: "2026-07-07T00:00:00.000Z",
        reward_status: false,
        start_date: quest.start_date,
        status: "open",
      },
      rewards: [{ rank: 1, reward: 1200, currency: "THB" }],
      source_end_date: "2026-06-30",
      source_start_date: "2026-06-01",
    });
    offersQueries.fetchOffersList.mockResolvedValue({
      data: [offer],
      limit: 300,
      page: 1,
      total: 1,
      totalPages: 1,
    });
    membershipApi.getMembershipTiers.mockResolvedValue(membershipTiers);
    questQueries.saveQuestCampaign.mockResolvedValue(quest);
    questQueries.saveQuestTasks.mockResolvedValue(quest);
    questQueries.saveQuestRewards.mockResolvedValue(quest);
    questQueries.createQuestRevision.mockReset();
    questQueries.publishQuestRevision.mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("given the winner list > then username, email and points each copy", async () => {
    // The three things an operator retypes into the announcement. Retyping a
    // Thai display name or a 24-character address is where the typo comes from.
    const user = userEvent.setup();
    renderQuestTable();

    await user.click(await screen.findByRole("tab", { name: /Winners/i }));
    await waitFor(() =>
      expect(screen.getByText("Leader One")).toBeInTheDocument(),
    );

    for (const label of [/copy username/i, /copy email/i, /copy points/i]) {
      expect(screen.getByRole("button", { name: label })).toBeInTheDocument();
    }
  });

  it("given the winner list > then the copy buttons sit beside the values", async () => {
    // Beside, not in new columns: the table keeps the shape it already had.
    const user = userEvent.setup();
    renderQuestTable();

    await user.click(await screen.findByRole("tab", { name: /Winners/i }));
    await waitFor(() =>
      expect(screen.getByText("Leader One")).toBeInTheDocument(),
    );

    const row = screen.getByText("Leader One").closest("tr");
    expect(row).not.toBeNull();
    expect(within(row as HTMLElement).getAllByRole("button")).toHaveLength(3);
  });

  it("switches between Quest tasks, Winners, and Rewards subtabs", async () => {
    const user = userEvent.setup();
    renderQuestTable();

    const tasksTab = await screen.findByRole("tab", { name: /Quest tasks/i });
    expect(tasksTab).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("button", { name: "Add task" })).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Save quest changes" }),
    ).toBeVisible();

    await user.click(screen.getByRole("tab", { name: /Winners/i }));

    await waitFor(() =>
      expect(screen.getByText("Leader One")).toBeInTheDocument(),
    );
    expect(tasksTab).toHaveAttribute("aria-selected", "false");
    expect(
      screen.queryByRole("button", { name: "Add task" }),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: /Rewards/i }));

    expect(
      screen.getByRole("button", { name: "Add rank reward" }),
    ).toBeVisible();
    // Distribution is a switch now, not a dropdown: off means the prizes go
    // out on the schedule below, on means the operator hands them out.
    expect(
      screen.getByRole("switch", { name: "Manual distribution" }),
    ).not.toBeChecked();
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Reward distribution delay days")).toHaveValue(
      7,
    );
    // Running quest: the saved prize is shown as a value, not an input box,
    // so it is read by its text rather than by an input's display value.
    expect(screen.getByText("1,200")).toBeVisible();
    expect(screen.queryByText("Leader One")).not.toBeInTheDocument();
  });

  it("starts a new task with Task type and clears incompatible fields when switching", async () => {
    const user = userEvent.setup();
    renderQuestTable("create");

    await user.click(await screen.findByRole("button", { name: "Add task" }));

    const taskType = screen.getByRole("combobox", { name: "Task type" });
    expect(taskType).toHaveValue("");
    expect(screen.queryByRole("combobox", { name: "Brand" })).toBeNull();

    await user.selectOptions(taskType, "friend_referral");
    expect(
      screen.getByRole("combobox", { name: "Complete invitation rule" }),
    ).toHaveValue("account_created");
    expect(screen.getByLabelText("Points")).toBeVisible();

    await user.selectOptions(taskType, "spend_target");
    expect(
      screen.queryByRole("combobox", { name: "Complete invitation rule" }),
    ).toBeNull();
    expect(screen.getByLabelText("Spend target (THB)")).toHaveValue(1000);
    expect(screen.queryByRole("combobox", { name: "Brand" })).toBeNull();

    await user.selectOptions(taskType, "brand_purchase");
    expect(screen.getByRole("combobox", { name: "Brand" })).toBeVisible();
    expect(screen.queryByLabelText("Spend target (THB)")).toBeNull();
  });

  it("editing spend-target amount or referral completion rule does not crash (currentTarget-in-updater regression)", async () => {
    // Regression: these onChange handlers read event.currentTarget inside the
    // setTaskDrafts functional updater, which runs AFTER React nulls
    // currentTarget → "Cannot read properties of null (reading 'value')" tripped
    // the quest error boundary. Handlers must capture the value synchronously.
    const user = userEvent.setup();
    renderQuestTable("create");
    await user.click(await screen.findByRole("button", { name: "Add task" }));
    const taskType = screen.getByRole("combobox", { name: "Task type" });

    await user.selectOptions(taskType, "spend_target");
    const spend = screen.getByLabelText("Spend target (THB)");
    await user.clear(spend);
    await user.type(spend, "500");
    expect(spend).toHaveValue(500);
    fireEvent.change(spend, { target: { value: "2500" } });
    expect(spend).toHaveValue(2500);

    await user.selectOptions(taskType, "friend_referral");
    const rule = screen.getByRole("combobox", {
      name: "Complete invitation rule",
    });
    fireEvent.change(rule, { target: { value: "first_earning_conversion" } });
    expect(rule).toHaveValue("first_earning_conversion");
  });

  it("offers Friend referral only once per quest (#2819)", async () => {
    // Two referral tasks would each pay for the same friend, so the API
    // refuses the second (QUEST_REFERRAL_TASK_DUPLICATE). The form stops the
    // operator choosing it rather than letting the save fail.
    const user = userEvent.setup();
    renderQuestTable("create");

    await user.click(await screen.findByRole("button", { name: "Add task" }));
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Task type" }),
      "friend_referral",
    );
    await user.click(screen.getByRole("button", { name: "Add task" }));

    const [first, second] = screen.getAllByRole("combobox", {
      name: "Task type",
    });
    expect(
      within(second).getByRole("option", { name: /Friend referral/ }),
    ).toBeDisabled();
    // The row that already holds the referral keeps its own option.
    expect(
      within(first).getByRole("option", { name: /Friend referral/ }),
    ).toBeEnabled();
  });

  it("explains why a running quest without a referral cap cannot take a referral task (#2819)", async () => {
    const user = userEvent.setup();
    const runningQuest = { ...quest, reward_model: "task_v2" as const };
    questQueries.fetchAdminQuests.mockResolvedValue([runningQuest]);
    questQueries.fetchQuestEffectiveTasks.mockResolvedValue(
      effectiveCatalogFor(runningQuest, {
        can_edit_campaign_economics: false,
        can_edit_task_economics: false,
        can_edit_task_economics_live: true,
        freeze_reason: "QUEST_ALREADY_STARTED",
      }),
    );
    renderQuestTable();
    await waitForEffectiveCatalog();

    await user.click(screen.getByRole("button", { name: "Add task" }));
    const newTaskType = screen
      .getAllByRole("combobox", { name: "Task type" })
      .at(-1)!;
    await user.selectOptions(newTaskType, "friend_referral");
    await user.type(
      screen.getAllByLabelText("English title").at(-1)!,
      "Invite a friend",
    );

    // The cap froze at start, so the form cannot offer the fix in place.
    expect(screen.getByLabelText("Max referrals per user")).toBeDisabled();
    expect(screen.getByText(/started without a referral cap/i)).toBeVisible();
    const save = screen.getByRole("button", { name: "Save quest changes" });
    expect(save).toBeDisabled();

    // The referral task is the only thing holding the save back.
    await user.selectOptions(newTaskType, "spend_target");
    expect(screen.queryByText(/started without a referral cap/i)).toBeNull();
    expect(save).toBeEnabled();
  });

  it("upgrades a saved brand-only legacy quest to task-v2 for a canonical membership audience", async () => {
    const user = userEvent.setup();
    questQueries.fetchAdminQuests.mockResolvedValue([
      {
        ...quest,
        reward_model: "legacy_v1",
        start_date: "2099-07-01T00:00:00.000Z",
        end_date: "2099-07-31T00:00:00.000Z",
      },
    ]);
    renderQuestTable();
    await waitForEffectiveCatalog();

    await user.selectOptions(
      await screen.findByRole("combobox", { name: "Quest audience" }),
      "membership_tiers",
    );
    const activeTier = await screen.findByRole("checkbox", {
      name: "GoGoPass Plus",
    });
    expect(activeTier).not.toBeChecked();
    expect(
      screen.getByRole("checkbox", { name: "Legacy VIP (inactive)" }),
    ).toBeDisabled();
    await user.click(activeTier);
    await user.click(
      screen.getByRole("button", { name: "Save quest changes" }),
    );

    await waitFor(() =>
      expect(questQueries.saveQuestTasks).toHaveBeenCalledWith(
        "quest-1",
        expect.objectContaining({
          reward_model: "task_v2",
          audience: {
            kind: "membership_tiers",
            tier_ids: [activeTierId],
          },
        }),
      ),
    );
    expect(
      questQueries.saveQuestTasks.mock.calls[0]?.[1]?.audience?.tier_ids,
    ).not.toContain("GoGoPass Plus");
  });

  it("creates a brand-only membership quest as task-v2", async () => {
    const user = userEvent.setup();
    questQueries.saveQuestCampaign.mockResolvedValue(newQuest);
    questQueries.saveQuestTasks.mockResolvedValue(newQuest);
    questQueries.saveQuestRewards.mockResolvedValue(newQuest);
    renderQuestTable("create");

    await user.click(await screen.findByRole("button", { name: "Add task" }));
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Task type" }),
      "brand_purchase",
    );
    await screen.findByRole("option", { name: "Klook Travel" });
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Brand" }),
      offer._id,
    );
    await user.type(screen.getByLabelText("English title"), "Buy from Klook");
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Quest audience" }),
      "membership_tiers",
    );
    await user.click(
      await screen.findByRole("checkbox", { name: "GoGoPass Plus" }),
    );
    fireEvent.change(screen.getByLabelText("Quest start date and time"), {
      target: { value: "2099-07-01T09:30" },
    });
    fireEvent.change(screen.getByLabelText("Quest end date and time"), {
      target: { value: "2099-07-31T22:15" },
    });
    for (const label of [
      "Banner EN",
      "Banner TH",
      "Sub banner EN",
      "Sub banner TH",
    ]) {
      await user.upload(
        screen.getByLabelText(label),
        new File([label], `${label.replaceAll(" ", "-")}.png`, {
          type: "image/png",
        }),
      );
    }
    await user.click(
      screen.getByRole("button", { name: "Save and create quest" }),
    );

    await waitFor(() =>
      expect(questQueries.saveQuestTasks).toHaveBeenCalledWith(
        "quest-2",
        expect.objectContaining({
          reward_model: "task_v2",
          audience: {
            kind: "membership_tiers",
            tier_ids: [activeTierId],
          },
          tasks: [expect.objectContaining({ task_type: "brand_purchase" })],
        }),
      ),
    );
  });

  it("upgrades a saved brand-only legacy quest to task-v2 for a non-null reward cap", async () => {
    const user = userEvent.setup();
    questQueries.fetchAdminQuests.mockResolvedValue([
      {
        ...quest,
        reward_model: "legacy_v1",
        start_date: "2099-07-01T00:00:00.000Z",
        end_date: "2099-07-31T00:00:00.000Z",
      },
    ]);
    renderQuestTable();
    await waitForEffectiveCatalog();

    await user.type(await screen.findByLabelText("Max awards per user"), "2");
    await user.click(
      screen.getByRole("button", { name: "Save quest changes" }),
    );

    await waitFor(() =>
      expect(questQueries.saveQuestTasks).toHaveBeenCalledWith(
        "quest-1",
        expect.objectContaining({
          reward_model: "task_v2",
          audience: { kind: "all" },
          reward_caps: {
            max_awards_per_user: 2,
            max_referrals_per_user: null,
          },
        }),
      ),
    );
  });

  /**
   * A running campaign now permits task edits — only a closed earning window
   * freezes them. Showing the freeze banner while a campaign runs told the
   * operator the opposite of what the API would accept.
   */
  /**
   * The API refuses a live reward change without acknowledge_live_reward_change.
   * If the client sent that flag purely because the campaign is running, the
   * gate would be ceremony — the client granting its own consent. These pin
   * that the acknowledgement is earned from the operator.
   */
  it("asks before changing prize tiers on a running campaign, and sends nothing if declined", async () => {
    const user = userEvent.setup();
    questQueries.fetchAdminQuests.mockResolvedValue([quest]);
    questQueries.fetchQuestEffectiveTasks.mockResolvedValue(
      effectiveCatalogFor(quest, {
        can_edit_rewards: false,
        can_edit_rewards_live: true,
        freeze_reason: "QUEST_ALREADY_STARTED",
      }),
    );
    renderQuestTable();

    await user.click(await screen.findByRole("tab", { name: /Rewards/i }));
    // A SAVED prize is locked outright since 2 Sep 2026, so the confirmation
    // is reached by adding a rank — the one live prize change still allowed.
    await user.click(screen.getByRole("button", { name: /Add rank reward/i }));
    const added = screen.getAllByLabelText("Reward").at(-1)!;
    await user.clear(added);
    await user.type(added, "500");
    await user.click(
      screen.getByRole("button", { name: /Save quest changes/i }),
    );

    expect(
      await screen.findByText(/campaign is already running/i),
    ).toBeVisible();
    expect(questQueries.saveQuestRewards).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(questQueries.saveQuestRewards).not.toHaveBeenCalled();
  });

  it("given a running campaign > then a saved prize cannot be typed into at all", async () => {
    // The lock is shown, not merely enforced on save: an operator who can type
    // a new amount into a box that will be refused has already wasted the work.
    const user = userEvent.setup();
    questQueries.fetchAdminQuests.mockResolvedValue([quest]);
    questQueries.fetchQuestEffectiveTasks.mockResolvedValue(
      effectiveCatalogFor(quest, {
        can_edit_rewards: false,
        can_edit_rewards_live: true,
        freeze_reason: "QUEST_ALREADY_STARTED",
      }),
    );
    renderQuestTable();

    await user.click(await screen.findByRole("tab", { name: /Rewards/i }));
    // Read as a value, not offered as a control. A disabled input is still a
    // box, and the file already made this call for the rank badge: "rather
    // than as a disabled text box an operator would try to type into".
    expect(screen.queryByLabelText("Reward")).toBeNull();
    expect(screen.queryByLabelText("Currency")).toBeNull();
    const lockedValues = screen.getByTestId("quest-reward-row-locked");
    expect(lockedValues.querySelector("input")).toBeNull();
    expect(lockedValues.textContent).toMatch(/1,?200/);
    expect(lockedValues.textContent).toMatch(/THB/);
    // Remove is gone rather than disabled: a delete-and-re-add would walk
    // straight around the lock.
    expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
    // The row has to LOOK inert, not merely refuse on save. A greyed word
    // beside a normal-looking card reads as a note about the card, not as the
    // card being closed.
    const lockedRow = screen.getByTestId("quest-reward-row-locked");
    expect(lockedRow).toHaveAttribute("aria-disabled", "true");
    expect(lockedRow.className).toMatch(/border-dashed/);
    // Adding is still the way to extend the table mid-quest.
    expect(
      screen.getByRole("button", { name: /Add rank reward/i }),
    ).toBeEnabled();
  });

  /**
   * GGQ August 2026 was created 1h41m AFTER its own start instant, so it was
   * born already-running and every prize edit since has landed on this path.
   * The operator reported "looked fine, saving, saved — setup gone", and the
   * quest still carries `rewards: []`, so the tiers they typed never reached
   * the API. Declining is already pinned above; this pins the other half —
   * once the operator accepts the live change, the amounts they actually typed
   * must be what gets sent.
   */
  it("sends the typed prize tiers once the live change is confirmed", async () => {
    const user = userEvent.setup();
    questQueries.fetchAdminQuests.mockResolvedValue([quest]);
    questQueries.fetchQuestEffectiveTasks.mockResolvedValue(
      effectiveCatalogFor(quest, {
        can_edit_rewards: false,
        can_edit_rewards_live: true,
        freeze_reason: "QUEST_ALREADY_STARTED",
      }),
    );
    questQueries.saveQuestRewards.mockResolvedValue(quest);
    renderQuestTable();

    await user.click(await screen.findByRole("tab", { name: /Rewards/i }));
    // The saved rank 1 goes through untouched; rank 2 is the addition being
    // confirmed. Repricing rank 1 is refused outright now, so an add is what
    // this acknowledgement actually guards.
    await user.click(screen.getByRole("button", { name: /Add rank reward/i }));
    const added = screen.getAllByLabelText("Reward").at(-1)!;
    await user.clear(added);
    await user.type(added, "500");
    await user.click(
      screen.getByRole("button", { name: /Save quest changes/i }),
    );

    expect(
      await screen.findByText(/campaign is already running/i),
    ).toBeVisible();
    await user.click(
      screen.getByRole("button", { name: "Change prize tiers" }),
    );

    await waitFor(() =>
      expect(questQueries.saveQuestRewards).toHaveBeenCalledWith(
        "quest-1",
        expect.objectContaining({
          acknowledge_live_reward_change: true,
          rewards: [
            { rank: 1, reward: 1200, currency: "THB" },
            { rank: 2, reward: 500, currency: "THB" },
          ],
        }),
      ),
    );
  });

  /**
   * The notice inside the effective-tasks panel was gated on
   * `campaignEconomicsFrozen`, which is true for EVERY started campaign.
   * Rendered above the task list it reads as "your tasks are frozen" — the
   * operator saw it on GGQ August and stopped trying to swap out an offer the
   * merchant had paused, so a dead task sat on the board all month.
   *
   * Campaign economics (window, audience, caps) genuinely are frozen once
   * entrants are competing. Task economics are not, until the earning window
   * closes. This panel speaks for the latter, and the comment above the notice
   * already said so — the condition simply did not match it.
   */
  it("given a running campaign > then the freeze notice says the task list is still editable", async () => {
    questQueries.fetchAdminQuests.mockResolvedValue([quest]);
    questQueries.fetchQuestEffectiveTasks.mockResolvedValue(
      effectiveCatalogFor(quest, {
        can_edit_campaign_economics: false,
        can_edit_task_economics: false,
        can_edit_task_economics_live: true,
        freeze_reason: "QUEST_ALREADY_STARTED",
      }),
    );
    renderQuestTable();

    expect(
      await screen.findByText(/task list below is still editable/i),
    ).toBeVisible();
  });

  /**
   * The other direction: once the earning window closes the task list really is
   * frozen, and promising otherwise would be worse than saying nothing.
   */
  it("given a closed earning window > then no editable promise is made", async () => {
    questQueries.fetchAdminQuests.mockResolvedValue([quest]);
    questQueries.fetchQuestEffectiveTasks.mockResolvedValue(
      effectiveCatalogFor(quest, {
        can_edit_campaign_economics: false,
        can_edit_task_economics: false,
        can_edit_task_economics_live: false,
        freeze_reason: "QUEST_ECONOMICS_WINDOW_CLOSED",
      }),
    );
    renderQuestTable();

    expect(
      (await screen.findAllByText(/earning window has closed/i))[0],
    ).toBeVisible();
    expect(
      screen.queryByText(/task list below is still editable/i),
    ).not.toBeInTheDocument();
  });

  /**
   * Six bare file inputs told an operator nothing about where an image lands
   * or how large it should be. Placement and spec both come from the media
   * registry, so a dimension change reaches the editor without an edit here.
   */
  it("labels each banner slot with where it renders and the size it wants", async () => {
    questQueries.fetchAdminQuests.mockResolvedValue([quest]);
    renderQuestTable();

    expect(
      await screen.findByTestId("quest-detail-editor"),
    ).toBeInTheDocument();
    expect(screen.getAllByText(/Main banner/).length).toBeGreaterThan(0);
    // Read from the registry rather than repeated as literals: this test says
    // it exists so a dimension change reaches the editor without an edit here,
    // and hardcoded numbers made that untrue — the 1920×1080 main banner broke
    // it for no reason other than the numbers being written down twice.
    for (const [spec, slots] of Object.entries(
      QUEST_MEDIA_SLOTS.reduce<Record<string, number>>((seen, slot) => {
        // A card states the width it needs; a fixed frame states its exact
        // size. Same split the editor makes, read from the same flag.
        const key = slot.heightFlexible
          ? `${slot.width}px wide`
          : `${slot.width}×${slot.height}px`;
        seen[key] = (seen[key] ?? 0) + 1;
        return seen;
      }, {}),
    )) {
      expect(screen.getAllByText(new RegExp(spec)).length).toBe(slots);
    }
    // The aria-labels the upload inputs are queried by must survive.
    expect(screen.getByLabelText("Banner EN")).toBeInTheDocument();
    expect(screen.getByLabelText("Sub banner right TH")).toBeInTheDocument();
  });

  it("does not show the economics freeze banner while a campaign is still running", async () => {
    questQueries.fetchAdminQuests.mockResolvedValue([quest]);
    questQueries.fetchQuestEffectiveTasks.mockResolvedValue(
      effectiveCatalogFor(quest, {
        can_edit_task_economics: false,
        can_edit_task_economics_live: true,
        freeze_reason: "QUEST_ALREADY_STARTED",
      }),
    );
    renderQuestTable();

    expect(
      await screen.findByTestId("quest-detail-editor"),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(
        /economics are frozen because the campaign has started/i,
      ),
    ).not.toBeInTheDocument();
  });

  it("explains a closed earning window instead of printing the raw freeze code", async () => {
    questQueries.fetchAdminQuests.mockResolvedValue([quest]);
    questQueries.fetchQuestEffectiveTasks.mockResolvedValue(
      effectiveCatalogFor(quest, {
        can_edit_task_economics: false,
        can_edit_task_economics_live: false,
        can_edit_rewards: false,
        can_edit_rewards_live: false,
        freeze_reason: "QUEST_ECONOMICS_WINDOW_CLOSED",
      }),
    );
    renderQuestTable();

    expect(
      (await screen.findAllByText(/earning window has closed/i))[0],
    ).toBeVisible();
    expect(
      screen.queryByText("QUEST_ECONOMICS_WINDOW_CLOSED"),
    ).not.toBeInTheDocument();
  });

  it("round-trips selected ids and keeps an inactive frozen tier readable", async () => {
    const frozenTierQuest = {
      ...quest,
      reward_model: "task_v2" as const,
      task_v2_state_frozen_at: "2026-06-02T00:00:00.000Z",
      audience: {
        kind: "membership_tiers" as const,
        tier_ids: [inactiveTierId, activeTierId],
      },
    };
    questQueries.fetchAdminQuests.mockResolvedValue([frozenTierQuest]);
    questQueries.fetchQuestEffectiveTasks.mockResolvedValue(
      effectiveCatalogFor(frozenTierQuest, {
        can_edit_task_economics: false,
        can_edit_rewards: false,
        freeze_reason: "QUEST_HAS_EFFECTS",
      }),
    );
    renderQuestTable();

    expect(
      await screen.findByRole("checkbox", { name: "GoGoPass Plus" }),
    ).toBeChecked();
    const inactiveTier = screen.getByRole("checkbox", {
      name: "Legacy VIP (inactive)",
    });
    expect(inactiveTier).toBeChecked();
    expect(inactiveTier).toBeDisabled();
  });

  it("shows membership-tier loading, error retry, and empty states", async () => {
    const membershipQuest = {
      ...quest,
      reward_model: "task_v2" as const,
      audience: { kind: "membership_tiers" as const, tier_ids: [] },
    };
    questQueries.fetchAdminQuests.mockResolvedValue([membershipQuest]);
    membershipApi.getMembershipTiers.mockReturnValueOnce(
      new Promise(() => undefined),
    );
    const loading = renderQuestTable();
    expect(await screen.findByText("Loading membership tiers…")).toBeVisible();
    loading.unmount();

    membershipApi.getMembershipTiers.mockRejectedValueOnce(
      new Error("tier endpoint unavailable"),
    );
    renderQuestTable();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not load membership tiers",
    );
    expect(
      screen.getByRole("button", { name: "Retry tier loading" }),
    ).toBeVisible();
    cleanup();

    membershipApi.getMembershipTiers.mockResolvedValueOnce([]);
    renderQuestTable();
    expect(
      await screen.findByText("No active membership tiers are available."),
    ).toBeVisible();
  });

  it("surfaces the API membership-tier rejection as actionable save copy", async () => {
    const user = userEvent.setup();
    const apiMessage =
      "One or more selected membership tiers no longer exist or are inactive. Reload the tier list and choose active tiers.";
    questQueries.fetchAdminQuests.mockResolvedValue([
      {
        ...quest,
        reward_model: "task_v2",
        start_date: "2099-07-01T00:00:00.000Z",
        end_date: "2099-07-31T00:00:00.000Z",
      },
    ]);
    questQueries.saveQuestTasks.mockRejectedValueOnce({
      response: { data: { message: apiMessage } },
    });
    renderQuestTable();
    await waitForEffectiveCatalog();
    await user.selectOptions(
      await screen.findByRole("combobox", { name: "Quest audience" }),
      "membership_tiers",
    );
    await user.click(
      await screen.findByRole("checkbox", { name: "GoGoPass Plus" }),
    );
    await user.click(
      screen.getByRole("button", { name: "Save quest changes" }),
    );

    expect(await screen.findByText(apiMessage)).toBeVisible();
  });

  it("keeps eligibility frozen after campaign start while task and reward economics stay editable", async () => {
    const frozenQuest = {
      ...quest,
      reward_model: "task_v2" as const,
      task_v2_state_frozen_at: "2026-06-02T00:00:00.000Z",
    };
    questQueries.fetchAdminQuests.mockResolvedValue([frozenQuest]);
    questQueries.fetchQuestEffectiveTasks.mockResolvedValue(
      effectiveCatalogFor(frozenQuest, {
        can_edit_campaign_economics: false,
        can_edit_task_economics: false,
        can_edit_rewards: false,
        can_edit_presentation: true,
        can_create_revision: true,
        freeze_reason: "QUEST_HAS_EFFECTS",
      }),
    );
    renderQuestTable();

    expect(
      (
        await screen.findAllByText(
          /Quest economics are frozen because the campaign started/i,
        )
      )[0],
    ).toBeVisible();
    expect(screen.getByLabelText("Quest start date and time")).toBeDisabled();
    expect(screen.getByLabelText("Quest end date and time")).toBeDisabled();
    expect(screen.getByLabelText(/Facebook page/)).toBeDisabled();
    expect(screen.getByLabelText(/Facebook post/)).toBeDisabled();
    expect(screen.getByLabelText(/LINE link/)).toBeDisabled();
    // Changed deliberately: task economics now move while a campaign runs, so
    // this control is exactly the one that must NOT be disabled here. Campaign
    // economics above it stay frozen.
    expect(screen.getByRole("button", { name: "Add task" })).toBeEnabled();
    expect(
      screen.getByRole("combobox", { name: "Quest audience" }),
    ).toBeDisabled();
    expect(screen.getByLabelText("Max awards per user")).toBeDisabled();
    // #2819: the referral cap is back and, like every campaign term, frozen
    // once the campaign starts — the API refuses a cap change on a running
    // quest, so the input says so instead of silently refusing to type.
    expect(screen.getByLabelText("Max referrals per user")).toBeDisabled();
    expect(
      screen.getByText(/can.t change after the quest starts/i),
    ).toBeVisible();
    // Task-row economics are now editable while the campaign runs. This is the
    // founder-facing change: repricing a brand mid-flight was the whole ask.
    expect(screen.getByRole("combobox", { name: "Task type" })).toBeEnabled();
    expect(screen.getByLabelText("Points")).toBeEnabled();
    // Enabled moved off the task frame — it belongs with the winner table.
    expect(screen.queryByLabelText("Enabled")).toBeNull();
    expect(screen.getByLabelText("English title")).toBeEnabled();
    expect(screen.getByLabelText("Notes")).toBeEnabled();

    await userEvent.click(screen.getByRole("tab", { name: /Rewards/i }));

    // Reward tiers likewise, behind the acknowledgement the API demands.
    expect(
      screen.getByRole("button", { name: "Add rank reward" }),
    ).toBeEnabled();
    // Rank is the row's position now, shown as a badge rather than a field —
    // there is no control left to enable, only a number to read.
    expect(screen.getByLabelText("Rank 1")).toBeInTheDocument();
    // Saved prizes are locked once the campaign starts (2 Sep 2026), and a
    // locked prize is read rather than operated — no input is rendered at all.
    expect(screen.queryByLabelText("Reward")).toBeNull();
    expect(screen.getByTestId("quest-reward-row-locked").textContent).toMatch(
      /1,?200/,
    );
  });

  it("points a frozen save to a new quest while the revision workflow is off (#2886)", async () => {
    const user = userEvent.setup();
    const catalog = effectiveCatalogFor(quest);
    questQueries.fetchQuestEffectiveTasks.mockResolvedValue({
      ...catalog,
      revision_workflow: {
        ...catalog.revision_workflow,
        workflow_enabled: false,
      },
    });
    questQueries.saveQuestTasks.mockRejectedValueOnce({
      response: {
        data: {
          code: "QUEST_TASK_CONFIG_FROZEN",
          message: "Quest task economics are frozen.",
        },
      },
    });
    renderQuestTable();
    await waitForEffectiveCatalog();

    const wording = await screen.findByLabelText("English title");
    await user.clear(wording);
    await user.type(wording, "Updated customer wording");
    await user.click(
      screen.getByRole("button", { name: "Save quest changes" }),
    );

    expect(
      await screen.findByText(
        /Only customer wording and notes can be edited; create a new quest/i,
      ),
    ).toBeVisible();
    expect(screen.queryByText(/future quest revision/i)).toBeNull();
  });

  it("shows actionable copy when the API rejects a frozen task configuration", async () => {
    const user = userEvent.setup();
    questQueries.saveQuestTasks.mockRejectedValueOnce({
      response: {
        data: {
          code: "QUEST_TASK_CONFIG_FROZEN",
          message: "Quest task economics are frozen.",
        },
      },
    });
    renderQuestTable();
    await waitForEffectiveCatalog();

    const wording = await screen.findByLabelText("English title");
    await user.clear(wording);
    await user.type(wording, "Updated customer wording");
    await user.click(
      screen.getByRole("button", { name: "Save quest changes" }),
    );

    expect(
      await screen.findByText(
        /Only customer wording and notes can be edited; create a future quest revision/i,
      ),
    ).toBeVisible();
  });

  it("surfaces the API task failure after an existing quest campaign save (#636)", async () => {
    const user = userEvent.setup();
    const apiMessage =
      "Task 2 needs a valid brand before this quest can be saved.";
    questQueries.saveQuestTasks.mockRejectedValueOnce({
      response: { data: { message: apiMessage } },
    });
    renderQuestTable();
    await waitForEffectiveCatalog();

    const wording = await screen.findByLabelText("English title");
    await user.clear(wording);
    await user.type(wording, "Updated wording for the existing quest");
    await user.click(
      screen.getByRole("button", { name: "Save quest changes" }),
    );

    expect(await screen.findByText(apiMessage)).toBeVisible();
    expect(questQueries.saveQuestCampaign).toHaveBeenCalledTimes(1);
    expect(questQueries.saveQuestTasks).toHaveBeenCalledTimes(1);
  });

  it("fails economic controls closed and surfaces the catalog API error", async () => {
    const apiMessage =
      "Quest capability inspection is temporarily unavailable. Retry shortly.";
    questQueries.fetchQuestEffectiveTasks.mockRejectedValueOnce({
      response: { data: { message: apiMessage } },
    });
    renderQuestTable();

    expect(await screen.findByText(apiMessage)).toBeVisible();
    expect(screen.getByRole("button", { name: "Try again" })).toBeVisible();
    expect(screen.getByLabelText("Quest start date and time")).toBeDisabled();
    expect(screen.getByLabelText("Quest end date and time")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Add task" })).toBeDisabled();
    expect(screen.getByLabelText(/Facebook page/)).toBeDisabled();
  });

  it("disables a dirty save when a capability refresh fails", async () => {
    const { queryClient } = renderQuestTable();
    await waitForEffectiveCatalog();

    fireEvent.change(screen.getByLabelText("Points"), {
      target: { value: "75" },
    });
    const saveButton = screen.getByRole("button", {
      name: "Save quest changes",
    });
    expect(saveButton).toBeEnabled();

    questQueries.fetchQuestEffectiveTasks.mockRejectedValueOnce({
      response: {
        data: { message: "Capability refresh failed after editing." },
      },
    });
    await queryClient.refetchQueries({
      queryKey: ["quest", "quest-1", "effective-tasks"],
    });

    expect(
      await screen.findByText("Capability refresh failed after editing."),
    ).toBeVisible();
    expect(saveButton).toBeDisabled();
  });

  it("does not request the superadmin-only catalog for a read-only role", async () => {
    permissions.role = "admin";
    renderQuestTable();

    expect(await screen.findByTestId("quest-detail-editor")).toBeVisible();
    expect(questQueries.fetchQuestEffectiveTasks).not.toHaveBeenCalled();
    expect(
      screen.queryByText(/Couldn't load the effective customer task catalog/i),
    ).not.toBeInTheDocument();
  });

  it("creates and adopts an isolated future revision while preserving warnings and blocked decisions", async () => {
    const user = userEvent.setup();
    const blockedDraft = {
      ...revisionDraftQuest,
      blocked_decisions: ["legacy_points_threshold_semantics"],
    };
    const sourceCatalog = effectiveCatalogFor(quest);
    const draftCatalog = {
      ...effectiveCatalogFor(blockedDraft),
      revision_workflow: {
        workflow_enabled: true,
        task_v2_enabled: true,
        publish_ready: true,
        can_create_revision: false,
        can_publish: false,
        blockers: ["QUEST_REVISION_DECISION_REQUIRED"],
      },
    };
    questQueries.fetchAdminQuests.mockResolvedValue([blockedDraft, quest]);
    questQueries.fetchQuestEffectiveTasks.mockImplementation(
      async (questId: string) =>
        questId === blockedDraft._id ? draftCatalog : sourceCatalog,
    );
    questQueries.createQuestRevision.mockResolvedValue({
      quest: blockedDraft,
      revision_workflow: draftCatalog.revision_workflow,
      warnings: [
        {
          code: "LEGACY_POINTS_THRESHOLD_NOT_MATERIALIZED",
          message:
            "The legacy 300-point bonus was not copied because its future business semantics are unconfirmed.",
        },
      ],
      blocked_decisions: blockedDraft.blocked_decisions,
    });
    const { queryClient } = renderQuestTable();
    await waitForEffectiveCatalog();

    fireEvent.change(screen.getByLabelText("Revision start date and time"), {
      target: { value: "2030-08-01T09:00" },
    });
    fireEvent.change(screen.getByLabelText("Revision end date and time"), {
      target: { value: "2030-08-31T23:59" },
    });
    await user.type(
      screen.getByLabelText("Revision reason"),
      "Prepare the August campaign.",
    );
    await user.click(
      screen.getByRole("button", { name: "Create future revision" }),
    );

    await waitFor(() =>
      expect(questQueries.createQuestRevision).toHaveBeenCalledTimes(1),
    );
    expect(questQueries.createQuestRevision).toHaveBeenCalledWith("quest-1", {
      request_key: expect.stringMatching(/^quest-revision:/),
      expected_campaign_revision: 0,
      expected_config_revision: 0,
      start_date: "2030-08-01T02:00:00.000Z",
      end_date: "2030-08-31T16:59:00.000Z",
      reason: "Prepare the August campaign.",
    });

    expect(await screen.findByText("Draft")).toBeVisible();
    expect(
      screen.getByText("LEGACY_POINTS_THRESHOLD_NOT_MATERIALIZED:"),
    ).toBeVisible();
    expect(screen.getByText("legacy_points_threshold_semantics")).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Publish revision" }),
    ).toBeDisabled();
    expect(
      queryClient
        .getQueryData<ResponseQuestDate[]>(["quest", "list"])
        ?.map((item) => item._id),
    ).toEqual(expect.arrayContaining([blockedDraft._id, quest._id]));
  });

  it("reuses a revision request key on an unchanged retry and surfaces the API error", async () => {
    const user = userEvent.setup();
    questQueries.createQuestRevision.mockRejectedValue({
      response: {
        data: {
          code: "QUEST_CONFIG_REVISION_CONFLICT",
          message: "Source quest changed. Reload and try again.",
        },
      },
    });
    renderQuestTable();
    await waitForEffectiveCatalog();

    fireEvent.change(screen.getByLabelText("Revision start date and time"), {
      target: { value: "2030-08-01T09:00" },
    });
    fireEvent.change(screen.getByLabelText("Revision end date and time"), {
      target: { value: "2030-08-31T23:59" },
    });
    await user.type(screen.getByLabelText("Revision reason"), "Next campaign");
    const createButton = screen.getByRole("button", {
      name: "Create future revision",
    });

    await user.click(createButton);
    expect(
      await screen.findByText("Source quest changed. Reload and try again."),
    ).toBeVisible();
    await user.click(createButton);
    await waitFor(() =>
      expect(questQueries.createQuestRevision).toHaveBeenCalledTimes(2),
    );

    const firstPayload = questQueries.createQuestRevision.mock.calls[0][1];
    const retryPayload = questQueries.createQuestRevision.mock.calls[1][1];
    expect(retryPayload.request_key).toBe(firstPayload.request_key);
  });

  it("keeps Publish disabled while server readiness is blocked", async () => {
    questQueries.fetchAdminQuests.mockResolvedValue([revisionDraftQuest]);
    questQueries.fetchQuestEffectiveTasks.mockResolvedValue({
      ...effectiveCatalogFor(revisionDraftQuest),
      revision_workflow: {
        workflow_enabled: true,
        task_v2_enabled: true,
        publish_ready: false,
        can_create_revision: false,
        can_publish: false,
        blockers: ["QUEST_REVISION_PUBLISH_NOT_READY"],
      },
    });
    renderQuestTable("edit", revisionDraftQuest._id);
    await waitForEffectiveCatalog();

    expect(
      screen.getByText(
        "Publishing remains disabled until the server publication lock is ready.",
      ),
    ).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Publish revision" }),
    ).toBeDisabled();
    expect(questQueries.publishQuestRevision).not.toHaveBeenCalled();
  });

  it("publishes a ready draft with revision fences and adopts the published response", async () => {
    const user = userEvent.setup();
    const readyCatalog = {
      ...effectiveCatalogFor(revisionDraftQuest),
      revision_workflow: {
        workflow_enabled: true,
        task_v2_enabled: true,
        publish_ready: true,
        can_create_revision: false,
        can_publish: true,
        blockers: [],
      },
    };
    const publishedQuest = {
      ...revisionDraftQuest,
      publication_status: "published" as const,
      published_at: "2026-07-23T12:00:00.000Z",
    };
    questQueries.fetchAdminQuests.mockResolvedValue([revisionDraftQuest]);
    questQueries.fetchQuestEffectiveTasks.mockResolvedValue(readyCatalog);
    questQueries.publishQuestRevision.mockResolvedValue({
      quest: publishedQuest,
      published: true,
      revision_workflow: {
        ...readyCatalog.revision_workflow,
        can_create_revision: true,
        can_publish: false,
        blockers: ["QUEST_REVISION_NOT_DRAFT"],
      },
    });
    renderQuestTable("edit", revisionDraftQuest._id);
    await waitForEffectiveCatalog();
    questQueries.fetchAdminQuests.mockResolvedValue([publishedQuest]);

    const publishButton = screen.getByRole("button", {
      name: "Publish revision",
    });
    expect(publishButton).toBeEnabled();
    await user.click(publishButton);

    await waitFor(() =>
      expect(questQueries.publishQuestRevision).toHaveBeenCalledWith(
        revisionDraftQuest._id,
        {
          request_key: expect.stringMatching(/^quest-publish:/),
          expected_campaign_revision: 0,
          expected_config_revision: 0,
        },
      ),
    );
    expect(await screen.findByText("Published")).toBeVisible();
  });

  it("surfaces a structured publication conflict without changing the draft", async () => {
    const user = userEvent.setup();
    questQueries.fetchAdminQuests.mockResolvedValue([revisionDraftQuest]);
    questQueries.fetchQuestEffectiveTasks.mockResolvedValue({
      ...effectiveCatalogFor(revisionDraftQuest),
      revision_workflow: {
        workflow_enabled: true,
        task_v2_enabled: true,
        publish_ready: true,
        can_create_revision: false,
        can_publish: true,
        blockers: [],
      },
    });
    questQueries.publishQuestRevision.mockRejectedValue({
      response: {
        data: {
          code: "QUEST_CONFIG_REVISION_CONFLICT",
          message: "Quest revision changed or started before publication.",
        },
      },
    });
    renderQuestTable("edit", revisionDraftQuest._id);
    await waitForEffectiveCatalog();

    await user.click(screen.getByRole("button", { name: "Publish revision" }));

    expect(
      await screen.findByText(
        "Quest revision changed or started before publication.",
      ),
    ).toBeVisible();
    expect(screen.getByText("Draft")).toBeVisible();
  });

  it("shows latest available leaderboard rows with a source-range notice", async () => {
    const user = userEvent.setup();
    questQueries.fetchQuestLeaderboard.mockResolvedValueOnce({
      data_source: "latest_available",
      data: [
        {
          bonus_over_300_received: 0,
          currency: "THB",
          email: "winner@gogocash.co",
          extra_point_received: 50,
          extra_point_referral: 0,
          point: 450,
          point_social_reward: 0,
          rank: 1,
          reward: 1200,
          user_id: "user-1",
          username: "Quest Winner",
        },
      ],
      empty_range_end_date: "2026-07-30",
      empty_range_start_date: "2026-07-01",
      quest: {
        _id: "quest-1",
        end_date: "2026-07-30T00:00:00.000Z",
        reward_status: false,
        start_date: "2026-07-01T00:00:00.000Z",
        status: "open",
      },
      rewards: [{ rank: 1, reward: 1200, currency: "THB" }],
      source_end_date: "2026-06-30",
      source_start_date: "2026-06-01",
    });
    renderQuestTable();

    await user.click(await screen.findByRole("tab", { name: /Winners/i }));

    expect(await screen.findByText("Quest Winner")).toBeInTheDocument();
    expect(
      screen.getByText(/No points were found for 01\/07\/2026 - 30\/07\/2026/i),
    ).toHaveTextContent(
      "Showing latest available leaderboard from 01/06/2026 - 30/06/2026",
    );
    expect(
      screen.queryByText("No leaderboard points for this campaign yet."),
    ).not.toBeInTheDocument();
  });

  it("skips unchanged tasks while saving campaign and rank rewards", async () => {
    const user = userEvent.setup();
    questQueries.saveQuestRewards.mockResolvedValue({
      ...quest,
      reward_distribution_delay_days: 0,
      reward_distribution_mode: "campaign_end",
      reward_distribution_scheduled_at: "2026-06-30T00:00:00.000Z",
    });
    renderQuestTable();

    await user.click(await screen.findByRole("tab", { name: /Rewards/i }));
    // "Automatically when campaign ends" is no longer a dropdown option — a
    // zero-day delay is how an operator says "pay the moment it closes", and
    // the component maps that to campaign_end.
    const delayDays = screen.getByLabelText("Reward distribution delay days");
    await user.clear(delayDays);
    await user.type(delayDays, "0");
    await user.click(
      screen.getByRole("button", { name: "Save quest changes" }),
    );

    await waitFor(() =>
      expect(questQueries.saveQuestRewards).toHaveBeenCalledWith("quest-1", {
        expected_config_revision: 0,
        rewards: [{ rank: 1, reward: 1200, currency: "THB" }],
        reward_distribution_mode: "campaign_end",
        reward_distribution_delay_days: 0,
      }),
    );
    expect(questQueries.saveQuestCampaign).toHaveBeenCalledTimes(1);
    expect(questQueries.saveQuestTasks).not.toHaveBeenCalled();
  });

  it("uses a list-only default view with dedicated create and edit routes", async () => {
    renderQuestTable("list");

    expect(
      await screen.findByRole("link", { name: "Create quest" }),
    ).toHaveAttribute("href", "/quest/create");
    // Edit moved behind the row's Actions menu, alongside Winners.
    await userEvent.click(
      await screen.findByRole("button", { name: /actions/i }),
    );
    expect(
      await screen.findByRole("menuitem", { name: "Edit" }),
    ).toHaveAttribute("href", "/quest/quest-1/edit");
    expect(screen.queryByTestId("quest-detail-editor")).not.toBeInTheDocument();
  });

  it("disables direct creation when the API reports revision-only workflow", async () => {
    questQueries.fetchQuestManagementCapabilities.mockResolvedValue({
      revision_workflow_enabled: true,
      direct_create_enabled: false,
    });

    renderQuestTable("list");

    await waitFor(() =>
      expect(
        screen.getByRole("link", { name: "Create quest" }),
      ).toHaveAttribute("aria-disabled", "true"),
    );
  });

  it("renders campaign date fields with the shared admin date picker", async () => {
    renderQuestTable();

    expect(
      await screen.findByTestId("quest-campaign-start-date"),
    ).toHaveAttribute("data-datepicker-component", "true");
    expect(screen.getByTestId("quest-campaign-end-date")).toHaveAttribute(
      "data-datepicker-component",
      "true",
    );
  });

  it("marks the required Start and End date fields (#289)", async () => {
    renderQuestTable();

    expect(
      await screen.findByTestId("quest-campaign-start-date"),
    ).toHaveAttribute("data-required", "true");
    expect(screen.getByTestId("quest-campaign-end-date")).toHaveAttribute(
      "data-required",
      "true",
    );
  });

  it("requires all four banner files before a new quest can be created (#340)", async () => {
    renderQuestTable("create");

    fireEvent.change(screen.getByLabelText("Quest start date and time"), {
      target: { value: "2099-07-01T09:30" },
    });
    fireEvent.change(screen.getByLabelText("Quest end date and time"), {
      target: { value: "2099-07-31T22:15" },
    });

    expect(
      screen.getByText(
        "Upload Banner EN, Banner TH, Sub banner EN, and Sub banner TH before creating the quest.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Save and create quest" }),
    ).toBeDisabled();
    expect(screen.getByLabelText("Banner EN")).toBeRequired();
    expect(screen.getByLabelText("Sub banner TH")).toBeRequired();
  });

  it("shows a specific campaign error notice, not a bare 'Save failed' (#289)", async () => {
    const user = userEvent.setup();
    // A failure with no backend message must fall back to action-specific copy.
    questQueries.saveQuestCampaign.mockRejectedValue({ status: 500 });
    renderQuestTable("create");

    fireEvent.change(screen.getByLabelText("Quest start date and time"), {
      target: { value: "2099-07-01T09:30" },
    });
    fireEvent.change(screen.getByLabelText("Quest end date and time"), {
      target: { value: "2099-07-31T22:15" },
    });
    for (const label of [
      "Banner EN",
      "Banner TH",
      "Sub banner EN",
      "Sub banner TH",
    ]) {
      await user.upload(
        screen.getByLabelText(label),
        new File([label], `${label.replaceAll(" ", "-")}.png`, {
          type: "image/png",
        }),
      );
    }
    await user.click(
      screen.getByRole("button", { name: "Save and create quest" }),
    );

    expect(
      await screen.findByText(
        "Couldn't save the complete quest. The campaign may have been created, so review the settings and retry to finish it.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText("Save failed")).not.toBeInTheDocument();
  });

  it("surfaces the field-specific API error when a quest banner upload fails (#340)", async () => {
    const user = userEvent.setup();
    const uploadError =
      "Could not upload Banner TH. Please choose the image again and retry.";
    questQueries.saveQuestCampaign.mockRejectedValue({
      response: { data: { message: uploadError } },
    });
    renderQuestTable("create");

    fireEvent.change(screen.getByLabelText("Quest start date and time"), {
      target: { value: "2099-07-01T09:30" },
    });
    fireEvent.change(screen.getByLabelText("Quest end date and time"), {
      target: { value: "2099-07-31T22:15" },
    });
    for (const label of [
      "Banner EN",
      "Banner TH",
      "Sub banner EN",
      "Sub banner TH",
    ]) {
      await user.upload(
        screen.getByLabelText(label),
        new File([label], `${label.replaceAll(" ", "-")}.png`, {
          type: "image/png",
        }),
      );
    }
    await user.click(
      screen.getByRole("button", { name: "Save and create quest" }),
    );

    expect(await screen.findByText(uploadError)).toBeInTheDocument();
  });

  it("creates the campaign, tasks, and rewards from the dedicated create view", async () => {
    const user = userEvent.setup();
    questQueries.saveQuestCampaign.mockResolvedValue(newQuest);
    questQueries.saveQuestTasks.mockResolvedValue(newQuest);
    questQueries.saveQuestRewards.mockResolvedValue(newQuest);
    renderQuestTable("create");

    expect(
      await screen.findByRole("heading", { name: "Create quest" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("tab", { name: /Winners/i }),
    ).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Quest start date and time"), {
      target: { value: "2099-07-01T09:30" },
    });
    fireEvent.change(screen.getByLabelText("Quest end date and time"), {
      target: { value: "2099-07-31T22:15" },
    });
    const bannerFiles = {
      banner_en: new File(["banner-en"], "banner-en.png", {
        type: "image/png",
      }),
      banner_th: new File(["banner-th"], "banner-th.png", {
        type: "image/png",
      }),
      sub_banner_en: new File(["sub-banner-en"], "sub-banner-en.png", {
        type: "image/png",
      }),
      sub_banner_th: new File(["sub-banner-th"], "sub-banner-th.png", {
        type: "image/png",
      }),
    };
    await user.upload(
      screen.getByLabelText("Banner EN"),
      bannerFiles.banner_en,
    );
    await user.upload(
      screen.getByLabelText("Banner TH"),
      bannerFiles.banner_th,
    );
    await user.upload(
      screen.getByLabelText("Sub banner EN"),
      bannerFiles.sub_banner_en,
    );
    await user.upload(
      screen.getByLabelText("Sub banner TH"),
      bannerFiles.sub_banner_th,
    );
    await user.click(
      screen.getByRole("button", { name: "Save and create quest" }),
    );

    await waitFor(() =>
      expect(questQueries.saveQuestCampaign).toHaveBeenCalled(),
    );
    const formData = questQueries.saveQuestCampaign.mock.calls.at(
      -1,
    )?.[0] as FormData;
    expect(formData.get("start_date")).toBe("2099-07-01T02:30:00.000Z");
    expect(formData.get("end_date")).toBe("2099-07-31T15:15:00.000Z");
    expect(formData.get("banner_en")).toBe(bannerFiles.banner_en);
    expect(formData.get("banner_th")).toBe(bannerFiles.banner_th);
    expect(formData.get("sub_banner_en")).toBe(bannerFiles.sub_banner_en);
    expect(formData.get("sub_banner_th")).toBe(bannerFiles.sub_banner_th);
    expect(questQueries.saveQuestTasks).toHaveBeenCalledWith(
      "quest-2",
      expect.objectContaining({
        reward_model: "legacy_v1",
        expected_config_revision: 0,
        timezone: "Asia/Bangkok",
        tasks: [],
      }),
    );
    expect(questQueries.saveQuestRewards).toHaveBeenCalledWith(
      "quest-2",
      expect.objectContaining({
        expected_config_revision: 0,
        rewards: [],
      }),
    );
  });

  it("requests task-v2 only for typed tasks and explains an unavailable engine", async () => {
    const user = userEvent.setup();
    questQueries.saveQuestCampaign.mockResolvedValue(newQuest);
    questQueries.saveQuestTasks.mockRejectedValue({
      response: {
        data: {
          code: "QUEST_TASK_V2_UNAVAILABLE",
          message: "Task-v2 engine is unavailable.",
        },
      },
    });
    renderQuestTable("create");

    await user.click(await screen.findByRole("button", { name: "Add task" }));
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Task type" }),
      "friend_referral",
    );
    await user.type(
      screen.getByLabelText("English title"),
      "Invite a friend who creates an account",
    );
    // #2586 rule 6: choosing a referral task fills the cap with the default of
    // 10 friends per inviter.
    expect(screen.getByLabelText("Max referrals per user")).toHaveValue(10);
    // #2819: a referral task cannot save without a per-inviter cap. The form
    // says so before the request rather than surfacing the API refusal after.
    await user.clear(screen.getByLabelText("Max referrals per user"));
    expect(
      screen.getByText(/Set Max referrals per user to 1 or more/i),
    ).toBeVisible();
    await user.type(screen.getByLabelText("Max referrals per user"), "3");
    expect(
      screen.queryByText(/Set Max referrals per user to 1 or more/i),
    ).toBeNull();
    fireEvent.change(screen.getByLabelText("Quest start date and time"), {
      target: { value: "2099-07-01T09:30" },
    });
    fireEvent.change(screen.getByLabelText("Quest end date and time"), {
      target: { value: "2099-07-31T22:15" },
    });
    for (const label of [
      "Banner EN",
      "Banner TH",
      "Sub banner EN",
      "Sub banner TH",
    ]) {
      await user.upload(
        screen.getByLabelText(label),
        new File([label], `${label.replaceAll(" ", "-")}.png`, {
          type: "image/png",
        }),
      );
    }
    await user.click(
      screen.getByRole("button", { name: "Save and create quest" }),
    );

    await waitFor(() =>
      expect(questQueries.saveQuestTasks).toHaveBeenCalledWith(
        "quest-2",
        expect.objectContaining({
          reward_model: "task_v2",
          reward_caps: {
            max_awards_per_user: null,
            max_referrals_per_user: 3,
          },
          tasks: [expect.objectContaining({ task_type: "friend_referral" })],
        }),
      ),
    );
    expect(
      await screen.findByText(
        /Referral and spend tasks are not available in this environment/i,
      ),
    ).toBeVisible();
  });

  it("blocks Save and create when the campaign window already opened (#1299)", async () => {
    const user = userEvent.setup();
    renderQuestTable("create");

    expect(
      await screen.findByRole("heading", { name: "Create quest" }),
    ).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Quest start date and time"), {
      target: { value: "2020-08-01T00:00" },
    });
    fireEvent.change(screen.getByLabelText("Quest end date and time"), {
      target: { value: "2099-08-31T23:59" },
    });
    for (const label of [
      "Banner EN",
      "Banner TH",
      "Sub banner EN",
      "Sub banner TH",
    ]) {
      await user.upload(
        screen.getByLabelText(label),
        new File([label], `${label.replaceAll(" ", "-")}.png`, {
          type: "image/png",
        }),
      );
    }

    expect(
      await screen.findByText(/The quest start time must be in the future/i),
    ).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Save and create quest" }),
    ).toBeDisabled();
    expect(questQueries.saveQuestCampaign).not.toHaveBeenCalled();
  });

  it("adopts the committed campaign and retries only later settings when the draft is unchanged (#340)", async () => {
    const user = userEvent.setup();
    questQueries.saveQuestCampaign.mockResolvedValue({
      ...newQuest,
      campaign_revision: 1,
    });
    questQueries.saveQuestTasks
      .mockRejectedValueOnce(new Error("task save failed"))
      .mockResolvedValue(newQuest);
    questQueries.saveQuestRewards.mockResolvedValue(newQuest);
    renderQuestTable("create");

    fireEvent.change(screen.getByLabelText("Quest start date and time"), {
      target: { value: "2099-07-01T09:30" },
    });
    fireEvent.change(screen.getByLabelText("Quest end date and time"), {
      target: { value: "2099-07-31T22:15" },
    });
    for (const label of [
      "Banner EN",
      "Banner TH",
      "Sub banner EN",
      "Sub banner TH",
    ]) {
      await user.upload(
        screen.getByLabelText(label),
        new File([label], `${label.replaceAll(" ", "-")}.png`, {
          type: "image/png",
        }),
      );
    }

    await user.click(
      screen.getByRole("button", { name: "Save and create quest" }),
    );
    await screen.findByText("task save failed");
    await user.click(
      await screen.findByRole("button", { name: "Save quest changes" }),
    );

    await waitFor(() =>
      expect(questQueries.saveQuestTasks).toHaveBeenCalledTimes(2),
    );
    const first = questQueries.saveQuestCampaign.mock.calls[0][0] as FormData;
    expect(questQueries.saveQuestCampaign).toHaveBeenCalledTimes(1);
    expect(first.get("_id")).toBeNull();
    expect(first.get("campaign_revision")).toBe("0");
    expect(first.get("expected_config_revision")).toBe("0");
  });

  it("does not replay a committed task revision when only the reward save failed", async () => {
    const user = userEvent.setup();
    const committed = { ...newQuest, campaign_revision: 1, config_revision: 0 };
    const taskCommitted = { ...committed, config_revision: 1 };
    questQueries.saveQuestCampaign.mockResolvedValue(committed);
    questQueries.saveQuestTasks.mockResolvedValue(taskCommitted);
    questQueries.saveQuestRewards
      .mockRejectedValueOnce(new Error("reward save failed"))
      .mockResolvedValue(taskCommitted);
    renderQuestTable("create");

    fireEvent.change(screen.getByLabelText("Quest start date and time"), {
      target: { value: "2099-07-01T09:30" },
    });
    fireEvent.change(screen.getByLabelText("Quest end date and time"), {
      target: { value: "2099-07-31T22:15" },
    });
    for (const label of [
      "Banner EN",
      "Banner TH",
      "Sub banner EN",
      "Sub banner TH",
    ]) {
      await user.upload(
        screen.getByLabelText(label),
        new File([label], `${label.replaceAll(" ", "-")}.png`, {
          type: "image/png",
        }),
      );
    }

    await user.click(
      screen.getByRole("button", { name: "Save and create quest" }),
    );
    await screen.findByText("reward save failed");
    await user.click(
      await screen.findByRole("button", { name: "Save quest changes" }),
    );

    await waitFor(() =>
      expect(questQueries.saveQuestRewards).toHaveBeenCalledTimes(2),
    );
    expect(questQueries.saveQuestCampaign).toHaveBeenCalledTimes(1);
    expect(questQueries.saveQuestTasks).toHaveBeenCalledTimes(1);
    expect(questQueries.saveQuestRewards).toHaveBeenLastCalledWith(
      "quest-2",
      expect.objectContaining({ expected_config_revision: 1 }),
    );
  });

  it("continues from the server-rotated config revision after a schedule revision", async () => {
    const user = userEvent.setup();
    const futureQuest = {
      ...quest,
      start_date: "2099-07-01T02:30:00.000Z",
      end_date: "2099-07-31T15:15:00.000Z",
      reward_model: "task_v2" as const,
      campaign_revision: 3,
      config_revision: 5,
    };
    const rotatedQuest = {
      ...futureQuest,
      start_date: "2099-07-02T02:30:00.000Z",
      campaign_revision: 4,
      config_revision: 6,
      tasks: futureQuest.tasks.map((task) => ({
        ...task,
        task_key: "task_schedule_revision_6_1234",
      })),
    };
    questQueries.fetchAdminQuests.mockResolvedValue([futureQuest]);
    questQueries.saveQuestCampaign.mockResolvedValue(rotatedQuest);
    questQueries.saveQuestTasks.mockResolvedValue(rotatedQuest);
    questQueries.saveQuestRewards.mockResolvedValue(rotatedQuest);
    renderQuestTable();

    const start = await screen.findByLabelText("Quest start date and time");
    fireEvent.change(start, { target: { value: "2099-07-02T09:30" } });
    await user.click(
      screen.getByRole("button", { name: "Save quest changes" }),
    );

    await waitFor(() =>
      expect(questQueries.saveQuestRewards).toHaveBeenCalledWith(
        "quest-1",
        expect.objectContaining({ expected_config_revision: 6 }),
      ),
    );
    expect(questQueries.saveQuestTasks).not.toHaveBeenCalled();
  });

  it("reuses stable rotated keys after a schedule plus insert/reorder task-stage failure", async () => {
    const user = userEvent.setup();
    const futureQuest = {
      ...quest,
      start_date: "2099-07-01T02:30:00.000Z",
      end_date: "2099-07-31T15:15:00.000Z",
      reward_model: "task_v2" as const,
      campaign_revision: 3,
      config_revision: 5,
      tasks: [
        quest.tasks[0],
        {
          task_key: "task_spend_existing_1234",
          task_type: "spend_target" as const,
          spend_scope: "any_shop_via_ggc" as const,
          target_thb_minor: 100_000,
          points: 100,
          sort_order: 1,
          enabled: true,
          wording: "Spend THB 1,000",
          wording_en: "Spend THB 1,000",
          wording_th: "",
          notes: "",
        },
      ],
    };
    const rotatedQuest = {
      ...futureQuest,
      start_date: "2099-07-02T02:30:00.000Z",
      campaign_revision: 4,
      config_revision: 6,
      tasks: [
        {
          ...futureQuest.tasks[0],
          task_key: "task_schedule_brand_1234",
        },
        {
          ...futureQuest.tasks[1],
          task_key: "task_schedule_spend_1234",
        },
      ],
    };
    const taskCommitted = {
      ...rotatedQuest,
      config_revision: 7,
      tasks: [
        {
          task_key: "task_new_referral_1234",
          task_type: "friend_referral" as const,
          completion_rule: "account_created" as const,
          points: 50,
          sort_order: 0,
          enabled: true,
          wording: "Invite a friend",
          wording_en: "Invite a friend",
          wording_th: "",
          notes: "",
        },
        {
          ...rotatedQuest.tasks[1],
          sort_order: 1,
        },
        {
          ...rotatedQuest.tasks[0],
          sort_order: 2,
        },
      ],
    };
    questQueries.fetchAdminQuests.mockResolvedValue([futureQuest]);
    questQueries.fetchQuestEffectiveTasks.mockResolvedValue(
      effectiveCatalogFor(futureQuest),
    );
    questQueries.saveQuestCampaign.mockResolvedValue(rotatedQuest);
    questQueries.saveQuestTasks
      .mockRejectedValueOnce(new Error("task save failed"))
      .mockResolvedValue(taskCommitted);
    questQueries.saveQuestRewards.mockResolvedValue(taskCommitted);
    renderQuestTable();
    await waitForEffectiveCatalog();

    dragTask(0, 1);
    await user.click(screen.getByRole("button", { name: "Add task" }));
    await user.selectOptions(
      screen.getAllByRole("combobox", { name: "Task type" })[2],
      "friend_referral",
    );
    await user.type(
      screen.getAllByLabelText("English title")[2],
      "Invite a friend",
    );
    await user.type(screen.getByLabelText("Max referrals per user"), "2");
    dragTask(2, 1);
    dragTask(1, 0);
    fireEvent.change(screen.getByLabelText("Quest start date and time"), {
      target: { value: "2099-07-02T09:30" },
    });

    await user.click(
      screen.getByRole("button", { name: "Save quest changes" }),
    );
    await screen.findByText("task save failed");
    await user.click(
      screen.getByRole("button", { name: "Save quest changes" }),
    );

    await waitFor(() =>
      expect(questQueries.saveQuestTasks).toHaveBeenCalledTimes(2),
    );
    expect(questQueries.saveQuestCampaign).toHaveBeenCalledTimes(1);
    for (const [, payload] of questQueries.saveQuestTasks.mock.calls) {
      expect(payload.tasks[0]).not.toHaveProperty("task_key");
      expect(payload.tasks).toEqual([
        expect.objectContaining({
          task_type: "friend_referral",
        }),
        expect.objectContaining({
          task_type: "spend_target",
          task_key: "task_schedule_spend_1234",
        }),
        expect.objectContaining({
          task_type: "brand_purchase",
          task_key: "task_schedule_brand_1234",
        }),
      ]);
    }
  });

  it("adopts task-stage keys before retrying a failed reward save", async () => {
    const user = userEvent.setup();
    const futureQuest = {
      ...quest,
      start_date: "2099-07-01T02:30:00.000Z",
      end_date: "2099-07-31T15:15:00.000Z",
      reward_model: "task_v2" as const,
      campaign_revision: 3,
      config_revision: 5,
    };
    const campaignCommitted = {
      ...futureQuest,
      campaign_revision: 4,
    };
    const tasksCommitted = {
      ...campaignCommitted,
      config_revision: 6,
      tasks: [
        {
          ...campaignCommitted.tasks[0],
          points: 75,
          extra_point: 75,
          task_key: "task_points_rotated_1234",
        },
      ],
    };
    questQueries.fetchAdminQuests.mockResolvedValue([futureQuest]);
    questQueries.saveQuestCampaign.mockResolvedValue(campaignCommitted);
    questQueries.saveQuestTasks.mockResolvedValue(tasksCommitted);
    questQueries.saveQuestRewards
      .mockRejectedValueOnce(new Error("reward save failed"))
      .mockResolvedValue(tasksCommitted);
    renderQuestTable();
    await waitForEffectiveCatalog();

    fireEvent.change(await screen.findByLabelText("Points"), {
      target: { value: "75" },
    });
    await user.click(
      screen.getByRole("button", { name: "Save quest changes" }),
    );
    await screen.findByText("reward save failed");
    await user.click(
      screen.getByRole("button", { name: "Save quest changes" }),
    );

    await waitFor(() =>
      expect(questQueries.saveQuestRewards).toHaveBeenCalledTimes(2),
    );
    expect(questQueries.saveQuestCampaign).toHaveBeenCalledTimes(1);
    expect(questQueries.saveQuestTasks).toHaveBeenCalledTimes(1);
    expect(questQueries.saveQuestTasks).toHaveBeenCalledWith(
      "quest-1",
      expect.objectContaining({
        reward_model: "task_v2",
        tasks: [
          expect.objectContaining({
            task_key: "task_brand_existing_1234",
            points: 75,
          }),
        ],
      }),
    );
  });

  it("rebases task keys when a new schedule save follows a task-stage reward failure", async () => {
    const user = userEvent.setup();
    const futureQuest = {
      ...quest,
      start_date: "2099-07-01T02:30:00.000Z",
      end_date: "2099-07-31T15:15:00.000Z",
      reward_model: "task_v2" as const,
      campaign_revision: 3,
      config_revision: 5,
    };
    const firstCampaign = {
      ...futureQuest,
      start_date: "2099-07-02T02:30:00.000Z",
      campaign_revision: 4,
      config_revision: 6,
      tasks: [
        {
          ...futureQuest.tasks[0],
          task_key: "task_schedule_first_1234",
        },
      ],
    };
    const firstTasks = {
      ...firstCampaign,
      config_revision: 7,
      tasks: [
        {
          ...firstCampaign.tasks[0],
          task_key: "task_points_after_schedule_1234",
          points: 75,
          extra_point: 75,
        },
      ],
    };
    const secondCampaign = {
      ...firstTasks,
      start_date: "2099-07-03T02:30:00.000Z",
      campaign_revision: 5,
      config_revision: 8,
      tasks: [
        {
          ...firstTasks.tasks[0],
          task_key: "task_schedule_second_1234",
        },
      ],
    };
    questQueries.fetchAdminQuests.mockResolvedValue([futureQuest]);
    questQueries.fetchQuestEffectiveTasks.mockResolvedValue(
      effectiveCatalogFor(futureQuest),
    );
    questQueries.saveQuestCampaign
      .mockResolvedValueOnce(firstCampaign)
      .mockResolvedValueOnce(secondCampaign);
    questQueries.saveQuestTasks
      .mockResolvedValueOnce(firstTasks)
      .mockResolvedValueOnce(secondCampaign);
    questQueries.saveQuestRewards
      .mockRejectedValueOnce(new Error("reward stage failed"))
      .mockResolvedValueOnce(secondCampaign);
    renderQuestTable();
    await waitForEffectiveCatalog();

    fireEvent.change(screen.getByLabelText("Quest start date and time"), {
      target: { value: "2099-07-02T09:30" },
    });
    fireEvent.change(screen.getByLabelText("Points"), {
      target: { value: "75" },
    });
    await user.click(
      screen.getByRole("button", { name: "Save quest changes" }),
    );
    await screen.findByText("reward stage failed");

    fireEvent.change(screen.getByLabelText("Quest start date and time"), {
      target: { value: "2099-07-03T09:30" },
    });
    await user.click(
      screen.getByRole("button", { name: "Save quest changes" }),
    );

    await waitFor(() =>
      expect(questQueries.saveQuestRewards).toHaveBeenCalledTimes(2),
    );
    expect(questQueries.saveQuestCampaign).toHaveBeenCalledTimes(2);
    expect(questQueries.saveQuestTasks).toHaveBeenNthCalledWith(
      1,
      "quest-1",
      expect.objectContaining({
        expected_config_revision: 6,
        tasks: [
          expect.objectContaining({
            task_key: "task_schedule_first_1234",
            points: 75,
          }),
        ],
      }),
    );
    expect(questQueries.saveQuestTasks).toHaveBeenNthCalledWith(
      2,
      "quest-1",
      expect.objectContaining({
        expected_config_revision: 8,
        tasks: [
          expect.objectContaining({
            task_key: "task_schedule_second_1234",
            points: 75,
          }),
        ],
      }),
    );
  });

  it("skips the task endpoint for a campaign-only edit", async () => {
    const user = userEvent.setup();
    const futureQuest = {
      ...quest,
      start_date: "2099-07-01T02:30:00.000Z",
      end_date: "2099-07-31T15:15:00.000Z",
      reward_model: "task_v2" as const,
      campaign_revision: 3,
      config_revision: 5,
    };
    const campaignCommitted = {
      ...futureQuest,
      facebook_page: "https://facebook.example/campaign-only",
      campaign_revision: 4,
    };
    questQueries.fetchAdminQuests.mockResolvedValue([futureQuest]);
    questQueries.saveQuestCampaign.mockResolvedValue(campaignCommitted);
    questQueries.saveQuestRewards.mockResolvedValue(campaignCommitted);
    renderQuestTable();
    await waitForEffectiveCatalog();

    const facebookPage = await screen.findByLabelText(/Facebook page/);
    await user.clear(facebookPage);
    await user.type(facebookPage, "https://facebook.example/campaign-only");
    await user.click(
      screen.getByRole("button", { name: "Save quest changes" }),
    );

    await waitFor(() =>
      expect(questQueries.saveQuestRewards).toHaveBeenCalledWith(
        "quest-1",
        expect.objectContaining({ expected_config_revision: 5 }),
      ),
    );
    expect(questQueries.saveQuestTasks).not.toHaveBeenCalled();
  });

  it("keeps the newest campaign revision across repeated partial-save retries", async () => {
    const user = userEvent.setup();
    const futureQuest = {
      ...quest,
      start_date: "2099-07-01T02:30:00.000Z",
      end_date: "2099-07-31T15:15:00.000Z",
      reward_model: "task_v2" as const,
      campaign_revision: 3,
      config_revision: 5,
    };
    const firstCampaign = {
      ...futureQuest,
      facebook_page: "https://facebook.example/first",
      campaign_revision: 4,
    };
    const firstTasks = { ...firstCampaign, config_revision: 6 };
    const secondCampaign = {
      ...firstTasks,
      facebook_page: "https://facebook.example/second",
      campaign_revision: 5,
    };
    const thirdCampaign = {
      ...secondCampaign,
      facebook_page: "https://facebook.example/third",
      campaign_revision: 6,
    };
    questQueries.fetchAdminQuests.mockResolvedValue([futureQuest]);
    questQueries.saveQuestCampaign
      .mockResolvedValueOnce(firstCampaign)
      .mockResolvedValueOnce(secondCampaign)
      .mockResolvedValueOnce(thirdCampaign);
    questQueries.saveQuestTasks.mockResolvedValue(firstTasks);
    questQueries.saveQuestRewards
      .mockRejectedValueOnce(new Error("first reward failure"))
      .mockRejectedValueOnce(new Error("second reward failure"))
      .mockResolvedValue(thirdCampaign);
    renderQuestTable();
    await waitForEffectiveCatalog();

    const facebookPage = await screen.findByLabelText(/Facebook page/);
    const englishWording = screen.getByLabelText("English title");
    await user.clear(englishWording);
    await user.type(englishWording, "Updated brand wording");
    for (const [value, failure] of [
      ["https://facebook.example/first", "first reward failure"],
      ["https://facebook.example/second", "second reward failure"],
    ] as const) {
      await user.clear(facebookPage);
      await user.type(facebookPage, value);
      await user.click(
        screen.getByRole("button", { name: "Save quest changes" }),
      );
      await screen.findByText(failure);
    }
    await user.clear(facebookPage);
    await user.type(facebookPage, "https://facebook.example/third");
    await user.click(
      screen.getByRole("button", { name: "Save quest changes" }),
    );

    await waitFor(() =>
      expect(questQueries.saveQuestCampaign).toHaveBeenCalledTimes(3),
    );
    const thirdRequest = questQueries.saveQuestCampaign.mock
      .calls[2][0] as FormData;
    expect(thirdRequest.get("campaign_revision")).toBe("5");
    expect(thirdRequest.get("expected_config_revision")).toBe("6");
    expect(questQueries.saveQuestTasks).toHaveBeenCalledTimes(1);
  });

  it("updates the adopted campaign with CAS when its draft or file changes after a partial save (#340)", async () => {
    const user = userEvent.setup();
    const committed = { ...newQuest, campaign_revision: 1 };
    const updated = {
      ...committed,
      campaign_revision: 2,
      facebook_page: "https://facebook.example/changed",
    };
    questQueries.saveQuestCampaign
      .mockResolvedValueOnce(committed)
      .mockResolvedValueOnce(updated);
    questQueries.saveQuestTasks
      .mockRejectedValueOnce(new Error("task save failed"))
      .mockResolvedValue(updated);
    questQueries.saveQuestRewards.mockResolvedValue(updated);
    renderQuestTable("create");

    fireEvent.change(screen.getByLabelText("Quest start date and time"), {
      target: { value: "2099-07-01T09:30" },
    });
    fireEvent.change(screen.getByLabelText("Quest end date and time"), {
      target: { value: "2099-07-31T22:15" },
    });
    for (const label of [
      "Banner EN",
      "Banner TH",
      "Sub banner EN",
      "Sub banner TH",
    ]) {
      await user.upload(
        screen.getByLabelText(label),
        new File([label], `${label.replaceAll(" ", "-")}.png`, {
          type: "image/png",
        }),
      );
    }

    await user.click(
      screen.getByRole("button", { name: "Save and create quest" }),
    );
    await screen.findByText("task save failed");
    await waitForEffectiveCatalog();
    fireEvent.change(screen.getByLabelText(/Facebook page/), {
      target: { value: "https://facebook.example/changed" },
    });
    const changedBanner = new File(["changed"], "changed-banner-en.png", {
      type: "image/png",
    });
    await user.upload(screen.getByLabelText("Banner EN"), changedBanner);
    await user.click(
      await screen.findByRole("button", { name: "Save quest changes" }),
    );

    await waitFor(() =>
      expect(questQueries.saveQuestCampaign).toHaveBeenCalledTimes(2),
    );
    const initial = questQueries.saveQuestCampaign.mock.calls[0][0] as FormData;
    const edit = questQueries.saveQuestCampaign.mock.calls[1][0] as FormData;
    expect(initial.get("_id")).toBeNull();
    expect(edit.get("_id")).toBe("quest-2");
    expect(edit.get("campaign_revision")).toBe("1");
    expect(edit.get("expected_config_revision")).toBe("0");
    expect(edit.get("request_key")).not.toBe(initial.get("request_key"));
    expect(edit.get("banner_en")).toBe(changedBanner);
  });

  it("renders quest status labels as admin-friendly wording", async () => {
    questQueries.fetchAdminQuests.mockResolvedValue([quest, closedQuest]);

    renderQuestTable("list");

    // Scoped to the table: the status filter in the toolbar also offers a
    // "Closed" option, and an unscoped findAllByText resolves against that
    // option while the rows are still loading.
    const table = within(await screen.findByRole("table"));
    await waitFor(() => expect(table.getAllByText("Closed")).toHaveLength(2));
    expect(table.queryByText("open")).not.toBeInTheDocument();
    expect(table.queryByText("close")).not.toBeInTheDocument();
  });

  it("previews a stored banner and shows none for an empty banner slot (BUG 4)", async () => {
    const driveId = "1wqlSrCi2LQ2Q6NohLnWbtpvbvO17_yKh";
    questQueries.fetchAdminQuests.mockResolvedValue([
      { ...quest, banner_en: driveId, banner_th: "" },
    ]);
    renderQuestTable();

    const preview = await screen.findByAltText("Current Banner EN");
    expect(preview).toHaveAttribute(
      "src",
      `https://drive.google.com/thumbnail?id=${driveId}&sz=w1200`,
    );
    // An empty banner slot must not render a stale preview.
    expect(screen.queryByAltText("Current Banner TH")).not.toBeInTheDocument();
  });

  it("does not preview banners while creating a new quest (BUG 4)", async () => {
    renderQuestTable("create");

    await screen.findByLabelText("Banner EN");
    expect(screen.queryByAltText("Current Banner EN")).not.toBeInTheDocument();
  });

  /**
   * A backup quest: no stored tasks, two brands standing in from the shop
   * catalogue. The two cases below are the whole point of merging the lists —
   * the operator can now act on a backup row without leaving the editor, and
   * both actions have to reach the server.
   */
  function renderBackupOnlyQuest() {
    const tasklessLegacyQuest = {
      ...quest,
      tasks: [],
      reward_model: "legacy_v1" as const,
      start_date: "2099-07-01T00:00:00.000Z",
      end_date: "2099-07-31T00:00:00.000Z",
    };
    questQueries.fetchAdminQuests.mockResolvedValue([tasklessLegacyQuest]);
    questQueries.fetchQuestEffectiveTasks.mockResolvedValue({
      ...effectiveCatalogFor(tasklessLegacyQuest),
      catalog_source: "legacy_compatibility",
      stored_task_count: 0,
      effective_task_count: 2,
      tasks: [
        {
          editable_fields: [],
          offer: { id: offer._id, name: "Klook Travel" },
          points: 50,
          sort_order: 0,
          source: "legacy_offer_fallback",
          task_key: `legacy:offer:${offer._id}`,
          task_kind: "brand_purchase",
          target: { kind: "purchase", required_purchases: 1 },
          wording_en: "Shop at Klook Travel",
          wording_th: "ช้อปที่ Klook Travel",
        },
        {
          editable_fields: [],
          points: 50,
          sort_order: 1,
          source: "legacy_system_rule",
          task_key: "legacy:points-threshold:300",
          task_kind: "points_threshold_bonus",
          target: { kind: "quest_points_threshold", threshold_points: 300 },
          wording_en: "Reach 300 quest points",
          wording_th: "สะสมคะแนนเควสต์ให้ครบ 300 คะแนน",
        },
      ],
    });
    return renderQuestTable();
  }

  it("given a backup brand the operator reprices > then it is saved as their own task", async () => {
    // Their rule: a task they wrote is core, backup is secondary, and core
    // replaces backup. Typing is how a backup row becomes theirs.
    const user = userEvent.setup();
    renderBackupOnlyQuest();
    await waitForEffectiveCatalog();

    const backupRow = screen.getAllByTestId("quest-backup-task")[0];
    const points = within(backupRow).getByLabelText("Points");
    await user.clear(points);
    await user.type(points, "80");

    // It stops being framed as backup the moment it is theirs.
    expect(
      screen.getAllByTestId("quest-backup-task").map((row) => row.textContent),
    ).toHaveLength(1);

    await user.click(
      screen.getByRole("button", { name: "Save quest changes" }),
    );

    await waitFor(() =>
      expect(questQueries.saveQuestTasks).toHaveBeenCalledWith(
        "quest-1",
        expect.objectContaining({
          tasks: [
            expect.objectContaining({
              task_type: "brand_purchase",
              offer: offer._id,
              points: 80,
            }),
          ],
        }),
      ),
    );
  });

  it("given a backup brand removed > then the quest saves it as switched off", async () => {
    // Nothing to delete — the row is computed from the shop catalogue — so the
    // brand travels to the server as a suppression, which stops it both
    // showing to customers and paying into their score.
    const user = userEvent.setup();
    renderBackupOnlyQuest();
    await waitForEffectiveCatalog();

    const backupRow = screen.getAllByTestId("quest-backup-task")[0];
    await user.click(within(backupRow).getByRole("button", { name: "Remove" }));

    await user.click(
      screen.getByRole("button", { name: "Save quest changes" }),
    );

    await waitFor(() =>
      expect(questQueries.saveQuestTasks).toHaveBeenCalledWith(
        "quest-1",
        expect.objectContaining({
          hidden_backup_offer_ids: [offer._id],
          tasks: [],
        }),
      ),
    );
  });

  it("shows stored versus effective legacy tasks with provenance instead of false Offers guidance", async () => {
    const tasklessLegacyQuest = {
      ...quest,
      tasks: [],
      reward_model: "legacy_v1" as const,
    };
    questQueries.fetchAdminQuests.mockResolvedValue([tasklessLegacyQuest]);
    questQueries.fetchQuestEffectiveTasks.mockResolvedValue({
      ...effectiveCatalogFor(tasklessLegacyQuest, {
        can_edit_campaign_economics: false,
        can_edit_task_economics: false,
        can_edit_rewards: false,
        can_edit_presentation: true,
        can_create_revision: true,
        freeze_reason: "QUEST_HAS_EFFECTS",
      }),
      catalog_source: "legacy_compatibility",
      stored_task_count: 0,
      effective_task_count: 2,
      tasks: [
        {
          editable_fields: [],
          offer: { id: offer._id, name: "Klook Travel" },
          points: 50,
          sort_order: 0,
          source: "legacy_offer_fallback",
          task_key: "legacy:offer:offer-1",
          task_kind: "brand_purchase",
          target: { kind: "purchase", required_purchases: 1 },
          wording_en: "Shop at Klook Travel",
          wording_th: "",
        },
        {
          editable_fields: [],
          points: 50,
          sort_order: 1,
          source: "legacy_system_rule",
          task_key: "legacy:points-threshold:300",
          task_kind: "points_threshold_bonus",
          target: {
            kind: "quest_points_threshold",
            threshold_points: 300,
          },
          wording_en: "Reach 300 quest points",
          wording_th: "สะสมคะแนนเควสต์ให้ครบ 300 คะแนน",
        },
      ],
    });
    renderQuestTable();

    // One list (2 Sep 2026). Backup rows are drawn in the task frame, in the
    // same list as the operator's own tasks, because two panels of different
    // shapes left the operator unable to say how the sets related. The
    // provenance the old "Legacy Offer fallback" / "Legacy system rule" chips
    // carried is still stated — in plain words on each row, and now saying
    // what to DO about it rather than naming a subsystem.
    expect(await screen.findByText("Yours: 0")).toBeVisible();
    expect(screen.getByText("Customers see: 2")).toBeVisible();
    const backupRows = screen.getAllByTestId("quest-backup-task");
    expect(backupRows).toHaveLength(2);
    const notes = screen
      .getAllByTestId("quest-backup-task-note")
      .map((note) => note.textContent ?? "");
    expect(notes[0]).toMatch(/Klook Travel/);
    expect(notes[0]).toMatch(/own task/i);
    expect(notes[1]).toMatch(/automatic|system|rule/i);
    // The bonus rule may not be removed: it is paid by code this screen does
    // not reach, so hiding its row would leave it paying unannounced.
    expect(
      within(backupRows[1]).getByRole("button", { name: "Remove" }),
    ).toBeDisabled();
    expect(
      within(backupRows[0]).getByRole("button", { name: "Remove" }),
    ).toBeEnabled();
    expect(
      screen.queryByText(
        /brand tasks are managed per-offer in the Offers module/i,
      ),
    ).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Preview" }));
    const previewHeading = screen.getByRole("heading", {
      name: "Customer Quest task preview",
    });
    expect(previewHeading).toBeVisible();
    const preview = within(previewHeading.parentElement!);
    expect(preview.getByText("Shop at Klook Travel")).toBeVisible();
    expect(preview.getByText("Reach 300 quest points")).toBeVisible();
  });
});
