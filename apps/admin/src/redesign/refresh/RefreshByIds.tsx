"use client";

import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";

import { newIdempotencyKey } from "@/lib/api/moneyOperationsApi";

import Button from "../ui/Button";
import ConfirmDialog from "../ui/ConfirmDialog";
import DataTable, {
  type DataTableColumn,
  type DataTableStacked,
} from "../ui/DataTable";
import FormField from "../ui/FormField";
import IdCopy from "../ui/IdCopy";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import { applyIdsReread, previewIdsReread } from "./refreshApi";
import {
  MAX_REREAD_IDS,
  PARTNER_NAME,
  batchStoppedWords,
  countWords,
  idsApplyFailure,
  idsConfirm,
  idsDoneWords,
  idsPreviewFailure,
  idsResultRows,
  parseConversionIds,
  plural,
  reasonProblem,
  refusedAttempt,
  switchOffReason,
  type IdResultRow,
} from "./refreshModel";

/** The switch that keeps Apply off, as the page names it, and its reason. */
type SwitchedOff = { switchName: string; reason: string };

/**
 * One batch waiting on its reason: the IDs, the preview the server saved for
 * them, and the request id every press of Read again sends.
 */
type Attempt = { ids: string[]; previewToken: string; key: string };

/** Where focus goes once an outcome has been drawn. */
type FocusTarget = "status" | "alert" | "button";

const COLUMNS: readonly DataTableColumn<IdResultRow>[] = [
  {
    key: "id",
    header: "Conversion ID",
    width: "minmax(0, 1fr)",
    cell: (row) => (
      <IdCopy id={row.id} copyLabel={`Copy conversion ID ${row.id}`} />
    ),
  },
  {
    key: "result",
    header: "Result",
    width: "minmax(0, 1.6fr)",
    // #5211 review L3: what happened to our stored status, not only that
    // the ID was read.
    cell: (row) => (
      <StatusPill label={row.label} tone={row.tone} sub={row.words} />
    ),
  },
];

/**
 * Below 768px an ID read again is a card (#5707 S12): headed by the
 * conversion ID, with its ID (and Copy) and what happened to it as its facts.
 */
const RESULT_STACKED: DataTableStacked<IdResultRow> = {
  title: (row) => `Conversion ${row.id}`,
  facts: ["id", "result"],
};

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

/**
 * Page 22's second way in (board 1A, bottom): read a few conversions again
 * right now. Since #5211 it is a money operation, like the month's Apply: the
 * box checks the IDs with the server (a preview that reads nothing from the
 * partner), asks for a reason (board 1A draws none; the reason goes to
 * Platform activity), then the server reads the IDs again in one batch, in
 * the order typed, with one request id. Each ID's row says what happened to
 * our stored status (#5211 review L3): the move, no status change, not stored
 * by our checks, or why it was not read. The page keeps this box mounted in every
 * state, so a batch and its results survive a preview.
 *
 * The request id: every press of Read again in the dialog sends the same
 * one. When no clear answer came back, the batch may have run, so sending
 * the same IDs again (after Cancel) keeps that id and the server replays it
 * instead of reading twice. A refusal or a finished batch ends the id.
 *
 * One live region, always mounted, says the box is checking the IDs and then
 * how the batch ended, so the end is announced and focus lands there. A
 * failure to get ready is an alert in the server's words, with no Try again:
 * Read these again is still there.
 *
 * The switch that keeps Apply off greys this box too, with the same reason,
 * because one switch stops every partner re-read (founder, 2 Nov); the
 * server refuses it as well. Greyed, the box stays usable without sight
 * (review round 1, L3): the reason sits in a second live region, always
 * mounted, and is the description of the disabled field and button. When the
 * field or button held focus as it went grey, focus moves to the reason.
 */
