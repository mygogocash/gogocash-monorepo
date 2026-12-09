"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import toast from "react-hot-toast";

import {
  putWalletFreeze,
  putWalletUnfreeze,
  type WalletFreezeLogRow,
} from "@/lib/api/adminModulesApi";
import {
  WALLET_FREEZE_REASON_MAX,
  isValidWalletFreezeReason,
} from "@/lib/walletAdjustment";

import { EMPTY_VALUE } from "../format";
import Button from "../ui/Button";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import ErrorLine from "../ui/ErrorLine";
import StatusPill from "../ui/StatusPill";

import {
  DrillBlock,
  FORM_BOX,
  FORM_CONTROL,
  FORM_FIELD,
  FORM_LABEL,
} from "./MemberDrill";
import {
  freezeLogLines,
  freezeState,
  type FreezeLogLine,
} from "./memberWallet";

const LOG_COLUMNS: readonly DataTableColumn<FreezeLogLine>[] = [
  {
    key: "date",
    header: "Date",
    width: "170px",
    cell: (row) => <TextCell sub={row.time || undefined}>{row.date}</TextCell>,
  },
  {
    key: "action",
    header: "Action",
    width: "110px",
    cell: (row) => (
      <StatusPill label={row.action.label} tone={row.action.tone} />
    ),
  },
  {
    key: "reason",
    header: "Reason",
    width: "minmax(0, 1fr)",
    cell: (row) => <TextCell>{row.reason}</TextCell>,
  },
  {
    key: "by",
    header: "Changed by",
    width: "170px",
    cell: (row) => <StatusPill label={row.by} tone="neutral" />,
  },
];

/**
 * Board 4A's Wallet freeze: the state, the last change, the reason box and
 * the one button (Freeze, or Unfreeze on a frozen wallet), then the log.
 * #3479: every change states why, 5 to 500 characters.
 */
export default function MemberFreeze({
  userId,
  status,
  log,
  listHref,
}: {
  userId: string;
  /** The wallet read's status: "active" or "frozen"; undefined while loading. */
  status: string | undefined;
  log: readonly WalletFreezeLogRow[];
  /** Hub the 404 "Back to the list" link returns to. */
  listHref?: string;
}) {
  const queryClient = useQueryClient();
  const reasonId = useId();
  const reasonRef = useRef<HTMLInputElement>(null);
  const [reason, setReason] = useState("");
  const state = freezeState(status, log);
  const change = useMutation({
    mutationFn: () =>
      (state.frozen ? putWalletUnfreeze : putWalletFreeze)({
        userId,
        reason: reason.trim(),
      }),
    onSuccess: () => {
      toast.success(state.frozen ? "Unfrozen" : "Frozen");
      setReason("");
      void queryClient.invalidateQueries({ queryKey: ["admin", "wallet"] });
    },
  });
  const replay =
    status !== undefined && isValidWalletFreezeReason(reason)
      ? () => change.mutate()
      : undefined;
  const lines = freezeLogLines(log);

  return (
    <>
      <DrillBlock
        title="Wallet freeze"
        desc="A frozen wallet can't withdraw, and its payouts can't be approved until it's unfrozen."
      >
        <div className="border-ggc-line rounded-ggc-xl flex flex-col gap-0.5 border py-2.5 pr-2 pl-4">
          {[
            {
              label: "Status",
              value: status === undefined ? "…" : state.status,
              pill: status === undefined ? null : state.pill,
            },
            { label: "Last change", value: state.lastChange, pill: null },
          ].map((row) => (
            <div
              key={row.label}
              // The label stacks over the value below 400px, as
              // KeyValueList does (#5707).
              className="grid min-h-9 grid-cols-1 items-center gap-x-3 gap-y-0.5 min-[400px]:grid-cols-[170px_minmax(0,1fr)_28px]"
            >
              <span className="text-ggc-body text-ggc-ink-muted">
                {row.label}
              </span>
              <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                <span className="text-ggc-body text-ggc-ink [overflow-wrap:anywhere]">
                  {row.value}
                </span>
                {row.pill ? (
                  <StatusPill
                    label={row.pill.label}
                    tone={row.pill.tone}
                    slim
                  />
                ) : null}
              </span>
            </div>
          ))}
        </div>
        <ErrorLine
          error={change.error}
          op="write"
          about="Could not change this freeze."
          fields={{ reason: "Reason (required)" }}
          onFixField={(field) => {
            if (field === "reason") reasonRef.current?.focus();
          }}
          onRetry={replay}
          onReload={replay}
          listHref={listHref}
        />
      </DrillBlock>
      <form
        className={FORM_BOX}
        onSubmit={(event) => {
          event.preventDefault();
          if (isValidWalletFreezeReason(reason)) change.mutate();
        }}
      >
        <div className={`${FORM_FIELD} flex-[1_1_420px]`}>
          <label htmlFor={reasonId} className={FORM_LABEL}>
            Reason (required)
          </label>
          <input
            id={reasonId}
            ref={reasonRef}
            type="text"
            maxLength={WALLET_FREEZE_REASON_MAX}
            placeholder={
              state.frozen
                ? "Why this wallet is being unfrozen. Saved in the log below."
                : "Why this wallet is being frozen. Saved in the log below."
            }
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            className={`${FORM_CONTROL} px-3`}
          />
        </div>
        <span className="flex flex-wrap gap-2 self-end">
          <Button
            type="submit"
            variant={state.frozen ? "primary" : "danger"}
            size="md"
            disabled={
              status === undefined ||
              change.isPending ||
              !isValidWalletFreezeReason(reason)
            }
          >
            {state.frozen ? "Unfreeze wallet" : "Freeze wallet"}
          </Button>
        </span>
      </form>
      <DrillBlock
        title="Freeze log"
        chip={`${lines.length} ${lines.length === 1 ? "change" : "changes"}`}
      >
        {lines.length === 0 ? (
          <p className="text-ggc-body text-ggc-ink-muted m-0">Never frozen.</p>
        ) : (
          <DataTable
            title="Freeze log"
            columns={LOG_COLUMNS}
            rows={lines}
            rowKey={(row) => row.id}
            minWidth={720}
            stacked={{
              // What happened, when and who: a freeze and an unfreeze in one
              // minute still read apart (#5707 S12).
              title: (row) =>
                [
                  row.action.label,
                  row.date,
                  row.time,
                  row.by.startsWith(EMPTY_VALUE) ? "" : `by ${row.by}`,
                ]
                  .filter(Boolean)
                  .join(" "),
              status: "action",
              facts: ["date", "reason", "by"],
            }}
          />
        )}
      </DrillBlock>
    </>
  );
}
