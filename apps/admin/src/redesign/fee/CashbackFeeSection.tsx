"use client";

import { useState } from "react";

import apiClient from "@/lib/api";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import type { ResponseFee } from "@/types/api";

import { ButtonLink } from "../ui/Button";
import FormField from "../ui/FormField";
import Notice from "../ui/Notice";
import TickConfirm from "../ui/TickConfirm";
import FeeSection from "./FeeSection";
import FeeValues from "./FeeValues";
import {
  PERCENT_RULE,
  cashbackPayload,
  membersExample,
  membersGet,
  percentInputText,
  percentLabel,
  toPercentHundredths,
  type FeeStructure,
} from "./feeModel";

type Props = {
  fee: FeeStructure;
  canEdit: boolean;
  editing: boolean;
  editBlockedReason?: string;
  onEdit: () => void;
  onCancel: () => void;
  /** After the server accepted the save: the confirmation and the saved record. */
  onSaved: (message: string, saved: ResponseFee | null) => void;
};

/** Page 8A/8B: the cashback fee, on view and on edit. */
export default function CashbackFeeSection(props: Props) {
  const { fee, canEdit, editing, editBlockedReason, onEdit } = props;
  const stored = fee.cashbackFee;
  const storedHundredths =
    stored === null ? null : toPercentHundredths(percentInputText(stored));
  const membersShare =
    storedHundredths === null ? "—" : membersGet(storedHundredths);

  return (
    <FeeSection
      title="Cashback fee"
      description={
        editing
          ? "Saving changes every brand's GoGoCash rate at once. A program set to Manual keeps the numbers typed on it."
          : "Applied to all brands and programs"
      }
      canEdit={canEdit}
      editing={editing}
      onEdit={onEdit}
      editBlockedReason={editBlockedReason}
    >
      {editing ? (
        <CashbackEditor {...props} storedHundredths={storedHundredths} />
      ) : (
        <>
          <FeeValues
            items={[
              {
                label: "Cashback fee",
                value: percentLabel(stored),
                sub: "GoGoCash keeps this share of every partner payout.",
              },
              {
                label: "Members get",
                value: membersShare,
                sub: "The GoGoCash rate on every brand card.",
              },
            ]}
          />
          <p className="text-ggc-body text-ggc-ink-muted m-0 flex flex-wrap items-center gap-x-2">
            The referral bonus is set on the Referral program page, not here.
            <ButtonLink
              href="/referral-programme"
              variant="text"
              trailingIcon="chevronRight"
            >
              Open Referral program
            </ButtonLink>
          </p>
        </>
      )}
    </FeeSection>
  );
}

function CashbackEditor({
  fee,
  onCancel,
  onSaved,
  storedHundredths,
}: Props & { storedHundredths: number | null }) {
  const [text, setText] = useState(() =>
    fee.cashbackFee === null ? "" : percentInputText(fee.cashbackFee),
  );
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  const hundredths = toPercentHundredths(text);
  const valid = hundredths !== null;
  const changed = valid && hundredths !== storedHundredths;
  const typed = text.trim() !== "";
  const before = percentLabel(fee.cashbackFee);

  async function save() {
    if (hundredths === null || !changed) return;
    setSaving(true);
    setFailure(null);
    try {
      const saved = await apiClient.patchFee(
        fee.id,
        cashbackPayload(hundredths),
      );
      onSaved(
        `You changed the cashback fee from ${before} to ${feeLabel(hundredths)}. Every brand's GoGoCash rate follows it now.`,
        saved && typeof saved === "object" && "_id" in saved ? saved : null,
      );
    } catch (error) {
      setFailure(
        getApiErrorMessage(error, "The server did not accept the change."),
      );
      // Untick the box so the admin can check again and retry.
      setAttempt((value) => value + 1);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      {failure ? (
        <Notice tone="rule">{`The cashback fee was not saved: ${failure}`}</Notice>
      ) : null}
      <div className="grid grid-cols-[repeat(auto-fit,minmax(240px,1fr))] items-start gap-4">
        <FormField
          label="GoGoCash keeps (%)"
          inputMode="decimal"
          autoComplete="off"
          value={text}
          onChange={(event) => setText(event.target.value)}
          state={typed && !valid ? "invalid" : "default"}
          help={
            typed && !valid
              ? PERCENT_RULE
              : `Saved now: ${before}. ${PERCENT_RULE}.`
          }
        />
        <div className="flex min-w-0 flex-col gap-1.5">
          <span className="text-ggc-body text-ggc-ink font-medium">
            Members get
          </span>
          <span
            className="text-ggc-card-title text-ggc-ink font-bold tabular-nums"
            aria-live="polite"
          >
            {valid ? membersGet(hundredths) : "—"}
          </span>
          <span className="text-ggc-caption text-ggc-ink-muted">
            {valid ? membersExample(hundredths) : ""}
          </span>
        </div>
      </div>
      <TickConfirm
        mode="unlocks"
        text={
          valid
            ? `I checked the new cashback fee: ${feeLabel(hundredths)}. Every brand's GoGoCash rate changes when I save.`
            : "I checked the new cashback fee."
        }
        actionLabel={saving ? "Saving…" : "Save cashback fee"}
        onAction={() => void save()}
        resetKey={`${text}|${attempt}`}
        onClear={onCancel}
        clearLabel="Cancel"
        disabled={!changed || saving}
      />
    </div>
  );
}

function feeLabel(hundredths: number): string {
  return percentLabel(hundredths / 100);
}
