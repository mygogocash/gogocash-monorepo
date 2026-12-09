import { resolveQuestRewardModel } from "@/components/quest/questRewardModel";
import {
  buildQuestTaskPayloads,
  normalizeQuestTaskPoints,
  questTaskErrors,
  switchQuestTaskType,
  type TaskDraft,
} from "@/components/quest/questTaskEditor";
import { getOfferDisplayName, type OfferLike } from "@/lib/offerDisplay";
import { deriveQuestStatus } from "@/lib/questStatus";
import {
  defaultQuestTaskWording,
  normalizeQuestTaskWordingDraft,
} from "@/lib/questTaskWording";
import type { Offer } from "@/types/api";
import { questMoved } from "./editQuestModel";
import type {
  QuestMutationCapabilities,
  QuestTask,
  QuestTaskConfigSavePayload,
  QuestTaskType,
  ResponseQuestDate,
} from "@/types/quest";

/** The API's per-user cap range (`normalizeQuestRewardCaps`): 1 to 1,000,000. */
const CAP_MAX = 1_000_000;
/** The same limit as members read it. */
export const CAP_MAX_WORDS = "1,000,000";

export const TASK_TYPE_WORDS: Readonly<Record<QuestTaskType, string>> = {
  brand_purchase: "Push on brand",
  spend_target: "Reach spend amount",
  friend_referral: "Friend referral",
  partner_action: "Partner action",
};

const TASK_TYPES: readonly QuestTaskType[] = [
  "brand_purchase",
  "spend_target",
  "friend_referral",
  "partner_action",
];

/**
 * The types a task can be switched to. The task save refuses
 * `partner_action` ("Quest task_type is invalid", `PointService`), so it is
 * never offered as a new choice; a task already stored as one keeps its type
 * shown (CodeRabbit on #7485).
 */
export function taskTypeChoices(
  current: QuestTaskType | undefined,
): readonly QuestTaskType[] {
  return TASK_TYPES.filter(
    (type) => type !== "partner_action" || type === current,
  );
}

/** The API's enabled-task minimums (`MIN_QUEST_TASKS_BEFORE_START`, `..._WHILE_LIVE`). */
const MIN_TASKS_BEFORE_START = 5;
const MIN_TASKS_WHILE_RUNNING = 1;

/**
 * The Tasks step of Edit quest: what `PATCH /point/admin-quest/:id/tasks`
 * saves. Caps are typed text so a blank reads as "no cap".
 */
export type EditQuestTasks = {
  audience: "all" | "membership_tiers";
  tierIds: string[];
  maxAwards: string;
  maxReferrals: string;
  tasks: TaskDraft[];
};

function taskOffer(task: QuestTask): Offer | null {
  return task.offer && typeof task.offer !== "string" ? task.offer : null;
}

function taskOfferId(task: QuestTask): string {
  if (!task.offer) return "";
  return typeof task.offer === "string" ? task.offer : task.offer._id;
}

/** The brands the stored tasks already carry, by id, for names and defaults. */
export function storedTaskOffers(quest: ResponseQuestDate): Map<string, Offer> {
  const offers = new Map<string, Offer>();
  for (const task of quest.tasks ?? []) {
    const offer = taskOffer(task);
    if (offer) offers.set(offer._id, offer);
  }
  return offers;
}

/** The quest's own tasks as drafts, in their order (as the classic `makeTaskDrafts`). */
function taskDraftsFromQuest(quest: ResponseQuestDate): TaskDraft[] {
  return [...(quest.tasks ?? [])]
    .sort((a, b) => Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0))
    .map((task, index) => {
      const type = task.task_type ?? "brand_purchase";
      const wording = normalizeQuestTaskWordingDraft(task);
      const draft: TaskDraft = {
        clientId: task.task_key || `${type}-${index}`,
        task_key: task.task_key,
        task_type: type,
        points: normalizeQuestTaskPoints(
          Number(task.points ?? task.extra_point),
          taskOffer(task),
        ),
        sort_order: index,
        enabled: task.enabled !== false,
        wording_en: wording.wording_en,
        wording_th: wording.wording_th,
        notes: task.notes ?? "",
      };
      if (type === "brand_purchase") draft.offer = taskOfferId(task);
      if (type === "friend_referral") {
        draft.completion_rule = task.completion_rule ?? "account_created";
      }
      if (type === "spend_target") {
        draft.spend_scope = "any_shop_via_ggc";
        draft.target_thb_minor = Number(task.target_thb_minor ?? 0);
      }
      if (type === "partner_action") {
        draft.partner_key = task.partner_key ?? "";
        draft.action_key = task.action_key ?? "";
      }
      return draft;
    });
}

