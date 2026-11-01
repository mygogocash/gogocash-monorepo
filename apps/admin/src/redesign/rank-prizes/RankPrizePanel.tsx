"use client";

import { useState } from "react";

import type { QuestReward } from "@/types/quest";

import Button from "../ui/Button";
import DetailPanel from "../ui/DetailPanel";
import FormField from "../ui/FormField";
import KeyValueList from "../ui/KeyValueList";
import Notice from "../ui/Notice";
import {
  parsePrize,
  poolWords,
  prizeCurrency,
  withAddedRank,
  withPrize,
} from "./rankPrizesModel";

export type RankPrizePanelProps = {
  /** `add` is board 1B; `edit` opens a saved prize before the quest starts. */
  mode: "add" | "edit";
  rank: number;
  /** The saved list, to work out the pool after this change. */
  prizes: readonly QuestReward[];
  /** The saved prize, for `edit`. */
  current?: number;
  /**
   * The currency the prize is in: THB for a new rank (decision 1), the saved
   * one for an edit, so a USD prize is never typed or relabelled as THB.
   */
  currency?: string;
  saving: boolean;
  /** The server's refusal (board 1D). The typed prize stays. */
  error: string | null;
  /**
   * Why a save is off right now (the lock read failed, or the quest started
   * or ended while the panel was open). The typed prize stays; Save waits.
   */
  blockedReason?: string | null;
  onSave: (amount: number) => void;
  onRemove?: () => void;
  /** Why this rank cannot be removed (it is the only prize). */
  removeOffReason?: string | null;
  onClose: () => void;
};

/**
 * Boards 1B and 1D: the side panel for one rank. A new prize is typed in THB
 * (decision 1, 27 Oct: no currency box); a saved prize keeps its currency.
 * Either is cut to 2 decimals. The typed prize lives here, so a refusal or a
 * Cancel in the ask-first dialog keeps it.
 */
export default function RankPrizePanel({
  mode,
  rank,
  prizes,
  current,
  currency,
  saving,
  error,
  blockedReason = null,
  onSave,
  onRemove,
  removeOffReason = null,
  onClose,
}: RankPrizePanelProps) {
  const [text, setText] = useState(
    current === undefined ? "" : String(current),
  );
  const [fieldError, setFieldError] = useState<string | null>(null);
  const unit = prizeCurrency(currency);
  const saveOff = saving || Boolean(blockedReason);

  const parsed = parsePrize(text, unit);
  const after = poolWords(
    "amount" in parsed
      ? mode === "add"
        ? withAddedRank(prizes, parsed.amount)
        : withPrize(prizes, rank, parsed.amount)
      : prizes,
  );

  function save() {
    if (saveOff) return;
    const next = parsePrize(text, unit);
    if ("error" in next) {
      setFieldError(next.error);
      return;
    }
    setFieldError(null);
    onSave(next.amount);
  }

  return (
    <DetailPanel
      open
      onClose={onClose}
      title={mode === "add" ? "Add a rank" : `Rank ${rank}`}
      density="roomy"
      closeLabel={mode === "add" ? "Close add a rank" : `Close rank ${rank}`}
      recordId={`${mode}-${rank}`}
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          {mode === "edit" && onRemove ? (
            <Button
              variant="dangerOutline"
              disabled={saveOff || Boolean(removeOffReason)}
              onClick={onRemove}
            >
              Remove rank
            </Button>
          ) : null}
          <Button variant="secondary" disabled={saving} onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={saveOff} onClick={save}>
            {mode === "add" ? "Add rank" : "Save prize"}
          </Button>
        </div>
      }
    >
      {blockedReason ? <Notice tone="rule">{blockedReason}</Notice> : null}
      <KeyValueList
        parts={[
          {
            items: [
              { label: "Rank", value: String(rank) },
              { label: "Prize pool after", value: after },
            ],
          },
        ]}
      />
      <FormField
        label={`Prize (${unit})`}
        inputMode="decimal"
        autoComplete="off"
        value={text}
        state={fieldError ? "invalid" : "default"}
        help={
          fieldError ??
          `One prize for this rank, in ${unit}. Cut to 2 decimals.`
        }
        onChange={(event) => {
          setText(event.target.value);
          if (fieldError) setFieldError(null);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") save();
        }}
      />
      {mode === "edit" && onRemove && removeOffReason ? (
        <p className="text-ggc-caption text-ggc-ink-muted m-0">
          {removeOffReason}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-ggc-body text-ggc-danger m-0">
          {error}
        </p>
      ) : null}
    </DetailPanel>
  );
}
