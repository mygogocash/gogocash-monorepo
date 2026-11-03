"use client";

import {
  ADMIN_V2_TRANSACTION_TYPES,
  type AdminV2ActivityEvent,
  type AdminV2TransactionType,
} from "@gogocash/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import toast from "react-hot-toast";

import Label from "@/components/form/Label";
import TextArea from "@/components/form/input/TextArea";
import { ControlButton, ControlLink } from "@/components/ui/control/Control";
import { usePermissions } from "@/hooks/usePermissions";
import {
  getTransactionDetail,
  putTransactionFlag,
} from "@/lib/api/adminModulesApi";
import { getPlatformActivity } from "@/lib/api/adminV2SharedApi";
import { formatDateTime } from "@/lib/dateFormat";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import type { Transaction } from "@/types/adminModules";
import {
  FLAG_NOTE_MAX,
  canFlagTransactions,
  flagActivityQuery,
  flagNoteProblem,
  flagSource,
  mayStillRemove,
  readFlagState,
  transactionMoney,
  type FlagState,
  type FlaggedBy,
  type SystemHold,
} from "@/redesign/transactions/transactionsModel";

/** The classic page's reads: the list's pages, and each row's record and flag events. */
const TX_ROOT = ["admin", "tx"] as const;

/** The list's pages (`TransactionsManagement`), each keyed by its number under this. */
export const TX_LIST_ROOT = [...TX_ROOT, "list"] as const;

function recordKey(id: string) {
  return [...TX_ROOT, "detail", id] as const;
}

function flagEventsKey(id: string) {
  return [...TX_ROOT, "flag-activity", id] as const;
}

const NO_ANSWER = "The server did not answer.";
const NOT_THIS_RECORD =
  "The server's answer did not carry this transaction's record, so its flag is not shown.";
/** A write's second look found the flag changed, said once the window is closed. */
const CHANGED_AFTER_CLOSE =
  "It changed while its window was open, so nothing was sent.";
/** Said on every flagged row to an admin who may never send Remove flag. */
const ONLY_APPROVER_REMOVES =
  "Only an approver with conversion rights can remove a flag.";
/** Where the reviewed release of a held conversion lives. */
const HELD_CONVERSIONS_PATH = "/conversion/held";

const TEXT = "text-head-sm text-gray-800 dark:text-gray-300";
const MUTED = "text-head-sm text-gray-600 dark:text-gray-400";
const STRONG = "text-head-sm font-semibold text-gray-900 dark:text-white";
const ALERT = "text-head-sm text-red-600 dark:text-red-500";

/**
 * The flag's reads. Each opening reads again and never draws an earlier
 * answer: the app's client keeps answers for 2 minutes and does not read
 * again on mount, so a flag that changed since would show its old source. A
 * failure is said at once, never retried behind the admin's back.
 */
const FRESH_READ = {
  staleTime: 0,
  gcTime: 0,
  refetchOnMount: "always",
  retry: false,
} as const;

/** The answer was read since this part appeared, and no read is running. */
function readFresh(query: {
  isFetchedAfterMount: boolean;
  isFetching: boolean;
}): boolean {
  return query.isFetchedAfterMount && !query.isFetching;
}

/** The record's type as the API names it, or null when it names neither. */
function recordType(answer: unknown): AdminV2TransactionType | null {
  if (!answer || typeof answer !== "object") return null;
  const type = (answer as { type?: unknown }).type;
  return ADMIN_V2_TRANSACTION_TYPES.find((known) => known === type) ?? null;
}

/** The record's currency code, or "" (read as THB, as the API stores a row with none). */
function recordCurrency(answer: unknown): string {
  if (!answer || typeof answer !== "object") return "";
  const currency = (answer as { currency?: unknown }).currency;
  return typeof currency === "string" ? currency : "";
}

/**
 * A row's or a record's amount, cut and never rounded, in its own currency
 * (#3106), the same in the list and in the window (#5304 review round 2,
 * L4). A type the API does not name reads with a conversion's 2 decimals.
 */
