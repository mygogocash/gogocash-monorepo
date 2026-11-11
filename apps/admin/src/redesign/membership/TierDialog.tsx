"use client";

import type { ChangeEvent } from "react";

import { EMPTY_VALUE } from "../format";
import Button from "../ui/Button";
import Dialog from "../ui/Dialog";
import ErrorLine from "../ui/ErrorLine";
import { focusLabeled } from "../ui/focusLabeled";
import FormField from "../ui/FormField";
import Notice from "../ui/Notice";
import StateBlock from "../ui/StateBlock";
import {
  TIER_PRICE_RULE,
  type TierDraft,
  type TierDraftField,
} from "./membershipModel";

const SUPER_ADMIN_RULE = "Only a Super Admin can change prices.";

// Off also refuses a store renewal (customer-entitlement.service.ts).
const ON_OFF_OPTIONS = [
  { value: "on", label: "On: members can buy it in the app" },
  {
    value: "off",
    label: "Off: nobody new can buy it, and store renewals are not applied",
  },
] as const;

type Props = {
  /** Null for Add a tier; the tier's name and member count for Edit. */
  editing: { name: string; members: number | null } | null;
  draft: TierDraft;
  onDraftChange: (next: TierDraft) => void;
  /** Our own checks after Save, by field. */
  errors: Partial<Record<TierDraftField, string>>;
  /** The save's rejection, or null while it has not failed. */
  failure: unknown;
  busy: boolean;
  onRetry: () => void;
  onReload: () => void;
  onCheck: () => void;
  onSave: () => void;
  onClose: () => void;
};

/** The save's body keys, as the API names them, with the label each field wears. */
const SAVE_FIELDS: Record<string, string> = {
  name: "Tier name",
  price: "Price a month",
  cashback_bonus_percent: "Extra cashback",
  is_active: "On or off",
  benefits: "What it gives",
};

const NUMBER = new Intl.NumberFormat("en-US");

function subtitle(editing: Props["editing"]): string {
  if (!editing || editing.members === null) return SUPER_ADMIN_RULE;
  const members =
    editing.members === 1
      ? "1 member is"
      : `${NUMBER.format(editing.members)} members are`;
  return `${members} on this tier. ${SUPER_ADMIN_RULE}`;
}

/**
 * Board 1B, A tier on edit mode, and Add a tier (the same pop-up, empty).
 * The API keeps a tier's name, on or off, benefits, monthly price and extra
 * cashback; the yearly price, the monthly cap and the colour are drawn but
 * have no server field yet, so they show greyed as "Waiting on the server".
 * So does the member count on Edit when the read carries none (the API).
 * Drawn in the kit Dialog, 640px wide, which holds the shell's rules (#5210).
 */
export default function TierDialog({
  editing,
  draft,
  onDraftChange,
  errors,
  failure,
  busy,
  onRetry,
  onReload,
  onCheck,
  onSave,
  onClose,
}: Props) {
  function set<K extends keyof TierDraft>(key: K, value: TierDraft[K]) {
    onDraftChange({ ...draft, [key]: value });
  }

  return (
    <Dialog
      title={editing ? `Edit tier: ${editing.name}` : "Add a tier"}
      subtitle={subtitle(editing)}
      width={640}
      closeLabel="Close"
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={busy} onClick={onSave}>
            Save tier
          </Button>
        </>
      }
    >
      {editing && editing.members === null ? (
        <StateBlock variant="waiting">
          <p className="text-ggc-body text-ggc-ink-muted m-0">
            {`Members on this tier ${EMPTY_VALUE}`}
          </p>
        </StateBlock>
      ) : null}
      <FormField
        label="Tier name"
        value={draft.name}
        disabled={busy}
        state={errors.name ? "invalid" : "default"}
        help={errors.name}
        onChange={(event: ChangeEvent<HTMLInputElement>) =>
          set("name", event.target.value)
        }
      />
      <FormField
        as="select"
        label="On or off"
        options={ON_OFF_OPTIONS}
        value={draft.isOn ? "on" : "off"}
        disabled={busy}
        onChange={(event: ChangeEvent<HTMLSelectElement>) =>
          set("isOn", event.target.value === "on")
        }
      />
      <FormField
        as="textarea"
        label="What it gives"
        optional
        help="Members read this. One benefit a line."
        value={draft.gives}
        disabled={busy}
        onChange={(event: ChangeEvent<HTMLTextAreaElement>) =>
          set("gives", event.target.value)
        }
      />
      <div className="grid items-start gap-4 sm:grid-cols-2">
        <FormField
          label="Price a month"
          inputMode="decimal"
          value={draft.monthlyPrice}
          disabled={busy}
          state={errors.monthlyPrice ? "invalid" : "default"}
          help={errors.monthlyPrice ?? "THB"}
          onChange={(event: ChangeEvent<HTMLInputElement>) =>
            set("monthlyPrice", event.target.value)
          }
        />
        <StateBlock variant="waiting">
          <FormField label="Price a year" value="" help="THB" readOnly />
        </StateBlock>
        <FormField
          label="Extra cashback"
          inputMode="decimal"
          value={draft.cashbackPercent}
          disabled={busy}
          state={errors.cashbackPercent ? "invalid" : "default"}
          help={errors.cashbackPercent ?? "Percent on top of the cashback"}
          onChange={(event: ChangeEvent<HTMLInputElement>) =>
            set("cashbackPercent", event.target.value)
          }
        />
        <StateBlock variant="waiting">
          <FormField label="Monthly cap" value="" help="THB" readOnly />
        </StateBlock>
        <StateBlock variant="waiting">
          <FormField label="Colour" value="" readOnly />
        </StateBlock>
      </div>
      <Notice tone="rule">{TIER_PRICE_RULE}</Notice>
      <ErrorLine
        error={failure}
        op="write"
        about="Could not save this tier."
        fields={SAVE_FIELDS}
        onFixField={(field) => focusLabeled(SAVE_FIELDS[field] ?? field)}
        onRetry={onRetry}
        onReload={onReload}
        onCheck={onCheck}
        listHref="/membership"
      />
    </Dialog>
  );
}
