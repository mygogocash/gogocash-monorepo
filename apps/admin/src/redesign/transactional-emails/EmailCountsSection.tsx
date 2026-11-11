"use client";

import { useQuery } from "@tanstack/react-query";
import { useMemo, type ReactNode } from "react";
import {
  ADMIN_V2_EMAIL_COUNTS_INDEX_NOT_READY_CODE,
  type AdminV2EmailCatalogEvent,
  type AdminV2EmailCountChannel,
} from "@gogocash/contracts";

import { getEmailCounts } from "@/lib/api/adminEmailCountsApi";
import { retryOnlyTransient } from "@/lib/query/queryClient";

import DataTable, { type DataTableColumn } from "../ui/DataTable";
import DateTimeCell from "../ui/DateTimeCell";
import ErrorLine from "../ui/ErrorLine";
import StateBlock from "../ui/StateBlock";
import {
  CHANNEL_WORDS,
  SKIP_REASONS,
  cellWords,
  countTable,
  countWord,
  skipsNote,
  windowWords,
  type CountCell,
  type CountTableRow,
} from "./emailCountsModel";

const EMAIL_COUNTS_QUERY_KEY = ["admin", "emails", "counts"] as const;

/** The list's name: its h2, the table's accessible name and the cards' parent. */
const EMAIL_COUNTS_LIST = "Last 30 days";

/** The allowlisted code on a refusal, from either shape the client rejects with. */
function errorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const data =
    (error as { data?: unknown }).data ??
    (error as { response?: { data?: unknown } }).response?.data;
  const code =
    typeof data === "object" && data !== null
      ? (data as { code?: unknown }).code
      : undefined;
  return typeof code === "string" ? code : undefined;
}

/**
 * 503 EMAIL_COUNTS_INDEX_NOT_READY refuses until an engineer builds the
 * index, so the page neither retries it nor offers Try again (the skill's
 * kill-switch rule). Every other failure keeps the app's retry policy.
 */
function notReady(error: unknown): boolean {
  return errorCode(error) === ADMIN_V2_EMAIL_COUNTS_INDEX_NOT_READY_CODE;
}

function ChannelCell({ cell }: { cell: CountCell | undefined }) {
  if (!cell) {
    return <span className="text-ggc-body text-ggc-ink-faint">Not used</span>;
  }
  const words = cellWords(cell);
  return (
    <span className="flex min-w-0 flex-col gap-0.5">
      <span className="text-ggc-body text-ggc-ink tabular-nums">
        {words.sent}
      </span>
      {words.failed ? (
        <span className="text-ggc-caption text-ggc-danger">{words.failed}</span>
      ) : null}
      {words.noOutcome ? (
        <span className="text-ggc-caption text-ggc-ink-muted">
          {words.noOutcome}
        </span>
      ) : null}
      {words.skipped ? (
        <span className="text-ggc-caption text-ggc-ink-muted">
          {words.skipped}
        </span>
      ) : null}
    </span>
  );
}

function channelColumn(
  channel: AdminV2EmailCountChannel,
): DataTableColumn<CountTableRow> {
  return {
    key: channel,
    header: CHANNEL_WORDS[channel],
    width: "minmax(112px, 1fr)",
    cell: (row) => <ChannelCell cell={row.cells[channel]} />,
  };
}

const COLUMNS: readonly DataTableColumn<CountTableRow>[] = [
  {
    key: "message",
    header: "Message",
    width: "minmax(0, 1.3fr)",
    cell: (row) => (
      <span className="text-ggc-body text-ggc-ink font-medium">
        {row.title}
      </span>
    ),
  },
  channelColumn("email"),
  channelColumn("push"),
  channelColumn("line"),
  channelColumn("in_app"),
  {
    key: "last",
    header: "Last sent",
    width: "minmax(120px, 0.9fr)",
    cell: (row) =>
      row.lastSent ? (
        <span className="flex min-w-0 flex-col gap-0.5">
          <DateTimeCell value={row.lastSent.at} />
          <span className="text-ggc-caption text-ggc-ink-faint">
            {`by ${CHANNEL_WORDS[row.lastSent.channel]}`}
          </span>
        </span>
      ) : (
        <span className="text-ggc-body text-ggc-ink-muted">
          None in 30 days
        </span>
      ),
  },
];