export function transactionAmount(row: Pick<Transaction, "amount">): string {
  return transactionMoney({
    amount: row.amount,
    currency: recordCurrency(row),
    type: recordType(row) ?? "conversion",
  });
}

/**
 * The id of the newest `transaction.flag` event, as Platform activity
 * answered it; null when there is none or it names no id.
 */
function newestFlagEventId(
  events: readonly AdminV2ActivityEvent[],
): string | null {
  const id = events.find((event) => event.action === "transaction.flag")?._id;
  return typeof id === "string" && id.trim() ? id : null;
}

/** What Remove flag does, said before it is sent. */
const REMOVE_CONSEQUENCE: Record<AdminV2TransactionType, string> = {
  conversion:
    "This releases the hold on the order, so it can count toward the member's withdrawable cashback and quest score again. Your note is kept with the flag and in Platform activity.",
  withdrawal:
    "The withdrawal is no longer marked as disputed. Your note is kept with the flag and in Platform activity.",
};

/** Why the system's flag is not removed here. */
function systemHoldWords(
  type: AdminV2TransactionType,
  hold: SystemHold,
): string {
  if (type === "withdrawal") {
    return "The system flagged this withdrawal, for example when its on-chain record failed.";
  }
  if (hold === "quarantined") {
    return "The system holds this conversion for review, for example after a failed integrity check. Review and release it on Held conversions, which checks it first.";
  }
  if (hold === "fx_pending") {
    return "The system holds this conversion until it can price it in US dollars.";
  }
  return "The system flagged this conversion, for example when a partner's postback failed a check.";
}

/** One press of Flag dispute or Remove flag, with its note, trimmed. */
type FlagWrite =
  | { flagged: true; note: string }
  /** What the window showed, so the yes can check the flag is unchanged. */
  | {
      flagged: false;
      note: string;
      /** The system's reason on the record. */
      shownReason: string | null;
      /** The `transaction.flag` event drawn as the admin's flag. */
      shownEventId: string | null;
    };

/** A write's second look found the flag changed since it was drawn. */
class FlagChangedError extends Error {
  constructor() {
    super(
      "It changed while this window was open, so nothing was sent. The flag is shown again as stored now.",
    );
  }
}

/**
 * Flag dispute's second look (#5304 review round 1, L6): the record read
 * again, and nothing is sent unless this row is still not flagged. A soft
 * flag the system set while the window was open would otherwise get an
 * admin's flag stacked on it, which would then read as an admin's flag alone
 * and be offered Remove flag. A read that fails throws its own error.
 */
async function checkStillUnflagged(id: string): Promise<void> {
  const state = readFlagState(await getTransactionDetail(id), id);
  if (!state || state.flagged) throw new FlagChangedError();
}

/**
 * Remove flag's second look, on the yes: the record and the newest flag event
 * read again, and nothing is sent unless the flag is still an admin's with
 * the system's reason the window showed (`mayStillRemove`, the redesign
 * page's rule), and that newest event is the one the window drew: the rule
 * alone passes any admin's flag set since (#5304 review round 1, L6; #5298
 * review round 4, L1). A read that fails throws its own error, so nothing is
 * sent on a guess. The server's own refusal to clear a system flag is #5305.
 */
async function checkStillAdmins(
  id: string,
  shownReason: string | null,
  shownEventId: string | null,
): Promise<void> {
  const [record, activity] = await Promise.all([
    getTransactionDetail(id),
    getPlatformActivity(flagActivityQuery(id)),
  ]);
  const events = activity.data ?? [];
  if (
    !mayStillRemove(record, id, events, shownReason) ||
    shownEventId === null ||
    newestFlagEventId(events) !== shownEventId
  ) {
    throw new FlagChangedError();
  }
}

type Props = {
  id: string;
  /** The heading's id: it names the window (`Modal` `labelledBy`). */
  headingId: string;
};

