import type { QuestTaskInsightRow } from "@/types/quest";

export type QuestTaskInsightsStripProps = {
  insight: QuestTaskInsightRow | undefined;
  /** True when the insights query failed — never gates task economics edits. */
  unavailable: boolean;
};

/**
 * Compact click metrics beside deeplink health.
 * Labels are intentionally verbose: never bare "Clicks".
 */
export function QuestTaskInsightsStrip({
  insight,
  unavailable,
}: QuestTaskInsightsStripProps) {
  if (unavailable) {
    return (
      <div
        className="mt-2 text-xs text-amber-700 dark:text-amber-300"
        data-testid="quest-task-insights-unavailable"
      >
        Click metrics unavailable
      </div>
    );
  }

  const clicks = insight?.clicks ?? 0;
  const people = insight?.clickPeople ?? 0;

  return (
    <div
      className="mt-2 space-y-0.5 text-xs text-gray-500 dark:text-gray-400"
      data-testid="quest-task-insights-strip"
      title="Clicks are day-bucketed per person (actor-days), not raw taps. People are distinct actors."
    >
      <div>Clicks (per person/day): {clicks.toLocaleString()}</div>
      <div>People: {people.toLocaleString()}</div>
    </div>
  );
}

export function insightsForTask(
  insights: QuestTaskInsightRow[] | undefined,
  taskKey: string | undefined,
): QuestTaskInsightRow | undefined {
  if (!taskKey || !insights?.length) return undefined;
  return insights.find((row) => row.taskKey === taskKey);
}
