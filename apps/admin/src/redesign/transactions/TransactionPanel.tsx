"use client";

import type { AdminV2TransactionRow } from "@gogocash/contracts";
import { useQuery } from "@tanstack/react-query";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type ReactNode,
} from "react";

import { getPlatformActivity } from "@/lib/api/adminV2SharedApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

import { memberLinks } from "../member/memberLinks";
import { EMPTY_VALUE, formatDateTimeLine } from "../format";
import Button, { ButtonLink } from "../ui/Button";
import ConfirmDialog from "../ui/ConfirmDialog";
import DetailPanel, { DetailPanelSection } from "../ui/DetailPanel";
import FormField from "../ui/FormField";
import KeyValueList, { type KeyValueItem } from "../ui/KeyValueList";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import { getTransactionRecord } from "./transactionsApi";
import {
  FLAG_NOTE_MAX,
  flagActivityKey,
  flagActivityQuery,
  flagNoteProblem,
  flagSource,
  readFlagState,
  transactionMoney,
  transactionRecordKey,
  transactionStatusPill,
  transactionWhat,
  typeWord,
  type FlagState,
  type FlaggedBy,
  type SystemHold,
} from "./transactionsModel";

const WAITING_ON_SERVER = "Waiting on the server";
const NO_ANSWER = "The server did not answer.";
const NOT_THIS_RECORD =
  "The server's answer did not carry this transaction's record.";
/** Where the reviewed release of a held conversion lives (page 20). */
const HELD_CONVERSIONS_PATH = "/conversion/held";

/**
 * The flag block's reads. Each opening reads again and never draws an
 * earlier answer: the app's client keeps answers for 2 minutes and does not
 * read again on mount, so a flag that changed since would show its old
 * source. A failure is said at once, never retried behind the admin's back.
 */
const FRESH_READ = {
  staleTime: 0,
  gcTime: 0,
  refetchOnMount: "always",
  retry: false,
} as const;

/** The answer was read since this block appeared, and no read is running. */
function readFresh(query: {
  isFetchedAfterMount: boolean;
  isFetching: boolean;
}): boolean {
  return query.isFetchedAfterMount && !query.isFetching;
}

/** What Remove flag does, said before it is sent. */
const REMOVE_CONSEQUENCE: Record<AdminV2TransactionRow["type"], string> = {
  conversion:
    "This releases the hold on the order, so it can count toward the member's withdrawable cashback and quest score again. Your note is kept with the flag and in Platform activity.",
  withdrawal:
    "The withdrawal is no longer marked as disputed. Your note is kept with the flag and in Platform activity.",
};

/**
 * What Remove flag adds to its question when the record keeps a reason of
 * the system's: the page cannot tell a released hold's reason from a live
 * one (review round 3, F1; #5305 puts the source on the row).
 */
function keptReasonRisk(reason: string): string {
  return `If the system's flag (${reason}) is still on, this clears it too.`;
}

/**
 * Why the system's flag is not removed here. Only a conversion held for
 * review is on Held conversions. Nothing here promises the flag clears on
 * its own: the record does not say so.
 */
function systemHoldWords(
  type: AdminV2TransactionRow["type"],
  hold: SystemHold,
): string {
  if (type === "withdrawal") {
    return "The system flagged this withdrawal, for example when its on-chain record failed. It is not released from this page.";
  }
  if (hold === "quarantined") {
    return "The system holds this conversion for review, for example after a failed integrity check. Review and release it on Held conversions, which checks it first.";
  }
  if (hold === "fx_pending") {
    return "The system holds this conversion until it can price it in US dollars. It is not released from this page.";
  }
  return "The system flagged this conversion, for example when a partner's postback failed a check. It is not released from this page.";
}

/** The status in words, as the list and the panel both show it. */
export function TransactionStatus({ row }: { row: AdminV2TransactionRow }) {
  const pill = transactionStatusPill(row);
  return pill.kind === "named" ? (
    <StatusPill status={pill.status} />
  ) : (
    <StatusPill label={pill.label} tone={pill.tone} />
  );
}

/**
 * One press of Flag dispute or Remove flag, with its note. Remove flag
 * carries the system's reason the panel showed, so the page can read the
 * flag again on the yes and send only if it has not changed.
 */
export type FlagRequest =
  | { flagged: true; note: string }
  | { flagged: false; note: string; shownReason: string | null };

/** Flag and Remove flag, for an admin the API lets do them. */
export type FlagControl = {
  onSubmit: (request: FlagRequest) => void;
  /** A flag write is running: one at a time. */
  pending: boolean;
  /** The server's words when the last write on this transaction failed. */
  error: string | null;
  /**
   * How many writes on this transaction ended with its flag read again. Each
   * redraws the flag block and takes away the pressed button, so the block
   * takes focus.
   */
  redrawn: number;
};