export default function RefreshByIds({
  switchedOff,
}: {
  /** Set while partner re-reads are switched off; null while they are on. */
  switchedOff: SwitchedOff | null;
}) {
  const headingId = useId();
  const reasonId = useId();
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [checking, setChecking] = useState<number | null>(null);
  const [attempt, setAttempt] = useState<Attempt | null>(null);
  const [applying, setApplying] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [results, setResults] = useState<IdResultRow[]>([]);
  const [finished, setFinished] = useState("");
  const [focusTo, setFocusTo] = useState<{
    target: FocusTarget;
    n: number;
  } | null>(null);
  // A batch with no clear answer: its IDs and the request id it carried.
  const unsettled = useRef<{ ids: string[]; key: string } | null>(null);
  const focusCount = useRef(0);
  const alive = useRef(true);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const statusRef = useRef<HTMLParagraphElement | null>(null);
  const alertRef = useRef<HTMLParagraphElement | null>(null);
  const formRef = useRef<HTMLFormElement | null>(null);
  const reasonRef = useRef<HTMLDivElement | null>(null);
  // Read when the server answers, so the box sees the switch go off.
  const offRef = useRef(switchedOff);
  useEffect(() => {
    offRef.current = switchedOff;
  }, [switchedOff]);

  // Before paint, while the control just disabled still holds focus: browsers
  // drop that focus to the page body a moment later. Focus that is elsewhere
  // on the page stays where it is.
  const isOff = switchedOff !== null;
  useLayoutEffect(() => {
    if (!isOff) return;
    const focused = document.activeElement;
    if (focused && formRef.current?.contains(focused)) {
      reasonRef.current?.focus();
    }
  }, [isOff]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  // After the outcome is drawn, and after the dialog (if it just closed) has
  // handed focus back to whatever opened it.
  useEffect(() => {
    if (!focusTo) return;
    if (focusTo.target === "status") {
      statusRef.current?.focus();
    } else if (focusTo.target === "alert") {
      alertRef.current?.focus();
    } else if (buttonRef.current && !buttonRef.current.disabled) {
      buttonRef.current.focus();
    } else {
      reasonRef.current?.focus();
    }
  }, [focusTo]);

  function moveFocus(target: FocusTarget) {
    focusCount.current += 1;
    setFocusTo({ target, n: focusCount.current });
  }

  async function readAgain(event: FormEvent) {
    event.preventDefault();
    if (checking !== null || attempt !== null) return;
    const { ids, error: problem } = parseConversionIds(text);
    setError(problem);
    setFailure(null);
    if (problem) return;
    setResults([]);
    setFinished("");
    setChecking(ids.length);
    if (document.activeElement === buttonRef.current) {
      statusRef.current?.focus();
    }
    let previewToken: string;
    try {
      previewToken = await previewIdsReread(ids);
    } catch (refusal) {
      if (!alive.current) return;
      setChecking(null);
      setFailure(idsPreviewFailure(refusal));
      moveFocus("alert");
      return;
    }
    if (!alive.current) return;
    setChecking(null);
    const off = offRef.current;
    if (off) {
      setFinished(batchStoppedWords([], ids.length, off.switchName));
      moveFocus("status");
      return;
    }
    const held = unsettled.current;
    const key = held && sameIds(held.ids, ids) ? held.key : newIdempotencyKey();
    setConfirmError(null);
    setAttempt({ ids, previewToken, key });
  }

  async function confirm(reason: string) {
    if (!attempt || applying) return;
    const problem = reasonProblem(reason);
    if (problem) {
      setConfirmError(problem);
      return;
    }
    const sent = attempt;
    setConfirmError(null);
    setApplying(true);
    try {
      const answer = await applyIdsReread({
        conversion_ids: sent.ids,
        reason,
        confirm: true,
        preview_token: sent.previewToken,
        idempotency_key: sent.key,
      });
      if (!alive.current) return;
      unsettled.current = null;
      setResults(idsResultRows(answer));
      setFinished(idsDoneWords(answer));
      setApplying(false);
      setAttempt(null);
      moveFocus("status");
    } catch (refusal) {
      if (!alive.current) return;
      unsettled.current = refusedAttempt(refusal)
        ? null
        : { ids: sent.ids, key: sent.key };
      setApplying(false);
      setConfirmError(idsApplyFailure(refusal));
    }
  }

  function cancel() {
    if (applying) return;
    setAttempt(null);
    setConfirmError(null);
    moveFocus("button");
  }

  const statusWords =
    checking !== null
      ? `Checking ${countWords(checking)} ${plural(checking, "ID", "IDs")}…`
      : finished;
  const confirmWords = idsConfirm(attempt?.ids.length ?? 0);

  return (
    <section
      aria-labelledby={headingId}
      className="rounded-ggc-2xl border-ggc-line bg-ggc-surface flex flex-col gap-4 border px-6 py-5"
    >
      <div className="flex flex-col gap-0.5">
        <h2
          id={headingId}
          className="text-ggc-card-title text-ggc-ink m-0 font-bold"
        >
          Refresh these conversion IDs
        </h2>
        <p className="text-ggc-caption text-ggc-ink-faint m-0">
          {`The other way in: read a few ${PARTNER_NAME} conversions again right now. Moved here from Conversion lists.`}
        </p>
      </div>
      {/* Always mounted, so a screen reader hears the box go grey; empty, it
          takes no room. */}
      <div
        ref={reasonRef}
        id={reasonId}
        role="status"
        tabIndex={-1}
        className={switchedOff ? "flex flex-col gap-1 outline-none" : "sr-only"}
      >
        {switchedOff ? (
          <>
            <StateBlock variant="off" switchName={switchedOff.switchName} />
            <p className="text-ggc-caption text-ggc-ink-faint m-0">
              {`${switchOffReason(switchedOff.reason)} Reading these IDs again waits until it is back on.`}
            </p>
          </>
        ) : null}
      </div>
      <form
        ref={formRef}
        onSubmit={readAgain}
        className="flex flex-wrap items-start gap-3"
      >
        <FormField
          className="min-w-[220px] flex-[2_1_280px]"
          label="Conversion IDs, one or many"
          mono
          autoComplete="off"
          spellCheck={false}
          placeholder="670041412 | 671101377"
          value={text}
          state={error ? "invalid" : "default"}
          help={
            error ??
            `Up to ${MAX_REREAD_IDS} at a time; separate them with |, a comma or a space.`
          }
          live={Boolean(error)}
          disabled={isOff}
          aria-describedby={isOff ? reasonId : undefined}
          onChange={(event) => setText(event.target.value)}
        />
        <Button
          ref={buttonRef}
          type="submit"
          variant="secondary"
          className="mt-[26px]"
          disabled={checking !== null || attempt !== null || isOff}
          aria-describedby={isOff ? reasonId : undefined}
        >
          Read these again
        </Button>
      </form>
      {failure ? (
        <p
          ref={alertRef}
          role="alert"
          tabIndex={-1}
          className="text-ggc-body text-ggc-danger m-0 outline-none"
        >
          {failure}
        </p>
      ) : null}
      {/* Always mounted, so screen readers hear every change to it; empty,
          it takes no room. */}
      <p
        ref={statusRef}
        role="status"
        tabIndex={-1}
        className={
          statusWords
            ? "text-ggc-caption text-ggc-ink-muted m-0 outline-none"
            : "sr-only"
        }
      >
        {statusWords}
      </p>
      {results.length > 0 ? (
        <DataTable
          title="Read again"
          columns={COLUMNS}
          rows={results}
          rowKey={(row) => row.id}
          minWidth={480}
          density="compact"
          stacked={RESULT_STACKED}
        />
      ) : null}
      <ConfirmDialog
        open={attempt !== null}
        title={confirmWords.title}
        consequence={confirmWords.consequence}
        confirmLabel="Read again"
        reason={{ required: true }}
        busy={applying}
        error={confirmError}
        onConfirm={confirm}
        onCancel={cancel}
      />
    </section>
  );
}
