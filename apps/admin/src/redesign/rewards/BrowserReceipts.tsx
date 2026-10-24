"use client";

import { useState } from "react";

import type { AdminPayoutStatus } from "@/lib/adminPayoutStatus";
import {
  loadRewardTransactions,
  type RewardTransactionRecord,
} from "@/lib/rewardTransactionStorage";

import { formatMoney } from "../format";
import Button from "../ui/Button";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import DateTimeCell from "../ui/DateTimeCell";
import IdCopy from "../ui/IdCopy";
import StatusPill from "../ui/StatusPill";
import type { StatusTone } from "../ui/statusTones";

type Props = {
  ownerId: string;
  /** False during SSR, so the first paint does not read localStorage. */
  clientReady: boolean;
  /** Bumped after a grant so the list re-reads this browser. */
  refreshToken: number;
  /** The receipt just written in this view. */
  highlightId: string | null;
};

type ReceiptView = {
  key: string;
  entries: RewardTransactionRecord[];
  page: number;
  pageSize: number;
};

/**
 * The stored payout word. "Schedule" is a legacy receipt status, not the
 * scheduled-pay pill from the board (#3504), which this page does not show.
 */
function receiptStatus(status: AdminPayoutStatus): {
  label: string;
  tone: StatusTone;
} {
  switch (status) {
    case "Given":
      return { label: "Given", tone: "positive" };
    case "Unknown":
      return { label: "Unknown", tone: "warning" };
    case "Fail":
      return { label: "Fail", tone: "danger" };
    case "Pending":
      return { label: "Pending", tone: "warning" };
    case "Schedule":
      return { label: "Schedule", tone: "info" };
    default: {
      const exhaustive: never = status;
      return exhaustive;
    }
  }
}

const COLUMNS: readonly DataTableColumn<RewardTransactionRecord>[] = [
  {
    key: "created",
    header: "Created",
    width: "96px",
    cell: (entry) => <DateTimeCell value={entry.createdAt} />,
  },
  {
    key: "member",
    header: "Member ID",
    width: "220px",
    cell: (entry) => (
      <IdCopy
        id={entry.rewardUser}
        copyLabel={`Copy member ID ${entry.rewardUser}`}
      />
    ),
  },
  {
    key: "name",
    header: "Reward name",
    width: "minmax(0, 1.4fr)",
    cell: (entry) => (
      <TextCell foot={entry.errorMessage}>{entry.rewardName}</TextCell>
    ),
  },
  {
    key: "amount",
    header: "Amount",
    width: "140px",
    cell: (entry) => (
      <TextCell strong>
        {formatMoney(entry.rewardAmount, entry.rewardCurrency)}
      </TextCell>
    ),
  },
  {
    key: "status",
    header: "Status",
    width: "110px",
    cell: (entry) => {
      const status = receiptStatus(entry.payoutStatus);
      return <StatusPill label={status.label} tone={status.tone} />;
    },
  },
];

function readEntries(clientReady: boolean, ownerId: string) {
  return clientReady && ownerId ? loadRewardTransactions(ownerId) : [];
}

/**
 * Browser-local submission receipts for this admin. Same store as the old
 * Create Reward table. Not the shared reward history (#3483).
 */
export default function BrowserReceipts({
  ownerId,
  clientReady,
  refreshToken,
  highlightId,
}: Props) {
  const refreshKey = `${clientReady}:${ownerId}:${refreshToken}`;
  const [stored, setStored] = useState<ReceiptView>(() => ({
    key: refreshKey,
    entries: readEntries(clientReady, ownerId),
    page: 1,
    pageSize: 10,
  }));
  const view: ReceiptView =
    stored.key === refreshKey
      ? stored
      : {
          key: refreshKey,
          entries: readEntries(clientReady, ownerId),
          page: 1,
          pageSize: stored.pageSize,
        };
  if (stored.key !== refreshKey) setStored(view);

  const total = view.entries.length;
  const pages = Math.max(1, Math.ceil(total / view.pageSize));
  const page = Math.min(view.page, pages);
  const start = (page - 1) * view.pageSize;
  const rows = view.entries.slice(start, start + view.pageSize);

  return (
    <section
      className="flex flex-col gap-2.5"
      aria-labelledby="reward-receipts-heading"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h2
          id="reward-receipts-heading"
          className="text-ggc-card-title text-ggc-ink m-0 font-bold"
        >
          This browser's receipts
        </h2>
        {total > 0 ? (
          <span className="rounded-ggc-pill border-ggc-line bg-ggc-subtle text-ggc-caption text-ggc-ink-muted border px-2 py-0.5 tabular-nums">
            {`${rows.length} of ${total}`}
          </span>
        ) : null}
        <div className="ml-auto">
          <Button
            variant="text"
            onClick={() =>
              setStored({
                key: refreshKey,
                entries: readEntries(true, ownerId),
                page: 1,
                pageSize: view.pageSize,
              })
            }
          >
            Refresh
          </Button>
        </div>
      </div>
      <p className="text-ggc-body text-ggc-ink-muted m-0">
        Receipts saved in this browser for the signed-in admin, newest first.
        This is not the shared reward history. Given means the server confirmed
        an approved conversion. Unknown means retry that same reward before
        starting another.
      </p>
      {rows.length === 0 ? (
        <p className="rounded-ggc-xl border-ggc-line text-ggc-body text-ggc-ink-muted m-0 border px-4 py-5">
          No receipts in this browser yet.
        </p>
      ) : (
        <DataTable
          title="This browser's receipts"
          columns={COLUMNS}
          rows={rows}
          rowKey={(entry) => entry.id}
          isHighlighted={(entry) => entry.id === highlightId}
          minWidth={760}
          pager={{
            page,
            pageSize: view.pageSize,
            total,
            onPageChange: (next) => setStored({ ...view, page: next }),
            onPageSizeChange: (pageSize) =>
              setStored({ ...view, page: 1, pageSize }),
          }}
        />
      )}
    </section>
  );
}
