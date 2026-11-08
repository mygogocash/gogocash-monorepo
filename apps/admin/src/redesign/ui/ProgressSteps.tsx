import type { ReactNode } from "react";

import { FrameIcon } from "../frame/frameIcons";

/** The five fixed step titles of a claim, in order. */
export const CLAIM_STEP_TITLES = [
  "Member filed the claim",
  "Partner has the order",
  "Partner approved the order",
  "Partner paid GoGoCash",
  "Member can withdraw",
] as const;

export type StepState = "done" | "current" | "failed" | "todo";

export type ProgressStep = {
  title: string;
  /** One caption fact: a date and time, who submitted it, the answer, or what comes next. */
  sub?: string;
  state: StepState;
};

/** What a screen reader hears after each title. */
const STATE_WORDS: Record<StepState, string> = {
  done: "done",
  current: "next step",
  failed: "rejected",
  todo: "not yet",
};

const DOT: Record<StepState, string> = {
  done: "border-0 bg-ggc-accent text-ggc-on-accent",
  current: "border-2 border-ggc-accent bg-ggc-surface text-ggc-accent",
  failed:
    "border-2 border-ggc-danger-strong bg-ggc-danger-soft text-ggc-danger-strong",
  todo: "border-2 border-ggc-line-strong bg-ggc-surface text-ggc-ink-faint",
};

const TITLE: Record<StepState, string> = {
  done: "font-medium text-ggc-ink",
  current: "font-bold text-ggc-ink",
  failed: "font-bold text-ggc-ink",
  todo: "font-medium text-ggc-ink-muted",
};

type Props = {
  /** Exactly five, in the order of `CLAIM_STEP_TITLES`. The page sets each state. */
  steps: readonly ProgressStep[];
  /** The list's accessible name. */
  label?: string;
};

/**
 * The ProgressSteps card: where one claim stands. Each step has a 24px dot
 * (tick, cross or its number), a 2px connector that is `accent` only between
 * two done steps, and its state in words for screen readers.
 */
