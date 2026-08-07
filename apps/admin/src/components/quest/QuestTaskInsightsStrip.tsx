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
      <span
        className="text-xs text-amber-700 dark:text-amber-300"
        data-testid="quest-task-insights-unavailable"
      >
        Click metrics unavailable
      </span>
    );
  }

  const clicks = insight?.clicks ?? 0;
  const people = insight?.clickPeople ?? 0;

  /*
    Inline spans, not stacked rows: these now sit in a single footnote line
    under the task's wording rather than in a boxed panel of their own. The
    labels stay verbose on purpose — a bare "Clicks" reads as raw taps, and
    these are day-bucketed per person.
  */
  return (
    <span
      className="contents"
      data-testid="quest-task-insights-strip"
      title="Clicks are day-bucketed per person (actor-days), not raw taps. People are distinct actors."
    >
      <span>
        Clicks (per person/day){" "}
        <span className="font-semibold text-gray-700 tabular-nums dark:text-gray-300">
          {clicks.toLocaleString()}
        </span>
      </span>
      <span>
        People{" "}
        <span className="font-semibold text-gray-700 tabular-nums dark:text-gray-300">
          {people.toLocaleString()}
        </span>
      </span>
    </span>
  );
}

export function insightsForTask(
  insights: QuestTaskInsightRow[] | undefined,
  taskKey: string | undefined,
): QuestTaskInsightRow | undefined {
  if (!taskKey || !insights?.length) return undefined;
  return insights.find((row) => row.taskKey === taskKey);
}
