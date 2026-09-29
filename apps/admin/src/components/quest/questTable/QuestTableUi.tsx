import type { QuestConfigWarning } from "@/types/quest";

/**
 * Header for a step's panel: what this step is for, and its live status.
 *
 * Each step is its own screen now, so it needs to say what it is. The one-line
 * explanation also carries the rule an operator most needs at that moment —
 * that the campaign window locks once entrants join, for instance — instead of
 * leaving it to be discovered when a save is refused.
 */
type QuestPillTone = "info" | "ok" | "warn";

/**
 * The status tag used across the quest editor.
 *
 * Extracted so the step header and the distribution card share one element
 * rather than two copies of the same class string that drift the first time
 * one of them is touched.
 */
export function QuestStatusPill({
  label,
  tone = "info",
}: {
  label: string;
  tone?: QuestPillTone;
}) {
  const toneClass =
    tone === "ok"
      ? "bg-success-50 text-success-700 dark:bg-success-500/15 dark:text-success-400"
      : tone === "warn"
        ? "bg-warning-50 text-warning-700 dark:bg-warning-500/15 dark:text-warning-400"
        : "bg-brand-50 text-brand-700 dark:bg-brand-500/15 dark:text-brand-300";
  return (
    <span
      className={`rounded-full px-2.5 py-1 text-[11px] font-semibold tracking-wide uppercase ${toneClass}`}
    >
      {label}
    </span>
  );
}

export function QuestStepHeader({
  title,
  blurb,
  pill,
}: {
  title: string;
  blurb: string;
  pill?: { label: string; tone: "info" | "ok" | "warn" } | null;
}) {
  return (
    <div className="mb-6 flex flex-wrap items-start justify-between gap-4 border-b border-gray-100 pb-5 dark:border-gray-800">
      <div className="min-w-0">
        <h5 className="text-base font-semibold text-gray-900 dark:text-white">
          {title}
        </h5>
        <p className="mt-1 max-w-prose text-sm text-gray-500 dark:text-gray-400">
          {blurb}
        </p>
      </div>
      {pill ? <QuestStatusPill label={pill.label} tone={pill.tone} /> : null}
    </div>
  );
}

export function detailTabButtonClass(active: boolean): string {
  return `min-w-[150px] rounded-lg px-4 py-3 text-left text-sm font-semibold transition ${
    active
      ? "bg-white text-gray-900 shadow-theme-xs dark:bg-white/[0.03] dark:text-white"
      : "text-gray-500 hover:bg-white/70 hover:text-gray-900 dark:text-gray-400 dark:hover:bg-gray-800/70 dark:hover:text-white"
  }`;
}

/**
 * One warning, rendered inside the step it is about.
 *
 * These used to share a combined box above the steps. A prize problem
 * announced above the General fields is announced in the wrong room: the
 * operator reads it, then has to work out where to go. The step rail already
 * turns that step amber, so the box was repeating the signal while burying
 * the location.
 */
export function QuestConfigWarningNotice({
  warnings,
  code,
}: {
  warnings: QuestConfigWarning[];
  code: QuestConfigWarning["code"];
}) {
  const warning = warnings.find((entry) => entry.code === code);
  if (!warning) return null;
  return (
    <p
      role="status"
      className="mb-4 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:border-amber-800/60 dark:bg-amber-950/30 dark:text-amber-200"
    >
      {warning.message}
    </p>
  );
}
