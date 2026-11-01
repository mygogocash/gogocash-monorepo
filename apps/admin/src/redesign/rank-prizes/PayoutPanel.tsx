"use client";

import { useState } from "react";

import type { RewardDistributionDraft } from "@/components/quest/questRewardEditor";
import { DEFAULT_REWARD_DELAY_DAYS } from "@/components/quest/questWinnerGate";
import type { QuestRewardDistributionMode } from "@/types/quest";

import { EMPTY_VALUE } from "../format";
import Button from "../ui/Button";
import DetailPanel from "../ui/DetailPanel";
import FormField, { type FormFieldOption } from "../ui/FormField";
import KeyValueList from "../ui/KeyValueList";
import { parseDelayDays, payoutSummary } from "./rankPrizesModel";

export type PayoutPanelProps = {
  endDate: Date | string;
  current: RewardDistributionDraft;
  saving: boolean;
  /** The server's refusal, shown as it came. */
  error: string | null;
  onSave: (next: RewardDistributionDraft) => void;
  onClose: () => void;
};

/**
 * "Edit how prizes are paid": by itself into wallets some days after the end,
 * or by hand. A quest saved to pay the moment it ends keeps that choice until
 * the admin picks another one.
 */
export default function PayoutPanel({
  endDate,
  current,
  saving,
  error,
  onSave,
  onClose,
}: PayoutPanelProps) {
  const [mode, setMode] = useState<QuestRewardDistributionMode>(current.mode);
  const [daysText, setDaysText] = useState(
    String(
      current.mode === "after_days"
        ? current.delayDays
        : DEFAULT_REWARD_DELAY_DAYS,
    ),
  );
  const [fieldError, setFieldError] = useState<string | null>(null);

  const options: FormFieldOption[] = [
    { value: "after_days", label: "By itself into wallets" },
    ...(current.mode === "campaign_end"
      ? [{ value: "campaign_end", label: "By itself when the quest ends" }]
      : []),
    { value: "manual", label: "By hand" },
  ];

  const days = parseDelayDays(daysText);
  const preview =
    mode === "after_days" && "error" in days
      ? { when: EMPTY_VALUE, at: EMPTY_VALUE }
      : payoutSummary(endDate, {
          mode,
          delayDays: "days" in days ? days.days : 0,
        });

  function save() {
    if (mode !== "after_days") {
      onSave({ mode, delayDays: 0 });
      return;
    }
    const next = parseDelayDays(daysText);
    if ("error" in next) {
      setFieldError(next.error);
      return;
    }
    setFieldError(null);
    onSave({ mode, delayDays: next.days });
  }

  return (
    <DetailPanel
      open
      onClose={onClose}
      title="How prizes are paid"
      density="roomy"
      closeLabel="Close how prizes are paid"
      recordId="payout"
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" disabled={saving} onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={saving} onClick={save}>
            Save
          </Button>
        </div>
      }
    >
      <FormField
        as="select"
        label="Paid"
        value={mode}
        options={options}
        onChange={(event) =>
          setMode(event.target.value as QuestRewardDistributionMode)
        }
      />
      {mode === "after_days" ? (
        <FormField
          label="Days after the end"
          inputMode="numeric"
          autoComplete="off"
          value={daysText}
          state={fieldError ? "invalid" : "default"}
          help={
            fieldError ?? "From 1 to 365. The payout runs at 09:00 Bangkok."
          }
          onChange={(event) => {
            setDaysText(event.target.value);
            if (fieldError) setFieldError(null);
          }}
        />
      ) : null}
      <KeyValueList
        parts={[
          {
            items: [
              { label: "When", value: preview.when },
              { label: "Payout time", value: preview.at },
            ],
          },
        ]}
      />
      {error ? (
        <p role="alert" className="text-ggc-body text-ggc-danger m-0">
          {error}
        </p>
      ) : null}
    </DetailPanel>
  );
}