function capText(value: number | null | undefined): string {
  return typeof value === "number" && Number.isFinite(value)
    ? String(value)
    : "";
}

export function tasksFromQuest(quest: ResponseQuestDate): EditQuestTasks {
  const audience = quest.audience;
  return {
    audience:
      audience?.kind === "membership_tiers" ? "membership_tiers" : "all",
    tierIds:
      audience?.kind === "membership_tiers" ? [...audience.tier_ids] : [],
    maxAwards: capText(quest.reward_caps?.max_awards_per_user),
    maxReferrals: capText(quest.reward_caps?.max_referrals_per_user),
    tasks: taskDraftsFromQuest(quest),
  };
}

/**
 * The draft without the editor's own row ids, so two drafts compare by
 * content. `withKeys: false` also drops the server's task keys, which a save
 * gives to new tasks.
 */
function capComparable(text: string): string {
  const trimmed = text.trim();
  return /^\d+$/.test(trimmed) ? String(Number(trimmed)) : trimmed;
}

/**
 * The tiers as the save sends them: none when the quest is open to all
 * members, whatever was ticked before switching back (#7485 review).
 */
function tiersSent(draft: EditQuestTasks): string[] {
  return draft.audience === "membership_tiers" ? [...draft.tierIds].sort() : [];
}

/** Wording as the save sends it: trimmed, so a trailing space is no change. */
function wordingSent(text: string | undefined): string | undefined {
  return text === undefined ? undefined : text.trim();
}

function comparable(draft: EditQuestTasks, withKeys = true): unknown {
  return {
    ...draft,
    tierIds: tiersSent(draft),
    // "003" and "3" store the same cap: neither is a change (#7485 review).
    maxAwards: capComparable(draft.maxAwards),
    maxReferrals: capComparable(draft.maxReferrals),
    tasks: draft.tasks.map(
      ({ clientId: _id, sort_order: _o, task_key: key, ...rest }) => ({
        ...rest,
        ...(withKeys ? { task_key: key } : {}),
        points: Number(rest.points),
        // Partner keys go trimmed, as the save sends them (#7485 review).
        ...(rest.partner_key === undefined
          ? {}
          : { partner_key: rest.partner_key.trim() }),
        ...(rest.action_key === undefined
          ? {}
          : { action_key: rest.action_key.trim() }),
        wording: wordingSent(rest.wording),
        wording_en: wordingSent(rest.wording_en),
        wording_th: wordingSent(rest.wording_th),
      }),
    ),
  };
}

export function tasksChanged(
  draft: EditQuestTasks,
  quest: ResponseQuestDate,
): boolean {
  return (
    JSON.stringify(comparable(draft)) !==
    JSON.stringify(comparable(tasksFromQuest(quest)))
  );
}

/**
 * True when the stored tasks differ only in their keys: the same tasks in the
 * same order, audience and caps. A schedule change (General's own date save,
 * say) gives every task a new key and changes nothing else (#7485 review).
 */
export function onlyTaskKeysMoved(
  base: ResponseQuestDate,
  latest: ResponseQuestDate,
): boolean {
  const before = tasksFromQuest(base);
  const after = tasksFromQuest(latest);
  return (
    before.tasks.length === after.tasks.length &&
    JSON.stringify(comparable(before, false)) ===
      JSON.stringify(comparable(after, false))
  );
}

