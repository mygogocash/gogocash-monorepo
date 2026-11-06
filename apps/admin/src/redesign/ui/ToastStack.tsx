"use client";

import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type FocusEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

import { FrameIcon } from "../frame/frameIcons";
import { IconButton } from "./Button";
import { ErrorCaseView, type ErrorActions } from "./ErrorLine";
import { describeError, type ErrorCase, type ErrorOp } from "./errorCases";

/**
 * One toast. `info` is a short message about a background event ("Export
 * ready"); `error` is a failure of one, read by the kit into its case
 * (`errorCases.ts`). The page keeps the list and gives each toast an id: the
 * same id again replaces that toast rather than stacking a copy.
 */
export type StackToast =
  | {
      id: string;
      tone: "info";
      /** Sentence case, past tense: "Export ready". */
      title: string;
      /** One more line: what, by whom, when. */
      text?: string;
    }
  | (ErrorActions & {
      id: string;
      tone: "error";
      /** What the background request failed with, as the client rejected it. */
      error: unknown;
      /** Default `write`. A background refresh is a `read`. */
      op?: ErrorOp;
    });

/** The card's cap: at most 3 toasts on screen at once. */
const MAX_TOASTS = 3;

/** Info toasts close after about 5 seconds (#5710), held while the pointer or focus is inside. */
const INFO_MS = 5000;

/**
 * Room for at most 3: info toasts make it, the oldest first, the newest one
 * too when the other places are all errors. An error is never dropped: a
 * failure may still need a decision, and a wait still has its retry to run.
 * Errors beyond 3 wait in order behind the three on screen.
 */
function trimmed(list: readonly StackToast[]): StackToast[] {
  const out = [...list];
  while (out.length > MAX_TOASTS) {
    const info = out.findIndex((toast) => toast.tone === "info");
    if (info < 0) break;
    out.splice(info, 1);
  }
  return out;
}

/**
 * The list after `next` arrives: a toast with the same id is replaced in
 * place (and announced again), anything else joins the end, and info toasts
 * make room so at most 3 are on screen. Errors are never dropped; a fourth
 * waits behind the three on screen until one is closed.
 */
export function pushToast(
  list: readonly StackToast[],
  next: StackToast,
): StackToast[] {
  const at = list.findIndex((toast) => toast.id === next.id);
  if (at < 0) return trimmed([...list, next]);
  return trimmed(list.map((toast, i) => (i === at ? next : toast)));
}

/** The line under the alerts while errors wait behind the three on screen. */
function waitingWords(count: number): string {
  return count === 1
    ? "1 more message is waiting. Close one to see it."
    : `${count} more messages are waiting. Close one to see the next.`;
}

// Client-only, as the Toast card is: both live regions are drawn on the first
// client render, so they exist before any toast can arrive.
const subscribeNoop = () => () => {};
const clientSnapshot = () => true;
const serverSnapshot = () => false;

/** The box every toast shares: the Toast card's own look. */
const BOX =
  "rounded-ggc-xl border-ggc-line bg-ggc-surface shadow-ggc-dialog font-ggc pointer-events-auto flex items-start gap-3 border py-3.5 pr-2.5 pl-4";

/**
 * Held while the pointer or focus is inside; when neither is, the time left
 * runs out and `onTimeUp` is called once. `ms` null never times out. A new
 * `round` (the toast replaced under its id) starts the full time again.
 */
function useHeldTimer(ms: number | null, round: number, onTimeUp: () => void) {
  const upRef = useRef(onTimeUp);
  useEffect(() => {
    upRef.current = onTimeUp;
  }, [onTimeUp]);
  const left = useRef(ms ?? 0);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const holding = hovered || focused;

  // Before the timer below, so a new round's timer starts from the full time.
  useEffect(() => {
    left.current = ms ?? 0;
  }, [ms, round]);

  useEffect(() => {
    if (ms === null || holding || left.current <= 0) return;
    const started = Date.now();
    const timer = setTimeout(() => {
      left.current = 0;
      upRef.current();
    }, left.current);
    return () => {
      clearTimeout(timer);
      left.current = Math.max(0, left.current - (Date.now() - started));
    };
  }, [ms, holding, round]);

  return {
    onPointerEnter: () => setHovered(true),
    onPointerLeave: () => setHovered(false),
    onFocus: () => setFocused(true),
    onBlur: (event: FocusEvent<HTMLDivElement>) => {
      const next = event.relatedTarget;
      if (!(next instanceof Node) || !event.currentTarget.contains(next)) {
        setFocused(false);
      }
    },
  };
}

function InfoToast({
  toast,
  round,
  onDismiss,
}: {
  toast: Extract<StackToast, { tone: "info" }>;
  round: number;
  onDismiss: () => void;
}) {
  const hold = useHeldTimer(INFO_MS, round, onDismiss);
  return (
    <div data-toast="info" className={BOX} {...hold}>
      <FrameIcon
        name="tickCircle"
        size={20}
        strokeWidth={2}
        className="text-ggc-accent mt-0.5 shrink-0"
      />
      <span key={round} className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-ggc-body text-ggc-ink font-bold">
          {toast.title}
        </span>
        {toast.text ? (
          <span className="text-ggc-caption text-ggc-ink-faint tabular-nums">
            {toast.text}
          </span>
        ) : null}
      </span>
      <IconButton
        label="Close message"
        icon="close"
        size={28}
        onClick={onDismiss}
      />
    </div>
  );
}

