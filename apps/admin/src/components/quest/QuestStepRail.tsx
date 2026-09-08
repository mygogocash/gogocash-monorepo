"use client";

import type React from "react";

import type { QuestStepId, QuestStepState } from "./questStepState";

/**
 * The three steps of the quest editor, and the whole setup at a glance.
 *
 * Every step stays clickable whatever its state. The operator asked to be
 * guided rather than blocked, so this rail advertises what is unfinished and
 * never withholds a destination — a disabled button here would silently turn
 * the flow into a wizard.
 *
 * State is carried in the accessible name as well as the colour. An operator
 * who cannot tell amber from green still has to learn that a step is short of
 * its minimum, and "Rewards, needs attention" says so where a swatch does not.
 */
type QuestStepRailProps = {
  steps: QuestStepState[];
  /** Null while a non-step panel (the winner list) is showing, so the rail
   * highlights nothing rather than pointing at a step the operator is not on. */
  activeId: QuestStepId | null;
  /** Rendered inside the group, below the steps, spanning its full width. */
  footer?: React.ReactNode;
  onSelect: (id: QuestStepId) => void;
};

const STEP_NAMES: Record<QuestStepId, string> = {
  general: "General",
  rewards: "Rewards",
  tasks: "Tasks",
};

export default function QuestStepRail({
  steps,
  activeId,
  onSelect,
  footer,
}: QuestStepRailProps) {
  return (
    /*
     * One group, two kinds of thing. The <ol> stays a list of steps so a
     * screen reader still hears "step 2 of 3"; the footer shares the group's
     * grid and gap without joining that list, because the winner button is a
     * result to read rather than a step to complete.
     */
    <div className="mb-6 grid gap-3">
      <ol className="grid list-none grid-cols-1 gap-3 p-0 sm:grid-cols-3">
        {steps.map((step, index) => {
          const isActive = step.id === activeId;
          const isReady = step.status === "ready";
          const stateWord = isReady ? "ready" : "needs attention";

          return (
            <li key={step.id} className="min-w-0">
              <button
                type="button"
                onClick={() => onSelect(step.id)}
                aria-current={isActive ? "step" : undefined}
                aria-label={`Step ${index + 1}, ${STEP_NAMES[step.id]}, ${stateWord}`}
                className={[
                  "flex w-full items-start gap-3 rounded-xl border p-3.5 text-left transition-colors",
                  "focus-visible:ring-brand-500/40 focus-visible:ring-2 focus-visible:outline-none",
                  isActive
                    ? "border-brand-500 bg-brand-50 dark:border-brand-500 dark:bg-brand-500/10"
                    : "hover:border-brand-300 dark:hover:border-brand-700 border-gray-200 bg-white dark:border-gray-800 dark:bg-white/[0.03]",
                ].join(" ")}
              >
                <span
                  aria-hidden="true"
                  className={[
                    "grid h-6 w-6 flex-none place-items-center rounded-full border text-xs font-bold tabular-nums",
                    isActive
                      ? "border-brand-500 bg-brand-500 text-white"
                      : isReady
                        ? "border-success-500 bg-success-500 text-white"
                        : "border-warning-500 bg-warning-500 text-white",
                  ].join(" ")}
                >
                  {index + 1}
                </span>
                <span className="min-w-0">
                  <span className="block text-sm font-semibold text-gray-900 dark:text-white">
                    {STEP_NAMES[step.id]}
                  </span>
                  <span
                    className={[
                      "mt-0.5 block truncate text-xs",
                      isActive
                        ? "text-gray-500 dark:text-gray-400"
                        : isReady
                          ? "text-success-600 dark:text-success-500"
                          : "text-warning-600 dark:text-warning-500",
                    ].join(" ")}
                  >
                    {step.label}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ol>
      {footer}
    </div>
  );
}