/**
 * The classic Transactions page's View window (#5304): the transaction, then
 * its flag, drawn from the stored record read fresh on each opening.
 *
 * Flag dispute is offered only on a row that is not flagged, so an admin's
 * flag is never stacked on the system's, and its yes reads the record again
 * first. Clearing a flag releases a hold (#5298 review round 1, H1), and the
 * server does not refuse to clear a system hold yet (#5305), so Remove flag
 * is offered only on an admin's flag, by the redesign page's rule
 * (`flagSource`): the newest `transaction.flag` event set it and the record
 * shows no hold of the system's. It asks first and reads the flag again on
 * the yes. Both are for an approver with conversion:manage, as on the API; a
 * refused write shows the server's words, in a toast once the window closed.
 */
export default function TransactionDetail({ id, headingId }: Props) {
  const queryClient = useQueryClient();
  const { apiRole, can, isHq } = usePermissions();
  const mayFlag = canFlagTransactions(apiRole, can);

  const detail = useQuery({
    queryKey: recordKey(id),
    queryFn: () => getTransactionDetail(id),
    ...FRESH_READ,
  });

  // What a write reads again once it ends: this row's record and flag events,
  // and the list's pages. Never another row's window: a write that ends after
  // this window closed would read the next one again, which empties its note
  // and closes its question (#5304 review round 2, L1).
  const readAgain = () => {
    for (const queryKey of [recordKey(id), flagEventsKey(id), TX_LIST_ROOT]) {
      void queryClient.invalidateQueries({ queryKey });
    }
  };

  // Whether this window is still open. A write that ends after it closed
  // says so in a toast: nothing else is left on screen to say it.
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);

  // Each write that ends while the window is open moves focus to the flag:
  // the pressed button was turned off while it ran, and a saved or changed
  // flag is drawn again without it, so focus would fall to the page.
  const flagArea = useRef<HTMLDivElement>(null);
  const [writesEnded, setWritesEnded] = useState(0);
  useEffect(() => {
    if (writesEnded > 0) flagArea.current?.focus();
  }, [writesEnded]);

  // One flag write at a time. The ref drops a second press that lands before
  // the window draws the first one as running.
  const writing = useRef(false);
  const flagWrite = useMutation({
    mutationFn: async ({
      type,
      write,
    }: {
      type: AdminV2TransactionType;
      write: FlagWrite;
    }) => {
      if (write.flagged) {
        await checkStillUnflagged(id);
      } else {
        await checkStillAdmins(id, write.shownReason, write.shownEventId);
      }
      return putTransactionFlag({
        id,
        type,
        flagged: write.flagged,
        reason: write.note,
      });
    },
    onSettled: () => {
      writing.current = false;
      if (open.current) setWritesEnded((count) => count + 1);
    },
    onSuccess: (_answer, { write }) => {
      if (open.current) {
        toast.success(write.flagged ? "Flag saved" : "Flag removed");
      } else {
        // Nothing on screen says which row it was, so the toast does.
        toast.success(
          write.flagged ? `Flag saved on ${id}` : `Flag removed from ${id}`,
        );
      }
      readAgain();
    },
    onError: (error) => {
      const changed = error instanceof FlagChangedError;
      if (changed) readAgain();
      if (!open.current) {
        const why = changed
          ? CHANGED_AFTER_CLOSE
          : getApiErrorMessage(error, NO_ANSWER);
        toast.error(`Could not save the flag on ${id}. ${why}`);
      }
    },
  });

  // The record's own lines, once it is read; the flag area always stays, so
  // focus put there survives the record being read again.
  let facts: ReactNode = null;
  let flag: ReactNode;
  if (!readFresh(detail)) {
    flag = (
      <p role="status" className={MUTED}>
        Loading…
      </p>
    );
  } else if (detail.isError) {
    flag = (
      <ReadFailed
        words={`Could not load this transaction. ${getApiErrorMessage(detail.error, NO_ANSWER)}`}
        onRetry={() => void detail.refetch()}
      />
    );
  } else {
    const answer = detail.data;
    const state = readFlagState(answer, id);
    const type = recordType(answer);
    if (!answer || !state || !type) {
      flag = (
        <ReadFailed
          words={NOT_THIS_RECORD}
          onRetry={() => void detail.refetch()}
        />
      );
    } else {
      facts = <p className={TEXT}>{`Amount: ${transactionAmount(answer)}`}</p>;
      const send = (write: FlagWrite) => {
        if (writing.current) return;
        writing.current = true;
        flagWrite.mutate({ type, write });
      };
      const failure = flagWrite.isError
        ? `Could not save the flag. ${getApiErrorMessage(flagWrite.error, NO_ANSWER)}`
        : null;
      flag = (
        <>
          <p className={TEXT}>Flagged: {state.flagged ? "yes" : "no"}</p>
          {state.flagged ? (
            <FlaggedBlock
              id={id}
              type={type}
              state={state}
              isHq={isHq}
              mayFlag={mayFlag}
              pending={flagWrite.isPending}
              send={send}
            />
          ) : (
            <FlagDispute
              note={state.note}
              mayFlag={mayFlag}
              pending={flagWrite.isPending}
              send={send}
            />
          )}
          {failure ? (
            <p role="alert" className={ALERT}>
              {failure}
            </p>
          ) : null}
        </>
      );
    }
  }

  return (
    <div className="space-y-3">
      <h4 id={headingId} className={STRONG}>
        {`Transaction ${id}`}
      </h4>
      {facts}
      <div
        ref={flagArea}
        role="group"
        aria-label="Flag"
        tabIndex={-1}
        className="space-y-3"
      >
        {flag}
      </div>
    </div>
  );
}

