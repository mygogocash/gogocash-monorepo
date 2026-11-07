import { FrameIcon } from "../frame/frameIcons";
import Button, { ButtonLink } from "../ui/Button";
import StatusPill from "../ui/StatusPill";
import { DashboardIcon, type DashboardIconName } from "./dashboardIcons";
import {
  taskCountLabel,
  type DashboardTask,
  type TaskKind,
  type TaskTone,
} from "./dashboardModel";

/** A source the admin may read that did not answer, with the API's reason. */
export type TaskSourceFailure = { label: string; message: string };

type Props = {
  tasks: readonly DashboardTask[];
  /** True until every source the admin may read has answered or failed. */
  checking: boolean;
  failures: readonly TaskSourceFailure[];
  /** How many sources failed, and how many the admin may read in all. */
  failedSources: number;
  totalSources: number;
  /** Asks the sources that failed again. */
  onRetry: () => void;
  open: boolean;
  onToggle: () => void;
};

const TILE: Record<TaskTone, string> = {
  warning: "bg-ggc-warning-soft text-ggc-warning",
  info: "bg-ggc-info-soft text-ggc-info",
  neutral: "bg-ggc-subtle text-ggc-ink-muted",
};

const ICON: Record<TaskKind, DashboardIconName> = {
  "withdrawals-over-48h": "clock",
  withdrawals: "money",
  "missing-claims": "search",
  held: "pause",
  "bank-details": "bank",
};

const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ggc-focus";

const CHIP = "rounded-ggc-pill text-ggc-caption px-2 py-0.5 font-medium";

/**
 * "Needs you today" (board option A): one folded line with the task count,
 * Show to open the list and Hide to fold it. A source that failed says so here
 * with its reason, so a missing row never reads as "nothing to do".
 */
export default function NeedsYouToday({
  tasks,
  checking,
  failures,
  failedSources,
  totalSources,
  onRetry,
  open,
  onToggle,
}: Props) {
  const unchecked = failedSources > 0;
  const canOpen = !checking && tasks.length > 0;
  const expanded = canOpen && open;
  const chip = checking ? (
    <span className={`${CHIP} bg-ggc-subtle text-ggc-ink-muted`}>Checking</span>
  ) : tasks.length > 0 ? (
    <span className={`${CHIP} bg-ggc-warning-soft text-ggc-warning`}>
      {taskCountLabel(tasks.length)}
    </span>
  ) : unchecked ? null : (
    <span className={`${CHIP} bg-ggc-accent-soft text-ggc-accent-strong`}>
      Nothing to do
    </span>
  );

  const head = (
    <>
      <span
        aria-hidden="true"
        className="rounded-ggc-lg bg-ggc-warning-soft text-ggc-warning flex h-8 w-8 flex-[0_0_32px] items-center justify-center"
      >
        <DashboardIcon name="alert" strokeWidth={2} />
      </span>
      <span
        id="dashboard-todo-title"
        className="text-ggc-card-title text-ggc-ink font-bold"
      >
        Needs you today
      </span>
      <span className="flex flex-auto flex-wrap items-center gap-2">
        {chip}
        {!checking && unchecked ? (
          <StatusPill
            tone="unknown"
            label={`Could not check ${failedSources} of ${totalSources}`}
          />
        ) : null}
      </span>
    </>
  );

  return (
    <section
      aria-labelledby="dashboard-todo-title"
      aria-busy={checking || undefined}
      className={`rounded-ggc-2xl border-ggc-notice-line bg-ggc-surface flex flex-col border px-6 ${
        expanded ? "pt-5 pb-2" : "py-4"
      }`}
    >
      {/* The accordion pattern: the heading holds the toggle, never the reverse. */}
      <h2 className="text-ggc-body m-0 font-normal">
        {canOpen ? (
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={expanded}
            aria-controls="dashboard-todo-list"
            className={`font-ggc text-ggc-ink flex w-full flex-wrap items-center gap-3 border-0 bg-transparent p-0 text-left ${
              expanded ? "pb-2" : ""
            } ${FOCUS}`}
          >
            {head}
            <span className="text-ggc-body text-ggc-accent flex items-center gap-0.5 font-medium">
              {expanded ? "Hide" : "Show"}
              <span className={expanded ? "rotate-180" : ""}>
                <FrameIcon name="chevronDown" size={16} strokeWidth={2} />
              </span>
            </span>
          </button>
        ) : (
          <span className="flex w-full flex-wrap items-center gap-3">
            {head}
          </span>
        )}
      </h2>

      {failures.length > 0 ? (
        <div className="mt-2 flex flex-wrap items-start gap-x-3 gap-y-2">
          <ul className="m-0 flex min-w-0 flex-[1_1_320px] list-none flex-col gap-0.5 p-0">
            {failures.map((failure) => (
              <li
                key={failure.label}
                role="alert"
                className="text-ggc-caption text-ggc-danger"
              >
                Could not check {failure.label}: {failure.message}
              </li>
            ))}
          </ul>
          <Button
            variant="secondary"
            size="sm"
            onClick={onRetry}
            aria-label="Try again: Needs you today"
          >
            Try again
          </Button>
        </div>
      ) : null}

      {expanded ? (
        <ul
          id="dashboard-todo-list"
          className="m-0 flex list-none flex-col p-0"
        >
          {tasks.map((task) => (
            <li
              key={task.key}
              className="border-ggc-line flex flex-wrap items-center gap-x-4 gap-y-3 border-t py-3.5"
            >
              <span
                aria-hidden="true"
                className={`rounded-ggc-lg flex h-8 w-8 flex-[0_0_32px] items-center justify-center ${TILE[task.tone]}`}
              >
                <DashboardIcon name={ICON[task.key]} />
              </span>
              <span className="flex min-w-0 flex-[1_1_320px] flex-col gap-0.5">
                <span className="text-ggc-body text-ggc-ink font-bold">
                  {task.title}
                </span>
                <span className="text-ggc-caption text-ggc-ink-faint tabular-nums">
                  {task.detail}
                </span>
              </span>
              {task.amount ? (
                <span className="text-ggc-body text-ggc-ink font-bold whitespace-nowrap tabular-nums">
                  {task.amount}
                </span>
              ) : null}
              <ButtonLink
                href={task.action.href}
                variant={task.action.primary ? "primary" : "secondary"}
                size="sm"
                aria-label={`${task.action.label}: ${task.title}`}
              >
                {task.action.label}
              </ButtonLink>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
