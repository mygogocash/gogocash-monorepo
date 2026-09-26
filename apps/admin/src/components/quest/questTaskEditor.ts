import { type OfferLike } from "@/lib/offerDisplay";
import { defaultQuestTaskWording } from "@/lib/questTaskWording";
import type { QuestTask, QuestTaskPayload, QuestTaskType } from "@/types/quest";
import { referralSplitNotice } from "./questReferralSplit";

/**
 * What makes a draft a BACKUP row rather than one of the operator's own.
 *
 * A backup row is a brand the customer sees because this quest stores no task
 * of its own for it — computed by the server from the live shop catalogue, not
 * saved on the quest. The behaviour lives in `questBackupTasks.ts`; the type
 * lives here, beside `TaskDraft`, so the two modules stay one-directional.
 */
export type BackupTaskOrigin = {
  /** The catalogue's key for this row. Stable across reloads. */
  task_key: string;
  /** The Offer behind it. Absent on the system bonus rule. */
  offer?: string;
  /**
   * The points-threshold bonus. It cannot be removed: that bonus is paid by
   * separate hard-coded code nothing on this screen reaches, so hiding the row
   * would leave it paying with nothing on the customer's page to explain it.
   */
  system_rule: boolean;
};

export type TaskDraft = {
  clientId: string;
  /**
   * Set only on a BACKUP row. A draft carrying this is drawn differently and
   * is NOT saved as one of the operator's tasks; editing it clears the mark
   * and makes the row theirs.
   */
  backup?: BackupTaskOrigin;
  task_key?: string;
  task_type: QuestTaskType | null;
  points: number;
  sort_order?: number;
  enabled: boolean;
  wording?: string;
  wording_en?: string;
  wording_th?: string;
  notes?: string;
  offer?: string;
  offer_id?: number;
  merchant_id?: number;
  completion_rule?: "account_created" | "first_earning_conversion";
  spend_scope?: "any_shop_via_ggc";
  target_thb_minor?: number;
  /** partner_action only — registered `PartnerAppConfig.partner_key`. */
  partner_key?: string;
  /** partner_action only — one of the partner's `PartnerAction.action_key`s. */
  action_key?: string;
};

// A brand_purchase task may rely on the brand's default wording — the editor's wording
// helper promises "leave blank -> brand default". The customer app DROPS a task with no
// wording (questTaskMapper: `if (!title) return null`), so we resolve that default at the
// save boundary. Non-brand tasks have no brand to fall back on, so this returns "" and they
// must carry explicit wording.
function brandDefaultWording(
  task: TaskDraft,
  offersById: ReadonlyMap<string, OfferLike> | undefined,
  locale: "en" | "th",
): string {
  if (task.task_type !== "brand_purchase") return "";
  return defaultQuestTaskWording(offersById?.get(task.offer ?? ""), locale);
}

export function buildQuestTaskPayloads(
  tasks: TaskDraft[],
  offersById?: ReadonlyMap<string, OfferLike>,
): QuestTaskPayload[] {
  return tasks.map((task) => {
    if (!task.task_type) {
      throw new Error("Choose a task type before saving.");
    }
    // Blank wording on a brand task falls back to the per-language brand default so the
    // customer Quest page renders it instead of silently dropping the task.
    const wordingEn =
      (task.wording_en?.trim() ?? task.wording?.trim() ?? "") ||
      brandDefaultWording(task, offersById, "en");
    const wordingTh =
      (task.wording_th?.trim() ?? "") ||
      brandDefaultWording(task, offersById, "th");
    const common = {
      ...(task.task_key ? { task_key: task.task_key } : {}),
      task_type: task.task_type,
      points: Number(task.points),
      enabled: task.enabled !== false,
      wording: wordingEn,
      wording_en: wordingEn,
      wording_th: wordingTh,
      notes: task.notes?.trim() ?? "",
    };

    if (task.task_type === "brand_purchase") {
      return {
        ...common,
        task_type: "brand_purchase",
        offer: task.offer ?? "",
      };
    }
    if (task.task_type === "friend_referral") {
      return {
        ...common,
        task_type: "friend_referral",
        completion_rule: task.completion_rule ?? "account_created",
      };
    }
    if (task.task_type === "spend_target") {
      return {
        ...common,
        task_type: "spend_target",
        spend_scope: "any_shop_via_ggc",
        target_thb_minor: Number(task.target_thb_minor),
      };
    }
    if (task.task_type === "partner_action") {
      // partner_key + action_key are both required — see validateQuestTasks
      // for the guard that stops a save with either one blank. Emit them
      // trimmed so a stray space in the admin input never collides with the
      // registry's `[a-z0-9][a-z0-9_-]*` key pattern.
      return {
        ...common,
        task_type: "partner_action",
        partner_key: task.partner_key?.trim() ?? "",
        action_key: task.action_key?.trim() ?? "",
      };
    }
    // Exhaustiveness fence: adding a new QuestTaskType without extending
    // this switch would silently persist it as spend_target — a
    // partner-attested action crediting as a spend target would corrupt the
    // leaderboard. Force a compile error until every branch is handled.
    const _exhaustive: never = task.task_type;
    throw new Error(
      `Unhandled quest task_type in buildQuestTaskPayloads: ${String(_exhaustive)}`,
    );
  });
}

