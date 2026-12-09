"use client";

import Link from "next/link";
import { useState } from "react";

import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import StatusPill from "../ui/StatusPill";

import { DrillBlock } from "./MemberDrill";
import MemberFilters from "./MemberFilters";
import {
  CONVERSION_PERIODS,
  filterConversions,
  type ConversionLine,
} from "./memberWallet";
import { DEFAULT_PAGE_SIZE } from "../ui/Pager";
import StateBlock from "../ui/StateBlock";

const Muted = ({ children }: { children: string }) => (
  <span className="text-ggc-body text-ggc-ink-faint">{children}</span>
);

const COLUMNS: readonly DataTableColumn<ConversionLine>[] = [
  {
    key: "n",
    header: "#",
    width: "36px",
    cell: (row) => <Muted>{row.n}</Muted>,
  },
  {
    key: "id",
    header: "Conversion ID",
    width: "100px",
    cell: (row) =>
      row.id === "—" ? (
        <Muted>{row.id}</Muted>
      ) : (
        <span className="font-ggc-mono text-ggc-id-body text-ggc-ink">
          {row.id}
        </span>
      ),
  },
  {
    key: "offer",
    header: "Offer name",
    width: "minmax(0, 1.6fr)",
    cell: (row) => (
      <TextCell strong sub={row.sub || undefined}>
        {row.offer}
      </TextCell>
    ),
  },
  {
    key: "type",
    header: "Type",
    width: "120px",
    cell: (row) => <StatusPill label={row.type.label} tone={row.type.tone} />,
  },
  {
    key: "status",
    header: "Status",
    width: "100px",
    cell: (row) => (
      <StatusPill label={row.status.label} tone={row.status.tone} />
    ),
  },
  {
    key: "sale",
    header: "Sale amount",
    width: "110px",
    type: "money",
    cell: (row) =>
      row.sale === "—" ? (
        <Muted>{row.sale}</Muted>
      ) : (
        <TextCell>{row.sale}</TextCell>
      ),
  },
  {
    key: "payout",
    header: "Total payout",
    width: "100px",
    type: "money",
    cell: (row) =>
      row.payout === "—" ? (
        <Muted>{row.payout}</Muted>
      ) : (
        <TextCell>{row.payout}</TextCell>
      ),
  },
  {
    key: "ggc",
    header: "GGC earning",
    width: "100px",
    type: "money",
    cell: (row) =>
      row.ggc === "—" ? (
        <Muted>{row.ggc}</Muted>
      ) : (
        <TextCell>{row.ggc}</TextCell>
      ),
  },
  {
    key: "user",
    header: "User earning",
    width: "100px",
    type: "money",
    cell: (row) => <TextCell strong>{row.user}</TextCell>,
  },
  {
    key: "date",
    header: "Date",
    width: "140px",
    cell: (row) => <TextCell sub={row.time || undefined}>{row.date}</TextCell>,
  },
  {
    key: "note",
    header: "Note",
    width: "140px",
    cell: (row) => <Muted>{row.note}</Muted>,
  },
];

// control-ok: the board's 36px head button, 12px each side.
const HEAD_LINK =
  "inline-flex h-9 shrink-0 items-center rounded-ggc-md border border-ggc-line bg-ggc-surface px-3 font-ggc text-ggc-body font-medium text-ggc-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ggc-focus";

const unique = (values: readonly string[]) => [...new Set(values)];

/** The filter the list opens with: every type and status, the last 6 months. */
const START_FILTER = {
  type: "",
  status: "",
  period: "Last 6 months",
  search: "",
};

/** Board 4A's All conversions: filters, the kit's pager, the reward link. */
export default function MemberConversions({
  lines,
  loading,
}: {
  lines: readonly ConversionLine[];
  loading: boolean;
}) {
  const [filter, setFilter] = useState(START_FILTER);
  const filtered =
    filter.type !== START_FILTER.type ||
    filter.status !== START_FILTER.status ||
    filter.period !== START_FILTER.period ||
    filter.search !== START_FILTER.search;
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  // eslint-disable-next-line react-hooks/purity -- the date filter is counted back from the current time
  const shown = filterConversions(lines, filter, new Date());
  const pages = Math.max(1, Math.ceil(shown.length / pageSize));
  const current = Math.min(page, pages);
  const set = (key: keyof typeof filter) => (value: string) => {
    setFilter((was) => ({ ...was, [key]: value }));
    setPage(1);
  };

  return (
    <DrillBlock
      title="All conversions"
      big
      chip={`${lines.length} total`}
      aside={
        <Link href="/reward" className={HEAD_LINK}>
          Give reward or compensation
        </Link>
      }
      desc="Cashback from shopping, quests and invites, plus rewards and compensation from the Rewards and compensation page. A reward's second line is the reason and who gave it."
    >
      <MemberFilters
        searchLabel="Search all conversions"
        placeholder="Conversion ID, offer, order…"
        search={filter.search}
        onSearch={set("search")}
        selects={[
          {
            label: "Type",
            all: "All types",
            value: filter.type,
            options: unique(lines.map((line) => line.type.label)),
            onChange: set("type"),
          },
          {
            label: "Status",
            all: "All statuses",
            value: filter.status,
            options: ["Approved", "Pending", "Rejected"],
            onChange: set("status"),
          },
          {
            label: "Date",
            value: filter.period,
            options: CONVERSION_PERIODS,
            onChange: set("period"),
          },
        ]}
      />
      {loading ? (
        <p className="text-ggc-body text-ggc-ink-muted m-0">Loading…</p>
      ) : shown.length === 0 ? (
        lines.length === 0 ? (
          <p className="text-ggc-body text-ggc-ink-muted m-0">
            No conversions yet.
          </p>
        ) : filtered ? (
          <StateBlock
            variant="empty"
            title="No conversions match these filters."
            onClearFilters={() => {
              setFilter(START_FILTER);
              setPage(1);
            }}
          />
        ) : (
          // Every conversion is older than the window the list opens with:
          // Clear filters would change nothing here (#5812 review M4).
          <StateBlock
            variant="empty"
            title="No conversions in the last 6 months."
            text="Pick a longer period under Date to see older ones."
          />
        )
      ) : (
        <DataTable
          title="All conversions"
          columns={COLUMNS}
          rows={shown.slice((current - 1) * pageSize, current * pageSize)}
          rowKey={(row) => row.key}
          minWidth={1340}
          stacked={{
            title: (row) => `Conversion ${row.n} ${row.offer}`,
            status: "status",
            facts: ["offer", "sale", "user", "date"],
          }}
          pager={{
            page: current,
            pageSize,
            total: shown.length,
            onPageChange: setPage,
            onPageSizeChange: (size) => {
              setPageSize(size);
              setPage(1);
            },
          }}
        />
      )}
    </DrillBlock>
  );
}
