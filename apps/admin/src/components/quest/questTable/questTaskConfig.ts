import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import type {
  QuestAudience,
  QuestTaskConfigSavePayload,
  QuestTaskType,
  ResponseQuestDate,
} from "@/types/quest";
import type { TaskDraft } from "../questTaskEditor";

export type TaskConfigDraft = {
  audienceKind: QuestAudience["kind"];
  tierIds: string[];
  maxAwardsPerUser: string;
  maxReferralsPerUser: string;
};

/** Exported for the round-trip guard in QuestTable.referralCap.test.ts. */
export function makeTaskConfigDraft(
  quest?: ResponseQuestDate | null,
): TaskConfigDraft {
  return {
    audienceKind: quest?.audience?.kind ?? "all",
    tierIds:
      quest?.audience?.kind === "membership_tiers"
        ? [...new Set(quest.audience.tier_ids)].sort()
        : [],
    maxAwardsPerUser:
      quest?.reward_caps?.max_awards_per_user == null
        ? ""
        : String(quest.reward_caps.max_awards_per_user),
    maxReferralsPerUser:
      quest?.reward_caps?.max_referrals_per_user == null
        ? ""
        : String(quest.reward_caps.max_referrals_per_user),
  };
}

/**
 * #2586 rule 6 — the per-inviter referral cap is 10 friends per quest unless
 * an operator types another number. Applied when a task becomes a friend
 * referral and the cap is still empty; a typed value is never replaced.
 */
export const DEFAULT_MAX_REFERRALS_PER_USER = 10;

export function withDefaultReferralCap(
  draft: TaskConfigDraft,
  taskType: QuestTaskType,
): TaskConfigDraft {
  if (taskType !== "friend_referral") return draft;
  if (draft.maxReferralsPerUser.trim() !== "") return draft;
  return {
    ...draft,
    maxReferralsPerUser: String(DEFAULT_MAX_REFERRALS_PER_USER),
  };
}

function optionalPositiveInteger(value: string): number | null {
  if (!value.trim()) return null;
  return Number(value);
}

/** Exported alongside makeTaskConfigDraft, for the same guard. */
export function buildTaskConfigPayload(
  draft: TaskConfigDraft,
): Pick<QuestTaskConfigSavePayload, "audience" | "reward_caps"> {
  const tierIds = [...new Set(draft.tierIds.map((value) => value.trim()))]
    .filter(Boolean)
    .sort();
  return {
    audience:
      draft.audienceKind === "membership_tiers"
        ? { kind: "membership_tiers", tier_ids: tierIds }
        : { kind: "all" },
    reward_caps: {
      max_awards_per_user: optionalPositiveInteger(draft.maxAwardsPerUser),
      max_referrals_per_user: optionalPositiveInteger(
        draft.maxReferralsPerUser,
      ),
    },
  };
}

/**
 * Whether any referral task can pay. A switched-off task pays nothing, so it
 * needs no cap and is no duplicate — the rule the API applies too
 * (`enabledReferralTaskCount` in apps/api quest-revision-readiness.ts).
 */
export function enabledReferralTaskCount(
  tasks: readonly Pick<TaskDraft, "task_type" | "enabled">[],
): number {
  return tasks.filter(
    (task) => task.enabled !== false && task.task_type === "friend_referral",
  ).length;
}

export function isPositiveWholeNumber(value: string): boolean {
  const trimmed = value.trim();
  return (
    Boolean(trimmed) &&
    Number.isSafeInteger(Number(trimmed)) &&
    Number(trimmed) >= 1
  );
}

export const REFERRAL_CAP_REQUIRED_MESSAGE =
  "Set Max referrals per user to 1 or more. A friend referral task needs a limit on how many friends each member can score points for.";
export const REFERRAL_TASK_DUPLICATE_MESSAGE =
  "A quest can have only one friend referral task. Remove the extra one.";

/**
 * Audience and the per-user caps, checked against the tasks they govern.
 *
 * #2819 (owner decision D1): an enabled friend referral task needs a positive
 * `max_referrals_per_user`. The API refuses the save without one
 * (QUEST_REFERRAL_CAP_REQUIRED), so the form refuses it first and names the
 * field. `capLocked` is true once the quest has started: the cap is a
 * campaign term and freezes then, so the fix is no longer on this screen.
 *
 * Exported for QuestTable.referralCap.test.ts.
 */
type ReferralTermsTask = Pick<TaskDraft, "task_type" | "enabled"> &
  Partial<Pick<TaskDraft, "task_key" | "points" | "completion_rule">>;

