import { FrameIcon } from "../frame/frameIcons";
import Button, { ButtonLink } from "../ui/Button";
import FoldIn from "../ui/FoldIn";
import { TURN } from "../ui/interactiveMotion";
import KeepFocus, { KEEP_FOCUS_TARGET, keepFocusItem } from "../ui/KeepFocus";
import StatusPill from "../ui/StatusPill";
import { DashboardIcon, type DashboardIconName } from "./dashboardIcons";
import {
  taskCountLabel,
  type DashboardTask,
  type TaskKind,
  type TaskTone,
} from "./dashboardModel";

/**
 * A source the admin may read that gave no rows, with the server's words.
 *
 * - `failed`: no answer, or an answer that can read differently next time (a
 *   5xx, a timeout, the bank-details figure the server could not total just
 *   now). It counts as not checked, and Try again asks it again.
 * - `notYet`: the server answered without the figure, as a server from before
 *   #4965 does. It counts as not checked, but no retry can make the figure
 *   appear, so it offers no Try again.
 * - `refused`: the server refused it (a 403, `isRefusal`). Trying again cannot
 *   change a refusal (checklist rule 11), so it offers no Try again, and it is
 *   left out of "Could not check N of M": the source is not the admin's to
 *   read, as one the page's own permission check leaves out is not.
 */
export type TaskSourceFailure = {
  label: string;
  message: string;
  kind: "failed" | "notYet" | "refused";
};

type Props = {
  tasks: readonly DashboardTask[];
  /** True until every source the admin may read has answered or failed once. */
  checking: boolean;
  /**
   * True while a source that failed is read again (Try again, or a visit
   * after a failure), whether or not it still holds rows from an earlier
   * read. The rows the other sources gave stay, and Try again stays on the
   * page, busy, so focus on it stays too.
   */
  rereading: boolean;
  /**
   * The sources whose last read gave no rows, left out while one is read
   * again: its line comes back as a new alert if the read fails again.
   */
  failures: readonly TaskSourceFailure[];
  /** How many sources the admin may read, refused ones left out. */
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

/** "Could not check held conversions: …", or a refusal's "Held conversions: …". */
function failureWords(failure: TaskSourceFailure): string {
  if (failure.kind !== "refused") {
    return `Could not check ${failure.label}: ${failure.message}`;
  }
  const label = failure.label.charAt(0).toUpperCase() + failure.label.slice(1);
  return `${label}: ${failure.message}`;
}

/**
 * "Needs you today" (board option A): one folded line with the task count,
 * Show to open the list and Hide to fold it. A source that failed says so here
 * with its reason, so a missing row never reads as "nothing to do".
 *
 * Focus (checklist rule 8): Try again stays on the page while its read runs,
 * so a retry that fails again keeps focus on it. When it leaves (the retry
 * answered, or came back refused), `KeepFocus` moves focus to the heading,
 * never to the page body.
 */
export default function NeedsYouToday({
  tasks,
  checking,
  rereading,
  failures,
  totalSources,
  onRetry,
  open,
  onToggle,
}: Props) {
  const unchecked = failures.filter((f) => f.kind !== "refused").length;
  const refused = failures.length - unchecked;
  const canRetry = failures.some((f) => f.kind === "failed");
  const busy = checking || rereading;
  const canOpen = !checking && tasks.length > 0;
  const expanded = canOpen && open;
  // Green only when every source the admin may read answered with nothing to
  // do: never while one is still read, failed, lacks its figure or refused.
  const chip = checking ? (
    <span className={`${CHIP} bg-ggc-subtle text-ggc-ink-muted`}>Checking</span>
  ) : tasks.length > 0 ? (
    <span className={`${CHIP} bg-ggc-warning-soft text-ggc-warning`}>
      {taskCountLabel(tasks.length)}
    </span>
  ) : rereading ? (
    <span className={`${CHIP} bg-ggc-subtle text-ggc-ink-muted`}>Checking</span>
  ) : unchecked > 0 || refused > 0 ? null : (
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
        <DashboardIcon name="alert" />
      </span>
      <span
        id="dashboard-todo-title"
        className="text-ggc-card-title text-ggc-ink font-bold"
      >
        Needs you today
      </span>
      <span className="flex flex-auto flex-wrap items-center gap-2">
        {chip}
        {!busy && unchecked > 0 ? (
          <StatusPill
            tone="unknown"
            label={`Could not check ${unchecked} of ${totalSources}`}
          />
        ) : null}
      </span>
    </>
  );

  return (
    <section
      aria-labelledby="dashboard-todo-title"
      aria-busy={busy || undefined}
      className={`rounded-ggc-2xl border-ggc-notice-line bg-ggc-surface flex flex-col border px-6 ${
        expanded ? "pt-5 pb-2" : "py-4"
      }`}
    >
      <KeepFocus className="contents">
        <div className="contents" {...keepFocusItem("heading")}>
          {/* The accordion pattern: the heading holds the toggle, never the
              reverse. It takes focus when Try again leaves (rule 8). */}
          <h2
            tabIndex={-1}
            {...KEEP_FOCUS_TARGET}
            className={`text-ggc-body rounded-ggc-md m-0 font-normal ${FOCUS}`}
          >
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
                  <span
                    className={`inline-flex ${TURN} ${expanded ? "rotate-180" : ""}`}
                  >
                    <FrameIcon name="chevronDown" size={16} />
                  </span>
                </span>
              </button>
            ) : (
              <span className="flex w-full flex-wrap items-center gap-3">
                {head}
              </span>
            )}
          </h2>
        </div>

        {failures.length > 0 || rereading ? (
          <div className="mt-2 flex flex-wrap items-start gap-x-3 gap-y-2">
            <ul className="m-0 flex min-w-0 flex-[1_1_320px] list-none flex-col gap-0.5 p-0">
              {failures.map((failure) => (
                <li
                  key={failure.label}
                  role="alert"
                  className={`text-ggc-caption ${
                    failure.kind === "failed"
                      ? "text-ggc-danger"
                      : "text-ggc-ink-muted"
                  }`}
                >
                  {failureWords(failure)}
                </li>
              ))}
            </ul>
            {canRetry || rereading ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  if (!rereading) onRetry();
                }}
                // Not `disabled`: focus stays on it while it reads.
                aria-disabled={rereading || undefined}
                className="aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
                aria-label="Try again: Needs you today"
              >
                Try again
              </Button>
            ) : null}
          </div>
        ) : null}

        {expanded ? (
          <FoldIn>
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
          </FoldIn>
        ) : null}
      </KeepFocus>
    </section>
  );
}