/**
 * A schedule change rotates the server-owned task keys before the task editor
 * saves its own changes. Build the old-key -> committed-key relation from the
 * two server snapshots, then apply it to drafts by stable key. Never apply the
 * returned keys by draft array position: admins can insert, remove, or reorder
 * tasks in the same save.
 */
export function adoptCommittedQuestTaskKeys(
  payloads: QuestTaskPayload[],
  previousTasks: QuestTask[] | undefined,
  committedTasks: QuestTask[] | undefined,
): QuestTaskPayload[] {
  if (!previousTasks?.length || !committedTasks?.length) return payloads;

  const committedKeyByPreviousKey = new Map<string, string>();
  previousTasks.forEach((previousTask, index) => {
    const committedTask = committedTasks[index];
    if (previousTask.task_key && committedTask?.task_key) {
      committedKeyByPreviousKey.set(
        previousTask.task_key,
        committedTask.task_key,
      );
    }
  });

  return payloads.map((task) => {
    if (!task.task_key) return task;
    const committedTaskKey = committedKeyByPreviousKey.get(task.task_key);
    return committedTaskKey ? { ...task, task_key: committedTaskKey } : task;
  });
}

/**
 * The task endpoint returns tasks in the exact submitted order. Once that
 * stage succeeds, adopt its canonical keys (including keys for newly-created
 * or economically changed tasks) so reward-stage retries never resubmit stale
 * identities.
 */
export function adoptSavedQuestTaskKeys(
  payloads: QuestTaskPayload[],
  savedTasks: QuestTask[] | undefined,
): QuestTaskPayload[] {
  if (!savedTasks || savedTasks.length !== payloads.length) return payloads;
  return payloads.map((task, index) => {
    const savedTaskKey = savedTasks[index]?.task_key;
    return savedTaskKey ? { ...task, task_key: savedTaskKey } : task;
  });
}

export function switchQuestTaskType(
  task: TaskDraft,
  taskType: QuestTaskType,
): TaskDraft {
  const common: TaskDraft = {
    clientId: task.clientId,
    task_type: taskType,
    points: Number(task.points || 50),
    sort_order: task.sort_order,
    enabled: task.enabled !== false,
    wording: task.wording,
    wording_en: task.wording_en ?? "",
    wording_th: task.wording_th ?? "",
    notes: task.notes ?? "",
  };
  if (taskType === "brand_purchase") return { ...common, offer: "" };
  if (taskType === "friend_referral") {
    return { ...common, completion_rule: "account_created" };
  }
  if (taskType === "spend_target") {
    return {
      ...common,
      spend_scope: "any_shop_via_ggc",
      target_thb_minor: 100_000,
    };
  }
  if (taskType === "partner_action") {
    return { ...common, partner_key: "", action_key: "" };
  }
  // Exhaustiveness fence — see buildQuestTaskPayloads for the money-path
  // rationale. Applies here so switching the type dropdown to a future kind
  // doesn't silently fall through to a spend-target draft.
  const _exhaustive: never = taskType;
  throw new Error(
    `Unhandled quest task_type in switchQuestTaskType: ${String(_exhaustive)}`,
  );
}

export function defaultQuestTaskPoints(
  offer?: { extra_point?: number | null } | null,
  fallback = 50,
): number {
  const offerBonus = Number(offer?.extra_point ?? 0);
  // Catalog uses extra_point=1 for "no merchant bonus"; quest tasks require 2–10000.
  const candidate = offerBonus > 1 ? offerBonus : fallback;
  return Math.min(10000, Math.max(2, Math.round(candidate)));
}

export function normalizeQuestTaskPoints(
  value: number,
  offer?: { extra_point?: number | null } | null,
): number {
  const points = Number(value);
  if (Number.isInteger(points) && points >= 2 && points <= 10000) {
    return points;
  }
  return defaultQuestTaskPoints(offer);
}

