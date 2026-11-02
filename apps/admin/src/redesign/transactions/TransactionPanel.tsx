"use client";

import type { AdminV2TransactionRow } from "@gogocash/contracts";
import { useQuery } from "@tanstack/react-query";
import { useId, useState, type ChangeEvent } from "react";

import { getPlatformActivity } from "@/lib/api/adminV2SharedApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

import { memberLinks } from "../member/memberLinks";
import { EMPTY_VALUE, formatDateTimeLine } from "../format";
import Button, { ButtonLink } from "../ui/Button";
import DetailPanel, { DetailPanelSection } from "../ui/DetailPanel";
import FormField from "../ui/FormField";
import KeyValueList, { type KeyValueItem } from "../ui/KeyValueList";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import {
  FLAG_NOTE_MAX,
  TRANSACTIONS_QUERY_ROOT,
  flagNote,
  flagNoteProblem,
  lastFlagBy,
  transactionMoney,
  transactionStatusPill,
  transactionWhat,
  typeWord,
} from "./transactionsModel";

const WAITING_ON_SERVER = "Waiting on the server";
const NO_ANSWER = "The server did not answer.";

/** The status in words, as the list and the panel both show it. */
export function TransactionStatus({ row }: { row: AdminV2TransactionRow }) {
  const pill = transactionStatusPill(row);
  return pill.kind === "named" ? (
    <StatusPill status={pill.status} />
  ) : (
    <StatusPill label={pill.label} tone={pill.tone} />
  );
}

/** Flag and Remove flag, for an admin the API lets do them. */
export type FlagControl = {
  onSubmit: (flagged: boolean, note: string) => void;
  /** A flag write is running: one at a time. */
  pending: boolean;
  /** The server's words when the last write on this transaction failed. */
  error: string | null;
};

type Props = {
  row: AdminV2TransactionRow | null;
  onClose: () => void;
  /** Null: this admin cannot flag (a viewer, support, or no conversion:manage). */
  flag: FlagControl | null;
};

/**
 * Boards 1B (One opened, flag a dispute) and 1C (Flagged): the side panel
 * (440px) for one conversion or withdrawal. Facts, the member and the money,
 * read only; then the flag. Flag and Remove flag each send a note, which the
 * API keeps with the flag and in Platform activity.
 */
export default function TransactionPanel({ row, onClose, flag }: Props) {
  if (!row) {
    return (
      <DetailPanel open={false} title="" onClose={onClose}>
        {null}
      </DetailPanel>
    );
  }
  const memberId = row.user_id?.trim() ?? "";
  const money = transactionMoney(row.amount, row.currency);

  const facts: KeyValueItem[] = [
    { label: "Type", value: typeWord(row.type) },
    {
      label: "Transaction ID",
      value: row._id,
      mono: true,
      copy: { text: row._id, label: `Copy transaction ID ${row._id}` },
    },
    { label: "When", value: formatDateTimeLine(row.date) },
  ];

  const member: KeyValueItem = memberId
    ? {
        label: "User ID",
        value: memberId,
        mono: true,
        copy: { text: memberId, label: `Copy user ID ${memberId}` },
      }
    : { label: "User ID", value: EMPTY_VALUE, tone: "muted" };

  return (
    <DetailPanel
      open
      density="roomy"
      title={`${transactionWhat(row)} · ${money}`}
      status={<TransactionStatus row={row} />}
      onClose={onClose}
      closeLabel="Close transaction"
      recordId={row._id}
      footer={
        memberId ? (
          <div className="flex flex-wrap gap-2">
            <ButtonLink
              variant="secondary"
              icon="user"
              href={memberLinks(memberId, null, false).hub}
            >
              Open member
            </ButtonLink>
          </div>
        ) : undefined
      }
    >
      <KeyValueList title="Transaction" parts={[{ items: facts }]} />
      <KeyValueList title="Member" parts={[{ items: [member] }]} />
      {row.type === "conversion" ? (
        <section className="flex min-w-0 flex-col gap-2">
          <KeyValueList
            title="Money"
            parts={[
              {
                items: [
                  { label: "Commission", value: money },
                  // The row carries neither yet: never drawn as 0 or a dash.
                  {
                    label: "Member's cashback",
                    value: WAITING_ON_SERVER,
                    tone: "muted",
                  },
                  { label: "Order", value: WAITING_ON_SERVER, tone: "muted" },
                ],
              },
            ]}
          />
          <p className="text-ggc-caption text-ggc-ink-muted m-0">
            Commission is what the partner pays GoGoCash, not the member&apos;s
            cashback.
          </p>
        </section>
      ) : (
        <KeyValueList
          title="Money"
          parts={[{ items: [{ label: "Withdrawal amount", value: money }] }]}
        />
      )}
      {row.flagged ? (
        <FlaggedBlock row={row} flag={flag} />
      ) : (
        <FlagDispute row={row} flag={flag} />
      )}
    </DetailPanel>
  );
}

