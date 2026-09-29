import { ControlButton, ControlLink } from "@/components/ui/control/Control";
import QuestStepRail from "../QuestStepRail";
import QuestWinnerEntry from "../QuestWinnerEntry";
import type { QuestStepId } from "../questStepState";
import type { QuestTableModel } from "./useQuestTable";

/** Editor title, back / preview actions, the save error and the step rail. */
export function QuestEditorHeader({ model }: { model: QuestTableModel }) {
  const {
    activeDetailTab,
    creatingNew,
    questStepperStates,
    saveError,
    selectedQuest,
    selectedQuestLabel,
    setActiveDetailTab,
    setDetailsOpen,
    stepperEnabled,
    winnerGate,
  } = model;
  return (
    <>
      <div className="mb-5 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        {/*
          The heading block takes the leftover width and the action cluster
          keeps its natural one. Without `min-w-0 flex-1` here and
          `shrink-0` opposite, flex splits the row by content and the
          shorter side loses: "Back to quest list" was wrapping onto three
          lines against a subtitle that had room to spare.
        */}
        <div className="min-w-0 flex-1">
          <h4 className="text-lg font-semibold text-gray-900 dark:text-white">
            {creatingNew ? "Create quest" : selectedQuestLabel}
          </h4>
          {/*
            Creating is a setup job and editing is an errand, so they do
            not get the same sentence. "Configure the campaign, tasks and
            rewards" describes building one from nothing; someone here to
            move a date needs to know where the change goes and what will
            refuse it.
          */}
          <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
            {creatingNew
              ? "Configure the campaign, tasks, and rewards. Server capabilities lock economic fields when a Quest is no longer safe to change."
              : "Pick a step to change it, then save — every step saves together. Server capabilities lock economic fields when a Quest is no longer safe to change."}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <ControlLink href="/quest">Back to quest list</ControlLink>
          {selectedQuest && (
            <ControlButton
              role="secondary"
              onClick={() => setDetailsOpen(true)}
            >
              Preview
            </ControlButton>
          )}
        </div>
      </div>

      {saveError && (
        <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-200">
          {saveError}
        </div>
      )}

      {/*
        The step rail leads the editor: an operator picks a step, then
        fills it. Rendering it below the fields (where the old tab strip
        sat) put the navigation after the thing it navigates.
      */}
      {stepperEnabled ? (
        <>
          <QuestStepRail
            steps={questStepperStates}
            /*
             * Null on the winner list. It used to say "tasks" there, which
             * lit step 3 while the screen showed something that is not a
             * step at all.
             */
            activeId={
              activeDetailTab === "leaderboard"
                ? null
                : (activeDetailTab as QuestStepId)
            }
            onSelect={setActiveDetailTab}
            /*
              In the group, under the three, spanning its full width — but
              outside the <ol>, because it is a result to read rather than
              a step to complete. It carries the gate too: "who won" and
              "can I trust this yet" are the same question, and answering
              only the first is how the wrong name gets announced.
            */
            footer={
              !creatingNew ? (
                <QuestWinnerEntry
                  gate={winnerGate}
                  active={activeDetailTab === "leaderboard"}
                  onOpen={() => setActiveDetailTab("leaderboard")}
                />
              ) : null
            }
          />
        </>
      ) : null}
    </>
  );
}