function ErrorToast({
  toast,
  shown,
  round,
  onDismiss,
}: {
  toast: Extract<StackToast, { tone: "error" }>;
  shown: ErrorCase;
  round: number;
  onDismiss: () => void;
}) {
  const waits = !shown.needsDecision;
  return (
    <div data-toast={waits ? "wait" : "error"} className={BOX}>
      {waits ? (
        <FrameIcon
          name="clock"
          size={20}
          strokeWidth={2}
          className="text-ggc-notice-ink mt-0.5 shrink-0"
        />
      ) : null}
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <ErrorCaseView
          round={round}
          shown={shown}
          actions={toast}
          place="toast"
          after={onDismiss}
        />
      </span>
      <IconButton
        label="Close message"
        icon="close"
        size={28}
        onClick={onDismiss}
      />
    </div>
  );
}

// Each toast object gets a number when first drawn: a toast replaced by a new
// object with the same id draws its words as new nodes, so they are announced
// again, and its wait or its 5 seconds start again. The box and its buttons
// stay (keyed by id), so focus inside them stays too.
let drawn = 0;
const drawnAs = new WeakMap<object, number>();
function drawNumber(toast: StackToast): number {
  let n = drawnAs.get(toast);
  if (n === undefined) {
    drawn += 1;
    n = drawn;
    drawnAs.set(toast, n);
  }
  return n;
}

/**
 * An error toast's case, read once when the toast object first arrives and
 * kept for its life: the browser coming back online must not turn "You are
 * offline" into another case, or move the toast to the other region, before
 * its retry runs.
 */
const casesOf = new WeakMap<object, ErrorCase>();
function caseOf(toast: Extract<StackToast, { tone: "error" }>): ErrorCase {
  let shown = casesOf.get(toast);
  if (!shown) {
    shown = describeError(toast.error, { op: toast.op });
    casesOf.set(toast, shown);
  }
  return shown;
}

/**
 * The error kit's toasts (#5710 E1): background events, such as an export
 * that finished or a refresh that failed. The page's own action reports with
 * `ErrorLine` instead, where the admin acted.
 *
 * - Two live regions are always in the page, drawn at the body: an alert for
 *   failures that need a decision, which stay until dismissed, and a polite
 *   status for info toasts (gone after about 5 seconds, held while the pointer
 *   or focus is inside) and for waits the kit ends itself (a rate limit retries
 *   when its countdown ends, offline retries when the browser is back), which
 *   then close.
 * - No toast ever takes focus. A button in a toast runs the page's handler
 *   and closes the toast.
 * - At most 3 on screen (`pushToast`): info toasts make room, errors are never
 *   dropped, and errors beyond 3 wait behind the three with a line that says
 *   so. Above the phone dock on a phone, top right under the frame's top bar
 *   on a desktop. No motion, in either colour scheme.
 * - Both regions are `aria-atomic="false"`, so a new toast is read alone, not
 *   with every toast already there.
 */
export default function ToastStack({
  toasts,
  onDismiss,
}: {
  toasts: readonly StackToast[];
  /** Called with a toast's id when it closes; the page removes it. */
  onDismiss: (id: string) => void;
}) {
  const mounted = useSyncExternalStore(
    subscribeNoop,
    clientSnapshot,
    serverSnapshot,
  );
  const dismissRef = useRef(onDismiss);
  useEffect(() => {
    dismissRef.current = onDismiss;
  }, [onDismiss]);

  const urgent: ReactNode[] = [];
  const calm: ReactNode[] = [];
  const list = trimmed(toasts);
  const onScreen = list.slice(0, MAX_TOASTS);
  const waiting = list.length - onScreen.length;
  for (const toast of onScreen) {
    const round = drawNumber(toast);
    const close = () => dismissRef.current(toast.id);
    if (toast.tone === "info") {
      calm.push(
        <InfoToast
          key={toast.id}
          toast={toast}
          round={round}
          onDismiss={close}
        />,
      );
    } else {
      const shown = caseOf(toast);
      (shown.needsDecision ? urgent : calm).push(
        <ErrorToast
          key={toast.id}
          toast={toast}
          shown={shown}
          round={round}
          onDismiss={close}
        />,
      );
    }
  }

  // Phone: above the dock. The frame's dock height when it publishes one on
  // the page root (this stack is drawn at the body, so a variable set on the
  // frame's own box never reaches it), else the classic admin's dock.
  const stack = (
    <div className="pointer-events-none fixed inset-x-4 bottom-[calc(var(--admin-dock-height,calc(4.5rem+env(safe-area-inset-bottom,0px)))+1rem)] z-50 flex flex-col gap-2 lg:inset-x-auto lg:top-20 lg:right-6 lg:bottom-auto lg:w-[420px]">
      <div role="alert" aria-atomic="false" className="flex flex-col gap-2">
        {urgent}
        {waiting > 0 ? (
          <p className="rounded-ggc-xl border-ggc-line bg-ggc-surface font-ggc text-ggc-caption text-ggc-ink-muted shadow-ggc-dialog m-0 border px-4 py-2 tabular-nums">
            {waitingWords(waiting)}
          </p>
        ) : null}
      </div>
      <div role="status" aria-atomic="false" className="flex flex-col gap-2">
        {calm}
      </div>
    </div>
  );

  return mounted ? createPortal(stack, document.body) : null;
}