/**
 * The draft carried onto `latest`'s task keys: each task that held a key of
 * `base` takes the key at the same place in `latest`. Use only when
 * `onlyTaskKeysMoved(base, latest)`; the editor's own row ids stay, so an
 * open task stays open with what was typed.
 */
export function withLatestTaskKeys(
  draft: EditQuestTasks,
  base: ResponseQuestDate,
  latest: ResponseQuestDate,
): EditQuestTasks {
  const before = tasksFromQuest(base).tasks;
  const after = tasksFromQuest(latest).tasks;
  const keys = new Map<string, string | undefined>();
  before.forEach((task, index) => {
    if (task.task_key) keys.set(task.task_key, after[index]?.task_key);
  });
  return {
    ...draft,
    tasks: draft.tasks.map((task) =>
      task.task_key && keys.has(task.task_key)
        ? { ...task, task_key: keys.get(task.task_key) }
        : task,
    ),
  };
}

/**
 * A save body reduced to what the server stores: the audience, the caps and
 * the tasks in their order. The task keys are left out, since the server
 * gives new tasks theirs; the revision and the reward model are not stored
 * as sent.
 */
function storedShape(payload: QuestTaskConfigSavePayload): string {
  return JSON.stringify({
    audience:
      payload.audience.kind === "membership_tiers"
        ? {
            ...payload.audience,
            tier_ids: [...payload.audience.tier_ids].sort(),
          }
        : payload.audience,
    reward_caps: payload.reward_caps,
    tasks: payload.tasks.map(({ task_key: _key, ...task }) => task),
  });
}

/** The body a save of the stored quest, unchanged, would send. */
function storedPayload(quest: ResponseQuestDate): QuestTaskConfigSavePayload {
  return tasksSaveInput(quest, tasksFromQuest(quest), storedTaskOffers(quest));
}

/**
 * What a read made after an unclear task save says about it, as
 * `generalOutcome` does for General. It compares the body the save sent
 * (numbers as numbers, the brand's default wording filled in) with what the
 * quest now stores, never the boxes as typed.
 */
export function tasksOutcome(
  sent: { base: ResponseQuestDate; payload: QuestTaskConfigSavePayload },
  latest: ResponseQuestDate,
): "notSaved" | "saved" | "other" {
  if (
    !questMoved(sent.base, latest) ||
    !tasksChanged(tasksFromQuest(sent.base), latest) ||
    // Another save (General's dates) gave the tasks new keys and left them
    // as they were: this save is not in them (CodeRabbit on #7485).
    onlyTaskKeysMoved(sent.base, latest)
  ) {
    return "notSaved";
  }
  return storedShape(sent.payload) === storedShape(storedPayload(latest))
    ? "saved"
    : "other";
}

/** A cap as the API takes it: blank is no cap; anything else is 1 to 1,000,000. */
function readCap(text: string): number | null | "bad" {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  if (!/^\d+$/.test(trimmed)) return "bad";
  const value = Number(trimmed);
  return Number.isSafeInteger(value) && value >= 1 && value <= CAP_MAX
    ? value
    : "bad";
}

export type TasksField =
  "audience" | "maxAwards" | "maxReferrals" | "taskCount";

export type TasksProblems = {
  fields: { field: TasksField; message: string }[];
  /** One message per task, in list order (the classic `questTaskErrors`). */
  tasks: (string | null)[];
};

const CAP_WORDS = `Leave it blank for no cap, or enter a whole number from 1 to ${CAP_MAX_WORDS}.`;

/**
 * What the task save checks beyond the fields, as `PointService` judges it:
 * the quest it is built on; its stage (see `questStage`); whether the
 * audience and caps are locked here, so a problem with them is said on the
 * list's line, which can take focus; and the membership tiers that are
 * switched on, once read (#7485 review round 3).
 */
