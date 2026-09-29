import { ControlButton } from "@/components/ui/control/Control";
import { STEPPER_ORDER } from "./questTableDrafts";
import type { QuestTableModel } from "./useQuestTable";

/*
  One button, rendered wherever the flow expects to commit.

  Creating under the stepper: the Next slot on the final step, so the last
  thing an operator clicks sits where every earlier step trained them to
  look. Editing under the stepper: the header action cluster and the foot of
  the open step, because an edit is an errand that can finish on any step and
  tucking the only save behind two Next clicks is what sent an operator
  hunting for it. With the flag off: its own block below the panel, exactly
  as before.
*/
function QuestLaunchButton({ model }: { model: QuestTableModel }) {
  const {
    bannerValidationError,
    campaignDraft,
    canEditCampaign,
    canEditTasks,
    capabilityContractUnavailable,
    combinedDirty,
    creatingNew,
    directCreateEnabled,
    rewardValidationError,
    runSaveAll,
    saveAllMutation,
    scheduleValidationError,
    setLaunchReviewOpen,
    stepperEnabled,
    taskValidationError,
  } = model;
  return (
    <ControlButton
      disabled={
        !canEditCampaign ||
        !canEditTasks ||
        (creatingNew && !directCreateEnabled) ||
        (!creatingNew && capabilityContractUnavailable) ||
        !combinedDirty ||
        !campaignDraft.startDate ||
        !campaignDraft.endDate ||
        Boolean(bannerValidationError) ||
        Boolean(scheduleValidationError) ||
        Boolean(taskValidationError) ||
        Boolean(rewardValidationError) ||
        saveAllMutation.isPending
      }
      onClick={() => {
        // Creating goes through a review first: the artwork, the prize total
        // and the task count are what an operator is actually committing to,
        // and none of them are visible from step 3. Editing saves straight
        // through — asking someone to sit through a launch summary to change
        // one prize would be noise.
        if (stepperEnabled && creatingNew) {
          setLaunchReviewOpen(true);
          return;
        }
        runSaveAll();
      }}
    >
      {saveAllMutation.isPending
        ? "Saving complete quest…"
        : creatingNew
          ? stepperEnabled
            ? "Launch quest"
            : "Save and create quest"
          : "Save quest changes"}
    </ControlButton>
  );
}

/** Go back / Next and the save action at the foot of the editor. */
export function QuestStepFooter({ model }: { model: QuestTableModel }) {
  const { creatingNew, setActiveDetailTab, stepperEnabled, stepperStepId } =
    model;
  return (
    <>
      {/*
        Go back / Next. The rail already allows jumping anywhere, so this
        exists for the operator who just wants to be walked through it —
        the guided path the founder asked for, without blocking the
        unguided one. Neither control is ever disabled on the strength of
        an incomplete step; only "back" from step 1 has nowhere to go.
      */}
      {stepperEnabled && creatingNew ? (
        <div className="mt-8 flex flex-wrap items-center gap-3 border-t border-gray-200 pt-6 dark:border-gray-800">
          <p className="text-xs text-gray-500 dark:text-gray-400">
            {`Step ${STEPPER_ORDER.indexOf(stepperStepId) + 1} of 3`}
            {" · nothing is live yet"}
          </p>
          <div className="ml-auto flex gap-2">
            <ControlButton
              role="secondary"
              disabled={STEPPER_ORDER.indexOf(stepperStepId) <= 0}
              onClick={() =>
                setActiveDetailTab(
                  STEPPER_ORDER[
                    Math.max(0, STEPPER_ORDER.indexOf(stepperStepId) - 1)
                  ],
                )
              }
            >
              Go back
            </ControlButton>
            {STEPPER_ORDER.indexOf(stepperStepId) < STEPPER_ORDER.length - 1 ? (
              <ControlButton
                onClick={() =>
                  setActiveDetailTab(
                    STEPPER_ORDER[STEPPER_ORDER.indexOf(stepperStepId) + 1],
                  )
                }
              >
                Next
              </ControlButton>
            ) : (
              <QuestLaunchButton model={model} />
            )}
          </div>
        </div>
      ) : null}

      {/*
        Editing ends every step the same way: Go back, Next, Save. Creating
        commits once at the end, but an edit is an errand that can finish
        wherever the operator happens to be, so the commit sits beside the
        navigation on all three steps rather than only under the last one.

        Back and Next stay present at the ends and go disabled instead of
        disappearing, so the row does not reshuffle under the pointer.
      */}
      {stepperEnabled && !creatingNew ? (
        <div className="mt-8 flex flex-wrap items-center gap-3 border-t border-gray-200 pt-6 dark:border-gray-800">
          <p className="text-xs text-gray-500 dark:text-gray-400">
            One action saves the campaign, tasks, and rewards together. If a
            stage fails, review the error before retrying.
          </p>
          <div className="ml-auto flex gap-2">
            <ControlButton
              role="secondary"
              disabled={STEPPER_ORDER.indexOf(stepperStepId) <= 0}
              onClick={() =>
                setActiveDetailTab(
                  STEPPER_ORDER[
                    Math.max(0, STEPPER_ORDER.indexOf(stepperStepId) - 1)
                  ],
                )
              }
            >
              Go back
            </ControlButton>
            <ControlButton
              role="secondary"
              disabled={
                STEPPER_ORDER.indexOf(stepperStepId) >= STEPPER_ORDER.length - 1
              }
              onClick={() =>
                setActiveDetailTab(
                  STEPPER_ORDER[
                    Math.min(
                      STEPPER_ORDER.length - 1,
                      STEPPER_ORDER.indexOf(stepperStepId) + 1,
                    )
                  ],
                )
              }
            >
              Next
            </ControlButton>
            <QuestLaunchButton model={model} />
          </div>
        </div>
      ) : null}

      {/*
        The flag-off layout keeps its own save block. Under the stepper the
        same button lives in the header and step foot above, so this renders
        nothing rather than showing it a third time.
      */}
      {stepperEnabled ? null : (
        <div className="mt-8 flex flex-col items-end gap-2 border-t border-gray-200 pt-6 dark:border-gray-800">
          <QuestLaunchButton model={model} />
          <p className="text-xs text-gray-500 dark:text-gray-400">
            One action coordinates campaign, task, and reward settings. If a
            stage fails, review the error before retrying.
          </p>
        </div>
      )}
    </>
  );
}
