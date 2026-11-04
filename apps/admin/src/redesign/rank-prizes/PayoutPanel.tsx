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
import Notice from "../ui/Notice";
import {
  PAID_BY_ITSELF,
  parseDelayDays,
  payoutSummary,
  type SavedPayout,
} from "./rankPrizesModel";

export type PayoutPanelProps = {
  /** What the quest saved: its end and its stored payout time. */
  saved: SavedPayout;
  current: RewardDistributionDraft;
  saving: boolean;
  /** The server's refusal, shown as it came. */
  error: string | null;
  /** Why a save is off right now; the choice stays and Save waits. */
  blockedReason?: string | null;
  onSave: (next: RewardDistributionDraft) => void;
  onClose: () => void;
};

/**
 * Board 1A's Edit on "How prizes are paid": by itself into each winner wallet
 * some days after the quest ends, or by hand. A quest saved to pay the moment
 * it ends keeps that choice until the admin picks another one.
 */
export default function PayoutPanel({
  saved,
  current,
  saving,
  error,
  blockedReason = null,
  onSave,
  onClose,
}: PayoutPanelProps) {
  const saveOff = saving || Boolean(blockedReason);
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
    { value: "after_days", label: PAID_BY_ITSELF },
    ...(current.mode === "campaign_end"
      ? [{ value: "campaign_end", label: "By itself when the quest ends" }]
      : []),
    { value: "manual", label: "By hand" },
  ];

  const days = parseDelayDays(daysText);
  const preview =
    mode === "after_days" && "error" in days
      ? { when: EMPTY_VALUE, at: EMPTY_VALUE }
      : payoutSummary(saved, {
          mode,
          delayDays: "days" in days ? days.days : 0,
        });

  function save() {
    if (saveOff) return;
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
          <Button disabled={saveOff} onClick={save}>
            Save
          </Button>
        </div>
      }
    >
      {blockedReason ? <Notice tone="rule">{blockedReason}</Notice> : null}
      <FormField
        as="select"
        label="Who pays"
        value={mode}
        options={options}
        onChange={(event) =>
          setMode(event.target.value as QuestRewardDistributionMode)
        }
      />
      {mode === "after_days" ? (
        <FormField
          label="Days after the quest ends"
          inputMode="numeric"
          autoComplete="off"
          value={daysText}
          state={fieldError ? "invalid" : "default"}
          help={
            fieldError ??
            "From 1 to 365. Paid at the quest's end time, that many days after it ends."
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
