"use client";

import {
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { createPortal } from "react-dom";

import Button from "./Button";
import FormField from "./FormField";

export type ConfirmDialogProps = {
  /** Open draws the dialog over a dimmed page; closed draws nothing. */
  open: boolean;
  /** The question, in sentence case: "Switch off Shopee TH?" */
  title: string;
  /** What happens, in one sentence: "Members stop seeing Shopee TH until it is switched on again." */
  consequence: string;
  /** Names the result: "Switch off Shopee TH". Never "OK", "Yes" or "Confirm". */
  confirmLabel: string;
  /** `danger` for a step that stops or removes something; `primary` otherwise. Default `primary`. Money steps use the inline tick instead. */
  tone?: "primary" | "danger";
  /**
   * Asks why. The words go to `onConfirm`; the page sends them with the action,
   * and the server saves them to Platform activity. `required` keeps the
   * button off until there are words. `label` defaults to "Reason".
   */
  reason?: { required: boolean; label?: string };
  /** An "I checked ..." sentence beside a tick box. The button stays off until it is ticked. */
  check?: string;
  /** The action is running: every control is off, focus rests on the dialog, and Escape does nothing. */
  busy?: boolean;
  /** The server's refusal, shown as it came, above the buttons. */
  error?: string | null;
  /** Called with the trimmed reason ("" when there is no reason field). */
  onConfirm: (reason: string) => void;
  /** Cancel or Escape. The page sets `open` to false. */
  onCancel: () => void;
};

const CHECKBOX =
  "accent-ggc-accent mt-px size-4.5 shrink-0 cursor-pointer disabled:cursor-not-allowed";

/** What Tab can land on inside the dialog, in page order. */
const FOCUSABLE = "textarea, input, button, a[href]";

// Client-only, as the legacy modal is: the server draws nothing here, and the
// first client render draws the dialog.
const subscribeNoop = () => () => {};
const clientSnapshot = () => true;
const serverSnapshot = () => false;

/**
 * The ConfirmDialog card: a modal question over a dimmed page with the
 * consequence, an optional reason saved to Platform activity, an optional
 * "I checked" tick, Cancel, and a button that names the result. Focus moves
 * in on open (the reason, else the tick, else Cancel), Tab stays inside,
 * Escape cancels before the page sees it, and focus goes back to the opener on
 * close. It is drawn at the body, so a transformed page column cannot pull the
 * scrim down.
 */
export default function ConfirmDialog(props: ConfirmDialogProps) {
  const mounted = useSyncExternalStore(
    subscribeNoop,
    clientSnapshot,
    serverSnapshot,
  );
  if (!props.open || !mounted) return null;
  // Mounted only while open, so every opening starts with an empty reason and
  // an unticked box.
  return createPortal(<OpenConfirmDialog {...props} />, document.body);
}

function OpenConfirmDialog({
  title,
  consequence,
  confirmLabel,
  tone = "primary",
  reason,
  check,
  busy = false,
  error,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const titleId = useId();
  const consequenceId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const [reasonText, setReasonText] = useState("");
  const [ticked, setTicked] = useState(false);

  // Opening moves focus to the first control; closing hands it back to
  // whatever opened the dialog.
  useEffect(() => {
    const opener =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    dialogRef.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus();
    return () => {
      if (opener && opener !== document.body && opener.isConnected) {
        opener.focus();
      }
    };
  }, []);

  // Busy turns every control off, so focus rests on the dialog itself.
  useEffect(() => {
    if (busy) dialogRef.current?.focus();
  }, [busy]);

  // Capture phase: this runs before the page's own Escape handlers, such as a
  // side panel behind the dialog. Stopping the event here keeps them shut.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      if (!busy) onCancel();
    }
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [busy, onCancel]);

  const trimmed = reasonText.trim();
  const reasonMissing = Boolean(reason?.required) && trimmed === "";
  const tickMissing = Boolean(check) && !ticked;
  const blocked = busy || reasonMissing || tickMissing;

  // Tab and Shift+Tab wrap inside the dialog. With no control enabled, Tab
  // stays put. From the dialog itself, Tab enters at the near end.
  function onTrapKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key !== "Tab") return;
    const nodes = Array.from(
      dialogRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [],
    ).filter((node) => !(node as HTMLButtonElement).disabled);
    if (nodes.length === 0) {
      event.preventDefault();
      return;
    }
    const first = nodes[0];
    const last = nodes[nodes.length - 1];
    const onDialog = document.activeElement === dialogRef.current;
    if (event.shiftKey && (onDialog || document.activeElement === first)) {
      event.preventDefault();
      last.focus();
    } else if (
      !event.shiftKey &&
      (onDialog || document.activeElement === last)
    ) {
      event.preventDefault();
      first.focus();
    }
  }

  return (
    <div
      // A press on the dimmed page would move focus to the body, from where
      // Tab reaches the page behind. Keep focus where it is.
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) event.preventDefault();
      }}
      className="bg-ggc-ink/55 fixed inset-0 z-50 flex items-center justify-center p-4"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={consequenceId}
        aria-busy={busy || undefined}
        tabIndex={-1}
        onKeyDown={onTrapKeyDown}
        className="rounded-ggc-2xl bg-ggc-surface shadow-ggc-dialog font-ggc flex max-h-full w-full max-w-[520px] flex-col overflow-y-auto outline-none"
      >
        <div className="border-ggc-line border-b px-6 py-4">
          <h2
            id={titleId}
            className="text-ggc-card-title text-ggc-ink m-0 font-bold"
          >
            {title}
          </h2>
        </div>
        <div className="flex flex-col gap-3 px-6 py-4">
          <p id={consequenceId} className="text-ggc-body text-ggc-ink m-0">
            {consequence}
          </p>
          {reason ? (
            <FormField
              as="textarea"
              label={reason.label ?? "Reason"}
              optional={!reason.required}
              help="Saved to Platform activity"
              value={reasonText}
              disabled={busy}
              onChange={(event: ChangeEvent<HTMLTextAreaElement>) =>
                setReasonText(event.target.value)
              }
            />
          ) : null}
          {check ? (
            <label className="flex cursor-pointer items-start gap-2.5">
              <input
                type="checkbox"
                checked={ticked}
                disabled={busy}
                onChange={(event) => setTicked(event.target.checked)}
                className={CHECKBOX}
              />
              <span className="text-ggc-body text-ggc-ink">{check}</span>
            </label>
          ) : null}
          {error ? (
            <p role="alert" className="text-ggc-body text-ggc-danger m-0">
              {error}
            </p>
          ) : null}
        </div>
        <div className="border-ggc-line flex flex-wrap justify-end gap-2 border-t px-6 py-4">
          <Button variant="secondary" disabled={busy} onClick={onCancel}>
            Cancel
          </Button>
          <Button
            variant={tone}
            disabled={blocked}
            onClick={() => {
              if (!blocked) onConfirm(trimmed);
            }}
          >
            {confirmLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}