function ReadFailed({
  words,
  onRetry,
}: {
  words: string;
  onRetry: () => void;
}) {
  return (
    <div className="space-y-2">
      {/* Said as it appears, as a failed write is (#5304 review round 2, L3). */}
      <p role="alert" className={ALERT}>
        {words}
      </p>
      <ControlButton role="secondary" onClick={onRetry}>
        Try again
      </ControlButton>
    </div>
  );
}

/** The stored note on a flag this window cannot say an admin set. */
function LastAdminNote({ note }: { note: string | null }) {
  return note ? <p className={MUTED}>{`Last admin note: ${note}`}</p> : null;
}

/**
 * A row that is not flagged. A stored note is the last admin note, never why
 * a flag went: the system's releases clear an admin's flag without touching it.
 */
function FlagDispute({
  note,
  mayFlag,
  pending,
  send,
}: {
  note: string | null;
  mayFlag: boolean;
  pending: boolean;
  send: (write: FlagWrite) => void;
}) {
  return (
    <>
      <LastAdminNote note={note} />
      {mayFlag ? (
        <NoteForm
          label="Reason"
          placeholder="Why the member disputes it"
          actionLabel="Flag dispute"
          pending={pending}
          send={(text) => send({ flagged: true, note: text })}
        />
      ) : (
        <p className={MUTED}>
          Only an approver with conversion rights can flag a transaction.
        </p>
      )}
    </>
  );
}

/**
 * A flagged row. Who set the flag decides what is drawn, read from the stored
 * record and the newest `transaction.flag` event in Platform activity: an
 * admin's flag offers Remove flag; the system's (a hold on the record, or no
 * admin flag as the newest event) and an unknown one (still loading, failed,
 * or hidden from a country scope) do not, and say why. An admin who may
 * never send Remove flag is told that instead, in one line that reads the
 * same in every state (#5304 review round 2, L2).
 */