/**
 * True when every enabled referral task in the form is an enabled stored one
 * with the same key, points and completion rule. Mirrors the server's
 * `addsOrChangesReferralTerms`: on a locked quest it refuses only a save that
 * adds or reprices referral terms, so banner and wording edits still save.
 */
function referralTermsUnchanged(
  tasks: readonly ReferralTermsTask[],
  storedTasks: readonly ReferralTermsTask[],
): boolean {
  const ruleOf = (task: ReferralTermsTask) =>
    task.completion_rule ?? "account_created";
  return tasks
    .filter((task) => task.enabled && task.task_type === "friend_referral")
    .every((task) =>
      storedTasks.some(
        (stored) =>
          stored.enabled &&
          stored.task_type === "friend_referral" &&
          Boolean(task.task_key) &&
          stored.task_key === task.task_key &&
          stored.points === task.points &&
          ruleOf(stored) === ruleOf(task),
      ),
    );
}

export function validateTaskConfig(
  draft: TaskConfigDraft,
  tasks: readonly ReferralTermsTask[] = [],
  options: {
    capLocked?: boolean;
    storedTasks?: readonly ReferralTermsTask[];
    /** The server's revision workflow switch; off unless it says otherwise. */
    revisionsEnabled?: boolean;
  } = {},
): string | null {
  const { audience } = buildTaskConfigPayload(draft);
  if (
    draft.audienceKind === "membership_tiers" &&
    audience.kind === "membership_tiers" &&
    audience.tier_ids.length === 0
  ) {
    return "Add at least one membership tier for the selected audience.";
  }
  if (
    enabledReferralTaskCount(tasks) > 0 &&
    !isPositiveWholeNumber(draft.maxReferralsPerUser)
  ) {
    if (
      options.capLocked &&
      referralTermsUnchanged(tasks, options.storedTasks ?? [])
    ) {
      return null;
    }
    return options.capLocked
      ? options.revisionsEnabled
        ? "This quest started without a referral cap, and the cap can't change after the quest starts. Remove the friend referral task, or create a future revision that sets Max referrals per user."
        : "This quest started without a referral cap, and the cap can't change after the quest starts. Remove the friend referral task, or create a new quest that sets Max referrals per user."
      : REFERRAL_CAP_REQUIRED_MESSAGE;
  }
  for (const [label, value] of [
    ["Max awards per user", draft.maxAwardsPerUser],
    ["Max referrals per user", draft.maxReferralsPerUser],
  ] as const) {
    if (
      value.trim() &&
      (!Number.isSafeInteger(Number(value)) || Number(value) < 1)
    ) {
      return `${label} must be a positive whole number or left blank.`;
    }
  }
  return null;
}

/** Exported for QuestTable.referralCap.test.ts. */
/**
 * `revisionsEnabled` is the server's revision workflow switch. While it is off
 * a future revision cannot be created, so the copy must not send the operator
 * there (#2886); a new quest is the route that exists.
 */
export function questTaskSaveErrorMessage(
  error: unknown,
  revisionsEnabled = false,
): string {
  const responseData =
    error && typeof error === "object" && "response" in error
      ? (error as { response?: { data?: { code?: unknown } } }).response?.data
      : undefined;
  if (responseData?.code === "QUEST_TASK_CONFIG_FROZEN") {
    return revisionsEnabled
      ? "Quest economics are frozen because the campaign started or progress exists. Only customer wording and notes can be edited; create a future quest revision for economic changes."
      : "Quest economics are frozen because the campaign started or progress exists. Only customer wording and notes can be edited; create a new quest for economic changes.";
  }
  if (
    responseData?.code === "QUEST_CONFIG_REVISION_CONFLICT" ||
    responseData?.code === "QUEST_TASK_CONFIG_REVISION_CONFLICT"
  ) {
    return "Quest task settings changed in another session. Reload the quest, review the latest settings, and retry.";
  }
  if (responseData?.code === "QUEST_TASK_V2_UNAVAILABLE") {
    return "Referral and spend tasks are not available in this environment. Save a brand-only legacy quest, or enable the task-v2 worker and replica-set transaction topology first.";
  }
  if (responseData?.code === "QUEST_REFERRAL_CAP_REQUIRED") {
    return "A friend referral task needs Max referrals per user set to 1 or more. Set it above the task list, or remove the referral task. The cap can't change after the quest starts, so a running quest without one needs a future revision.";
  }
  if (responseData?.code === "QUEST_REFERRAL_TASK_DUPLICATE") {
    return `${REFERRAL_TASK_DUPLICATE_MESSAGE} Then save again.`;
  }
  return getApiErrorMessage(
    error,
    "Couldn't save the complete quest. The campaign may have been created, so review the settings and retry to finish it.",
  );
}