export type TasksSaveContext = {
  base: ResponseQuestDate;
  /** False only when the before-start rules surely apply. */
  started: boolean;
  ended?: boolean;
  /**
   * The reward model can no longer move: the dates say the quest started
   * and its economics are not editable. Defaults to `started`.
   */
  modelLocked?: boolean;
  capsLocked?: boolean;
  activeTierIds?: ReadonlySet<string> | null;
};

/**
 * True when the capabilities say the quest started on the server's clock:
 * frozen for the start, or for the settlement window. Open, they say it has
 * not; frozen for effects or a published revision, or not read, they
 * cannot tell, and the dates decide.
 */
function capabilitiesSayStarted(
  capabilities: QuestMutationCapabilities | null | undefined,
): boolean {
  const reason = capabilities?.freeze_reason;
  return (
    reason === "QUEST_ALREADY_STARTED" ||
    reason === "QUEST_ECONOMICS_WINDOW_CLOSED"
  );
}

/**
 * The quest's stage as the task save is judged on it. The API reads its own
 * clock against the dates (`deriveQuestStatus`); this page's clock can be
 * off, so a rule only blocks when it surely applies (#7485 review rounds 3
 * and 5): the before-start minimum only while the dates and the
 * capabilities both say before (the dates alone when the capabilities
 * cannot tell), and the reward model lock only once the dates say started
 * and the economics are not editable. Near the start, a save the page lets
 * through is judged by the server, which refuses it in its own words.
 */
export function questStage(
  quest: ResponseQuestDate,
  nowMs: number | undefined,
  capabilities?: QuestMutationCapabilities | null,
): { started: boolean; ended: boolean; modelLocked: boolean } {
  const status = deriveQuestStatus(
    quest.start_date,
    quest.end_date,
    nowMs === undefined ? undefined : new Date(nowMs),
  );
  const datesStarted = status !== "scheduled";
  return {
    started: datesStarted || capabilitiesSayStarted(capabilities),
    ended: status === "close",
    modelLocked: datesStarted && capabilities?.can_edit_task_economics !== true,
  };
}

function enabledTasks(draft: EditQuestTasks): TaskDraft[] {
  return draft.tasks.filter((task) => task.enabled !== false);
}

/** Enabled referral terms as the API compares them: key, points and rule. */
function referralTerms(tasks: readonly TaskDraft[]): Set<string> {
  return new Set(
    tasks
      .filter(
        (task) =>
          task.enabled !== false && task.task_type === "friend_referral",
      )
      .map((task) =>
        JSON.stringify([
          String(task.task_key ?? ""),
          Number(task.points),
          String(task.completion_rule ?? ""),
        ]),
      ),
  );
}

/**
 * The API's `addsOrChangesReferralTerms`: the referral cap moves, or an
 * enabled referral task is new or repriced (a new task has no key yet).
 */
function addsOrChangesReferralTerms(
  base: ResponseQuestDate,
  draft: EditQuestTasks,
): boolean {
  const stored = tasksFromQuest(base);
  if (readCap(stored.maxReferrals) !== readCap(draft.maxReferrals)) {
    return true;
  }
  const before = referralTerms(stored.tasks);
  return [...referralTerms(draft.tasks)].some((term) => !before.has(term));
}

/**
 * The API's economic view of a task save (`economicProjection` in
 * `quest-task.contract.ts`): the reward model, audience, caps, and each
 * task's key, type, points, place, switch and what it scores. Wording and
 * notes are not in it.
 */
function economicView(payload: QuestTaskConfigSavePayload): string {
  return JSON.stringify({
    reward_model: payload.reward_model,
    audience:
      payload.audience.kind === "membership_tiers"
        ? {
            kind: "membership_tiers",
            tier_ids: [...payload.audience.tier_ids].sort(),
          }
        : { kind: "all" },
    reward_caps: payload.reward_caps,
    tasks: payload.tasks.map((task, index) => {
      const fields = task as unknown as Record<string, unknown>;
      return {
        task_key: String(task.task_key ?? ""),
        task_type: task.task_type,
        points: Number(task.points),
        sort_order: index,
        enabled: task.enabled !== false,
        offer: fields.offer,
        completion_rule: fields.completion_rule,
        partner_key: fields.partner_key,
        action_key: fields.action_key,
        spend_scope: fields.spend_scope,
        target_thb_minor: fields.target_thb_minor,
      };
    }),
  });
}

