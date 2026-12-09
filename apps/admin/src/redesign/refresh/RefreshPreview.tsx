import { useMemo } from "react";

import type { PartnerRefreshSummary } from "@/lib/api/moneyOperationsApi";

import { EMPTY_VALUE, formatDateTimeLine } from "../format";
import { FrameIcon } from "../frame/frameIcons";
import DataTable, {
  TextCell,
  type DataTableColumn,
  type DataTableStacked,
} from "../ui/DataTable";
import Notice from "../ui/Notice";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import SummaryFrames, { type SummaryTotal } from "../ui/SummaryFrames";
import {
  WITHDRAW_WHEN,
  changeRows,
  countWords,
  heldFoot,
  plural,
  previewCapWords,
  previewFrames,
  quietLine,
  statusWords,
  unknownWords,
  type ChangeRow,
} from "./refreshModel";

type Props = {
  summary: PartnerRefreshSummary;
  /** When the preview answered: "Read 24/10/2026 · 10:42". */
  readAt: Date;
};

const COLUMNS: readonly DataTableColumn<ChangeRow>[] = [
  {
    key: "change",
    header: "Change",
    width: "minmax(0, 1.6fr)",
    cell: (row) => <ChangeCell row={row} />,
  },
  {
    key: "count",
    header: "Conversions",
    width: "minmax(0, 1fr)",
    cell: (row) => <TextCell>{countWords(row.count)}</TextCell>,
  },
  {
    key: "money",
    header: "Commission",
    width: "minmax(0, 1fr)",
    type: "money",
    cell: (row) =>
      row.money === null ? (
        // A server before #5211 PR 3 sends no commission for new rows:
        // greyed, never a guess.
        <StateBlock variant="waiting">
          <TextCell>{EMPTY_VALUE}</TextCell>
        </StateBlock>
      ) : (
        <TextCell>{row.money}</TextCell>
      ),
  },
];

/**
 * Below 768px a change is a card (#5707 S12): headed by the move in words
 * ("Pending to Approved"), with its pill beside the heading and the number of
 * conversions and the commission under it. Read only, so no action.
 */
const CHANGE_STACKED: DataTableStacked<ChangeRow> = {
  title: (row) => {
    const from = statusWords(row.from).label;
    return row.to === null
      ? `${from}, not stored yet`
      : `${from} to ${statusWords(row.to).label}`;
  },
  status: "change",
  facts: ["count", "money"],
};

/**
 * "Pending > Approved" as two pills, and a row not stored yet as "New >
 * Pending" (#5211). An older server sends no status for those: then "New".
 */
function ChangeCell({ row }: { row: ChangeRow }) {
  const from = statusWords(row.from);
  if (row.to === null) {
    return (
      <StatusPill label={from.label} tone={from.tone} sub="Not stored yet" />
    );
  }
  const to = statusWords(row.to);
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      <StatusPill label={from.label} tone={from.tone} />
      <FrameIcon name="chevronRight" size={14} className="text-ggc-ink-faint" />
      <span className="sr-only"> to </span>
      <StatusPill label={to.label} tone={to.tone} sub={row.toNote} />
    </span>
  );
}

/**
 * Step 2 of page 22 (board 1A): the three frames, the changes table and the
 * one quiet line. Every number is the server's; money is its exact strings.
 * A preview that stopped at its page cap gives its counts as the first rows'
 * only, never as what Apply does: the apply reads further.
 */
export default function RefreshPreview({ summary, readAt }: Props) {
  const frames = previewFrames(summary);
  const rows = useMemo(() => changeRows(summary), [summary]);
  const cap = previewCapWords(summary);
  const capped = cap !== null;
  const inRowsRead = capped
    ? `in the first ${countWords(frames.read)} ${plural(frames.read, "row", "rows")}`
    : undefined;
  // Held rows are not in the count, yet the apply can release them as
  // approved: never "Nothing becomes approved" while any are held.
  const held = heldFoot(summary);
  let approvedFoot: string;
  if (frames.approved === 0) {
    approvedFoot =
      held ??
      (capped
        ? "Nothing in those rows becomes approved"
        : "Nothing becomes approved");
  } else {
    // #5211 round 2: approved rows whose commission the server could not read.
    const unknown =
      frames.approvedUnknown > 0
        ? `, ${unknownWords(frames.approvedUnknown)}`
        : "";
    approvedFoot = `Commission ${frames.approvedMoney}${capped ? " in those rows" : ""}${unknown}; ${WITHDRAW_WHEN}${held ? `. ${held}` : ""}`;
  }
  const totals: SummaryTotal[] = [
    {
      label: "Will become approved",
      value: countWords(frames.approved),
      unit: plural(frames.approved, "conversion", "conversions"),
      sub: inRowsRead,
      foot: approvedFoot,
    },
    {
      label: "Other changes",
      value: countWords(frames.other),
      unit: plural(frames.other, "conversion", "conversions"),
      sub: inRowsRead,
      foot:
        frames.takenBack > 0
          ? `Rejected or newly found; ${countWords(frames.takenBack)} taken back from approved`
          : "Rejected or newly found",
    },
    {
      label: "Read from the partner",
      value: countWords(frames.read),
      unit: plural(frames.read, "row", "rows"),
      sub: capped
        ? `the first ${countWords(summary.pages_read)} ${plural(summary.pages_read, "page", "pages")} only`
        : undefined,
      foot: `Read ${formatDateTimeLine(readAt)}`,
    },
  ];

  return (
    <div className="flex flex-col gap-4">
      {/* The answer to a preview: drawn at once, never counted. */}
      <SummaryFrames totals={totals} still />
      {cap ? <Notice tone="rule">{cap}</Notice> : null}
      {rows.length > 0 ? (
        <DataTable
          title={inRowsRead ? `Changes ${inRowsRead}` : "Changes"}
          columns={COLUMNS}
          rows={rows}
          rowKey={(row) => row.key}
          minWidth={560}
          density="compact"
          stacked={CHANGE_STACKED}
        />
      ) : null}
      <QuietLine summary={summary} />
    </div>
  );
}

/** The one quiet line: unchanged, held and skipped rows. Board 1E draws it too. */
export function QuietLine({ summary }: { summary: PartnerRefreshSummary }) {
  return (
    <p className="text-ggc-caption text-ggc-ink-muted m-0 flex flex-wrap gap-x-4 gap-y-1 tabular-nums">
      {quietLine(summary).map((item) => (
        <span key={item}>{item}</span>
      ))}
    </p>
  );
}
