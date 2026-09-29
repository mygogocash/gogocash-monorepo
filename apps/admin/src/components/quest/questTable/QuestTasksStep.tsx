import NoData from "@/components/common/NoData";
import { ControlButton } from "@/components/ui/control/Control";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { QuestReferralEarningsPanel } from "../QuestReferralEarningsPanel";
import { QuestConfigWarningNotice, QuestStepHeader } from "./QuestTableUi";
import { QuestTaskConfigFields } from "./QuestTaskConfigFields";
import { QuestTaskRow } from "./QuestTaskRow";
import { formatQuestFreezeReason } from "./questRevision";
import type { QuestTableModel } from "./useQuestTable";

/** Step 3: audience and caps, then the task list (own rows and backup rows). */
export function QuestTasksStep({ model }: { model: QuestTableModel }) {
  const {
    activeDetailTab,
    addTask,
    campaignEconomicsFrozen,
    canEditTaskEconomics,
    canEditTaskPresentation,
    capabilityContractUnavailable,
    creatingNew,
    effectiveTaskCatalog,
    effectiveTasksQuery,
    hasEnabledReferralTask,
    mutationCapabilities,
    questConfigWarnings,
    selectedQuest,
    stepperEnabled,
    taskConfigError,
    taskDrafts,
    taskEconomicsFrozen,
  } = model;
  return (
    <>
      {activeDetailTab === "tasks" && stepperEnabled ? (
        <QuestStepHeader
          title="Tasks"
          blurb="Which brands earn quest points, and how many. Editable all month — swap out an offer whenever a merchant pauses one."
          pill={
            taskDrafts.length > 0
              ? { label: `${taskDrafts.length} tasks`, tone: "ok" }
              : { label: "No tasks yet", tone: "warn" }
          }
        />
      ) : null}
      {activeDetailTab === "tasks" && (
        <section
          id="quest-detail-panel-tasks"
          role="tabpanel"
          aria-labelledby="quest-detail-tab-tasks"
        >
          <QuestConfigWarningNotice
            warnings={questConfigWarnings}
            code="QUEST_LIVE_WITHOUT_TASKS"
          />
          <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div>
              {/* Named by the step header already. */}
              {stepperEnabled ? null : (
                <h5 className="text-base font-semibold text-gray-900 dark:text-white">
                  Quest tasks
                </h5>
              )}
            </div>
            {/*
              Yours versus what the customer actually sees. The two used to
              head a separate panel below this one, which is what made the
              backup set read as a different kind of thing; the rows now sit
              in this list, so the count belongs on this list too.
            */}
            {effectiveTaskCatalog && !creatingNew ? (
              <div className="flex shrink-0 flex-wrap gap-2 text-xs">
                <span className="rounded-full bg-gray-100 px-2.5 py-1 font-medium text-gray-700 dark:bg-white/[0.06] dark:text-gray-200">
                  Yours: {effectiveTaskCatalog.stored_task_count}
                </span>
                <span className="bg-brand-50 text-brand-700 dark:bg-brand-500/10 dark:text-brand-300 rounded-full px-2.5 py-1 font-medium">
                  Customers see: {effectiveTaskCatalog.effective_task_count}
                </span>
              </div>
            ) : null}
          </div>

          {/*
            The catalogue decides which rows are backup and whether the
            economic controls may be trusted, so its failure has to be
            visible in this panel rather than in one the operator can no
            longer see.
          */}
          {!creatingNew && effectiveTasksQuery.isError ? (
            <div
              role="alert"
              className="mb-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-200"
            >
              <p>
                {getApiErrorMessage(
                  effectiveTasksQuery.error,
                  "Couldn't load what customers currently see. Economic controls stay disabled until the server answers.",
                )}
              </p>
              <button
                type="button"
                className="mt-1 font-medium underline"
                onClick={() => void effectiveTasksQuery.refetch()}
              >
                Try again
              </button>
            </div>
          ) : null}

          {taskEconomicsFrozen && (
            <p
              role="status"
              className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200"
            >
              {formatQuestFreezeReason(mutationCapabilities?.freeze_reason)}{" "}
              {canEditTaskPresentation
                ? "Customer wording and notes remain editable."
                : "Presentation changes are also disabled."}
            </p>
          )}
          {/*
            Sitting above the task list, "Quest economics are frozen" read
            as "your tasks are frozen": a merchant paused an offer on GGQ
            August 2026 and it stayed on the board all month because the
            operator believed the list was locked. When task economics are
            still live, say so in the same breath.
          */}
          {!taskEconomicsFrozen &&
          campaignEconomicsFrozen &&
          mutationCapabilities?.freeze_reason ? (
            <p
              role="status"
              className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200"
            >
              {formatQuestFreezeReason(mutationCapabilities.freeze_reason)} The
              task list below is still editable — you can add, remove or reprice
              tasks while the campaign runs.
            </p>
          ) : null}
          {capabilityContractUnavailable && !effectiveTasksQuery.isLoading ? (
            <p
              role="status"
              className="mb-4 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-sm text-gray-600 dark:border-gray-800 dark:bg-gray-900 dark:text-gray-300"
            >
              Economic controls remain disabled until the server confirms this
              Quest&rsquo;s mutation capabilities.
            </p>
          ) : null}

          <QuestTaskConfigFields model={model} />

          {/*
            #2586 — the referral rules this quest runs and who earned what.
            Renders nothing unless the API reports REFERRAL_V2_ENABLED on.
          */}
          {!creatingNew && selectedQuest?._id && hasEnabledReferralTask ? (
            <div className="mb-4">
              <QuestReferralEarningsPanel questId={selectedQuest._id} />
            </div>
          ) : null}

          {/* Belongs to the audience frame above, not to any one task. */}
          {taskConfigError ? (
            <p className="mb-4 flex items-start gap-1.5 text-sm text-red-600 dark:text-red-300">
              <span aria-hidden>⚠</span>
              <span>{taskConfigError}</span>
            </p>
          ) : null}

          <div className="space-y-4">
            {taskDrafts.map((task, index) => (
              <QuestTaskRow
                key={task.clientId}
                model={model}
                task={task}
                index={index}
              />
            ))}
          </div>

          {/* Same placement rule as Add rank reward on step 2. */}
          <ControlButton
            role="secondary"
            disabled={!canEditTaskEconomics}
            onClick={addTask}
            className="mt-3 w-full border-dashed"
          >
            Add task
          </ControlButton>

          {taskDrafts.length === 0 && (
            <div className="mt-3 rounded-xl border border-gray-100 dark:border-gray-800">
              <NoData>No quest tasks configured for this campaign.</NoData>
            </div>
          )}

          {/*
            Mirrors the prize total on step 2: the number an operator is
            committing to, stated once, rather than left to be counted off
            a list. The five-task minimum is the founder's, and it is the
            line the rail turns amber on.
          */}
          {stepperEnabled && taskDrafts.length > 0 ? (
            <div className="mt-4 flex items-baseline justify-between gap-4 border-t border-dashed border-gray-200 pt-4 dark:border-gray-800">
              <span className="text-sm text-gray-500 dark:text-gray-400">
                Brands earning points
              </span>
              <span className="text-2xl font-semibold text-gray-900 tabular-nums dark:text-white">
                {taskDrafts.length}
                {taskDrafts.length < 5 ? (
                  <span className="text-warning-600 dark:text-warning-500 ml-2 text-sm font-medium">
                    needs at least 5
                  </span>
                ) : null}
              </span>
            </div>
          ) : null}
        </section>
      )}
    </>
  );
}
