"use client";

import { useId, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import apiClient from "@/lib/api";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import type { FeeRateHistoryEntry } from "@/types/api";

import { formatDateTimeLine } from "../format";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import DateTimeCell from "../ui/DateTimeCell";
import Notice from "../ui/Notice";
import { DEFAULT_PAGE_SIZE } from "../ui/Pager";
import { describeFeeChange, roleLabel } from "./feeModel";

export const FEE_HISTORY_QUERY_KEY = ["admin", "fee-rate-history"] as const;

const COLUMNS: DataTableColumn<FeeRateHistoryEntry>[] = [
  {
    key: "when",
    header: "Date",
    width: "140px",
    cell: (entry) => <DateTimeCell value={entry.occurred_at} />,
  },
  {
    key: "who",
    header: "Changed by",
    width: "160px",
    cell: (entry) => (
      <TextCell sub={roleLabel(entry.actor.role) ?? undefined}>
        {entry.actor.label ?? entry.actor.id ?? "Unknown admin"}
      </TextCell>
    ),
  },
  {
    key: "what",
    header: "What changed",
    width: "minmax(0, 1fr)",
    cell: (entry) => (
      <span className="flex min-w-0 flex-col gap-2">
        {entry.changes.map((change, index) => {
          const { title, detail } = describeFeeChange(change);
          return (
            <TextCell key={index} strong sub={detail}>
              {title}
            </TextCell>
          );
        })}
      </span>
    ),
  },
];

/** Page 8A: every saved fee change, newest first (#3962). */
export default function FeeChangeHistory() {
  const headingId = useId();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const history = useQuery({
    queryKey: [...FEE_HISTORY_QUERY_KEY, page, pageSize],
    queryFn: () => apiClient.getFeeRateHistory({ page, limit: pageSize }),
    placeholderData: (previous) => previous,
  });

  let body;
  if (history.isPending) {
    body = (
      <p className="text-ggc-body text-ggc-ink-muted m-0" aria-busy="true">
        Loading the change history…
      </p>
    );
  } else if (history.isError) {
    body = (
      <Notice tone="rule">
        {`The change history could not be loaded: ${getApiErrorMessage(
          history.error,
          "the server did not answer.",
        )}`}
      </Notice>
    );
  } else if (history.data.total === 0) {
    body = (
      <p className="text-ggc-body text-ggc-ink-muted m-0">
        No fee changes are recorded yet. Every change saved from now on shows
        here, with who made it and when.
      </p>
    );
  } else {
    body = (
      <>
        <DataTable
          title="Change history"
          columns={COLUMNS}
          rows={history.data.data}
          rowKey={(entry) => entry.id}
          minWidth={640}
          stacked={{
            // One admin makes many changes: when tells them apart.
            title: (entry) =>
              `Change on ${formatDateTimeLine(entry.occurred_at)} by ${entry.actor.label ?? entry.actor.id ?? "Unknown admin"}`,
            facts: ["when", "who", "what"],
          }}
          pager={{
            page,
            pageSize,
            total: history.data.total,
            onPageChange: setPage,
            onPageSizeChange: (size) => {
              setPageSize(size);
              setPage(1);
            },
          }}
        />
        <p className="text-ggc-caption text-ggc-ink-faint m-0">
          Recorded with the admin&apos;s name, the date and the time.
        </p>
      </>
    );
  }

  return (
    <section
      aria-labelledby={headingId}
      className="rounded-ggc-xl border-ggc-line bg-ggc-surface flex flex-col gap-4 border px-5 py-5"
    >
      <div className="flex flex-col gap-0.5">
        <h2
          id={headingId}
          className="text-ggc-section-title text-ggc-ink m-0 font-bold"
        >
          Change history
        </h2>
        <p className="text-ggc-body text-ggc-ink-muted m-0">
          Every saved change, newest first.
        </p>
      </div>
      {body}
    </section>
  );
}
