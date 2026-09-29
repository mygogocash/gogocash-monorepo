import { detailTabButtonClass } from "./QuestTableUi";
import { QUEST_DETAIL_TABS } from "./questTableDrafts";
import type { QuestTableModel } from "./useQuestTable";

/** The flag-off tab strip (tasks / winners / rewards). Renders nothing under the stepper. */
export function QuestDetailTabList({ model }: { model: QuestTableModel }) {
  const {
    activeDetailTab,
    effectiveTaskCatalog,
    leaderboardRows,
    rewardDrafts,
    setActiveDetailTab,
    stepperEnabled,
    taskDrafts,
    view,
  } = model;
  if (stepperEnabled) return null;
  return (
    <div
      role="tablist"
      aria-label="Quest campaign management"
      className={`mb-5 grid gap-2 rounded-xl bg-gray-100 p-1 dark:bg-gray-900 ${
        view === "create" ? "sm:grid-cols-2" : "sm:grid-cols-3"
      }`}
    >
      {QUEST_DETAIL_TABS.filter(
        (tab) => view !== "create" || tab.key !== "leaderboard",
      ).map((tab) => {
        const active = activeDetailTab === tab.key;
        const count =
          tab.key === "tasks"
            ? (effectiveTaskCatalog?.effective_task_count ?? taskDrafts.length)
            : tab.key === "leaderboard"
              ? leaderboardRows.length
              : rewardDrafts.length;
        return (
          <button
            key={tab.key}
            id={`quest-detail-tab-${tab.key}`}
            type="button"
            role="tab"
            aria-selected={active}
            aria-controls={`quest-detail-panel-${tab.key}`}
            className={detailTabButtonClass(active)}
            onClick={() => setActiveDetailTab(tab.key)}
          >
            <span className="flex items-center justify-between gap-3">
              <span>{tab.label}</span>
              <span className="rounded-full bg-gray-200 px-2 py-0.5 text-xs text-gray-600 dark:bg-white/[0.03] dark:text-gray-300">
                {count}
              </span>
            </span>
            <span className="mt-1 block text-xs font-normal text-gray-500 dark:text-gray-400">
              {tab.description}
            </span>
          </button>
        );
      })}
    </div>
  );
}
