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
 * At most 3, the newest (last) always kept: the oldest info toast goes first,
 * since an error may still need a decision, then the oldest of the rest.
 */
function capped(list: readonly StackToast[]): StackToast[] {
  const out = [...list];
  while (out.length > MAX_TOASTS) {
    const info = out.findIndex(
      (toast, i) => toast.tone === "info" && i < out.length - 1,
    );
    out.splice(info >= 0 ? info : 0, 1);
  }
  return out;
}

/**
 * The list after `next` arrives: a toast with the same id is replaced in
 * place (and announced again), anything else joins the end, and the list is
 * cut to 3.
 */
export function pushToast(
  list: readonly StackToast[],
  next: StackToast,
): StackToast[] {
  const at = list.findIndex((toast) => toast.id === next.id);
  if (at < 0) return capped([...list, next]);
  return capped(list.map((toast, i) => (i === at ? next : toast)));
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
 * runs out and `onTimeUp` is called once. `ms` null never times out.
 */
function useHeldTimer(ms: number | null, onTimeUp: () => void) {
  const upRef = useRef(onTimeUp);
  useEffect(() => {
    upRef.current = onTimeUp;
  }, [onTimeUp]);
  const left = useRef(ms ?? 0);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const holding = hovered || focused;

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
  }, [ms, holding]);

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
  onDismiss,
}: {
  toast: Extract<StackToast, { tone: "info" }>;
  onDismiss: () => void;
}) {
  const hold = useHeldTimer(INFO_MS, onDismiss);
  return (
    <div data-toast="info" className={BOX} {...hold}>
      <FrameIcon
        name="tickCircle"
        size={20}
        strokeWidth={2}
        className="text-ggc-accent mt-0.5 shrink-0"
      />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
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
  onDismiss,
}: {
  toast: Extract<StackToast, { tone: "error" }>;
  shown: ErrorCase;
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
// object with the same id is drawn as new nodes, so it is announced again and
// its wait starts again, while the box keeps its place in the stack.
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
 * - At most 3 (`pushToast`); above the phone dock on a phone, top right under
 *   the frame's top bar on a desktop. No motion, in either colour scheme.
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
  for (const toast of capped(toasts)) {
    const key = `${toast.id}:${drawNumber(toast)}`;
    const close = () => dismissRef.current(toast.id);
    if (toast.tone === "info") {
      calm.push(<InfoToast key={key} toast={toast} onDismiss={close} />);
    } else {
      const shown = caseOf(toast);
      (shown.needsDecision ? urgent : calm).push(
        <ErrorToast key={key} toast={toast} shown={shown} onDismiss={close} />,
      );
    }
  }

  const stack = (
    <div className="pointer-events-none fixed inset-x-4 bottom-[calc(5.5rem+env(safe-area-inset-bottom,0px))] z-50 flex flex-col gap-2 lg:inset-x-auto lg:top-20 lg:right-6 lg:bottom-auto lg:w-[420px]">
      <div role="alert" className="flex flex-col gap-2">
        {urgent}
      </div>
      <div role="status" className="flex flex-col gap-2">
        {calm}
      </div>
    </div>
  );

  return mounted ? createPortal(stack, document.body) : null;
}