export default function ProgressSteps({ steps, label = "Progress" }: Props) {
  return (
    <ol
      aria-label={label}
      className="rounded-ggc-xl border-ggc-line m-0 flex list-none flex-col border px-4 pt-3.5 pb-0.5"
    >
      {steps.map((step, index) => {
        const next = steps[index + 1];
        const mark =
          step.state === "done" ? (
            <FrameIcon name="check" size={14} strokeWidth={2.25} />
          ) : step.state === "failed" ? (
            <FrameIcon name="close" size={14} strokeWidth={2.25} />
          ) : (
            index + 1
          );
        const connector =
          step.state === "done" && next?.state === "done"
            ? "bg-ggc-accent"
            : "bg-ggc-line";
        return (
          <li
            key={step.title}
            className="grid grid-cols-[24px_minmax(0,1fr)] gap-3"
          >
            <span className="flex flex-col items-center">
              <span
                aria-hidden="true"
                className={`rounded-ggc-pill text-ggc-caption flex h-6 w-6 shrink-0 items-center justify-center font-bold ${DOT[step.state]}`}
              >
                {mark}
              </span>
              {next ? (
                <span
                  aria-hidden="true"
                  className={`min-h-2.5 w-0.5 flex-auto ${connector}`}
                />
              ) : null}
            </span>
            <span className="flex min-w-0 flex-col gap-0.5 pt-0.5 pb-3.5">
              <span className={`text-ggc-body ${TITLE[step.state]}`}>
                {step.title}
                <span className="sr-only"> ({STATE_WORDS[step.state]})</span>
              </span>
              {step.sub ? (
                <span className="text-ggc-caption text-ggc-ink-faint tabular-nums">
                  {step.sub}
                </span>
              ) : null}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/** Where one step of a numbered flow stands. */
export type NumberedStepState = "done" | "current" | "todo";

export type NumberedStep = {
  /** The step's name: "Pick partner and month", "Tasks". Unique in the list. */
  title: string;
  /** One caption line under the title. */
  sub?: string;
  state: NumberedStepState;
  /** `down` only: the step's own content, drawn under its title. `across` ignores it. */
  content?: ReactNode;
};

export type NumberedStepsProps = {
  /** In order. The page sets each state. */
  steps: readonly NumberedStep[];
  /** The list's accessible name: "Refresh from partner, steps". */
  label: string;
  /**
   * `down` (default): numbered sections down the page, each with its content
   * (pages 22 and 43). `across`: the steps of a flow in one row above it
   * (page 59, Create brand); the page draws the current step under the row.
   */
  direction?: "down" | "across";
};

/** What a screen reader hears after each title in a numbered flow. */
const NUMBERED_WORDS: Record<NumberedStepState, string> = {
  done: "done",
  current: "current step",
  todo: "not yet",
};

/** `accent` only between two done steps, as in ProgressSteps. */
function connectorColour(step: NumberedStep, next: NumberedStep): string {
  return step.state === "done" && next.state === "done"
    ? "bg-ggc-accent"
    : "bg-ggc-line";
}

/** ProgressSteps' 24px dot: a tick once done, the step's number otherwise. */
function StepDot({
  state,
  number,
}: {
  state: NumberedStepState;
  number: number;
}) {
  return (
    <span
      aria-hidden="true"
      className={`rounded-ggc-pill text-ggc-caption flex h-6 w-6 shrink-0 items-center justify-center font-bold ${DOT[state]}`}
    >
      {state === "done" ? (
        <FrameIcon name="check" size={14} strokeWidth={2.25} />
      ) : (
        number
      )}
    </span>
  );
}

/**
 * The NumberedSteps card: the numbered steps of a flow, in ProgressSteps' look
 * (the same 24px dots, a tick once done, 2px connectors). The current step
 * carries `aria-current="step"`, and every title says its state in words for
 * screen readers. The steps are not links; the page moves between them.
 */
export function NumberedSteps({
  steps,
  label,
  direction = "down",
}: NumberedStepsProps) {
  if (direction === "across") {
    return (
      <ol
        aria-label={label}
        className="m-0 flex list-none items-start gap-3 p-0"
      >
        {steps.map((step, index) => {
          const next = steps[index + 1];
          return (
            <li
              key={step.title}
              aria-current={step.state === "current" ? "step" : undefined}
              className={`flex min-w-0 items-start gap-3 ${next ? "flex-1" : ""}`}
            >
              <StepDot state={step.state} number={index + 1} />
              <span className="flex min-w-0 flex-col gap-0.5 pt-0.5">
                <span className={`text-ggc-body ${TITLE[step.state]}`}>
                  {step.title}
                  <span className="sr-only">
                    {` (${NUMBERED_WORDS[step.state]})`}
                  </span>
                </span>
                {step.sub ? (
                  <span className="text-ggc-caption text-ggc-ink-faint tabular-nums">
                    {step.sub}
                  </span>
                ) : null}
              </span>
              {next ? (
                <span
                  aria-hidden="true"
                  className={`mt-3 h-0.5 min-w-4 flex-1 ${connectorColour(step, next)}`}
                />
              ) : null}
            </li>
          );
        })}
      </ol>
    );
  }
  return (
    <ol aria-label={label} className="m-0 flex list-none flex-col p-0">
      {steps.map((step, index) => {
        const next = steps[index + 1];
        return (
          <li
            key={step.title}
            aria-current={step.state === "current" ? "step" : undefined}
            className="grid grid-cols-[24px_minmax(0,1fr)] gap-3"
          >
            <span className="flex flex-col items-center">
              <StepDot state={step.state} number={index + 1} />
              {next ? (
                <span
                  aria-hidden="true"
                  className={`min-h-2.5 w-0.5 flex-auto ${connectorColour(step, next)}`}
                />
              ) : null}
            </span>
            <div
              className={`flex min-w-0 flex-col gap-3 ${next ? "pb-8" : ""}`}
            >
              <div className="flex min-w-0 flex-col gap-0.5">
                <h2 className={`text-ggc-card-title m-0 ${TITLE[step.state]}`}>
                  {step.title}
                  <span className="sr-only">
                    {` (${NUMBERED_WORDS[step.state]})`}
                  </span>
                </h2>
                {step.sub ? (
                  <p className="text-ggc-caption text-ggc-ink-faint m-0 tabular-nums">
                    {step.sub}
                  </p>
                ) : null}
              </div>
              {step.content}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
