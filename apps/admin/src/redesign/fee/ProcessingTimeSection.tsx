"use client";

import { useState } from "react";

import { withdrawProcessingDaysError } from "@/components/fee/withdrawProcessingDays";
import apiClient from "@/lib/api";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import type { ResponseFee } from "@/types/api";

import FormField from "../ui/FormField";
import Notice from "../ui/Notice";
import TickConfirm from "../ui/TickConfirm";
import FeeSection from "./FeeSection";
import FeeValues from "./FeeValues";
import {
  PROCESSING_DAYS_RULE,
  processingDaysPayload,
  type FeeStructure,
} from "./feeModel";

type ProcessingDays = { from: number; to: number };

type Props = {
  fee: FeeStructure;
  /** The stored range. The page renders this section only when the API carries it. */
  processingDays: ProcessingDays;
  canEdit: boolean;
  editing: boolean;
  editBlockedReason?: string;
  onEdit: () => void;
  onCancel: () => void;
  /** After the server accepted the save: the confirmation and the saved record. */
  onSaved: (message: string, saved: ResponseFee | null) => void;
};

/** The withdrawal processing time (business days), on view and on edit. */
export default function ProcessingTimeSection(props: Props) {
  const { processingDays, canEdit, editing, editBlockedReason, onEdit } = props;
  return (
    <FeeSection
      title="Withdrawal processing time"
      description={
        editing
          ? "Saving changes the range members see when they withdraw."
          : "The business days members are told a withdrawal takes to be paid."
      }
      canEdit={canEdit}
      editing={editing}
      onEdit={onEdit}
      editBlockedReason={editBlockedReason}
    >
      {editing ? (
        <ProcessingTimeEditor {...props} />
      ) : (
        <FeeValues
          items={[
            {
              label: "Processing time",
              value: rangeLabel(processingDays),
              sub: "Members see this range when they withdraw.",
            },
          ]}
        />
      )}
    </FeeSection>
  );
}

function ProcessingTimeEditor({
  fee,
  processingDays,
  onCancel,
  onSaved,
}: Props) {
  const [fromText, setFromText] = useState(() => String(processingDays.from));
  const [toText, setToText] = useState(() => String(processingDays.to));
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  const from = dayCount(fromText);
  const to = dayCount(toText);
  const typed = from !== undefined && to !== undefined ? { from, to } : null;
  // Both fields empty passes the shared rule (it reads "nothing to change"),
  // but here it would leave Save off with no reason, so say what is missing.
  const error =
    withdrawProcessingDaysError(from, to) ??
    (typed ? null : "withdrawal processing days need both from and to");
  // Like the sibling sections, an invalid value is never "changed": the tick
  // and Save stay off, because a TickConfirm press is final until the values
  // change, and a press that sends nothing would freeze the row.
  const changed =
    typed !== null &&
    !error &&
    (typed.from !== processingDays.from || typed.to !== processingDays.to);

  async function save() {
    if (!typed || error || !changed) return;
    setSaving(true);
    setFailure(null);
    try {
      const saved = await apiClient.patchFee(
        fee.id,
        processingDaysPayload(typed.from, typed.to),
      );
      onSaved(
        `You changed the withdrawal processing time to ${rangeLabel(typed)}.`,
        saved && typeof saved === "object" && "_id" in saved ? saved : null,
      );
    } catch (caught) {
      setFailure(
        getApiErrorMessage(caught, "The server did not accept the change."),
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
        <Notice tone="rule">{`The withdrawal processing time was not saved: ${failure}`}</Notice>
      ) : null}
      <div className="grid grid-cols-[repeat(auto-fit,minmax(220px,1fr))] items-start gap-4">
        <FormField
          label="From"
          state={error ? "invalid" : "default"}
          type="number"
          inputMode="numeric"
          min={1}
          max={30}
          value={fromText}
          onChange={(event) => setFromText(event.target.value)}
        />
        <FormField
          label="To"
          state={error ? "invalid" : "default"}
          type="number"
          inputMode="numeric"
          min={2}
          max={30}
          value={toText}
          onChange={(event) => setToText(event.target.value)}
        />
      </div>
      <p className="text-ggc-caption text-ggc-ink-muted m-0">
        {PROCESSING_DAYS_RULE}
      </p>
      {error ? (
        <p role="alert" className="text-ggc-caption text-ggc-danger m-0">
          {error}
        </p>
      ) : null}
      <TickConfirm
        mode="unlocks"
        text={
          typed && !error
            ? `I checked the new processing time: ${rangeLabel(typed)}.`
            : "I checked the new processing time."
        }
        actionLabel={saving ? "Saving…" : "Save processing time"}
        onAction={() => void save()}
        resetKey={`${fromText}|${toText}|${attempt}`}
        onClear={onCancel}
        clearLabel="Cancel"
        disabled={!changed || saving}
      />
    </div>
  );
}

/** The range as the view and the confirm box write it: "3 to 5 business days". */
function rangeLabel({ from, to }: ProcessingDays): string {
  return `${from} to ${to} business days`;
}

/** The typed day count: undefined while the field is empty, NaN for text that is not a number. */
function dayCount(text: string): number | undefined {
  return text.trim() === "" ? undefined : Number(text);
}
