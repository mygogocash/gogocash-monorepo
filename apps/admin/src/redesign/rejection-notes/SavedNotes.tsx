"use client";

import { useState } from "react";

import type {
  AdminV2SavedRejectionNote,
  ConversionRejectionReasonType,
} from "@gogocash/contracts";

import Button from "../ui/Button";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import ReasonTypeSelect from "./ReasonTypeSelect";
import {
  formatCount,
  partnerName,
  quotedNote,
  reasonTypeLabel,
  savedByLine,
  savedNoteText,
  savedNotesCapLine,
} from "./rejectionNotesModel";

type Props = {
  rows: readonly AdminV2SavedRejectionNote[];
  /** Approver with conversion:manage, head office: the type box and Change. */
  canMap: boolean;
  /** The note key being changed right now, if any. */
  savingKey: string | null;
  onChange: (
    row: AdminV2SavedRejectionNote,
    type: ConversionRejectionReasonType,
  ) => void;
};

/**
 * Board 1D, Saved notes: every note that has a type, who saved it and when,
 * and the type box with Change. Change sends the row's note key to today's
 * save, and stays grey until a different type is chosen.
 */
export default function SavedNotes({
  rows,
  canMap,
  savingKey,
  onChange,
}: Props) {
  const [choices, setChoices] = useState<
    Readonly<Record<string, ConversionRejectionReasonType>>
  >({});
  const capLine = savedNotesCapLine(rows.length);

  return (
    <div className="flex flex-col gap-2">
      <DataTable
        title="Saved notes"
        columns={savedNoteColumns({
          canMap,
          savingKey,
          choices,
          onChoose: (row, type) =>
            setChoices((prev) => ({ ...prev, [row.note_key]: type })),
          onChange,
        })}
        rows={rows}
        rowKey={(row) => row.note_key}
        minWidth={canMap ? 960 : 720}
        stacked={{
          title: (row) => `Saved note ${quotedNote(savedNoteText(row))}`,
          // Only the page's h1 is above this list.
          headingLevel: 2,
          facts: canMap
            ? (["note", "saved-by"] as const)
            : (["note", "saved-by", "type"] as const),
          action: canMap ? "type" : undefined,
        }}
        density="list"
      />
      {capLine ? (
        <p className="text-ggc-caption text-ggc-ink-faint m-0">{capLine}</p>
      ) : null}
    </div>
  );
}

/** Also drawn greyed, with no rows, while the server has no saved list. */
export function savedNoteColumns(input: {
  canMap: boolean;
  savingKey: string | null;
  choices: Readonly<Record<string, ConversionRejectionReasonType>>;
  onChoose: (
    row: AdminV2SavedRejectionNote,
    type: ConversionRejectionReasonType,
  ) => void;
  onChange: Props["onChange"];
}): DataTableColumn<AdminV2SavedRejectionNote>[] {
  return [
    {
      key: "note",
      header: "Partner note",
      width: "minmax(0, 1.5fr)",
      cell: (row) => (
        <TextCell
          strong
          sub={`${partnerName(row.source)} · ${formatCount(row.sightings)} ${
            row.sightings === 1 ? "order" : "orders"
          }`}
        >
          {quotedNote(savedNoteText(row))}
        </TextCell>
      ),
    },
    {
      key: "saved-by",
      header: "Saved by",
      width: "minmax(0, 1fr)",
      cell: (row) => <TextCell>{savedByLine(row)}</TextCell>,
    },
    {
      key: "type",
      header: "Reason type",
      width: input.canMap ? "minmax(320px, 1.3fr)" : "minmax(0, 1fr)",
      cell: (row) => {
        if (!input.canMap) {
          return <TextCell>{reasonTypeLabel(row.type)}</TextCell>;
        }
        const note = quotedNote(savedNoteText(row));
        const choice = input.choices[row.note_key] ?? row.type;
        const changed = choice !== row.type;
        const saving = input.savingKey === row.note_key;
        // One change at a time: the other rows' Change is grey until it is answered.
        const waitingOnOther = input.savingKey !== null && !saving;
        return (
          // Below 768px the box has its label above it: Save or Change lines
          // up with the box, not the label.
          <span className="flex w-full min-w-0 items-end gap-2 md:items-start">
            <ReasonTypeSelect
              label={`Reason type for ${note}`}
              value={choice}
              onChange={(type) => input.onChoose(row, type)}
            />
            <Button
              variant="secondary"
              size="sm"
              aria-label={`${saving ? "Saving" : "Change"} the reason type for ${note}`}
              // The saving row is not disabled, so focus stays here for the
              // Could not save pop-up to hand back; a second press is ignored.
              aria-disabled={saving || undefined}
              disabled={!changed || waitingOnOther}
              onClick={() => {
                if (!changed || input.savingKey !== null) return;
                input.onChange(row, choice);
              }}
            >
              {saving ? "Saving…" : "Change"}
            </Button>
          </span>
        );
      },
    },
  ];
}
