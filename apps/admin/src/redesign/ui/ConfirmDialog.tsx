"use client";

import { useId, useState, type ChangeEvent, type ReactNode } from "react";

import Button from "./Button";
import Dialog from "./Dialog";
import FormField from "./FormField";
import { KitPresence } from "./MotionRoot";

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
  /**
   * A kit failure drawn in place of `error`. The page mounts it for the
   * whole question, including while there is nothing to report yet.
   */
  failure?: ReactNode;
  /** Called with the trimmed reason ("" when there is no reason field). */
  onConfirm: (reason: string) => void;
  /** Cancel or Escape. The page sets `open` to false. */
  onCancel: () => void;
  /**
   * Where focus goes on close when the opener has left the page, as a menu
   * item does once it has been pressed: the row's More button, else the
   * page's main panel through `focusablePage` (#5710, WCAG 2.4.3). With none,
   * the page places focus itself (Dialog's `returnFocus`).
   */
  returnFocus?: () => HTMLElement | null;
};

const CHECKBOX =
  "accent-ggc-accent mt-px size-4.5 shrink-0 cursor-pointer disabled:cursor-not-allowed";

/**
 * The ConfirmDialog card: a modal question over a dimmed page with the
 * consequence, an optional reason saved to Platform activity, an optional
 * "I checked ..." tick, Cancel, and a button that names the result. It is
 * drawn in the kit Dialog, which holds the shell's rules: focus moves in on
 * open (the reason, else the tick, else Cancel), Tab stays inside, Escape
 * cancels before the page sees it, a focus move behind the dialog comes back
 * (#5309), and focus goes back to the opener on close, else to `returnFocus`.
 *
 * Motion (#5709 M2): inside the frame's loaded MotionRoot it leaves with the
 * Dialog's exit (KitPresence). Focus is back on the opener (else at
 * `returnFocus`) at once, and the leaving dialog is inert and hidden from
 * assistive tech while it fades.
 */
export default function ConfirmDialog(props: ConfirmDialogProps) {
  // Each opening is numbered during render, so one made while the last still
  // fades is a new dialog, never the leaving one again.
  const [seen, setSeen] = useState({ open: props.open, opening: 0 });
  if (seen.open !== props.open) {
    setSeen({
      open: props.open,
      opening: props.open ? seen.opening + 1 : seen.opening,
    });
  }
  // Mounted only while open, so every opening starts with an empty reason and
  // an unticked box.
  return (
    <KitPresence>
      {props.open ? <OpenConfirmDialog key={seen.opening} {...props} /> : null}
    </KitPresence>
  );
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
  failure,
  onConfirm,
  onCancel,
  returnFocus,
}: ConfirmDialogProps) {
  const consequenceId = useId();
  const [reasonText, setReasonText] = useState("");
  const [ticked, setTicked] = useState(false);

  const trimmed = reasonText.trim();
  const reasonMissing = Boolean(reason?.required) && trimmed === "";
  const tickMissing = Boolean(check) && !ticked;
  const blocked = busy || reasonMissing || tickMissing;

  return (
    <Dialog
      title={title}
      describedBy={consequenceId}
      busy={busy}
      onClose={onCancel}
      returnFocus={returnFocus}
      footer={
        <>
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
        </>
      }
    >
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
      {failure != null ? (
        failure
      ) : error ? (
        <p role="alert" className="text-ggc-body text-ggc-danger m-0">
          {error}
        </p>
      ) : null}
    </Dialog>
  );
}