type Props = {
  row: AdminV2TransactionRow | null;
  onClose: () => void;
  /** Null: this admin cannot flag (a viewer, support, or no conversion:manage). */
  flag: FlagControl | null;
  /**
   * A worldwide (HQ) admin. Platform activity shows a country-scoped admin
   * only events stamped with one of their markets, and flag events carry
   * none, so for them an empty answer says nothing about who flagged a row.
   */
  isHq: boolean;
};

/**
 * Boards 1B (One opened, flag a dispute) and 1C (Flagged): the side panel
 * (440px) for one conversion or withdrawal. Facts, the member and the money,
 * read only; then the flag, drawn from the stored record read when the panel
 * opens, never from the list's row alone. Flag and Remove flag each send a
 * note, which the API keeps with the flag and in Platform activity. Remove
 * flag is offered only on an admin's flag with no hold of the system's under
 * it, and asks first: clearing a flag releases a hold.
 */
export default function TransactionPanel({ row, onClose, flag, isHq }: Props) {
  if (!row) {
    return (
      <DetailPanel open={false} title="" onClose={onClose}>
        {null}
      </DetailPanel>
    );
  }
  const memberId = row.user_id?.trim() ?? "";
  const money = transactionMoney(row);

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
            The list does not carry the member&apos;s cashback or the order yet.
          </p>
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
      <FlagArea row={row} flag={flag} isHq={isHq} />
    </DetailPanel>
  );
}

/**
 * The flag block, 1B's or 1C's, drawn from the stored record
 * (`GET /admin/transactions/:id`), read fresh each time the panel opens a
 * row: the list's row can be two minutes old, and only the record carries
 * the system's own hold. Until it answers there is no flag control at all.
 *
 * A write that ends with the flag read again swaps the block, which takes
 * away the button that was pressed; focus then moves here instead of
 * falling to the page. It follows the write, never the list's row, which can
 * be stale (review round 3, F2).
 */
function FlagArea({
  row,
  flag,
  isHq,
}: {
  row: AdminV2TransactionRow;
  flag: FlagControl | null;
  isHq: boolean;
}) {
  const area = useRef<HTMLDivElement>(null);
  const redrawn = flag?.redrawn ?? 0;
  const seen = useRef({ id: row._id, redrawn });
  useEffect(() => {
    const was = seen.current;
    seen.current = { id: row._id, redrawn };
    if (was.id === row._id && was.redrawn !== redrawn) {
      area.current?.focus();
    }
  }, [row._id, redrawn]);

  const record = useQuery({
    queryKey: transactionRecordKey(row._id),
    queryFn: () => getTransactionRecord(row._id),
    ...FRESH_READ,
  });

  let block: ReactNode;
  if (!readFresh(record)) {
    block = (
      <StateBlock
        variant="loading"
        shape="lines"
        count={2}
        label="Loading the flag"
      />
    );
  } else if (record.isError) {
    block = (
      <StateBlock
        variant="error"
        what="the flag"
        reason={getApiErrorMessage(record.error, NO_ANSWER)}
        onRetry={() => void record.refetch()}
      />
    );
  } else {
    const state = readFlagState(record.data, row._id);
    if (!state) {
      block = (
        <StateBlock
          variant="error"
          what="the flag"
          reason={NOT_THIS_RECORD}
          onRetry={() => void record.refetch()}
        />
      );
    } else if (state.flagged) {
      block = <FlaggedBlock row={row} state={state} flag={flag} isHq={isHq} />;
    } else {
      block = <FlagDispute row={row} note={state.note} flag={flag} />;
    }
  }

  return (
    <div
      ref={area}
      role="group"
      aria-label="Flag"
      tabIndex={-1}
      className="rounded-ggc-lg focus-visible:outline-ggc-focus flex min-w-0 flex-col gap-5 outline-none focus-visible:outline-2 focus-visible:outline-offset-2"
    >
      {block}
    </div>
  );
}

/**
 * Board 1B's last block: the reason box and Flag dispute. A stored note on a
 * row that is not flagged is the last admin note, never why the flag went:
 * the system's releases clear an admin's flag without touching it.
 */
function FlagDispute({
  row,
  note,
  flag,
}: {
  row: AdminV2TransactionRow;
  note: string | null;
  flag: FlagControl | null;
}) {
  return (
    <DetailPanelSection title="Flag a dispute">
      {note ? (
        <p className="text-ggc-caption text-ggc-ink-muted m-0 [overflow-wrap:anywhere]">
          {`Last admin note: ${note}`}
        </p>
      ) : null}
      {flag ? (
        <NoteForm
          key={`${row._id}:flag`}
          label="Reason"
          actionLabel="Flag dispute"
          variant="dangerOutline"
          flag={flag}
          send={(note) => flag.onSubmit({ flagged: true, note })}
        />
      ) : (
        <p className="text-ggc-body text-ggc-ink-muted m-0">
          Only an approver with conversion rights can flag a transaction.
        </p>
      )}
    </DetailPanelSection>
  );
}