/**
 * True when the save changes what the quest pays (the API's
 * `hasQuestTaskEconomicChange`), not only wording or notes.
 */
function tasksEconomicChange(
  base: ResponseQuestDate,
  draft: EditQuestTasks,
  offers: ReadonlyMap<string, OfferLike>,
): boolean {
  try {
    return (
      economicView(tasksSaveInput(base, draft, offers)) !==
      economicView(storedPayload(base))
    );
  } catch {
    // A draft the save cannot build yet: judge it as a change.
    return true;
  }
}

/** The reward model the task save would send for this draft. */
function draftRewardModel(
  base: ResponseQuestDate,
  draft: EditQuestTasks,
): "legacy_v1" | "task_v2" {
  const maxAwards = readCap(draft.maxAwards);
  const maxReferrals = readCap(draft.maxReferrals);
  return resolveQuestRewardModel({
    questType: base.quest_type === "sponsor" ? "sponsor" : "ggq",
    // Any task other than a brand purchase needs task_v2.
    hasAdvancedTasks: draft.tasks.some(
      (task) => (task.task_type ?? "brand_purchase") !== "brand_purchase",
    ),
    hasNarrowAudience: draft.audience === "membership_tiers",
    hasRewardCaps:
      (maxAwards !== null && maxAwards !== "bad") ||
      (maxReferrals !== null && maxReferrals !== "bad"),
    isInitialCreate: false,
    campaignRewardModel: base.reward_model,
  });
}

/**
 * True when the save would move a running quest from `legacy_v1` to
 * `task_v2`. The API counts the reward model as a campaign term, which locks
 * at the start, and refuses it (CodeRabbit on #7485).
 */
export function upgradesRunningQuest(
  context: TasksSaveContext,
  draft: EditQuestTasks,
): boolean {
  const stored =
    context.base.reward_model === "task_v2" ? "task_v2" : "legacy_v1";
  return (
    (context.modelLocked ?? context.started) &&
    draftRewardModel(context.base, draft) !== stored
  );
}

