"use client";

import { useEffect, useRef, type ChangeEvent } from "react";

import { EMPTY_VALUE } from "../format";
import Button from "../ui/Button";
import Dialog from "../ui/Dialog";
import FormField from "../ui/FormField";
import Notice from "../ui/Notice";
import StateBlock from "../ui/StateBlock";
import type { TierDraft, TierDraftField } from "./membershipModel";

// What the server does with a saved price (founder, 2 Nov 2026: the notice
// says what the server does). PUT /admin/membership/tiers/:id sets the tier's
// one `price` in place; a membership keeps only its `tier_id`, so every read
// shows the new price for current members too. No charge reads it: Stripe
// checkout uses configured price IDs, and GoGoPass renewals come from the
// store through RevenueCat.
const PRICE_RULE =
  "A saved price shows at once for everyone on this tier, current members included: the server keeps no price per member. It changes no charge; what members pay is set with the billing provider.";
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
  /** The server's refusal, as it came. */
  serverError: string | null;
  busy: boolean;
  onSave: () => void;
  onClose: () => void;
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
  serverError,
  busy,
  onSave,
  onClose,
}: Props) {
  function set<K extends keyof TierDraft>(key: K, value: TierDraft[K]) {
    onDraftChange({ ...draft, [key]: value });
  }

  // #5535: the server's words take focus when they appear, so a keyboard or
  // screen reader user lands on why the save failed, never on the page body.
  const serverErrorRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (serverError) serverErrorRef.current?.focus();
  }, [serverError]);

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
      <Notice tone="rule">{PRICE_RULE}</Notice>
      {serverError ? (
        <p
          ref={serverErrorRef}
          tabIndex={-1}
          role="alert"
          className="text-ggc-body text-ggc-danger-strong m-0"
        >
          {serverError}
        </p>
      ) : null}
    </Dialog>
  );
}