const BOX_TONES = {
  danger: {
    box: "border-ggc-danger bg-ggc-danger-soft",
    heading: "text-ggc-danger-strong",
  },
  notice: {
    box: "border-ggc-notice-line bg-ggc-notice",
    heading: "text-ggc-notice-ink",
  },
} as const;

/** 1C's box: a heading the region is named by, then its lines. */
function FlagBox({
  tone,
  heading,
  children,
}: {
  tone: keyof typeof BOX_TONES;
  heading: string;
  children: ReactNode;
}) {
  const headingId = useId();
  const look = BOX_TONES[tone];
  return (
    <section
      aria-labelledby={headingId}
      className={`rounded-ggc-lg flex min-w-0 flex-col gap-1.5 border px-3.5 py-3 ${look.box}`}
    >
      <p
        id={headingId}
        className={`text-ggc-body m-0 font-bold ${look.heading}`}
      >
        {heading}
      </p>
      {children}
    </section>
  );
}

function Line({ children }: { children: ReactNode }) {
  return (
    <p className="text-ggc-body text-ggc-ink-muted m-0 [overflow-wrap:anywhere]">
      {children}
    </p>
  );
}

/** The stored note on a flag this page cannot say an admin set. */
function LastAdminNote({ note }: { note: string | null }) {
  return note ? <Line>{`Last admin note: ${note}`}</Line> : null;
}

/** The system's reason as stored, which may be a released hold's. */
function StoredReason({ reason }: { reason: string | null }) {
  return reason ? (
    <Line>{`Reason stored on the record: ${reason}`}</Line>
  ) : null;
}

/** The words for a failed flag write on this transaction, or null. */
function failureWords(flag: FlagControl | null): string | null {
  return flag?.error ? `Could not save the flag. ${flag.error}` : null;
}

/**
 * A failed write said under a box that has no note form of its own: Remove
 * flag's second look found the flag changed, and the block was drawn again.
 */
function FlagFailure({ flag }: { flag: FlagControl | null }) {
  const words = failureWords(flag);
  return words ? (
    <p role="alert" className="text-ggc-body text-ggc-danger m-0">
      {words}
    </p>
  ) : null;
}

/**
 * Board 1C. Who set the flag decides what is drawn, read from the stored
 * record and the newest `transaction.flag` event in Platform activity:
 *
 * - an admin's flag, with no hold of the system's on the record: the red box
 *   with the note, who flagged it and when, then Remove flag, which asks
 *   first. A reason the system stored with an earlier flag is said in the
 *   box and in the question: a release keeps it, so the page cannot tell
 *   whether that flag is still on (review round 3, F1);
 * - the system's (a hold on the record, or no admin flag as the newest
 *   event): "Held by the system", with its stored reason and no Remove flag,
 *   even when an admin flagged it too, since clearing the flag would release
 *   the system's hold as well. Only a conversion held for review links to
 *   Held conversions, whose reviewed release checks it first;
 * - unknown (still loading, failed, or hidden from a country scope): no
 *   Remove flag, and it says why.
 *
 * The stored note is shown as the reason only on an admin's flag; anywhere
 * else it is the last admin note, which may be an earlier removal's.
 */
function FlaggedBlock({
  row,
  state,
  flag,
  isHq,
}: {
  row: AdminV2TransactionRow;
  state: FlagState;
  flag: FlagControl | null;
  isHq: boolean;
}) {
  const activity = useQuery({
    queryKey: flagActivityKey(row._id),
    queryFn: () => getPlatformActivity(flagActivityQuery(row._id)),
    ...FRESH_READ,
  });

  if (!readFresh(activity)) {
    return (
      <FlagBox tone="danger" heading="Flagged">
        <StateBlock
          variant="loading"
          shape="lines"
          count={1}
          label="Loading who flagged it"
        />
      </FlagBox>
    );
  }
  let box: ReactNode;
  if (activity.isError) {
    box = (
      <FlagBox tone="danger" heading="Flagged">
        <StateBlock
          variant="error"
          what="who flagged it"
          reason={getApiErrorMessage(activity.error, NO_ANSWER)}
          onRetry={() => void activity.refetch()}
        />
        <LastAdminNote note={state.note} />
        <Line>Remove flag is off until it is known who flagged it.</Line>
      </FlagBox>
    );
  } else {
    const source = flagSource(
      activity.data?.data ?? [],
      isHq,
      state.systemHold,
    );
    if (source.kind === "admin") {
      return <AdminFlag row={row} state={state} source={source} flag={flag} />;
    }
    const also = source.kind === "system" ? source.alsoAdmin : null;
    box =
      source.kind === "system" ? (
        <FlagBox tone="notice" heading="Held by the system">
          <Line>{systemHoldWords(row.type, source.hold)}</Line>
          <StoredReason reason={state.systemReason} />
          {also ? (
            <Line>
              {`An admin also flagged it: ${also.by} · ${formatDateTimeLine(also.at)}. Remove flag is off here, because it would clear the system's hold too.`}
            </Line>
          ) : null}
          <LastAdminNote note={state.note} />
          {row.type === "conversion" && source.hold === "quarantined" ? (
            <div className="flex flex-wrap gap-2 pt-1">
              <ButtonLink
                variant="secondary"
                icon="clock"
                href={HELD_CONVERSIONS_PATH}
              >
                Open Held conversions
              </ButtonLink>
            </div>
          ) : null}
        </FlagBox>
      ) : (
        <FlagBox tone="danger" heading="Flagged">
          <Line>
            Who flagged it is not shown for your country scope, so Remove flag
            is off here. An HQ admin can check it in Platform activity and
            remove it.
          </Line>
          <LastAdminNote note={state.note} />
        </FlagBox>
      );
  }
  // No note form under these boxes, so a failed write is said here.
  return (
    <>
      {box}
      <FlagFailure flag={flag} />
    </>
  );
}