export function tasksProblems(
  draft: EditQuestTasks,
  offers: ReadonlyMap<string, OfferLike>,
  context?: TasksSaveContext,
): TasksProblems {
  const fields: TasksProblems["fields"] = [];
  if (draft.audience === "membership_tiers" && draft.tierIds.length === 0) {
    fields.push({
      field: "audience",
      message: "Choose at least one membership tier, or open it to everyone.",
    });
  }
  if (readCap(draft.maxAwards) === "bad") {
    fields.push({ field: "maxAwards", message: CAP_WORDS });
  }
  // Said on the list's line when the audience and caps are locked: a locked
  // field cannot take focus (#7485 review round 3).
  const eligibilityField: TasksField = context?.capsLocked
    ? "taskCount"
    : "maxReferrals";
  const listWords: string[] = [];
  if (
    context?.activeTierIds &&
    draft.audience === "membership_tiers" &&
    draft.tierIds.some((id) => !context.activeTierIds?.has(id)) &&
    // The API checks the tiers only on a save that changes what the quest
    // pays (QUEST_MEMBERSHIP_TIERS_UNAVAILABLE).
    tasksEconomicChange(context.base, draft, offers)
  ) {
    const message =
      "A membership tier ticked here is switched off or gone, so the save would be refused. Untick it.";
    // Locked, the boxes cannot change: say what still can (#7489 review
    // round 5).
    if (context.capsLocked) {
      listWords.push(
        "A membership tier this quest is open to is switched off or gone, and who can join cannot change now, so a save that changes tasks or points would be refused. Switch the tier back on in Membership tiers, or save wording only.",
      );
    } else fields.push({ field: "audience", message });
  }
  if (readCap(draft.maxReferrals) === "bad") {
    fields.push({ field: "maxReferrals", message: CAP_WORDS });
  } else if (
    context &&
    enabledTasks(draft).some((task) => task.task_type === "friend_referral") &&
    readCap(draft.maxReferrals) === null &&
    // The API judges the referral terms only on an economic save
    // (`hasQuestTaskEconomicChange`): a wording-only save of an older
    // uncapped referral task goes through. Once the quest runs, only a
    // referral term this save adds or reprices counts (CodeRabbit on #7485).
    (context.started
      ? addsOrChangesReferralTerms(context.base, draft)
      : tasksEconomicChange(context.base, draft, offers))
  ) {
    const message = context.started
      ? "A new or changed friend referral task needs a limit on friends per member, and the limit cannot change once the quest has started. Switch the referral task off or undo its change."
      : "A friend referral task needs a limit on how many friends each member can score. Enter 1 or more, or switch the referral task off.";
    if (eligibilityField === "taskCount") listWords.push(message);
    else fields.push({ field: "maxReferrals", message });
  }
  if (context) {
    // The task save refuses any partner action ("Quest task_type is
    // invalid"), a stored one included (#7485 review round 3).
    const partner = draft.tasks.findIndex(
      (task) => task.task_type === "partner_action",
    );
    if (partner >= 0) {
      listWords.push(
        `Task ${partner + 1} is a partner action, which the server no longer saves. Change its type or remove it.`,
      );
    }
    const enabled = enabledTasks(draft).length;
    if (upgradesRunningQuest(context, draft)) {
      listWords.push(
        "This quest started with brand tasks only, so it cannot take a spend, referral or partner task, an audience or a cap now. Switch those tasks back to brand tasks or remove them.",
      );
    } else if (context.ended) {
      // An ended quest has no minimum.
    } else if (context.started && enabled < MIN_TASKS_WHILE_RUNNING) {
      listWords.push(
        "A running quest must keep at least one task switched on.",
      );
    } else if (!context.started && enabled < MIN_TASKS_BEFORE_START) {
      listWords.push(
        `A quest needs at least ${MIN_TASKS_BEFORE_START} tasks switched on before it starts. This list has ${enabled}; switched-off tasks do not count.`,
      );
    }
  }
  if (listWords.length > 0) {
    fields.push({ field: "taskCount", message: listWords.join(" ") });
  }
  return { fields, tasks: questTaskErrors(draft.tasks, offers) };
}

export function hasProblems(problems: TasksProblems): boolean {
  return problems.fields.length > 0 || problems.tasks.some(Boolean);
}

/**
 * The task save, built on the config revision of the quest the edit started
 * from, so the API refuses it (409) when someone saved in between. The backup
 * brands switched off are sent back as stored: this step does not change them.
 */
export function tasksSaveInput(
  base: ResponseQuestDate,
  draft: EditQuestTasks,
  offers: ReadonlyMap<string, OfferLike>,
): QuestTaskConfigSavePayload {
  const maxAwards = readCap(draft.maxAwards);
  const maxReferrals = readCap(draft.maxReferrals);
  const audience =
    draft.audience === "membership_tiers"
      ? { kind: "membership_tiers" as const, tier_ids: [...draft.tierIds] }
      : { kind: "all" as const };
  const reward_caps = {
    max_awards_per_user: maxAwards === "bad" ? null : maxAwards,
    max_referrals_per_user: maxReferrals === "bad" ? null : maxReferrals,
  };
  return {
    reward_model: draftRewardModel(base, draft),
    expected_config_revision: base.config_revision ?? 0,
    timezone: "Asia/Bangkok",
    audience,
    reward_caps,
    tasks: buildQuestTaskPayloads(draft.tasks, offers),
    hidden_backup_offer_ids: [...(base.hidden_backup_offer_ids ?? [])],
  };
}

/**
 * What the quest's own capabilities let this step change. Tasks may move
 * while a quest runs (`can_edit_task_economics_live`); the audience and caps
 * are the terms entrants joined under, so they lock once it starts. With no
 * answer, nothing is editable.
 */
