"use client";

import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type Ref,
} from "react";

import { SIGN_IN_PATH, signInHrefFor } from "@/lib/axios/sessionRedirect";

import Button, { ButtonLink, buttonClasses } from "./Button";
import { CopyButton } from "./IdCopy";
import KeepFocus from "./KeepFocus";
import { ListMotionStyle, SLIDE_IN } from "./listMotion";
import Notice from "./Notice";
import RefusalLine from "./RefusalLine";
import ReportProblem from "./ReportProblem";
import { ReportOutcomeSlot } from "./reportOutcomeSlot";
import {
  describeError,
  type DescribeOptions,
  type ErrorCase,
} from "./errorCases";

/**
 * What a page offers after a failure. The kit shows only what fits the case:
 * a refusal never gets Try again, a conflict gets Reload and not Try again, a
 * missing record gets Back to the list, a write the server says is already
 * saved gets Check and not Try again (`ErrorCase.offersTryAgain`).
 */
export type ErrorActions = {
  /** Try again (a 5xx, no answer, still running, signed out), and the automatic retry after a rate limit or going offline. */
  onRetry?: () => void;
  /** No answer: re-read to see whether it was saved before trying again. */
  onCheck?: () => void;
  /** A conflict: reload what someone else changed, then decide. */
  onReload?: () => void;
  /** A record moved or removed: where its list is. */
  listHref?: string;
};

const subscribeNoop = () => () => {};
const pageSignInHref = () =>
  signInHrefFor(window.location.pathname, window.location.search);
const serverSignInHref = () => SIGN_IN_PATH;

/**
 * Where an expired session signs in again, carrying this page. The server has
 * no page address, so it draws the bare sign-in path and the browser swaps in
 * this page's after hydration, with no mismatch.
 */
function useSignInHref(): string {
  return useSyncExternalStore(subscribeNoop, pageSignInHref, serverSignInHref);
}

/** The kit's focus ring, for a line that takes focus (rule 8). */
const FOCUS_RING =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ggc-focus";

/**
 * The wait a rate limit or going offline ends on its own: the seconds left on
 * the countdown (null when there is none), and one call to `onRetry` when the
 * wait is over. The latest `onRetry` is used, so a parent re-render neither
 * restarts the wait nor calls a stale handler. `ToastStack` runs it for a
 * wait held off screen too.
 */
