"use client";

import { useId } from "react";

import Button from "../ui/Button";
import Dialog from "../ui/Dialog";
import ErrorLine from "../ui/ErrorLine";
import { focusLabeled } from "../ui/focusLabeled";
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
  /** The save's rejection, or null while it has not failed. */
  failure: unknown;
  onRetry: () => void;
  onReload: () => void;
  onCheck: () => void;
  onSave: () => void;
  /** Close, Cancel and Escape. */
  onClose: () => void;
};

const SAVE_FIELDS: Record<string, string> = {
  name: "Plan name",
  description: "Description",
  billingCycle: "Billing",
  price: "Price",
  trialDays: "Free trial",
  status: "Status",
};

const STATUS_MEANING =
  "Inactive = not offered to new subscribers; current ones keep it. A new price applies at each next renewal.";

/**
 * Board 1B (A plan on edit mode): a pop-up over the page with the plan's
 * name, description, status, billing, price and free trial. Add a plan opens
 * it empty. No grace days: no record stores them (#5286). Drawn in the kit
 * Dialog, 640px wide (#5210), which holds the
 * shell's rules: focus moves to the plan name on open, Tab stays inside,
 * Escape closes (never while it saves), focus rests on the pop-up while it
 * saves, and focus goes back to the opener.
 */
export default function PlanDialog({
  title,
  subtitle,
  draft,
  currency = "THB",
  onDraftChange,
  problems,
  changed,
  busy,
  failure,
  onRetry,
  onReload,
  onCheck,
  onSave,
  onClose,
}: PlanDialogProps) {
  const statusName = useId();

  function set<K extends keyof PlanDraft>(key: K, value: PlanDraft[K]) {
    onDraftChange({ ...draft, [key]: value });
  }

  return (
    <Dialog
      title={title}
      subtitle={subtitle}
      width={640}
      closeLabel="Close"
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={busy || !changed} onClick={onSave}>
            {busy ? "Saving…" : "Save plan"}
          </Button>
        </>
      }
    >
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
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

        {/* The API needs a description on every plan (#5286). */}
        <FormField
          label="Description"
          className="sm:col-span-2"
          value={draft.description}
          disabled={busy}
          maxLength={200}
          autoComplete="off"
          state={problems.description ? "invalid" : "default"}
          help={problems.description}
          onChange={(event) => set("description", event.target.value)}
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
            set("billingCycle", event.target.value as PlanDraft["billingCycle"])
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

        <p className="text-ggc-body text-ggc-ink-muted m-0 sm:col-span-2">
          {STATUS_MEANING}
        </p>

        <div className="sm:col-span-2">
          <ErrorLine
            error={failure}
            op="write"
            about="Could not save this plan."
            fields={SAVE_FIELDS}
            onFixField={(field) => focusLabeled(SAVE_FIELDS[field] ?? field)}
            onRetry={onRetry}
            onReload={onReload}
            onCheck={onCheck}
            listHref="/subscription"
          />
        </div>
      </div>
    </Dialog>
  );
}
