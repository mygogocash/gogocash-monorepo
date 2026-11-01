import { useMemo } from "react";

import type { PartnerRefreshSummary } from "@/lib/api/moneyOperationsApi";

import { EMPTY_VALUE, formatDateTimeLine } from "../format";
import { FrameIcon } from "../frame/frameIcons";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import Notice from "../ui/Notice";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import SummaryFrames, { type SummaryTotal } from "../ui/SummaryFrames";
import {
  PARTNER_NAME,
  WITHDRAW_WHEN,
  changeRows,
  countWords,
  plural,
  previewFrames,
  quietLine,
  statusWords,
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
    cell: (row) =>
      row.money === null ? (
        // The preview does not send it yet (new rows): greyed, never a guess.
        <StateBlock variant="waiting">
          <TextCell>{EMPTY_VALUE}</TextCell>
        </StateBlock>
      ) : (
        <TextCell>{row.money}</TextCell>
      ),
  },
];

/** "Pending > Approved" as two pills; a row not stored yet as "New". */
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
      <FrameIcon
        name="chevronRight"
        size={14}
        strokeWidth={2}
        className="text-ggc-ink-faint"
      />
      <span className="sr-only"> to </span>
      <StatusPill label={to.label} tone={to.tone} />
    </span>
  );
}

/**
 * Step 2 of page 22 (board 1A): the three frames, the changes table and the
 * one quiet line. Every number is the server's; money is its exact strings.
 */
export default function RefreshPreview({ summary, readAt }: Props) {
  const frames = previewFrames(summary);
  const rows = useMemo(() => changeRows(summary), [summary]);
  const totals: SummaryTotal[] = [
    {
      label: "Will become approved",
      value: countWords(frames.approved),
      unit: plural(frames.approved, "conversion", "conversions"),
      foot:
        frames.approved === 0
          ? "Nothing becomes approved"
          : `Commission ${frames.approvedMoney}; ${WITHDRAW_WHEN}`,
    },
    {
      label: "Other changes",
      value: countWords(frames.other),
      unit: plural(frames.other, "conversion", "conversions"),
      foot: "Rejected or newly found",
    },
    {
      label: "Read from the partner",
      value: countWords(frames.read),
      unit: plural(frames.read, "row", "rows"),
      foot: `Read ${formatDateTimeLine(readAt)}`,
    },
  ];

  return (
    <div className="flex flex-col gap-4">
      <SummaryFrames totals={totals} />
      {summary.truncated ? (
        <Notice tone="rule">
          {`The preview stopped after ${countWords(summary.pages_read)} pages of ${PARTNER_NAME} rows. Applying reads up to ${countWords(summary.bounds.apply_max_pages)} pages.`}
        </Notice>
      ) : null}
      {rows.length > 0 ? (
        <DataTable
          title="Changes"
          columns={COLUMNS}
          rows={rows}
          rowKey={(row) => row.key}
          minWidth={560}
          density="compact"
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