function FlaggedBlock({
  id,
  type,
  state,
  isHq,
  mayFlag,
  pending,
  send,
}: {
  id: string;
  type: AdminV2TransactionType;
  state: FlagState;
  isHq: boolean;
  mayFlag: boolean;
  pending: boolean;
  send: (write: FlagWrite) => void;
}) {
  const activity = useQuery({
    queryKey: flagEventsKey(id),
    queryFn: () => getPlatformActivity(flagActivityQuery(id)),
    ...FRESH_READ,
  });

  let source: ReactNode;
  if (!readFresh(activity)) {
    source = (
      <p role="status" className={MUTED}>
        Checking who flagged it…
      </p>
    );
  } else if (activity.isError) {
    source = (
      <>
        <ReadFailed
          words={`Could not check who flagged it. ${getApiErrorMessage(activity.error, NO_ANSWER)}`}
          onRetry={() => void activity.refetch()}
        />
        {mayFlag ? (
          <p className={MUTED}>
            Remove flag is off until it is known who flagged it.
          </p>
        ) : null}
        <LastAdminNote note={state.note} />
      </>
    );
  } else {
    const events = activity.data?.data ?? [];
    const by = flagSource(events, isHq, state.systemHold);
    if (by.kind === "admin") {
      source = (
        <AdminFlag
          type={type}
          state={state}
          source={by}
          shownEventId={newestFlagEventId(events)}
          mayFlag={mayFlag}
          pending={pending}
          send={send}
        />
      );
    } else if (by.kind === "system") {
      source = (
        <SystemFlag
          type={type}
          state={state}
          hold={by.hold}
          also={by.alsoAdmin}
          mayFlag={mayFlag}
        />
      );
    } else {
      source = (
        <>
          <p className={MUTED}>
            {mayFlag
              ? "Who flagged it is not shown for your country scope, so Remove flag is off here. An HQ admin can check it in Platform activity and remove it."
              : "Who flagged it is not shown for your country scope."}
          </p>
          <LastAdminNote note={state.note} />
        </>
      );
    }
  }

  return (
    <>
      {source}
      {mayFlag ? null : <p className={MUTED}>{ONLY_APPROVER_REMOVES}</p>}
    </>
  );
}

/**
 * An admin's flag with no hold of the system's on the record: the note, who
 * flagged it and when, then Remove flag, which asks first. A reason the
 * system stored with an earlier flag is said in both places: a release keeps
 * it, so this window cannot tell whether that flag is still on. The yes
 * carries that reason and the event drawn, so its second look can tell a
 * flag set since from this one.
 */
function AdminFlag({
  type,
  state,
  source,
  shownEventId,
  mayFlag,
  pending,
  send,
}: {
  type: AdminV2TransactionType;
  state: FlagState;
  source: FlaggedBy;
  shownEventId: string | null;
  mayFlag: boolean;
  pending: boolean;
  send: (write: FlagWrite) => void;
}) {
  const kept = state.systemReason;
  return (
    <>
      <p className={TEXT}>
        {`Flagged by ${source.by} · ${formatDateTime(source.at)}`}
      </p>
      <p className={TEXT}>
        {state.note ? `Note: ${state.note}` : "No note stored with this flag."}
      </p>
      {kept ? (
        <p className={MUTED}>
          {`The record also keeps a reason the system stored with an earlier flag: ${kept}. This page cannot tell whether that flag is still on. If it is, Remove flag clears it too.`}
        </p>
      ) : null}
      {mayFlag ? (
        <NoteForm
          label="Why remove the flag"
          placeholder="What you checked"
          actionLabel="Remove flag"
          pending={pending}
          send={(text) =>
            send({
              flagged: false,
              note: text,
              shownReason: kept,
              shownEventId,
            })
          }
          confirm={{
            question: "Remove the flag?",
            consequence: kept
              ? `${REMOVE_CONSEQUENCE[type]} If the system's flag (${kept}) is still on, this clears it too.`
              : REMOVE_CONSEQUENCE[type],
            yes: "Yes, remove the flag",
          }}
        />
      ) : null}
    </>
  );
}

/**
 * The system's flag: never removed here, even with an admin's flag on top,
 * since clearing it would release the system's hold without its check. Only
 * a conversion held for review links to Held conversions. Why Remove flag is
 * off is said only to an admin who could otherwise send it.
 */