/** Board 1B's last block: the reason box and Flag dispute. */
function FlagDispute({
  row,
  flag,
}: {
  row: AdminV2TransactionRow;
  flag: FlagControl | null;
}) {
  const earlier = flagNote(row);
  return (
    <DetailPanelSection title="Flag a dispute">
      {earlier ? (
        <p className="text-ggc-caption text-ggc-ink-muted m-0 [overflow-wrap:anywhere]">
          {`Flag removed earlier. Note: ${earlier}`}
        </p>
      ) : null}
      {flag ? (
        <NoteForm
          key={`${row._id}:flag`}
          label="Reason"
          actionLabel="Flag dispute"
          flagged
          flag={flag}
        />
      ) : (
        <p className="text-ggc-body text-ggc-ink-muted m-0">
          Only an approver with conversion rights can flag a transaction.
        </p>
      )}
    </DetailPanelSection>
  );
}

/** Board 1C: the red box with the note, who flagged it and when, then Remove flag. */
function FlaggedBlock({
  row,
  flag,
}: {
  row: AdminV2TransactionRow;
  flag: FlagControl | null;
}) {
  const headingId = useId();
  const note = flagNote(row);
  return (
    <>
      <section
        aria-labelledby={headingId}
        className="rounded-ggc-lg border-ggc-danger bg-ggc-danger-soft flex min-w-0 flex-col gap-1.5 border px-3.5 py-3"
      >
        <p
          id={headingId}
          className="text-ggc-body text-ggc-danger-strong m-0 font-bold"
        >
          Flagged as a dispute
        </p>
        {note ? (
          <p className="text-ggc-body text-ggc-ink m-0 [overflow-wrap:anywhere]">
            {note}
          </p>
        ) : (
          <p className="text-ggc-body text-ggc-ink-muted m-0">
            No note stored with this flag.
          </p>
        )}
        <FlaggedBy id={row._id} />
      </section>
      {flag ? (
        <NoteForm
          key={`${row._id}:remove`}
          label="Why remove the flag"
          actionLabel="Remove flag"
          flagged={false}
          flag={flag}
        />
      ) : null}
    </>
  );
}

/** Who flagged it and when, read from Platform activity. */
function FlaggedBy({ id }: { id: string }) {
  const activity = useQuery({
    queryKey: [...TRANSACTIONS_QUERY_ROOT, "flag-activity", id],
    queryFn: () =>
      getPlatformActivity({
        action: "transaction.flag",
        entity_id: id,
        limit: 1,
      }),
    retry: false,
  });
  if (activity.isPending) {
    return (
      <StateBlock
        variant="loading"
        shape="lines"
        count={1}
        label="Loading who flagged it"
      />
    );
  }
  if (activity.isError) {
    return (
      <StateBlock
        variant="error"
        what="who flagged it"
        reason={getApiErrorMessage(activity.error, NO_ANSWER)}
        onRetry={() => void activity.refetch()}
      />
    );
  }
  const flaggedBy = lastFlagBy(activity.data.data ?? []);
  return (
    <p className="text-ggc-caption text-ggc-ink-muted m-0 tabular-nums">
      {flaggedBy
        ? `Flagged by ${flaggedBy.by} · ${formatDateTimeLine(flaggedBy.at)}`
        : "Who flagged it is not in Platform activity."}
    </p>
  );
}

/** The note box and its button. The note stays in the box after a failure. */
function NoteForm({
  label,
  actionLabel,
  flagged,
  flag,
}: {
  label: string;
  actionLabel: string;
  flagged: boolean;
  flag: FlagControl;
}) {
  const [note, setNote] = useState("");
  const problem = flagNoteProblem(note);
  return (
    <div className="flex min-w-0 flex-col gap-2.5">
      <FormField
        as="textarea"
        label={label}
        help={`${note.trim().length} of ${FLAG_NOTE_MAX} characters. Kept with the flag and in Platform activity.`}
        value={note}
        rows={3}
        maxLength={FLAG_NOTE_MAX}
        disabled={flag.pending}
        onChange={(event: ChangeEvent<HTMLTextAreaElement>) =>
          setNote(event.target.value)
        }
      />
      {flag.error ? (
        <p role="alert" className="text-ggc-body text-ggc-danger m-0">
          {`Could not save the flag. ${flag.error}`}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          variant={flagged ? "dangerOutline" : "secondary"}
          icon="flag"
          disabled={flag.pending || problem !== null}
          onClick={() => flag.onSubmit(flagged, note.trim())}
        >
          {actionLabel}
        </Button>
      </div>
    </div>
  );
}