/**
 * 1C on an admin's flag: the red box with the note, who flagged it and when,
 * and the system's stored reason when the record keeps one; then Remove
 * flag, which asks first and carries the reason it showed.
 */
function AdminFlag({
  row,
  state,
  source,
  flag,
}: {
  row: AdminV2TransactionRow;
  state: FlagState;
  source: FlaggedBy;
  flag: FlagControl | null;
}) {
  const kept = state.systemReason;
  return (
    <>
      <FlagBox tone="danger" heading="Flagged as a dispute">
        {state.note ? (
          <p className="text-ggc-body text-ggc-ink m-0 [overflow-wrap:anywhere]">
            {state.note}
          </p>
        ) : (
          <Line>No note stored with this flag.</Line>
        )}
        <p className="text-ggc-caption text-ggc-ink-muted m-0 tabular-nums">
          {`Flagged by ${source.by} · ${formatDateTimeLine(source.at)}`}
        </p>
        {kept ? (
          <Line>
            {`The record also keeps a reason the system stored with an earlier flag: ${kept}. A release keeps that reason, so this page cannot tell whether the system's flag is still on. If it is, Remove flag clears it too.`}
          </Line>
        ) : null}
      </FlagBox>
      {flag ? (
        <NoteForm
          key={`${row._id}:remove`}
          label="Why remove the flag"
          actionLabel="Remove flag"
          variant="secondary"
          flag={flag}
          send={(note) =>
            flag.onSubmit({ flagged: false, note, shownReason: kept })
          }
          confirm={{
            title: "Remove the flag?",
            consequence: kept
              ? `${REMOVE_CONSEQUENCE[row.type]} ${keptReasonRisk(kept)}`
              : REMOVE_CONSEQUENCE[row.type],
          }}
        />
      ) : null}
    </>
  );
}

/**
 * The note box and its button. The note stays in the box after a failure.
 * With `confirm`, the button asks first and only the yes sends. A failure is
 * said in one place: in the question while it is open, under the box once
 * it is closed.
 */
function NoteForm({
  label,
  actionLabel,
  variant,
  flag,
  send: sendNote,
  confirm,
}: {
  label: string;
  actionLabel: string;
  variant: "dangerOutline" | "secondary";
  flag: FlagControl;
  /** Sends the note, trimmed. */
  send: (note: string) => void;
  /** Remove flag asks first; Flag dispute does not. */
  confirm?: { title: string; consequence: string };
}) {
  const [note, setNote] = useState("");
  // "sent": the yes was pressed in this opening, so a failure belongs here.
  const [asking, setAsking] = useState<"no" | "open" | "sent">("no");
  const problem = flagNoteProblem(note);
  const send = () => sendNote(note.trim());
  const failure = failureWords(flag);
  const questionOpen = confirm !== undefined && asking !== "no";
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
      {failure && !questionOpen ? (
        <p role="alert" className="text-ggc-body text-ggc-danger m-0">
          {failure}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          variant={variant}
          icon="flag"
          disabled={flag.pending || problem !== null}
          onClick={() => (confirm ? setAsking("open") : send())}
        >
          {actionLabel}
        </Button>
      </div>
      {confirm ? (
        <ConfirmDialog
          open={asking !== "no"}
          title={confirm.title}
          consequence={confirm.consequence}
          confirmLabel={actionLabel}
          tone="danger"
          busy={flag.pending}
          error={asking === "sent" ? failure : null}
          onConfirm={() => {
            setAsking("sent");
            send();
          }}
          onCancel={() => setAsking("no")}
        />
      ) : null}
    </div>
  );
}