/**
 * While the server does not count skips (`skips_recorded` is false: its skip
 * counter is not set up, #5813) the reasons are drawn greyed. Once it does,
 * each channel's cell carries its own skips and this block is gone.
 */
function WaitingSkips() {
  return (
    <StateBlock variant="waiting">
      <div className="rounded-ggc-xl border-ggc-line flex flex-col gap-1 border px-4 py-3.5">
        <p className="text-ggc-body text-ggc-ink m-0 font-medium">
          Skipped, by reason
        </p>
        <p className="text-ggc-body text-ggc-ink-muted m-0">
          {SKIP_REASONS.join(" · ")}
        </p>
      </div>
    </StateBlock>
  );
}

/**
 * #5723 (email slice 2.3): Transactional emails' 30-day counts, one row per
 * message beside its name: per channel, sent, failed by reason, sends with
 * no outcome yet and, once the server counts them, sends skipped by reason
 * (#5813), and the last send. Its own read, so a failure here never
 * hides the message list; a 403 (head office only) and the 503 before the
 * count index exists show the server's words with no Try again.
 */
export default function EmailCountsSection({
  events,
}: {
  events: readonly Pick<AdminV2EmailCatalogEvent, "key" | "label">[];
}) {
  const counts = useQuery({
    queryKey: EMAIL_COUNTS_QUERY_KEY,
    queryFn: getEmailCounts,
    // The numbers change while the page is closed; read them on every visit.
    refetchOnMount: "always",
    retry: (failures, error) =>
      !notReady(error) && retryOnlyTransient(failures, error),
  });
  const table = useMemo(
    () => countTable(counts.data, events),
    [counts.data, events],
  );
  const note = useMemo(() => skipsNote(counts.data), [counts.data]);

  let body: ReactNode = null;
  if (counts.isPending) {
    body = (
      <StateBlock
        variant="loading"
        shape="rows"
        count={4}
        label="Loading email counts"
      />
    );
  } else if (counts.isSuccess && table.rows.length === 0) {
    body = (
      <StateBlock
        variant="empty"
        title="No messages to count"
        text="The server sent no counts for these 30 days."
      />
    );
  } else if (counts.isSuccess) {
    body = (
      <>
        <DataTable
          title={EMAIL_COUNTS_LIST}
          columns={COLUMNS}
          rows={table.rows}
          rowKey={(row) => row.id}
          density="list"
          stacked={{
            title: (row) => row.title,
            tieBreak: (row) => row.key,
            // The Message cell is the title alone.
            titleColumn: "message",
            facts: ["email", "push", "line", "last"],
          }}
        />
        {table.quietOpsKinds > 0 ? (
          <p className="text-ggc-body text-ggc-ink-muted m-0">
            {`${countWord(table.quietOpsKinds)} other ops alert ${
              table.quietOpsKinds === 1 ? "kind" : "kinds"
            } sent nothing in these 30 days.`}
          </p>
        ) : null}
        {counts.data.skips_recorded ? (
          note ? (
            <p className="text-ggc-body text-ggc-ink-muted m-0">{note}</p>
          ) : null
        ) : (
          <WaitingSkips />
        )}
      </>
    );
  }

  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-ggc-section-title text-ggc-ink m-0 font-bold">
        {EMAIL_COUNTS_LIST}
      </h2>
      <p className="text-ggc-body text-ggc-ink-muted m-0">
        {`${windowWords(counts.data?.window)} In app counts every time it happened: each member gets the Activity row, whatever they turned off.`}
      </p>
      <ErrorLine
        error={counts.isError ? counts.error : null}
        op="read"
        onRetry={
          counts.isError && notReady(counts.error)
            ? undefined
            : () => void counts.refetch()
        }
      />
      {body}
    </section>
  );
}