export type TasksLocks = { tasks: boolean; eligibility: boolean };

export function tasksLocks(
  capabilities: QuestMutationCapabilities | null | undefined,
): TasksLocks {
  return {
    tasks: !(
      capabilities?.can_edit_task_economics === true ||
      capabilities?.can_edit_task_economics_live === true
    ),
    eligibility: capabilities?.can_edit_task_economics !== true,
  };
}

let nextNewTask = 0;

/** A new row: a brand task with the classic editor's 50 points. */
export function newTaskDraft(): TaskDraft {
  nextNewTask += 1;
  return {
    clientId: `new-task-${nextNewTask}`,
    task_type: "brand_purchase",
    points: 50,
    enabled: true,
    wording_en: "",
    wording_th: "",
    notes: "",
    offer: "",
  };
}

export function changeTaskType(
  task: TaskDraft,
  type: QuestTaskType,
): TaskDraft {
  if (task.task_type === type) return task;
  // The stored key names the old task's economics; a new type is a new task.
  const { task_key: _key, ...rest } = switchQuestTaskType(task, type);
  // The points stay as typed: a box still being fixed ("2.5") must not
  // become the 50-point default behind the admin's back (#7485 review).
  return { ...rest, points: task.points };
}

export function brandWords(
  task: TaskDraft,
  offers: ReadonlyMap<string, OfferLike>,
): string {
  if (task.task_type !== "brand_purchase") return "—";
  if (!task.offer) return "No brand yet";
  return getOfferDisplayName(offers.get(task.offer), "Brand not in the list");
}

/**
 * What the member reads: the English line the save sends, else the Thai
 * one. Each language falls back to the brand's own default exactly as the
 * save's payload does (`buildQuestTaskPayloads`), so a brand task with Thai
 * wording and a blank English line shows the English default it will store
 * (#7485 review).
 */
export function customerWords(
  task: TaskDraft,
  offers: ReadonlyMap<string, OfferLike>,
): string {
  const brandDefault = (locale: "en" | "th") =>
    task.task_type === "brand_purchase" && task.offer
      ? defaultQuestTaskWording(offers.get(task.offer), locale)
      : "";
  const en =
    (task.wording_en?.trim() ?? task.wording?.trim() ?? "") ||
    brandDefault("en");
  const th = task.wording_th?.trim() || brandDefault("th");
  return en || th || "—";
}

/** Who can earn and the per-user caps, as a save compares them. */
function eligibilityComparable(draft: EditQuestTasks): string {
  return JSON.stringify({
    audience: draft.audience,
    tierIds: tiersSent(draft),
    maxAwards: capComparable(draft.maxAwards),
    maxReferrals: capComparable(draft.maxReferrals),
  });
}

/** True when the draft changes who can earn or a per-user cap. */
export function eligibilityChanged(
  draft: EditQuestTasks,
  quest: ResponseQuestDate,
): boolean {
  return (
    eligibilityComparable(draft) !==
    eligibilityComparable(tasksFromQuest(quest))
  );
}

/** The draft with who can earn and the caps put back as stored; tasks kept. */
export function withStoredEligibility(
  draft: EditQuestTasks,
  quest: ResponseQuestDate,
): EditQuestTasks {
  const stored = tasksFromQuest(quest);
  return {
    ...draft,
    audience: stored.audience,
    tierIds: stored.tierIds,
    maxAwards: stored.maxAwards,
    maxReferrals: stored.maxReferrals,
  };
}

/** Counts the quest's own task list, switched-off tasks included; backup brands are not tasks. */
export function tasksSavedWords(quest: ResponseQuestDate): string {
  const name = quest.name?.trim() || "The quest";
  const count = quest.tasks?.length ?? 0;
  const off = (quest.tasks ?? []).filter(
    (task) => task.enabled === false,
  ).length;
  const list = count === 1 ? "1 task" : `${count} tasks`;
  return `${name}: tasks saved. The quest has ${list}${off > 0 ? `, ${off} of them switched off` : ""}.`;
}
