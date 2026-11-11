"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import type {
  AdminV2UnmappedRejectionNote,
  ConversionRejectionReasonType,
} from "@gogocash/contracts";

import Button, { ButtonLink } from "../ui/Button";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import FilterBar from "../ui/FilterBar";
import IdCopy from "../ui/IdCopy";
import StateBlock from "../ui/StateBlock";
import SummaryFrames, { type SummaryTotal } from "../ui/SummaryFrames";
import { useAddressView } from "../ui/useAddressView";
import { notesPartnerPatch } from "./rejectionNotesAddress";
import ReasonTypeSelect from "./ReasonTypeSelect";
import {
  REJECTION_NOTES_LIMIT,
  SAVED_NOTES_PATH,
  exampleOrderHref,
  filterWaitingNotes,
  formatCount,
  noteSummary,
  partnerOptions,
  quotedNote,
  waitingOrdersFoot,
  waitingTotals,
} from "./rejectionNotesModel";

type Props = {
  rows: readonly AdminV2UnmappedRejectionNote[];
  /** Approver with conversion:manage, head office: the type box and Save. */
  canMap: boolean;
  /** The note key being saved right now, if any. */
  savingKey: string | null;
  onSave: (
    row: AdminV2UnmappedRejectionNote,
    type: ConversionRejectionReasonType,
  ) => void;
};

/**
 * Board 1A (and 1E when the list is empty): two frames, Partner and search,
 * and the list of notes waiting for a type. Save stays grey until a type is
 * chosen for that row.
 */
export default function WaitingNotes({
  rows,
  canMap,
  savingKey,
  onSave,
}: Props) {
  const address = useAddressView();
  const { replace } = address;
  const partner = address.params.get("partner") ?? "";
  const inboundSearch = address.params.get("search") ?? "";
  const [search, setSearch] = useState(inboundSearch);
  const appliedSearch = useRef(inboundSearch);
  const [choices, setChoices] = useState<
    Readonly<Record<string, ConversionRejectionReasonType>>
  >({});

  const totals = useMemo(() => waitingTotals(rows), [rows]);
  const options = useMemo(() => partnerOptions(rows), [rows]);
  // A partner that left the list (its last note saved) falls back to All.
  const activePartner = options.some((option) => option.value === partner)
    ? partner
    : "";

  // Search words stay out of the address. An inbound `?search=` fills the
  // box and stays until the words themselves change.
  useEffect(() => {
    if (search === appliedSearch.current) return;
    appliedSearch.current = search;
    replace({ search: null });
  }, [search, replace]);

  // A partner the loaded list does not name reads as All and is stripped.
  // This list is already settled: the page draws this board only then.
  useEffect(() => {
    if (partner === "") return;
    if (options.some((option) => option.value === partner)) return;
    replace({ partner: null });
  }, [partner, options, replace]);
  const visible = useMemo(
    () => filterWaitingNotes(rows, { partner: activePartner, search }),
    [rows, activePartner, search],
  );

  if (rows.length === 0) {
    return (
      <StateBlock
        variant="empty"
        title="Nothing waiting"
        text="Every partner note on a rejected order has a reason type."
        action={
          <ButtonLink variant="secondary" href={SAVED_NOTES_PATH}>
            See saved notes
          </ButtonLink>
        }
      />
    );
  }

  const frames: SummaryTotal[] = [
    {
      label: "Notes waiting",
      value: formatCount(totals.notes),
      unit: totals.notes === 1 ? "note" : "notes",
      foot:
        rows.length >= REJECTION_NOTES_LIMIT
          ? `Showing the ${REJECTION_NOTES_LIMIT} most recently seen`
          : "Partner notes no rule could sort",
    },
    {
      label: "Rejected orders behind them",
      value: formatCount(totals.orders),
      unit: totals.orders === 1 ? "order" : "orders",
      foot: waitingOrdersFoot(rows.length),
    },
  ];

  const columns: DataTableColumn<AdminV2UnmappedRejectionNote>[] = [
    {
      key: "note",
      header: "Partner note",
      width: "minmax(0, 1.6fr)",
      cell: (row) => (
        <TextCell strong sub={noteSummary(row)}>
          {quotedNote(row.sample_note)}
        </TextCell>
      ),
    },
    {
      key: "examples",
      header: "Example orders",
      width: "200px",
      cell: (row) =>
        row.example_conversion_ids.length === 0 ? (
          <TextCell>—</TextCell>
        ) : (
          <span className="flex min-w-0 flex-col items-start gap-1">
            {row.example_conversion_ids.map((id) => (
              <span key={id} className="flex items-center gap-2">
                <IdCopy id={String(id)} copyLabel={`Copy order ID ${id}`} />
                <ButtonLink
                  variant="text"
                  href={exampleOrderHref(id)}
                  aria-label={`Open order ${id}`}
                >
                  Open
                </ButtonLink>
              </span>
            ))}
          </span>
        ),
    },
  ];
  if (canMap) {
    columns.push({
      key: "type",
      header: "Reason type",
      width: "minmax(320px, 1.3fr)",
      cell: (row) => {
        const note = quotedNote(row.sample_note);
        const choice = choices[row.note_key] ?? "";
        const saving = savingKey === row.note_key;
        // One save at a time: the other rows' Save is grey until it is answered.
        const waitingOnOther = savingKey !== null && !saving;
        return (
          // Below 768px the box has its label above it: Save or Change lines
          // up with the box, not the label.
          <span className="flex w-full min-w-0 items-end gap-2 md:items-start">
            <ReasonTypeSelect
              label={`Reason type for ${note}`}
              value={choice}
              onChange={(type) =>
                setChoices((prev) => ({ ...prev, [row.note_key]: type }))
              }
            />
            <Button
              variant="primary"
              size="sm"
              aria-label={`${saving ? "Saving" : "Save"} the reason type for ${note}`}
              // The saving row is not disabled, so focus stays here for the
              // Could not save pop-up to hand back; a second press is ignored.
              aria-disabled={saving || undefined}
              disabled={!choice || waitingOnOther}
              onClick={() => {
                if (!choice || savingKey !== null) return;
                onSave(row, choice);
              }}
            >
              {saving ? "Saving…" : "Save"}
            </Button>
          </span>
        );
      },
    });
  }

  return (
    <>
      <SummaryFrames totals={frames} />
      <FilterBar
        searchLabel="Search notes"
        searchPlaceholder="Words in the partner's note"
        searchValue={search}
        onSearchChange={setSearch}
        filters={[
          {
            label: "Partner",
            value: activePartner,
            options,
            onChange: (value) => replace(notesPartnerPatch(value)),
          },
        ]}
      />
      {visible.length === 0 ? (
        <StateBlock
          variant="empty"
          title="No notes match these filters"
          text="Check the spelling, or choose All partners."
          onClearFilters={() => {
            setSearch("");
            replace({ partner: null, search: null });
          }}
        />
      ) : (
        <DataTable
          title="Notes waiting for a reason type"
          columns={columns}
          rows={visible}
          rowKey={(row) => row.note_key}
          minWidth={canMap ? 960 : 640}
          stacked={{
            title: (row) => `Note ${quotedNote(row.sample_note)}`,
            // Only the page's h1 is above this list.
            headingLevel: 2,
            facts: ["note", "examples"],
            action: canMap ? "type" : undefined,
          }}
          density="list"
        />
      )}
    </>
  );
}
