import type { TaskDraft } from "./questTaskEditor";
import type { QuestEffectiveTask, QuestTaskType } from "@/types/quest";

/**
 * The BACKUP set, as rows of the one task list.
 *
 * A backup row is a brand the customer sees because this quest stores no task
 * of its own for it. The server computes it from the live shop catalogue, so
 * it is not a task the operator wrote and it is not saved with theirs.
 *
 * It used to be drawn in a separate read-only panel that looked nothing like
 * the editor. Two lists, two shapes, and nothing on screen saying how they
 * related — the operator's own verdict was "whole unclear", and the question
 * they could not answer from the screen was what happens to the backup set
 * when they add a task of their own.
 *
 * So there is now ONE list. A backup row is a draft like any other, carrying
 * `backup` so the editor can frame it and so it is left out of the save. Touch
 * it and the mark comes off: the row becomes the operator's own task, which is
 * their own rule — a task they wrote is core, backup is secondary, and core
 * replaces backup.
 */

const TASK_TYPES: readonly QuestTaskType[] = [
  "brand_purchase",
  "friend_referral",
  "spend_target",
  "partner_action",
];

function draftTaskType(task: QuestEffectiveTask): QuestTaskType | null {
  return TASK_TYPES.includes(task.task_kind as QuestTaskType)
    ? (task.task_kind as QuestTaskType)
    : null;
}

/**
 * Turn the catalogue's backup rows into drafts, numbered after the operator's
 * own tasks.
 *
 * The catalogue is the MERGED customer view: it holds stored tasks as well as
 * backup rows. Only `source !== "quest_task"` belongs here — a stored task is
 * already in the editor, and drawing it twice is the confusion this replaced.
 */
export function makeBackupTaskDrafts(
  catalogTasks: readonly QuestEffectiveTask[],
  sortOffset: number,
): TaskDraft[] {
  return catalogTasks
    .filter((task) => task.source !== "quest_task")
    .map((task, index) => {
      const offer = task.offer?.id;
      const systemRule = task.source === "legacy_system_rule";
      return {
        clientId: `backup-${task.task_key}`,
        task_type: draftTaskType(task),
        points: Number(task.points),
        sort_order: sortOffset + index,
        enabled: true,
        wording_en: task.wording_en ?? "",
        wording_th: task.wording_th ?? "",
        notes: "",
        ...(offer && !systemRule ? { offer } : {}),
        backup: {
          task_key: task.task_key,
          ...(systemRule || !offer ? {} : { offer }),
          system_rule: systemRule,
        },
      };
    });
}

/**
 * The operator touched a backup row, so it is theirs now.
 *
 * The catalogue's `task_key` is dropped rather than carried: `legacy:offer:…`
 * is the catalogue's own identifier, and the server mints the key for a task
 * it stores.
 */
export function adoptBackupTaskDraft(draft: TaskDraft): TaskDraft {
  if (!draft.backup) return draft;
  const { backup: _backup, task_key: _taskKey, ...adopted } = draft;
  return adopted;
}

/** The tasks that are actually saved on the quest. */
export function ownTaskDrafts(drafts: readonly TaskDraft[]): TaskDraft[] {
  return drafts.filter((draft) => !draft.backup);
}

/**
 * Removing a backup row cannot delete anything — there is no stored row to
 * delete — so it adds the brand to the quest's suppression list, which both
 * the customer catalogue and the scorer read.
 */
export function hiddenAfterRemoving(
  hidden: readonly string[],
  draft: TaskDraft,
): string[] {
  const offer = draft.backup?.offer;
  if (!offer || draft.backup?.system_rule) return [...hidden];
  return hidden.includes(offer) ? [...hidden] : [...hidden, offer];
}

/**
 * What the operator actually changed, ignoring where the row sits.
 *
 * `sort_order` moves whenever the list is renumbered — on every reload of the
 * backup set, and on every drag — and none of that is the operator saying "I
 * want this task". Comparing it would adopt the whole backup set the first
 * time anything moved.
 */
function draftContent(draft: TaskDraft): string {
  const { sort_order: _sortOrder, clientId: _clientId, ...content } = draft;
  return JSON.stringify(content);
}

/**
 * Adopt every backup row the operator just edited.
 *
 * Applied centrally, around the state setter, rather than at each of the two
 * dozen field handlers: a handler added later would otherwise leave a row
 * marked BACKUP while showing the operator's own typing, and the save would
 * silently drop what they wrote.
 */
export function adoptTouchedBackupDrafts(
  before: readonly TaskDraft[],
  after: readonly TaskDraft[],
): TaskDraft[] {
  const previousById = new Map(before.map((draft) => [draft.clientId, draft]));
  let changed = false;
  const next = after.map((draft) => {
    if (!draft.backup) return draft;
    const previous = previousById.get(draft.clientId);
    // No previous row means this one has just been loaded, not edited.
    if (!previous || draftContent(previous) === draftContent(draft)) {
      return draft;
    }
    changed = true;
    return adoptBackupTaskDraft(draft);
  });
  return changed ? next : [...after];
}

/**
 * What this row means, on the row it is true of.
 *
 * The question the operator could not answer from the old two-panel screen was
 * "if admin creates a task from the editor, what happens to the backup set?"
 * The answer is per-brand — the operator's task covers that brand and the rest
 * of the backup set stays — so no paragraph above the list could ever answer
 * it for the row being looked at.
 */
export function backupTaskNotice(draft: TaskDraft, brandName?: string): string {
  if (draft.backup?.system_rule) {
    return "Automatic bonus rule, not a brand. The system applies it, so it cannot be removed here.";
  }
  const brand = brandName?.trim();
  return brand
    ? `Backup brand — customers see ${brand} because this quest has no task for it. Edit anything here to make it your own task, or Remove to take ${brand} off the Quest page.`
    : "Backup brand — customers see it because this quest has no task for it. Edit anything here to make it your own task, or Remove to take it off the Quest page.";
}
