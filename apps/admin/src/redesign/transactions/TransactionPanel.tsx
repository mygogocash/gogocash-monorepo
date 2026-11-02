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
import {
  FLAG_NOTE_MAX,
  TRANSACTIONS_QUERY_ROOT,
  flagNote,
  flagNoteProblem,
  flagSource,
  transactionMoney,
  transactionStatusPill,
  transactionWhat,
  typeWord,
} from "./transactionsModel";

const WAITING_ON_SERVER = "Waiting on the server";
const NO_ANSWER = "The server did not answer.";
/** Where the reviewed release of a held conversion lives (page 20). */
const HELD_CONVERSIONS_PATH = "/conversion/held";

/** What Remove flag does, said before it is sent. */
const REMOVE_CONSEQUENCE: Record<AdminV2TransactionRow["type"], string> = {
  conversion:
    "This releases the hold on the order, so it can count toward the member's withdrawable cashback and quest score again. Your note is kept with the flag and in Platform activity.",
  withdrawal:
    "The withdrawal is no longer marked as disputed. Your note is kept with the flag and in Platform activity.",
};

/** Why the system's flag is not removed here, by type. */
const SYSTEM_HOLD_WORDS: Record<AdminV2TransactionRow["type"], string> = {
  conversion:
    "Platform activity has no admin flag on this conversion, so the system held it, for example after a failed integrity check. Review and release it on Held conversions, which checks it first.",
  withdrawal:
    "Platform activity has no admin flag on this withdrawal, so the system held it, for example when its on-chain record failed. It is not released from this page.",
};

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
 * read only; then the flag. Flag and Remove flag each send a note, which the
 * API keeps with the flag and in Platform activity. Remove flag is offered
 * only on an admin's flag, and asks first: clearing a flag releases a hold.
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
 * The flag block, 1B's or 1C's. A Flag or Remove flag swaps it, which takes
 * away the button that was pressed; focus then moves here instead of falling
 * to the page.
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
  const seen = useRef({ id: row._id, flagged: row.flagged });
  useEffect(() => {
    const was = seen.current;
    seen.current = { id: row._id, flagged: row.flagged };
    if (was.id === row._id && was.flagged !== row.flagged) {
      area.current?.focus();
    }
  }, [row._id, row.flagged]);

  return (
    <div
      ref={area}
      role="group"
      aria-label="Flag"
      tabIndex={-1}
      className="rounded-ggc-lg focus-visible:outline-ggc-focus flex min-w-0 flex-col gap-5 outline-none focus-visible:outline-2 focus-visible:outline-offset-2"
    >
      {row.flagged ? (
        <FlaggedBlock row={row} flag={flag} isHq={isHq} />
      ) : (
        <FlagDispute row={row} flag={flag} />
      )}
    </div>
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
function LastAdminNote({ row }: { row: AdminV2TransactionRow }) {
  const note = flagNote(row);
  return note ? <Line>{`Last admin note: ${note}`}</Line> : null;
}

/**
 * Board 1C. Who set the flag decides what is drawn, read from the newest
 * `transaction.flag` event in Platform activity:
 *
 * - an admin's flag: the red box with the note, who flagged it and when, then
 *   Remove flag, which asks first;
 * - the system's: "Held by the system", with no Remove flag (a conversion
 *   links to Held conversions, whose reviewed release checks it first);
 * - unknown (still loading, failed, or hidden from a country scope): no
 *   Remove flag, and it says why.
 *
 * The stored note is shown as the reason only on an admin's flag; anywhere
 * else it is the last admin note, which may be an earlier removal's.
 */
function FlaggedBlock({
  row,
  flag,
  isHq,
}: {
  row: AdminV2TransactionRow;
  flag: FlagControl | null;
  isHq: boolean;
}) {
  const activity = useQuery({
    queryKey: [...TRANSACTIONS_QUERY_ROOT, "flag-activity", row._id],
    queryFn: () =>
      getPlatformActivity({
        action: "transaction.flag",
        entity_id: row._id,
        limit: 1,
      }),
    retry: false,
  });

  if (activity.isPending) {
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
  if (activity.isError) {
    return (
      <FlagBox tone="danger" heading="Flagged">
        <StateBlock
          variant="error"
          what="who flagged it"
          reason={getApiErrorMessage(activity.error, NO_ANSWER)}
          onRetry={() => void activity.refetch()}
        />
        <LastAdminNote row={row} />
        <Line>Remove flag is off until it is known who flagged it.</Line>
      </FlagBox>
    );
  }

  const source = flagSource(activity.data.data ?? [], isHq);
  if (source.kind === "system") {
    return (
      <FlagBox tone="notice" heading="Held by the system">
        <Line>{SYSTEM_HOLD_WORDS[row.type]}</Line>
        <LastAdminNote row={row} />
        {row.type === "conversion" ? (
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
    );
  }
  if (source.kind === "hidden") {
    return (
      <FlagBox tone="danger" heading="Flagged">
        <Line>
          Who flagged it is not shown for your country scope, so Remove flag is
          off here. An HQ admin can check it in Platform activity and remove it.
        </Line>
        <LastAdminNote row={row} />
      </FlagBox>
    );
  }

  const note = flagNote(row);
  return (
    <>
      <FlagBox tone="danger" heading="Flagged as a dispute">
        {note ? (
          <p className="text-ggc-body text-ggc-ink m-0 [overflow-wrap:anywhere]">
            {note}
          </p>
        ) : (
          <Line>No note stored with this flag.</Line>
        )}
        <p className="text-ggc-caption text-ggc-ink-muted m-0 tabular-nums">
          {`Flagged by ${source.by} · ${formatDateTimeLine(source.at)}`}
        </p>
      </FlagBox>
      {flag ? (
        <NoteForm
          key={`${row._id}:remove`}
          label="Why remove the flag"
          actionLabel="Remove flag"
          flagged={false}
          flag={flag}
          confirm={{
            title: "Remove the flag?",
            consequence: REMOVE_CONSEQUENCE[row.type],
          }}
        />
      ) : null}
    </>
  );
}

/**
 * The note box and its button. The note stays in the box after a failure.
 * With `confirm`, the button asks first and only the yes sends.
 */
function NoteForm({
  label,
  actionLabel,
  flagged,
  flag,
  confirm,
}: {
  label: string;
  actionLabel: string;
  flagged: boolean;
  flag: FlagControl;
  confirm?: { title: string; consequence: string };
}) {
  const [note, setNote] = useState("");
  // "sent": the yes was pressed in this opening, so a failure belongs here.
  const [asking, setAsking] = useState<"no" | "open" | "sent">("no");
  const problem = flagNoteProblem(note);
  const send = () => flag.onSubmit(flagged, note.trim());
  const failure = flag.error ? `Could not save the flag. ${flag.error}` : null;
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
      {failure ? (
        <p role="alert" className="text-ggc-body text-ggc-danger m-0">
          {failure}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          variant={flagged ? "dangerOutline" : "secondary"}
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