/**
 * One message per task, positioned so each frame can state its own problem.
 *
 * The rules are unchanged and still short-circuit per task — the first thing
 * wrong with a task is the thing it reports. What changed is that a bad task
 * no longer hides the ones after it.
 *
 * `seen` spans the whole list because "a brand can only appear once" — and
 * "one friend referral task per quest" — is a fact about a pair. It lands on
 * the later task: the duplicate an operator would remove, not the original
 * they meant to keep.
 */
export function questTaskErrors(
  tasks: TaskDraft[],
  offersById?: ReadonlyMap<string, OfferLike>,
): (string | null)[] {
  const seen: SeenTasks = { offers: new Set<string>(), referral: false };
  return tasks.map((task) => questTaskError(task, seen, offersById));
}

/**
 * What earlier tasks in the list already claimed. `referral` is #2819 (owner
 * decision D1): one enabled friend referral task per quest. Two would each pay
 * for the same friend — the once-per-pair fence carries no task key — and the
 * API refuses the second (QUEST_REFERRAL_TASK_DUPLICATE). A switched-off task
 * pays nothing and may stay parked, so it claims nothing.
 */
type SeenTasks = { offers: Set<string>; referral: boolean };

function questTaskError(
  task: TaskDraft,
  seen: SeenTasks,
  offersById?: ReadonlyMap<string, OfferLike>,
): string | null {
  if (!task.task_type) return "Choose a task type for every task.";
  if (
    !Number.isInteger(Number(task.points)) ||
    Number(task.points) < 2 ||
    Number(task.points) > 10000
  ) {
    return "Each task needs 2–10,000 points.";
  }
  if (task.task_type === "brand_purchase") {
    if (!task.offer) return "Every push-on-brand task needs a brand.";
    if (seen.offers.has(task.offer)) return "A brand can only appear once.";
    seen.offers.add(task.offer);
  }
  if (task.task_type === "friend_referral" && task.enabled !== false) {
    if (seen.referral) {
      return "A quest can have only one friend referral task. Remove this one.";
    }
    seen.referral = true;
  }
  const split = referralSplitNotice(task);
  if (split && !split.even) return split.message;
  if (
    task.task_type === "friend_referral" &&
    task.completion_rule !== "account_created" &&
    task.completion_rule !== "first_earning_conversion"
  ) {
    return "Choose when the friend referral is complete.";
  }
  if (
    task.task_type === "spend_target" &&
    (!Number.isSafeInteger(Number(task.target_thb_minor)) ||
      Number(task.target_thb_minor) < 1)
  ) {
    return "Reach-spend tasks need a positive spend target.";
  }
  if (task.task_type === "partner_action") {
    // Same key pattern the partner registry (`PartnerAppConfig.partner_key`,
    // `PartnerAction.action_key`) enforces — reject blanks and any character
    // outside `[a-z0-9][a-z0-9_-]*` so the save round-trips to the API
    // instead of failing a schema check we never surface to the admin.
    const keyPattern = /^[a-z0-9][a-z0-9_-]*$/;
    const partnerKey = task.partner_key?.trim() ?? "";
    const actionKey = task.action_key?.trim() ?? "";
    if (!partnerKey || !keyPattern.test(partnerKey)) {
      return "Partner-action tasks need a valid partner key (lowercase letters, digits, - or _).";
    }
    if (!actionKey || !keyPattern.test(actionKey)) {
      return "Partner-action tasks need a valid action key (lowercase letters, digits, - or _).";
    }
  }
  const hasExplicitWording = Boolean(
    task.wording?.trim() || task.wording_en?.trim() || task.wording_th?.trim(),
  );
  // Blank is allowed ONLY when a brand default can stand in (brand_purchase with an offer);
  // referral/spend tasks have no brand, so the customer would drop them — require wording.
  const hasBrandDefault = Boolean(
    brandDefaultWording(task, offersById, "en") ||
    brandDefaultWording(task, offersById, "th"),
  );
  if (!hasExplicitWording && !hasBrandDefault) {
    return "Each task needs English or Thai customer wording.";
  }
  if ((task.wording_en?.trim().length ?? 0) > 140) {
    return "English customer wording must be 140 characters or fewer.";
  }
  if ((task.wording_th?.trim().length ?? 0) > 140) {
    return "Thai customer wording must be 140 characters or fewer.";
  }
  if ((task.wording?.trim().length ?? 0) > 140) {
    return "Customer wording must be 140 characters or fewer.";
  }
  return null;
}

/**
 * The first problem in the list, kept for the save gate and every caller that
 * only needs to know whether the tasks are savable at all.
 */
export function validateQuestTasks(
  tasks: TaskDraft[],
  offersById?: ReadonlyMap<string, OfferLike>,
): string | null {
  return questTaskErrors(tasks, offersById).find(Boolean) ?? null;
}

export function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
