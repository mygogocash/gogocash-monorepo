"use client";

import { useState } from "react";

import Button from "../ui/Button";
import DetailPanel from "../ui/DetailPanel";
import FormField from "../ui/FormField";
import Notice from "../ui/Notice";
import { parsePrize, prizeCurrency } from "./rankPrizesModel";

export type RankPrizePanelProps = {
  /** `add` is board 1B; `edit` opens a saved prize before the quest starts. */
  mode: "add" | "edit";
  rank: number;
  /** Board 1B's line under the title: "GGQ November 2026 · starts 01/11/2026." */
  questLine: string;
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
  /**
   * The saved prize changed under the open panel (another admin saved, or the
   * ladder renumbered): the box shows the saved prize again and this says so.
   */
  changedNote?: string | null;
  onSave: (amount: number) => void;
  onRemove?: () => void;
  /** Why this rank cannot be removed (it is the only prize). */
  removeOffReason?: string | null;
  onClose: () => void;
};

/** Board 1B's help line; a saved prize in another currency names its own. */
function currencyHelp(unit: string): string {
  return unit === "THB"
    ? "Ranks are paid in the country's money (THB)."
    : `This prize was saved in ${unit}, so it stays in ${unit}.`;
}

/**
 * Boards 1B and 1D: the side panel for one rank. A new prize is typed in THB
 * (decision 1, 27 Oct: no currency box); a saved prize keeps its currency.
 * Either is cut to 2 decimals. The typed prize lives here, so a refusal or a
 * Cancel in the ask-first dialog keeps it, unless the saved prize itself
 * changed under it: then the box shows the saved prize again.
 */
export default function RankPrizePanel({
  mode,
  rank,
  questLine,
  current,
  currency,
  saving,
  error,
  blockedReason = null,
  changedNote = null,
  onSave,
  onRemove,
  removeOffReason = null,
  onClose,
}: RankPrizePanelProps) {
  const savedText = current === undefined ? "" : String(current);
  const [text, setText] = useState(savedText);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const unit = prizeCurrency(currency);
  const saved = `${rank} ${savedText} ${unit}`;
  const [shownSaved, setShownSaved] = useState(saved);
  // The saved prize changed while the panel was open, or the rank to add
  // moved on: what was typed was meant for the old one, so the box starts
  // again from the saved prize (empty for a rank to add).
  if (saved !== shownSaved) {
    setShownSaved(saved);
    setText(savedText);
    setFieldError(null);
  }
  const saveOff = saving || Boolean(blockedReason);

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
      title={mode === "add" ? `Add rank ${rank}` : `Rank ${rank}`}
      meta={
        <span className="text-ggc-body text-ggc-ink-muted">{questLine}</span>
      }
      density="roomy"
      closeLabel={
        mode === "add" ? `Close add rank ${rank}` : `Close rank ${rank}`
      }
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
      {changedNote ? <Notice tone="rule">{changedNote}</Notice> : null}
      <FormField
        label="Prize"
        inputMode="decimal"
        autoComplete="off"
        value={text}
        state={fieldError ? "invalid" : "default"}
        help={fieldError ?? currencyHelp(unit)}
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
