import Input from "@/components/form/input/InputField";
import {
  QuestTaskInsightsStrip,
  insightsForTask,
} from "@/components/quest/QuestTaskInsightsStrip";
import { ControlButton } from "@/components/ui/control/Control";
import { appLinks } from "@/lib/appLinks";
import { formatDate } from "@/lib/dateFormat";
import { QuestTaskBrandSelect } from "../QuestTaskBrandSelect";
import { QuestTaskPartnerActionFields } from "../QuestTaskPartnerActionFields";
import { QuestTaskTypeSelect } from "../QuestTaskTypeSelect";
import { QuestTaskWordingFields } from "../QuestTaskWordingFields";
import { backupTaskNotice } from "../questBackupTasks";
import { referralSplitNotice } from "../questReferralSplit";
import type { TaskDraft } from "../questTaskEditor";
import { offerLogo, summaryForTask } from "./questTableDrafts";
import type { QuestTableModel } from "./useQuestTable";

/** One task frame: type, brand / rule fields, points, wording, notes and stats. */
export function QuestTaskRow({
  model,
  task,
  index,
}: {
  model: QuestTableModel;
  task: TaskDraft;
  index: number;
}) {
  const {
    canEditTaskEconomics,
    canEditTaskPresentation,
    creatingNew,
    deeplinkSummaries,
    effectiveTaskCatalog,
    offersById,
    removeTask,
    reorderTask,
    setTaskDrafts,
    setTaskDragFrom,
    setTaskDragOver,
    taskDrafts,
    taskDragFrom,
    taskDragOver,
    taskErrors,
    taskInsights,
    taskInsightsUnavailable,
    updateTaskOffer,
    updateTaskType,
  } = model;
  const offer = task.offer ? offersById.get(task.offer) : undefined;
  const serverTask = effectiveTaskCatalog?.tasks.find(
    (effectiveTask) =>
      Boolean(task.task_key) && effectiveTask.task_key === task.task_key,
  );
  const canEditTaskWording =
    canEditTaskPresentation &&
    (creatingNew ||
      !task.task_key ||
      Boolean(
        serverTask?.editable_fields.includes("wording_en") &&
        serverTask.editable_fields.includes("wording_th"),
      ));
  const canEditTaskNotes =
    canEditTaskPresentation &&
    (creatingNew ||
      !task.task_key ||
      serverTask?.editable_fields.includes("notes") === true);
  const summary = summaryForTask(deeplinkSummaries, task);
  const insight = insightsForTask(taskInsights, task.task_key);
  /**
   * A BACKUP row: a brand customers see because this quest has
   * no task of its own for it. Same frame and same fields as
   * the operator's own tasks — they read as one kind of thing
   * now — separated by a dashed edge and a warning inside.
   * Typing in one makes it theirs.
   */
  const isBackup = Boolean(task.backup);
  const taskFieldPrefix = `quest-task-${index}`;
  const typeFieldId = `${taskFieldPrefix}-type`;
  const brandFieldId = `${taskFieldPrefix}-brand`;
  const pointsFieldId = `${taskFieldPrefix}-points`;
  const notesFieldId = `${taskFieldPrefix}-notes`;
  return (
    <article
      onDragOver={(event) => {
        if (taskDragFrom === null) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        if (taskDragOver !== index) setTaskDragOver(index);
      }}
      onDrop={(event) => {
        event.preventDefault();
        if (taskDragFrom !== null) {
          reorderTask(taskDragFrom, index);
        }
        setTaskDragFrom(null);
        setTaskDragOver(null);
      }}
      data-testid={isBackup ? "quest-backup-task" : undefined}
      className={`shadow-theme-xs rounded-xl border p-4 transition-colors ${
        isBackup
          ? "border-dashed border-amber-300 bg-amber-50/40 dark:border-amber-800/60 dark:bg-amber-950/10"
          : "bg-white dark:bg-white/[0.03]"
      } ${
        taskDragFrom === index
          ? "border-gray-100 opacity-50 dark:border-gray-800"
          : taskDragFrom !== null && taskDragOver === index
            ? "border-brand-400 bg-brand-50 dark:bg-brand-500/10"
            : isBackup
              ? ""
              : "border-gray-100 dark:border-gray-800"
      }`}
    >
      {/*
        Grip, number, task type and Remove share one line and
        align on the input, so Remove reads as part of the row
        rather than floating against the label above it.
      */}
      <div className="flex flex-wrap items-end gap-3">
        {/*
          Drag replaces the Up / Down pair. Same handle and the
          same native drag the product-type table uses, so the
          two reorderable lists in the back office behave alike.
        */}
        <button
          type="button"
          aria-label={`Drag to reorder task ${index + 1}`}
          title="Drag to reorder"
          // A backup row has no position of its own to keep:
          // the server rebuilds the set and its order on every
          // load, so a drag here would not survive a reload.
          draggable={canEditTaskEconomics && !isBackup}
          disabled={!canEditTaskEconomics || isBackup}
          onDragStart={(event) => {
            setTaskDragFrom(index);
            event.dataTransfer.effectAllowed = "move";
            event.dataTransfer.setData("text/plain", String(index));
          }}
          onDragEnd={() => {
            setTaskDragFrom(null);
            setTaskDragOver(null);
          }}
          className="flex h-11 w-6 shrink-0 cursor-grab items-center justify-center text-gray-400 select-none hover:text-gray-600 active:cursor-grabbing disabled:cursor-not-allowed disabled:opacity-40 dark:text-gray-500 dark:hover:text-gray-300"
        >
          <span aria-hidden>⠿</span>
        </button>
        <div className="bg-brand-50 text-brand-600 dark:bg-brand-500/10 dark:text-brand-300 flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-sm font-semibold tabular-nums">
          {index + 1}
        </div>
        <div className="min-w-[200px] flex-1">
          {/*
            The points bonus is not one of the task types an
            operator can choose, so an empty "Choose task type"
            box would invite them to pick one for a rule they
            cannot touch. It says what it is instead.
          */}
          {task.backup?.system_rule ? (
            <>
              <p className="mb-1 text-xs font-medium text-gray-500 dark:text-gray-400">
                Task type
              </p>
              <p className="flex h-11 items-center text-sm text-gray-700 dark:text-gray-300">
                Automatic bonus
              </p>
            </>
          ) : (
            <QuestTaskTypeSelect
              id={typeFieldId}
              value={task.task_type}
              disabled={!canEditTaskEconomics}
              referralTaken={taskDrafts.some(
                (other, otherIndex) =>
                  otherIndex !== index &&
                  other.enabled !== false &&
                  other.task_type === "friend_referral",
              )}
              onChange={(taskType) => updateTaskType(index, taskType)}
            />
          )}
        </div>
        {task.backup?.system_rule ? (
          <>
            <div className="w-[110px]">
              <p className="mb-1 text-xs font-medium text-gray-500 dark:text-gray-400">
                Points
              </p>
              <p className="flex h-11 items-center text-sm text-gray-700 dark:text-gray-300">
                {Number(task.points)}
              </p>
            </div>
            <div className="min-w-[220px] flex-1">
              <p className="mb-1 text-xs font-medium text-gray-500 dark:text-gray-400">
                What customers see
              </p>
              <p className="flex h-11 items-center text-sm text-gray-700 dark:text-gray-300">
                {task.wording_en?.trim() || "—"}
              </p>
            </div>
          </>
        ) : null}
        {task.task_type === "brand_purchase" && (
          <div className="min-w-[180px] flex-1">
            <label
              htmlFor={brandFieldId}
              className="mb-1 block text-xs font-medium text-gray-500 dark:text-gray-400"
            >
              Brand
            </label>
            <div className="flex items-center gap-3">
              <div className="min-w-0 flex-1">
                <QuestTaskBrandSelect
                  id={brandFieldId}
                  disabled={!canEditTaskEconomics}
                  valueOfferId={task.offer ?? ""}
                  selectedOffer={offer}
                  onSelect={(nextOffer) => updateTaskOffer(index, nextOffer)}
                />
              </div>
            </div>
          </div>
        )}
        {task.task_type === "friend_referral" && (
          <div className="min-w-[180px] flex-1">
            <label
              htmlFor={`${taskFieldPrefix}-completion-rule`}
              className="mb-1 block text-xs font-medium text-gray-500 dark:text-gray-400"
            >
              Complete invitation rule
            </label>
            <select
              id={`${taskFieldPrefix}-completion-rule`}
              aria-label="Complete invitation rule"
              value={task.completion_rule ?? "account_created"}
              disabled={!canEditTaskEconomics}
              onChange={(event) => {
                // Capture synchronously — same currentTarget-nulled
                // crash as the spend-target field (React clears
                // event.currentTarget before the updater runs).
                const nextRule = event.target.value as NonNullable<
                  TaskDraft["completion_rule"]
                >;
                setTaskDrafts((current) =>
                  current.map((row, i) =>
                    i === index
                      ? {
                          ...row,
                          completion_rule: nextRule,
                        }
                      : row,
                  ),
                );
              }}
              className="h-11 w-full rounded-lg border border-gray-300 bg-white px-3 text-sm disabled:cursor-not-allowed disabled:opacity-60 dark:border-gray-600 dark:bg-gray-900 dark:text-white/90"
            >
              <option value="account_created">Friend creates an account</option>
              <option value="first_earning_conversion">
                Friend creates an account and buys something
              </option>
            </select>
            {(() => {
              // The operator types one number; this says what
              // actually reaches the referrer, and refuses an
              // odd value before publish does.
              const split = referralSplitNotice(task);
              if (!split) return null;
              return (
                <p
                  role="note"
                  className={`text-head-sm-desc mt-1.5 ${
                    split.even
                      ? "text-gray-600 dark:text-gray-400"
                      : "font-medium text-red-600 dark:text-red-500"
                  }`}
                >
                  {split.message}
                </p>
              );
            })()}
          </div>
        )}
        {task.task_type === "partner_action" && (
          // Self-contained field group so the partner
          // surface can evolve independently — see
          // QuestTaskPartnerActionFields for the
          // click ≠ mint completion-rule copy.
          <div className="flex min-w-[220px] flex-[2] flex-wrap items-end gap-3 [&>*]:min-w-[150px] [&>*]:flex-1">
            <QuestTaskPartnerActionFields
              idPrefix={taskFieldPrefix}
              disabled={!canEditTaskEconomics}
              value={{
                partner_key: task.partner_key ?? "",
                action_key: task.action_key ?? "",
              }}
              onChange={(next) =>
                setTaskDrafts((current) =>
                  current.map((row, i) =>
                    i === index
                      ? {
                          ...row,
                          partner_key: next.partner_key,
                          action_key: next.action_key,
                        }
                      : row,
                  ),
                )
              }
            />
          </div>
        )}
        {task.task_type === "spend_target" && (
          <div className="min-w-[180px] flex-1">
            <label
              htmlFor={`${taskFieldPrefix}-spend-target`}
              className="mb-1 block text-xs font-medium text-gray-500 dark:text-gray-400"
            >
              Spend target (THB)
            </label>
            <input
              id={`${taskFieldPrefix}-spend-target`}
              aria-label="Spend target (THB)"
              type="number"
              min={0.01}
              step={0.01}
              value={Number(task.target_thb_minor ?? 0) / 100}
              disabled={!canEditTaskEconomics}
              onChange={(event) => {
                // Capture the value SYNCHRONOUSLY. React nulls
                // event.currentTarget after the handler returns, and
                // the setTaskDrafts functional updater runs later (in
                // the reducer) — reading event.currentTarget.value
                // there threw "Cannot read properties of null" and
                // crashed the editor. Guard NaN so a mid-edit value
                // never poisons the draft.
                const nextThb = Number(event.target.value);
                const nextMinor = Number.isFinite(nextThb)
                  ? Math.round(nextThb * 100)
                  : 0;
                setTaskDrafts((current) =>
                  current.map((row, i) =>
                    i === index
                      ? {
                          ...row,
                          target_thb_minor: nextMinor,
                        }
                      : row,
                  ),
                );
              }}
              className="h-11 w-full rounded-lg border border-gray-300 bg-white px-3 text-sm disabled:cursor-not-allowed disabled:opacity-60 dark:border-gray-600 dark:bg-gray-900 dark:text-white/90"
            />
          </div>
        )}
        {task.task_type ? (
          <div className="w-[110px] shrink-0">
            <label
              htmlFor={pointsFieldId}
              className="mb-1 block text-xs font-medium text-gray-500 dark:text-gray-400"
            >
              Points
            </label>
            <input
              id={pointsFieldId}
              name={pointsFieldId}
              type="number"
              min={2}
              max={10000}
              value={task.points}
              disabled={!canEditTaskEconomics}
              onChange={(e) =>
                setTaskDrafts((current) =>
                  current.map((row, i) =>
                    i === index
                      ? {
                          ...row,
                          points: Number(e.target.value),
                        }
                      : row,
                  ),
                )
              }
              className="h-11 w-full rounded-lg border border-gray-300 bg-white px-3 text-center text-sm disabled:cursor-not-allowed disabled:opacity-60 dark:border-gray-600 dark:bg-gray-900 dark:text-white/90"
            />
          </div>
        ) : null}
        <ControlButton
          role="secondary"
          // The points bonus is paid by separate code nothing
          // on this screen reaches, so removing its row would
          // hide a rule that keeps paying. Every other backup
          // row can go: it stops showing AND stops paying.
          disabled={!canEditTaskEconomics || task.backup?.system_rule === true}
          title={
            task.backup?.system_rule
              ? "This is an automatic system rule, not a brand — it cannot be removed here."
              : undefined
          }
          onClick={() => removeTask(index)}
        >
          Remove
        </ControlButton>
      </div>

      {/*
        Each frame states its own problem. The panel used to
        carry one message for the whole list, which named the
        fault without naming the task.
      */}
      {taskErrors[index] ? (
        <p className="mt-2 flex items-start gap-1.5 text-sm text-red-600 dark:text-red-300">
          <span aria-hidden>⚠</span>
          <span>{taskErrors[index]}</span>
        </p>
      ) : null}

      {/*
        The question the operator could not answer from the old
        screen: "if admin creates a task, what happens to the
        backup set?" The answer is per-row, so it is stated on
        the row it is true of rather than in a paragraph above
        a list.
      */}
      {isBackup ? (
        <p
          data-testid="quest-backup-task-note"
          className="mt-2 flex items-start gap-1.5 text-sm text-amber-700 dark:text-amber-300"
        >
          <span aria-hidden>⚠</span>
          <span>
            {backupTaskNotice(
              task,
              offer?.offer_name_display || offer?.offer_name,
            )}
          </span>
        </p>
      ) : null}

      {/*
        A row adopted from the backup set carries no offer or
        brand number yet — the server resolves those when it
        stores the task — so the line would print two bare
        labels with nothing after them.
      */}
      {task.task_type === "brand_purchase" &&
      offer &&
      Number.isFinite(Number(task.offer_id)) &&
      Number.isFinite(Number(task.merchant_id)) ? (
        <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-gray-500 dark:text-gray-400">
          <span>Offer {task.offer_id}</span>
          <span>Brand {task.merchant_id}</span>
        </div>
      ) : null}

      {task.task_type && (
        <>
          <div className="mt-4">
            <div>
              <QuestTaskWordingFields
                idPrefix={taskFieldPrefix}
                disabled={!canEditTaskWording}
                offer={offer}
                logo={offer ? offerLogo(offer) : undefined}
                value={{
                  wording_en: task.wording_en ?? "",
                  wording_th: task.wording_th ?? "",
                }}
                onChange={(next) =>
                  setTaskDrafts((current) =>
                    current.map((row, i) =>
                      i === index
                        ? {
                            ...row,
                            wording_en: next.wording_en,
                            wording_th: next.wording_th,
                          }
                        : row,
                    ),
                  )
                }
              />
            </div>

            {/*
              How the task is actually doing, as a footnote
              rather than a panel competing with the fields.
              The Enabled toggle that used to head this box is
              gone — it belongs with the winner table, and a
              task's saved enabled value rides through the
              draft untouched in the meantime.
            */}
            <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-dashed border-gray-200 pt-3 text-xs text-gray-500 dark:border-gray-800 dark:text-gray-400">
              <span>
                Generated{" "}
                <span className="font-semibold text-gray-700 tabular-nums dark:text-gray-300">
                  {summary?.generated_count ?? 0}
                </span>
              </span>
              <span>
                Latest click{" "}
                <span className="font-semibold text-gray-700 dark:text-gray-300">
                  {summary?.latest_click
                    ? formatDate(summary.latest_click)
                    : "—"}
                </span>
              </span>
              <QuestTaskInsightsStrip
                insight={insight}
                unavailable={taskInsightsUnavailable}
              />
              {task.task_type === "brand_purchase" && task.offer && (
                <a
                  href={
                    summary?.customer_path
                      ? appLinks.path(summary.customer_path)
                      : appLinks.offer(task.offer)
                  }
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-brand-600 dark:text-brand-400 hover:underline"
                >
                  Customer page ↗
                </a>
              )}
            </div>
          </div>

          <div className="mt-4">
            <label
              htmlFor={notesFieldId}
              className="mb-1 block text-xs font-medium text-gray-500 dark:text-gray-400"
            >
              Notes
            </label>
            <Input
              id={notesFieldId}
              name={notesFieldId}
              value={task.notes ?? ""}
              disabled={!canEditTaskNotes}
              onChange={(e) =>
                setTaskDrafts((current) =>
                  current.map((row, i) =>
                    i === index ? { ...row, notes: e.target.value } : row,
                  ),
                )
              }
            />
          </div>
        </>
      )}
    </article>
  );
}