export function useWaitThenRetry(
  shown: ErrorCase,
  onRetry: (() => void) | undefined,
): number | null {
  const retryRef = useRef(onRetry);
  useEffect(() => {
    retryRef.current = onRetry;
  }, [onRetry]);

  const total =
    shown.kind === "rateLimited" ? (shown.retryAfterSeconds ?? 0) : null;
  const [left, setLeft] = useState(total);

  useEffect(() => {
    if (total === null) return;
    // Counted from the clock, not from ticks: a background tab slows timers.
    const started = Date.now();
    const timer = setInterval(() => {
      const remaining = Math.max(
        0,
        total - Math.floor((Date.now() - started) / 1000),
      );
      setLeft(remaining);
      if (remaining === 0) {
        clearInterval(timer);
        retryRef.current?.();
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [total]);

  useEffect(() => {
    if (shown.kind !== "offline") return;
    const back = () => {
      window.removeEventListener("online", back);
      retryRef.current?.();
    };
    window.addEventListener("online", back);
    return () => window.removeEventListener("online", back);
  }, [shown.kind]);

  return left;
}

/** The class of each part a case draws. */
type Look = { title: string; detail: string; count: string; code: string };

/** A failure that needs a decision: the title in `danger`, never for a refusal. */
const FAILED_LINE: Look = {
  title: "text-ggc-body text-ggc-danger m-0 font-medium",
  detail: "text-ggc-body text-ggc-ink-muted m-0",
  count: "text-ggc-body text-ggc-ink m-0 tabular-nums",
  code: "text-ggc-caption text-ggc-ink-faint font-ggc-mono m-0",
};

/**
 * A wait in the line sits in the amber `Notice`, whose `notice-ink` every part
 * takes, so none sets a colour of its own.
 */
const WAIT_LINE: Look = {
  title: "text-ggc-body m-0 font-bold",
  detail: "text-ggc-body m-0",
  count: "text-ggc-body m-0 tabular-nums",
  code: "text-ggc-caption font-ggc-mono m-0",
};

function lookOf(shown: ErrorCase, place: "line" | "toast"): Look {
  // A refusal reads grey, as `RefusalLine` does: never the danger colour.
  if (shown.kind === "refused") {
    return { ...FAILED_LINE, title: "text-ggc-body text-ggc-ink-muted m-0" };
  }
  if (!shown.needsDecision) {
    return place === "line"
      ? WAIT_LINE
      : { ...FAILED_LINE, title: "text-ggc-body text-ggc-ink m-0 font-bold" };
  }
  return place === "line"
    ? FAILED_LINE
    : { ...FAILED_LINE, title: "text-ggc-body text-ggc-danger m-0 font-bold" };
}

/**
 * The words of one case: the title, the detail or the server's words, the
 * countdown for a rate limit, and the support code underneath. Shared by the
 * inline line and the toast, so a case reads the same in both.
 */
function CaseWords({
  shown,
  left,
  canRetry,
  place,
}: {
  shown: ErrorCase;
  left: number | null;
  canRetry: boolean;
  place: "line" | "toast";
}) {
  const look = lookOf(shown, place);
  const total = shown.retryAfterSeconds ?? 0;
  // Offline promises a retry only when the page gave one.
  const detail =
    shown.kind === "offline" && !canRetry
      ? "Try again when you are back online."
      : shown.detail;
  return (
    <>
      <p className={look.title}>{shown.title}</p>
      {detail ? <p className={look.detail}>{detail}</p> : null}
      {shown.kind === "rateLimited" ? (
        <>
          {/* Read once when it appears; the ticking number is for the eye. */}
          <span className="sr-only">
            {canRetry
              ? `It tries again on its own in ${total} seconds.`
              : `You can try again in ${total} seconds.`}
          </span>
          <p className={look.count} aria-hidden="true">
            {left === 0
              ? canRetry
                ? "Trying again now."
                : "You can try again now."
              : canRetry
                ? `Trying again in ${left} s`
                : `You can try again in ${left} s`}
          </p>
        </>
      ) : null}
      <p className={look.code}>{shown.code}</p>
    </>
  );
}

/**
 * "Ref: <id>" under the support code (#5710 E2): the API's correlation id for
 * the failed request, which support finds on the server's log lines for it,
 * and a 36px copy button, "Copy reference", described by the Ref, that copies
 * exactly the id. Drawn only when the answer carried a valid id
 * (`ErrorCase.requestId`).
 *
 * A live region never reads the id aloud (review round 1, L1): a decision
 * line draws the Ref outside its alert, and inside a toast or a wait line
 * (`live`) its text is hidden from screen readers, which reach it as the copy
 * button's description instead. Copying answers nothing about the failure:
 * it never closes a toast. The id wraps anywhere, so a phone never scrolls
 * sideways.
 */
function RefLine({
  shown,
  place,
  live,
}: {
  shown: ErrorCase;
  place: "line" | "toast";
  /** The row sits inside a live region (a toast, a wait line). */
  live: boolean;
}) {
  const textId = useId();
  const id = shown.requestId;
  if (!id) return null;
  return (
    <div className="flex min-w-0 items-center gap-0.5">
      <p
        id={textId}
        aria-hidden={live ? true : undefined}
        className={`${lookOf(shown, place).code} min-w-0 [overflow-wrap:anywhere]`}
      >
        {`Ref: ${id}`}
      </p>
      <CopyButton
        value={id}
        label="Copy reference"
        describedBy={textId}
        size={36}
      />
    </div>
  );
}

/**
 * The buttons a case offers. `after` runs after each press (a toast closes
 * itself), so the page's handler stays the page's.
 */
function CaseActions({
  shown,
  actions,
  after,
}: {
  shown: ErrorCase;
  actions: ErrorActions;
  after?: () => void;
}) {
  const signInHref = useSignInHref();
  const press = (handler: (() => void) | undefined) => () => {
    handler?.();
    after?.();
  };
  const parts: ReactNode[] = [];
  // Last in the row, where the case allows it (`offersTryAgain`).
  const tryAgain =
    shown.offersTryAgain && actions.onRetry ? (
      <Button
        key="retry"
        variant="secondary"
        size="sm"
        onClick={press(actions.onRetry)}
      >
        Try again
      </Button>
    ) : null;
  switch (shown.kind) {
    case "notFound":
      if (actions.listHref) {
        parts.push(
          <ButtonLink
            key="list"
            href={actions.listHref}
            variant="secondary"
            size="sm"
          >
            Back to the list
          </ButtonLink>,
        );
      }
      break;
    case "conflict":
      if (actions.onReload) {
        parts.push(
          <Button
            key="reload"
            variant="secondary"
            size="sm"
            onClick={press(actions.onReload)}
          >
            Reload
          </Button>,
        );
      }
      break;
    case "noAnswer":
      if (actions.onCheck) {
        parts.push(
          <Button
            key="check"
            variant="secondary"
            size="sm"
            onClick={press(actions.onCheck)}
          >
            Check if it was saved
          </Button>,
        );
      }
      if (tryAgain) parts.push(tryAgain);
      break;
    case "server":
      if (tryAgain) parts.push(tryAgain);
      break;
    case "sessionExpired":
      parts.push(
        <a
          key="signin"
          href={signInHref}
          target="_blank"
          rel="noopener noreferrer"
          className={buttonClasses("secondary", "sm")}
        >
          Sign in<span className="sr-only"> (opens a new tab)</span>
        </a>,
      );
      if (tryAgain) parts.push(tryAgain);
      break;
    // validation: fixed with the page's own button. refused: nothing changes
    // a refusal. rateLimited and offline: the kit retries on its own.
    default:
      break;
  }
  return parts.length > 0 ? (
    <div className="flex flex-wrap items-center gap-2">{parts}</div>
  ) : null;
}

type CaseViewProps = {
  shown: ErrorCase;
  actions: ErrorActions;
  place: "line" | "toast";
  /** Runs after a button press or the automatic retry: a toast closes. */
  after?: () => void;
};

/** A case's words and the wait it ends on its own, which start again when it is drawn anew. */
function CaseWait({ shown, actions, place, after }: CaseViewProps) {
  const left = useWaitThenRetry(
    shown,
    actions.onRetry || after
      ? () => {
          actions.onRetry?.();
          after?.();
        }
      : undefined,
  );
  return (
    <CaseWords
      shown={shown}
      left={left}
      canRetry={Boolean(actions.onRetry)}
      place={place}
    />
  );
}

/**
 * One case, drawn: its words and its buttons, plus the wait a rate limit or
 * going offline ends on its own. `ErrorLine` draws it under the page's
 * action, `ToastStack` inside a toast. A new `round` draws the words as new
 * nodes (read again) and starts the wait again, while the buttons stay, so
 * focus on one of them stays too.
 */
export function ErrorCaseView({
  round = 0,
  ...props
}: CaseViewProps & { round?: number }) {
  return (
    <>
      <CaseWait key={round} {...props} />
      <RefLine shown={props.shown} place={props.place} live />
      <CaseActions
        shown={props.shown}
        actions={props.actions}
        after={props.after}
      />
    </>
  );
}

/**
 * Focus has left the page's controls: it is on the page body; on a control
 * that just turned off (Chromium moves focus off a control that turns off
 * only at its next rendering update); or, given the line's own element
 * (`within`), waiting on the page's main panel or the dialog box that holds
 * the line, where `KeepFocus` puts it when the button that had it went away
 * (a line that cleared while its Try again ran, say). A dialog's box that
 * does not hold the line keeps its focus: a line behind it never takes it.
 */
function focusIsLost(within?: Element | null): boolean {
  if (typeof document === "undefined") return false;
  const active = document.activeElement;
  if (active === null || active === document.body) return true;
  if (!(active instanceof HTMLElement)) return false;
  if (active.matches(":disabled")) return true;
  return (
    within instanceof Element &&
    active !== within &&
    active.contains(within) &&
    active.matches('main, [role="dialog"]')
  );
}

/**
 * A wait the kit ends itself (a rate limit, being offline), in the amber
 * Notice with no role of its own: it sits in `ErrorLine`'s status region,
 * which reads it, or in its focus slot, where taking focus reads it.
 */
function WaitLine({
  error,
  op,
  shown,
  actions,
  takesFocus,
  about,
}: {
  error: unknown;
  op: DescribeOptions["op"];
  shown: ErrorCase;
  actions: ErrorActions;
  takesFocus: boolean;
  about?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (takesFocus) ref.current?.focus();
  }, [takesFocus]);
  return (
    <div
      ref={ref}
      tabIndex={takesFocus ? -1 : undefined}
      className={`rounded-ggc-lg ${FOCUS_RING} ${SLIDE_IN}`}
    >
      <Notice tone="rule">
        <span className="flex flex-col gap-0.5">
          <AboutWords about={about} />
          <ErrorCaseView shown={shown} actions={actions} place="line" />
          <ReportProblem error={error} shown={shown} op={op} />
        </span>
      </Notice>
    </div>
  );
}

/** What failed, read first in the line and not drawn: the page shows where (`ErrorLineProps.about`). */
function AboutWords({ about }: { about?: string }) {
  return about ? <span className="sr-only">{`${about} `}</span> : null;
}

/** A failure that needs a decision: an alert, or the grey refusal line for a 403. */
function DecisionLine({
  error,
  op,
  shown,
  actions,
  onFixField,
  about,
}: {
  error: unknown;
  op: DescribeOptions["op"];
  shown: ErrorCase;
  actions: ErrorActions;
  onFixField?: (field: string) => void;
  about?: string;
}) {
  const messageRef = useRef<HTMLElement>(null);
  const fixRef = useRef(onFixField);
  useEffect(() => {
    fixRef.current = onFixField;
  }, [onFixField]);

  useEffect(() => {
    // Validation: focus goes to the field to fix, when the page draws it.
    if (shown.kind === "validation" && shown.field && fixRef.current) {
      fixRef.current(shown.field);
      return;
    }
    // Otherwise focus moves to the line only when the pressed control is
    // gone or turned off: no focus is taken from a control.
    if (focusIsLost(messageRef.current)) messageRef.current?.focus();
  }, [shown]);

  if (shown.kind === "refused") {
    return (
      <div className="flex flex-col gap-0.5">
        <RefusalLine
          error={error}
          about={about}
          ref={messageRef as Ref<HTMLParagraphElement>}
        />
        <p className="text-ggc-caption text-ggc-ink-faint font-ggc-mono m-0">
          {shown.code}
        </p>
        <RefLine shown={shown} place="line" live={false} />
        <ReportProblem error={error} shown={shown} op={op} />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-col gap-0.5">
        <div
          role="alert"
          tabIndex={-1}
          ref={messageRef as Ref<HTMLDivElement>}
          className={`flex flex-col gap-0.5 ${FOCUS_RING}`}
        >
          <AboutWords about={about} />
          <CaseWords shown={shown} left={null} canRetry={false} place="line" />
        </div>
        <RefLine shown={shown} place="line" live={false} />
      </div>
      <CaseActions shown={shown} actions={actions} />
      <ReportProblem error={error} shown={shown} op={op} />
    </div>
  );
}

export type ErrorLineProps = ErrorActions & {
  /**
   * What the page's own action failed with, as the client rejected it; null
   * draws nothing. Keep the line on the page and pass null when there is no
   * error: never mount it only once there is one, or its status region
   * arrives together with a wait's words and is often not read.
   */
  error: unknown;
  /** Default `write`. A read never says anything about saving. */
  op?: DescribeOptions["op"];
  /** The request key's scope, when the write sent one (`DescribeOptions.scope`). */
  scope?: DescribeOptions["scope"];
  /** The fields the page draws, as the server names them, with their labels: `{ nickname: "Nickname" }`. */
  fields?: DescribeOptions["fields"];
  /** Validation: focus the field the server named. Called with the server's name for it. */
  onFixField?: (field: string) => void;
  /**
   * What failed, as a sentence: "Could not load the withdrawal totals."
   * Read first inside the line's alert, refusal or wait status, and not
   * drawn, since the line sits where that part would be. A page with more
   * than one line, or a block whose title sits outside the line, names each
   * (#5710 review L3).
   */
  about?: string;
};

/**
 * The error kit's inline line (#5710 E1): what the page's own action came back
 * with, drawn where the admin acted. One component for every case of the
 * card's table (`errorCases.ts`): an alert in the danger colour for a failure
 * that needs a decision, the grey `RefusalLine` for a 403, and an amber
 * `Notice` in a status for a wait the kit ends itself. Each shows the support
 * code underneath and only the buttons its case allows, then "Report this
 * problem" (`ReportProblem`, #5710 E3), whose Copy for AI copies a redacted
 * report of this error and sends nothing.
 *
 * Focus: a validation answer focuses the field it names (`onFixField`).
 * Anything else takes focus only when the pressed control is gone or turned
 * off; it never takes focus from a control. When the line goes while focus is
 * on it or its buttons (the page clears the error as its Try again runs, or a
 * focused wait retried on its own), focus moves to the dialog the line sits
 * in, else the page's main panel, never the body (`KeepFocus`, #5710 round
 * 3); the next line that arrives takes it from there.
 *
 * A wait's status region is on the page from the first render
 * (screen-reader-only while empty, never hidden), and the wait line goes
 * inside it with no role of its own: a status drawn together with its words
 * is often not read (docs/agents/LESSONS.md, #5226). So a page keeps
 * `<ErrorLine error={error} />` mounted and passes `error={null}`; it never
 * writes `{error ? <ErrorLine ... /> : null}` or `{error && <ErrorLine ... />}`
 * (`npm run lint:redesign-guards` refuses both). A wait line that takes
 * focus goes into its own slot outside the region instead, so it is read
 * once. A new error object is a new line, so the same failure twice is
 * announced twice.
 */
export default function ErrorLine({
  error,
  op,
  fields,
  scope,
  onFixField,
  about,
  ...actions
}: ErrorLineProps) {
  // A new key for each error object: a new line, a new announcement, a new
  // wait. Its case is read once, as it arrives, and kept: the browser coming
  // back online must not turn "You are offline" into another case before the
  // retry. Whether a wait line takes focus is decided before it is placed, so
  // a line that takes focus never passes through the status region.
  const arrival = (next: unknown, nextKey: number, lost: boolean): Arrival => {
    const read = caseOf(next, { op, fields, scope });
    const wait = read !== null && !read.needsDecision;
    return {
      error: next,
      key: nextKey,
      shown: read,
      focus: wait && lost,
      placed: !wait || lost,
    };
  };
  const [seen, setSeen] = useState<Arrival>(() => arrival(error, 0, false));
  let current = seen;
  if (seen.error !== error) {
    current = arrival(error, seen.key + 1, focusIsLost());
    setSeen(current);
  }
  const { shown, key, focus, placed } = current;
  const waits = shown !== null && !shown.needsDecision;

  // The update that draws the line can also take away the control focus was
  // on: the page hides Save, or turns it off (`disabled={busy}`), while it
  // waits. That is known only once the update is on the page, so a wait whose
  // focus was not already lost is placed here, before paint: in its focus
  // slot when focus is lost now, else in the status region. Focus parked on
  // the box that holds the line counts as lost too, which only the line's own
  // element (its status region) can tell.
  const regionRef = useRef<HTMLDivElement>(null);
  const [outcomeSlot, setOutcomeSlot] = useState<HTMLElement | null>(null);
  const outcomes = useMemo(() => ({ slot: outcomeSlot }), [outcomeSlot]);
  useLayoutEffect(() => {
    if (!waits || placed) return;
    const lost = focusIsLost(regionRef.current);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- focus is only known lost once the update is on the page
    setSeen((now) =>
      now.key === key ? { ...now, focus: lost, placed: true } : now,
    );
  }, [waits, placed, key]);

  const waitLine =
    waits && placed && shown ? (
      <WaitLine
        key={key}
        error={current.error}
        op={op}
        shown={shown}
        actions={actions}
        takesFocus={focus}
        about={about}
      />
    ) : null;
  // `contents`: the box adds no layout of its own, so the parts sit in the
  // page's own column (and its gap) as before.
  return (
    <KeepFocus className="contents">
      {waitLine ? <ListMotionStyle /> : null}
      <div className={waitLine && focus ? undefined : "sr-only"}>
        {focus ? waitLine : null}
      </div>
      <div
        ref={regionRef}
        role="status"
        className={waitLine && !focus ? undefined : "sr-only"}
      >
        <ReportOutcomeSlot.Provider value={outcomes}>
          {focus ? null : waitLine}
        </ReportOutcomeSlot.Provider>
      </div>
      {/* Outside the status: where the wait line's "Report this problem" says its outcome. */}
      {waitLine && !focus ? (
        <div ref={setOutcomeSlot} className="sr-only" />
      ) : null}
      {shown && !waits ? (
        <DecisionLine
          key={key}
          error={error}
          op={op}
          shown={shown}
          actions={actions}
          onFixField={onFixField}
          about={about}
        />
      ) : null}
    </KeepFocus>
  );
}

/**
 * One error as it arrived: its key, its case read once, whether its wait line
 * takes focus, and whether that is decided (`placed`). A wait arriving while
 * focus is already lost is placed at once, in its focus slot; any other wait
 * waits for the layout check, so it never passes through the status region.
 */
type Arrival = {
  error: unknown;
  key: number;
  shown: ErrorCase | null;
  focus: boolean;
  placed: boolean;
};

function caseOf(error: unknown, options: DescribeOptions): ErrorCase | null {
  return error === null || error === undefined
    ? null
    : describeError(error, options);
}
