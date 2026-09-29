"use client";

import Link from "next/link";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import type { QuestTableView } from "./questTable/questTableDrafts";
import { useQuestTable } from "./questTable/useQuestTable";
import { QuestListView } from "./questTable/QuestListView";
import { QuestEditorHeader } from "./questTable/QuestEditorHeader";
import { QuestGeneralStep } from "./questTable/QuestGeneralStep";
import { QuestDetailTabList } from "./questTable/QuestDetailTabList";
import { QuestTasksStep } from "./questTable/QuestTasksStep";
import { QuestLeaderboardPanel } from "./questTable/QuestLeaderboardPanel";
import { QuestRewardsStep } from "./questTable/QuestRewardsStep";
import { QuestStepFooter } from "./questTable/QuestStepFooter";
import { QuestEditorDialogs } from "./questTable/QuestEditorDialogs";

export type { QuestTableView } from "./questTable/questTableDrafts";
export {
  buildTaskConfigPayload,
  DEFAULT_MAX_REFERRALS_PER_USER,
  makeTaskConfigDraft,
  questTaskSaveErrorMessage,
  validateTaskConfig,
  withDefaultReferralCap,
} from "./questTable/questTaskConfig";
export { revisionBlockerLabel } from "./questTable/questRevision";

/**
 * Quest management: the quest list, and the create / edit editor.
 *
 * State, queries, permissions and saves live in `useQuestTable`; the list and
 * each editor section render from `questTable/`.
 */
export default function QuestTable({
  view = "list",
  questId,
}: {
  view?: QuestTableView;
  questId?: string;
}) {
  const model = useQuestTable({ view, questId });
  const {
    creatingNew,
    managementCapabilitiesQuery,
    directCreateEnabled,
    questsQuery,
    selectedQuest,
    stepperEnabled,
    activeDetailTab,
  } = model;

  if (view === "list") {
    return <QuestListView model={model} />;
  }

  if (
    creatingNew &&
    managementCapabilitiesQuery.isSuccess &&
    !directCreateEnabled
  ) {
    return (
      <div className="rounded-2xl border border-amber-300 bg-amber-50 p-6 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950/30 dark:text-amber-200">
        <p>
          Direct Quest creation is disabled while revision workflow is active.
          Open an existing Quest and create a future revision instead.
        </p>
        <Link
          href="/quest"
          className="mt-4 inline-block font-medium underline underline-offset-2"
        >
          Back to quest list
        </Link>
      </div>
    );
  }

  if (view === "edit" && (questsQuery.isLoading || !selectedQuest)) {
    return (
      <div className="rounded-2xl border border-gray-200 bg-white p-8 text-center dark:border-gray-800 dark:bg-white/[0.03]">
        <p
          role={!questsQuery.isLoading ? "alert" : undefined}
          className="text-sm text-gray-600 dark:text-gray-300"
        >
          {questsQuery.isLoading
            ? "Loading quest…"
            : questsQuery.isError
              ? getApiErrorMessage(
                  questsQuery.error,
                  "Couldn't load this quest. Please retry or return to the quest list.",
                )
              : "Quest not found. It may have been removed."}
        </p>
        {!questsQuery.isLoading && (
          <Link
            href="/quest"
            className="text-brand-600 dark:text-brand-400 mt-4 inline-block text-sm font-medium hover:underline"
          >
            Back to quest list
          </Link>
        )}
      </div>
    );
  }

  return (
    <div className="min-w-0 overflow-hidden rounded-2xl border border-gray-200 bg-white dark:border-gray-800 dark:bg-white/[0.03]">
      <div className="border-t border-gray-100 dark:border-gray-800">
        <div data-testid="quest-detail-editor" className="min-w-0 p-4 sm:p-6">
          <QuestEditorHeader model={model} />

          {/*
            Step 1 of the three-step editor. This block used to render
            permanently above the tabs; it is the same JSX, only now shown
            when its step is active. With the flag off the left side of the
            || is always true, so the old layout is unchanged.
          */}
          {(!stepperEnabled || activeDetailTab === "general") && (
            <QuestGeneralStep model={model} />
          )}

          <QuestDetailTabList model={model} />

          <QuestTasksStep model={model} />

          <QuestLeaderboardPanel model={model} />

          <QuestRewardsStep model={model} />

          <QuestStepFooter model={model} />
        </div>
      </div>

      <QuestEditorDialogs model={model} />
    </div>
  );
}
