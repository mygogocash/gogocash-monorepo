"use client";

import { useState } from "react";

import type { QuestReward } from "@/types/quest";

import Button from "../ui/Button";
import DetailPanel from "../ui/DetailPanel";
import FormField from "../ui/FormField";
import KeyValueList from "../ui/KeyValueList";
import {
  parsePrize,
  prizePool,
  prizeWords,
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
  saving: boolean;
  /** The server's refusal (board 1D). The typed prize stays. */
  error: string | null;
  onSave: (amount: number) => void;
  onRemove?: () => void;
  onClose: () => void;
};

/**
 * Boards 1B and 1D: the side panel for one rank. The prize is typed in THB
 * (decision 1, 27 Oct: no currency box) and cut to 2 decimals. The typed
 * prize lives here, so a refusal or a Cancel in the ask-first dialog keeps it.
 */
export default function RankPrizePanel({
  mode,
  rank,
  prizes,
  current,
  saving,
  error,
  onSave,
  onRemove,
  onClose,
}: RankPrizePanelProps) {
  const [text, setText] = useState(
    current === undefined ? "" : String(current),
  );
  const [fieldError, setFieldError] = useState<string | null>(null);

  const parsed = parsePrize(text);
  const after = prizePool(
    "amount" in parsed
      ? mode === "add"
        ? withAddedRank(prizes, parsed.amount)
        : withPrize(prizes, rank, parsed.amount)
      : prizes,
  );

  function save() {
    const next = parsePrize(text);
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
              disabled={saving}
              onClick={onRemove}
            >
              Remove rank
            </Button>
          ) : null}
          <Button variant="secondary" disabled={saving} onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={saving} onClick={save}>
            {mode === "add" ? "Add rank" : "Save prize"}
          </Button>
        </div>
      }
    >
      <KeyValueList
        parts={[
          {
            items: [
              { label: "Rank", value: String(rank) },
              { label: "Prize pool after", value: prizeWords(after) },
            ],
          },
        ]}
      />
      <FormField
        label="Prize (THB)"
        inputMode="decimal"
        autoComplete="off"
        value={text}
        state={fieldError ? "invalid" : "default"}
        help={
          fieldError ?? "One prize for this rank, in THB. Cut to 2 decimals."
        }
        onChange={(event) => {
          setText(event.target.value);
          if (fieldError) setFieldError(null);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !saving) save();
        }}
      />
      {error ? (
        <p role="alert" className="text-ggc-body text-ggc-danger m-0">
          {error}
        </p>
      ) : null}
    </DetailPanel>
  );
}