function SystemFlag({
  type,
  state,
  hold,
  also,
  mayFlag,
}: {
  type: AdminV2TransactionType;
  state: FlagState;
  hold: SystemHold;
  also: FlaggedBy | null;
  mayFlag: boolean;
}) {
  return (
    <>
      <p className={STRONG}>Held by the system</p>
      <p className={TEXT}>{systemHoldWords(type, hold)}</p>
      {state.systemReason ? (
        <p className={MUTED}>
          {`Reason stored on the record: ${state.systemReason}`}
        </p>
      ) : null}
      {also ? (
        <p className={MUTED}>
          {`An admin also flagged it: ${also.by} · ${formatDateTime(also.at)}.`}
        </p>
      ) : null}
      {mayFlag ? (
        <p className={MUTED}>
          Remove flag is off here, because it would release the system&apos;s
          hold too.
        </p>
      ) : null}
      <LastAdminNote note={state.note} />
      {type === "conversion" && hold === "quarantined" ? (
        <ControlLink href={HELD_CONVERSIONS_PATH}>
          Open Held conversions
        </ControlLink>
      ) : null}
    </>
  );
}

/**
 * The note box and its button; the note stays in the box after a failure.
 * The note is required: the label says so, the count is read with the box,
 * and while the button is off for the note it says why (#5304 review round
 * 1, L3). With `confirm`, the button asks first and only the yes sends: focus
 * moves into the question, which is read with what it does, and Cancel brings
 * it back to the button (L1).
 */
function NoteForm({
  label,
  placeholder,
  actionLabel,
  pending,
  send,
  confirm,
}: {
  label: string;
  placeholder: string;
  actionLabel: string;
  pending: boolean;
  /** Sends the note, trimmed. */
  send: (note: string) => void;
  confirm?: { question: string; consequence: string; yes: string };
}) {
  const fieldId = useId();
  const questionId = useId();
  const consequenceId = useId();
  const problemId = useId();
  const [note, setNote] = useState("");
  const [asking, setAsking] = useState(false);
  const problem = flagNoteProblem(note);
  const why = problem ? problemId : undefined;

  const actionButton = useRef<HTMLButtonElement>(null);
  const question = useRef<HTMLDivElement>(null);
  // Where focus goes once the question opens or closes; never on first draw.
  const focusNext = useRef<"question" | "action" | null>(null);
  useEffect(() => {
    const next = focusNext.current;
    focusNext.current = null;
    if (next === "question") question.current?.focus();
    if (next === "action") actionButton.current?.focus();
  }, [asking]);

  const ask = () => {
    focusNext.current = "question";
    setAsking(true);
  };
  const cancel = () => {
    focusNext.current = "action";
    setAsking(false);
  };
  const sendNote = () => {
    setAsking(false);
    send(note.trim());
  };
  return (
    <div className="space-y-2">
      <Label htmlFor={fieldId} required>
        {label}
      </Label>
      <TextArea
        id={fieldId}
        value={note}
        onChange={setNote}
        rows={3}
        maxLength={FLAG_NOTE_MAX}
        disabled={pending}
        required
        placeholder={placeholder}
        hint={`${note.trim().length} of ${FLAG_NOTE_MAX} characters. Kept with the flag and in Platform activity.`}
      />
      {problem ? (
        <p id={problemId} className={MUTED}>
          {problem}
        </p>
      ) : null}
      {confirm && asking ? (
        <div
          ref={question}
          role="group"
          aria-labelledby={questionId}
          aria-describedby={consequenceId}
          tabIndex={-1}
          className="space-y-2"
        >
          <p id={questionId} className={STRONG}>
            {confirm.question}
          </p>
          <p id={consequenceId} className={TEXT}>
            {confirm.consequence}
          </p>
          <div className="flex flex-wrap gap-2">
            <ControlButton
              role="danger"
              disabled={pending || problem !== null}
              aria-describedby={why}
              onClick={sendNote}
            >
              {confirm.yes}
            </ControlButton>
            <ControlButton role="secondary" disabled={pending} onClick={cancel}>
              Cancel
            </ControlButton>
          </div>
        </div>
      ) : (
        <ControlButton
          ref={actionButton}
          role="secondary"
          disabled={pending || problem !== null}
          aria-describedby={why}
          onClick={() => (confirm ? ask() : sendNote())}
        >
          {actionLabel}
        </ControlButton>
      )}
    </div>
  );
}
