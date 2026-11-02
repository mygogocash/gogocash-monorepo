"use client";

import {
  useEffect,
  useId,
  useRef,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { createPortal } from "react-dom";

import Button, { IconButton } from "../ui/Button";
import FormField from "../ui/FormField";
import {
  PLAN_STATUS_OPTIONS,
  billingOptionsFor,
  type PlanDraft,
  type PlanDraftProblems,
} from "./subscriptionModel";

export type PlanDialogProps = {
  /** "Edit plan: Monthly plan", or "Add a plan". */
  title: string;
  /** "842 active subscribers." under an edit's title. */
  subtitle?: string;
  draft: PlanDraft;
  /** The plan's currency, named under Price. A new plan is THB. */
  currency?: string;
  onDraftChange: (next: PlanDraft) => void;
  /** Shown once Save plan was pressed with a problem; empty otherwise. */
  problems: PlanDraftProblems;
  /** Something differs from the plan as it opened: Save plan turns on. */
  changed: boolean;
  busy: boolean;
  /** The server's refusal, shown as it came. */
  error: string | null;
  onSave: () => void;
  /** Close, Cancel and Escape. */
  onClose: () => void;
};

const FOCUSABLE = "input, select, textarea, button, a[href]";
const subscribeNoop = () => () => {};
const clientSnapshot = () => true;
const serverSnapshot = () => false;

const STATUS_MEANING =
  "Draft = not for sale. Archived = no new subscribers; current ones keep it. A new price applies at each next renewal.";

/**
 * Board 1B (A plan on edit mode): a pop-up over the page with the plan's
 * name, status, billing, price, free trial and grace days. Add a plan opens
 * it empty. Focus moves in on open, Tab stays inside, Escape closes, and
 * focus goes back to the opener.
 *
 * The shell (portal, trap, Escape, focus) is page code until the kit has a
 * general Dialog, as on Terms and Commission.
 */
export default function PlanDialog(props: PlanDialogProps) {
  const mounted = useSyncExternalStore(
    subscribeNoop,
    clientSnapshot,
    serverSnapshot,
  );
  if (!mounted) return null;
  return createPortal(<OpenPlanDialog {...props} />, document.body);
}

function OpenPlanDialog({
  title,
  subtitle,
  draft,
  currency = "THB",
  onDraftChange,
  problems,
  changed,
  busy,
  error,
  onSave,
  onClose,
}: PlanDialogProps) {
  const titleId = useId();
  const statusName = useId();
  const dialogRef = useRef<HTMLDivElement>(null);

  // Opening moves focus to the plan name; closing hands it back.
  useEffect(() => {
    const opener =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const first =
      dialogRef.current?.querySelector<HTMLElement>("input") ??
      dialogRef.current?.querySelector<HTMLElement>(FOCUSABLE);
    first?.focus();
    return () => {
      if (opener && opener !== document.body && opener.isConnected) {
        opener.focus();
      }
    };
  }, []);

  // A save turns every control off: focus rests on the pop-up itself.
  useEffect(() => {
    if (busy) dialogRef.current?.focus();
  }, [busy]);

  // Capture phase: runs before the side panel's own Escape behind it.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      if (!busy) onClose();
    }
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [busy, onClose]);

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

  function set<K extends keyof PlanDraft>(key: K, value: PlanDraft[K]) {
    onDraftChange({ ...draft, [key]: value });
  }

  return (
    <div
      // A press on the dimmed page would move focus behind the dialog.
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
        aria-busy={busy || undefined}
        tabIndex={-1}
        onKeyDown={onTrapKeyDown}
        className="rounded-ggc-2xl bg-ggc-surface shadow-ggc-dialog font-ggc flex max-h-full w-full max-w-[640px] flex-col overflow-y-auto outline-none"
      >
        <div className="border-ggc-line flex items-start gap-3 border-b px-6 py-4">
          <div className="flex min-w-0 flex-auto flex-col gap-1">
            <h2
              id={titleId}
              className="text-ggc-card-title text-ggc-ink m-0 font-bold"
            >
              {title}
            </h2>
            {subtitle ? (
              <p className="text-ggc-body text-ggc-ink-muted m-0">{subtitle}</p>
            ) : null}
          </div>
          <IconButton
            label="Close"
            icon="close"
            disabled={busy}
            onClick={onClose}
          />
        </div>

        <div className="grid grid-cols-1 gap-4 px-6 py-4 sm:grid-cols-2">
          <FormField
            label="Plan name"
            className="sm:col-span-2"
            value={draft.name}
            disabled={busy}
            maxLength={80}
            autoComplete="off"
            state={problems.name ? "invalid" : "default"}
            help={problems.name}
            onChange={(event) => set("name", event.target.value)}
          />

          <fieldset className="m-0 flex min-w-0 flex-col gap-1.5 border-0 p-0 sm:col-span-2">
            <legend className="font-ggc text-ggc-body text-ggc-ink mb-1.5 p-0 font-medium">
              Status
            </legend>
            <div className="flex flex-wrap gap-2">
              {PLAN_STATUS_OPTIONS.map((option) => (
                // control-ok: D1 control-height 36px (h-9), as FormField.
                <label
                  key={option.value}
                  className="rounded-ggc-md border-ggc-line-strong bg-ggc-field text-ggc-body text-ggc-ink flex h-9 cursor-pointer items-center gap-2 border px-3 font-medium"
                >
                  <input
                    type="radio"
                    name={statusName}
                    value={option.value}
                    checked={draft.status === option.value}
                    disabled={busy}
                    onChange={() => set("status", option.value)}
                    className="accent-ggc-accent m-0 size-4 shrink-0"
                  />
                  {option.label}
                </label>
              ))}
            </div>
          </fieldset>

          <FormField
            as="select"
            label="Billing"
            options={billingOptionsFor(draft.billingCycle)}
            value={draft.billingCycle}
            disabled={busy}
            onChange={(event) =>
              set(
                "billingCycle",
                event.target.value as PlanDraft["billingCycle"],
              )
            }
          />
          <FormField
            label="Price"
            inputMode="decimal"
            value={draft.price}
            disabled={busy}
            state={problems.price ? "invalid" : "default"}
            help={problems.price ?? currency}
            onChange={(event) => set("price", event.target.value)}
          />
          <FormField
            label="Free trial"
            inputMode="numeric"
            value={draft.trialDays}
            disabled={busy}
            state={problems.trialDays ? "invalid" : "default"}
            help={problems.trialDays ?? "Days"}
            onChange={(event) => set("trialDays", event.target.value)}
          />
          <FormField
            label="Grace after a failed payment"
            inputMode="numeric"
            value={draft.graceDays}
            disabled={busy}
            state={problems.graceDays ? "invalid" : "default"}
            help={problems.graceDays ?? "Days"}
            onChange={(event) => set("graceDays", event.target.value)}
          />

          <p className="text-ggc-body text-ggc-ink-muted m-0 sm:col-span-2">
            {STATUS_MEANING}
          </p>

          {error ? (
            <p
              role="alert"
              className="text-ggc-body text-ggc-danger m-0 sm:col-span-2"
            >
              {error}
            </p>
          ) : null}
        </div>

        <div className="border-ggc-line flex flex-wrap justify-end gap-2 border-t px-6 py-4">
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={busy || !changed} onClick={onSave}>
            {busy ? "Saving…" : "Save plan"}
          </Button>
        </div>
      </div>
    </div>
  );
}
