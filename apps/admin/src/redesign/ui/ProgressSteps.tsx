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
          step.state === "done"
            ? "✓"
            : step.state === "failed"
              ? "✕"
              : index + 1;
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
