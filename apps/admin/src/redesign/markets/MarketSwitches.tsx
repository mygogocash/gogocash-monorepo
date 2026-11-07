"use client";

import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

import type { MarketAvailabilityView } from "@/lib/api";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

import ProviderSwitch from "../sign-in-options/ProviderSwitch";
import Button from "../ui/Button";
import ConfirmDialog from "../ui/ConfirmDialog";
import StatusPill from "../ui/StatusPill";
import Toast, { type ToastMessage } from "../ui/Toast";
import {
  MARKETS_OVERVIEW_KEY,
  MARKETS_SUMMARY_KEY,
  loadMarketsSummary,
  setMarketSwitch,
  type MarketsOverview,
} from "./marketsApi";
import {
  HOLD_REASON_MAX,
  buildMarketRows,
  closeConsequence,
  countsForCountry,
  feeRuleWords,
  openCheck,
  openConsequence,
  pauseConsequence,
  resumeConsequence,
  type MarketCounts,
  type MarketRow,
} from "./marketsModel";

/**
 * The two switches of a country and the question each flip asks first.
 * Close new sign-ups (1D) and pause withdrawals (1E) ask for a reason and
 * show the counts; opening and resuming ask too, without a reason. Opening
 * says when payouts start with it, and asks for a tick when the country has no
 * fee rule. Every flip takes effect right away on the server
 * (`PATCH /admin/market-availability`, Super Admin only).
 */

type SwitchKind = "signups" | "withdrawals";

/**
 * A flip asked for: which country, which switch, and the state asked for.
 * It carries no state of the country: the question is worded from the list
 * as it reads now, every time it is drawn.
 */
export type SwitchAsk = { code: string; kind: SwitchKind; next: boolean };

type Props = {
  row: MarketRow;
  canEdit: boolean;
  onAsk: (ask: SwitchAsk) => void;
};

const NOT_KNOWN = (
  <StatusPill label="Not known" tone="neutral" sub="The state did not load" />
);

/** New sign-ups: a switch for a Super Admin, words for everyone else. */
export function SignupsControl({
  row,
  canEdit,
  onAsk,
  homeNote = true,
}: Props & {
  /** Says the home country is always open; off where the line already says it (1A). */
  homeNote?: boolean;
}) {
  if (!row.state) return NOT_KNOWN;
  if (row.isHome) {
    return (
      <StatusPill
        label="Open"
        tone="positive"
        sub={homeNote ? "Home country, always open" : undefined}
      />
    );
  }
  const open = row.state.launched;
  if (!canEdit) {
    return (
      <StatusPill
        label={open ? "Open" : "Closed"}
        tone={open ? "positive" : "neutral"}
      />
    );
  }
  return (
    <span className="flex items-center gap-2">
      <ProviderSwitch
        label={`New sign-ups in ${row.name}`}
        checked={open}
        onChange={(next) => onAsk({ code: row.code, kind: "signups", next })}
      />
      <span className="text-ggc-body text-ggc-ink">
        {open ? "Open" : "Closed"}
      </span>
    </span>
  );
}

/** Withdrawals: resuming needs a fee rule; a closed country pays nothing out. */
export function WithdrawalsControl({ row, canEdit, onAsk }: Props) {
  const noteId = useId();
  if (!row.state) return NOT_KNOWN;
  const running = row.state.withdrawalsEnabled;
  const cannotResume = !running && row.feeRule === "missing";
  const note =
    running && !row.state.launched && !row.isHome
      ? "No withdrawals while closed"
      : cannotResume
        ? "Add a fee rule to resume"
        : undefined;
  if (!canEdit) {
    return <StatusPill status={running ? "Running" : "Paused"} sub={note} />;
  }
  return (
    <span className="flex flex-col gap-0.5">
      <span className="flex items-center gap-2">
        {/* Off but focusable, so the note reaches keyboard and screen-reader users. */}
        <ProviderSwitch
          label={`Withdrawals in ${row.name}`}
          checked={running}
          disabled={cannotResume}
          focusableWhenDisabled
          describedBy={note ? noteId : undefined}
          onChange={(next) =>
            onAsk({ code: row.code, kind: "withdrawals", next })
          }
        />
        <span className="text-ggc-body text-ggc-ink">
          {running ? "Running" : "Paused"}
        </span>
      </span>
      {note ? (
        <span id={noteId} className="text-ggc-caption text-ggc-ink-faint">
          {note}
        </span>
      ) : null}
    </span>
  );
}

/** The fee rule in words; Missing is the amber pill (resuming needs one). */
export function FeeRuleText({ row }: { row: MarketRow }) {
  if (!row.feeRule) return <span className="text-ggc-ink-faint">—</span>;
  if (row.feeRule === "missing") {
    return (
      <StatusPill
        label="Missing"
        tone="warning"
        sub="Add one in Fee structure"
      />
    );
  }
  return <span>{feeRuleWords(row.feeRule)}</span>;
}

type DialogWords = {
  title: string;
  consequence: string;
  confirmLabel: string;
  tone: "primary" | "danger";
  reason?: { required: boolean; label: string };
  check?: string;
};

/** The question in words, from the country as the list reads now. */
function dialogWords(
  ask: SwitchAsk,
  row: MarketRow,
  counts: MarketCounts,
): DialogWords {
  const name = row.name;
  return ask.kind === "signups"
    ? ask.next
      ? {
          title: `Open new sign-ups in ${name}?`,
          consequence: openConsequence(row),
          confirmLabel: `Open new sign-ups in ${name}`,
          tone: "primary",
          check: openCheck(row),
        }
      : {
          title: `Close new sign-ups in ${name}?`,
          consequence: closeConsequence(name, counts),
          // Board 1D's button; the title names the country.
          confirmLabel: "Close sign-ups",
          tone: "danger",
          reason: { required: true, label: "Why are new sign-ups closing?" },
        }
    : ask.next
      ? {
          title: `Resume withdrawals in ${name}?`,
          consequence: resumeConsequence(row),
          confirmLabel: `Resume withdrawals in ${name}`,
          tone: "primary",
          check: `I checked that ${name} has a fee rule and that a withdrawal there has gone through end to end.`,
        }
      : {
          title: `Pause withdrawals in ${name}?`,
          consequence: pauseConsequence(row, counts),
          // Board 1E's button; the title names the country.
          confirmLabel: "Pause withdrawals",
          tone: "danger",
          reason: { required: true, label: "Why are withdrawals pausing?" },
        };
}

/**
 * A drawn question while the list is read again: it says no state at all, so
 * nothing on screen can be older than that read.
 */
function checkingWords(words: DialogWords, name: string): DialogWords {
  return {
    ...words,
    consequence: `Checking the current state of ${name}…`,
    check: undefined,
  };
}

/**
 * Why a question no longer stands, once the list has been read again: the
 * country already reads as asked, it can no longer resume, or it has no state.
 * Null while the question still stands. `refused` says the change was sent
 * once and refused, so it is not sent again.
 */
function questionGone(
  ask: SwitchAsk,
  row: MarketRow | undefined,
  refused: boolean,
): ToastMessage | null {
  const closed = `so the question closed without sending it${refused ? " again" : ""}.`;
  if (!row?.state) {
    return {
      title: "The question closed",
      text: `The state read again has nothing for ${row?.name ?? ask.code}, ${closed}`,
    };
  }
  const now =
    ask.kind === "signups" ? row.state.launched : row.state.withdrawalsEnabled;
  if (now === ask.next) {
    const already =
      ask.kind === "signups"
        ? `New sign-ups are already ${ask.next ? "open" : "closed"} in ${row.name}`
        : `Withdrawals are already ${ask.next ? "running" : "paused"} in ${row.name}`;
    return {
      title: already,
      text: `The state read again already shows this, ${closed}`,
    };
  }
  // The switch it came from is off now: the server refuses a resume with no fee rule.
  if (ask.kind === "withdrawals" && ask.next && row.feeRule === "missing") {
    return {
      title: `Withdrawals in ${row.name} cannot resume`,
      text: `The state read again shows no fee rule for ${row.name}, ${closed} Add one in Fee structure first.`,
    };
  }
  return null;
}

/** What opening left running, in the words of the view the server answered. */
function payoutsAfterOpening(
  view: MarketAvailabilityView,
  code: string,
): string | undefined {
  const state = view.availability[code];
  if (!state) return undefined;
  return state.withdrawalsEnabled
    ? "Withdrawals are running there too."
    : "Withdrawals there stay paused.";
}

function doneToast(
  ask: SwitchAsk,
  row: MarketRow,
  view: MarketAvailabilityView,
): ToastMessage {
  const name = row.name;
  if (ask.kind === "signups") {
    return ask.next
      ? {
          title: `New sign-ups open in ${name}`,
          text: payoutsAfterOpening(view, ask.code),
        }
      : {
          title: `New sign-ups closed in ${name}`,
          text: "Members already there keep their accounts, but cannot ask for a withdrawal until it opens again.",
        };
  }
  if (!ask.next) return { title: `Withdrawals paused in ${name}` };
  // A closed country pays nothing out, so say when the resumed ones start.
  const closed = !row.isHome && view.availability[ask.code]?.launched === false;
  return {
    title: `Withdrawals resumed in ${name}`,
    text: closed ? `They start when new sign-ups open in ${name}.` : undefined,
  };
}

/** The server's words as a sentence, so another can follow. */
function asSentence(text: string): string {
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

/** The page's Markets read (`useMarketsOverview`), which the questions are worded from. */
type MarketsRead = Pick<
  UseQueryResult<MarketsOverview>,
  "data" | "isError" | "fetchStatus"
>;

/**
 * An admin waiting on a read of the drawn question: after a refusal, or after
 * a press while it was checking (`early`). `key` is the question as it was
 * drawn then.
 */
type Waiting = { key: string; early: boolean };

// Client-only, as the kit's Toast and ConfirmDialog are: the line is drawn at
// the body on the first client render, so it is in the page before any
// question needs it.
const subscribeNoop = () => () => {};
const clientSnapshot = () => true;
const serverSnapshot = () => false;

/**
 * What a question says before it opens, while its read is out: a polite live
 * region that is always in the page, so a screen reader hears it, with Cancel
 * for a read that waits for the network. Focus stays on the switch meanwhile,
 * and Escape ends the question there, as it does once the question opens.
 * It is drawn at the body, so a transformed page column cannot move it. It is
 * the one page part outside the kit that does (#5210): a waiting line, not a
 * dialog, and the kit's Toast closes on its own after 6 seconds and holds no
 * action, so it cannot carry Cancel. The gate that keeps every other page
 * pop-up in the kit Dialog lists it, with this reason, in
 * `src/lib/redesignPortalsGate.test.ts`.
 */
function QuestionWaiting({
  text,
  onCancel,
}: {
  text: string | null;
  onCancel: () => void;
}) {
  const mounted = useSyncExternalStore(
    subscribeNoop,
    clientSnapshot,
    serverSnapshot,
  );
  const waiting = text !== null;
  // Capture phase, as the kit's ConfirmDialog: it runs before the page's own
  // Escape handlers, such as a side panel behind the line.
  useEffect(() => {
    if (!waiting) return undefined;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onCancel();
    }
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [waiting, onCancel]);
  if (!mounted) return null;
  return createPortal(
    <div className="pointer-events-none fixed inset-x-0 bottom-[calc(var(--admin-dock-height,0px)+1.5rem)] z-50 flex justify-center px-4">
      <div
        className={
          text
            ? "rounded-ggc-xl border-ggc-line bg-ggc-surface shadow-ggc-dialog font-ggc pointer-events-auto flex max-w-[520px] items-center gap-3 border py-2.5 pr-2.5 pl-4"
            : undefined
        }
      >
        <p role="status" className="text-ggc-body text-ggc-ink m-0">
          {text}
        </p>
        {text ? (
          <Button variant="secondary" size="sm" onClick={onCancel}>
            Cancel
          </Button>
        ) : null}
      </div>
    </div>,
    document.body,
  );
}

/**
 * One flow per page: `ask` asks the question, `ui` draws it and the toast.
 *
 * The page does not read the list again on its own while it stays open, so
 * every question reads it again when it is asked (close and pause read the
 * counts again too), and every refusal reads the list again. The question is
 * worded from the list each time it is drawn.
 *
 * No question is drawn until its own read answers (and, for close and pause,
 * its counts): meanwhile a polite line says it is checking, and focus stays on
 * the switch. It then opens with what it does as its description, so a screen
 * reader hears that as focus moves in. A question the read no longer supports
 * (the country already reads as asked, it can no longer resume, or it has no
 * state) closes without sending, and the toast says why.
 *
 * Once drawn, a later read (after a refusal, or any other) turns the question
 * to "Checking the current state of …" with no state, and a press sends
 * nothing. The dialog is keyed by its words, so a read that answers with a
 * different question draws it anew: focus moves in again, a screen reader
 * reads it as it is now, and the reason and the tick start empty, since they
 * were given for the question as it read before. A read that answers with the
 * same question keeps the reason and the tick, and an admin waiting on it (a
 * refusal or an early press) is told in the dialog's alert that it has not
 * changed.
 *
 * Each draw sees the query as it is at that moment (`useQuery` builds its
 * result from the cache on every render), so a read started in a click
 * handler already reads as out on the draw that click causes, and a read
 * that has answered is never drawn with the data from before it. So once a
 * question is asked, the first draw with no read out comes after its read.
 *
 * React can apply a click's update after a draw that set state, and drop what
 * that draw set. So the question being drawn is set only while drawing, never
 * by a handler; a closing is found again on the next draw; and the read-again
 * note is worked out on each draw rather than kept.
 *
 * A refusal stays in the dialog in the server's words. If a read fails
 * (`isError`, the page shows 1F), the question closes, so nothing can be sent
 * while the state is unknown; a refusal then moves to the toast, and a
 * question with nothing sent says so instead.
 */
export function useMarketSwitchFlow(
  overview: MarketsRead,
  /** Whether this admin may flip this country's switches (`canSwitchMarket`). */
  canEdit: (code: string) => boolean,
): {
  ask: (ask: SwitchAsk) => void;
  ui: ReactNode;
} {
  const queryClient = useQueryClient();
  const [pending, setPending] = useState<SwitchAsk | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  // The question whose read has answered, so it is drawn. Written only while
  // drawing; each question is a new object, so a new one starts undrawn.
  const [drawnFor, setDrawnFor] = useState<SwitchAsk | null>(null);
  // An admin waiting on a read. Set only by handlers; the note it leads to is
  // worked out on each draw.
  const [waiting, setWaiting] = useState<Waiting | null>(null);
  // What had focus when the question was asked (the switch), so ending it on
  // the checking line hands focus back, as the dialog does once open.
  const opener = useRef<HTMLElement | null>(null);

  const stateKnown = !overview.isError;
  const { data } = overview;
  const rows = useMemo(
    () => (data ? buildMarketRows(data.countries, data.view, data.chrome) : []),
    [data],
  );
  const rowFor = (code: string) => rows.find((row) => row.code === code);

  // A read of the list is out, or paused until the network is back.
  const checking = overview.fetchStatus !== "idle";

  /**
   * Reads the list again, and the counts for a close or pause; each read
   * starts before the next draw. A counts read is skipped while its query is
   * off: turning it on for the question reads it.
   */
  function readAgain(withCounts = false) {
    void queryClient.refetchQueries({ queryKey: MARKETS_OVERVIEW_KEY });
    if (withCounts) {
      void queryClient.refetchQueries({ queryKey: MARKETS_SUMMARY_KEY });
    }
  }

  /** Closes the question and forgets all it showed. */
  function endQuestion() {
    setPending(null);
    setError(null);
    setWaiting(null);
  }

  /**
   * Cancel or Escape on the checking line: the question ends before it
   * opened, and focus goes back to the switch it was asked from.
   */
  function cancelWaiting() {
    endQuestion();
    const from = opener.current;
    if (from && from !== document.body && from.isConnected) from.focus();
  }

  // The counts only matter to close and pause, so they are read when one asks:
  // every such question reads them afresh (`staleTime: 0` over the app's 2
  // minute cache), and a failure is said at once rather than retried.
  const summary = useQuery({
    queryKey: MARKETS_SUMMARY_KEY,
    queryFn: loadMarketsSummary,
    enabled: pending !== null && !pending.next,
    staleTime: 0,
    retry: false,
  });

  const save = useMutation({
    mutationFn: ({
      ask,
      reason,
    }: {
      ask: SwitchAsk;
      row: MarketRow;
      reason: string;
      /** The question as drawn when it was sent. */
      key: string;
    }) =>
      setMarketSwitch({
        market: ask.code,
        ...(ask.kind === "signups"
          ? { launched: ask.next }
          : { withdrawalsEnabled: ask.next }),
        ...(ask.next ? {} : { holdReason: reason }),
      }),
    onSuccess: (view, { ask, row }) => {
      queryClient.setQueryData<MarketsOverview>(MARKETS_OVERVIEW_KEY, (old) =>
        old ? { ...old, view } : old,
      );
      // A read still out may have read before this write, and would draw the
      // old state over it. Read again: the new read cancels that one, so the
      // newest read wins, and what else it carries (a country just added) is
      // not lost.
      if (queryClient.isFetching({ queryKey: MARKETS_OVERVIEW_KEY }) > 0) {
        void queryClient.invalidateQueries({ queryKey: MARKETS_OVERVIEW_KEY });
      }
      endQuestion();
      setToast(doneToast(ask, row, view));
    },
    onError: (failure, { key }) => {
      setError(getApiErrorMessage(failure, "The change was not saved."));
      // So each switch, and the question, show what is stored.
      setWaiting({ key, early: false });
      readAgain();
    },
  });

  const live = pending ? rowFor(pending.code) : undefined;

  // Both closings below run during this render, before the dialog can draw
  // again. A write still out keeps the question open until the server answers.
  let open = pending;
  if (pending && !save.isPending) {
    if (!stateKnown) {
      // 1F under an open question: keep the refusal in view.
      const unknown =
        "The switches could not be read again, so their state is unknown.";
      endQuestion();
      // `save` is reset on every question, so an error here is this question's refusal.
      setToast(
        save.isError
          ? {
              title: "The change was not saved",
              text: `${error ? `${asSentence(error)} ` : ""}${unknown}`,
            }
          : {
              title: "The question closed",
              text: `${unknown} Nothing was sent.`,
            },
      );
      open = null;
    } else if (!checking) {
      const gone = questionGone(pending, live, save.isError);
      if (gone) {
        endQuestion();
        setToast(gone);
        open = null;
      }
    }
  }

  // Close and pause are worded with the counts, so their read counts too.
  const countsNeeded = open !== null && !open.next;
  // Anything the question is worded from is being read (or waits for the network).
  const reading = checking || (countsNeeded && summary.fetchStatus !== "idle");

  // The question is drawn from the first draw with nothing out: its read has
  // answered by then. Later reads keep it drawn, with no state while out.
  const drawn = open !== null && (drawnFor === open || !reading);
  if (open && drawn && drawnFor !== open) setDrawnFor(open);

  // The counts as last read. They are shown only when no read is out, and by
  // then this question's own counts read has answered.
  const counts = countsForCountry(
    summary.isError
      ? { status: "error", error: summary.error }
      : summary.data
        ? { status: "success", data: summary.data }
        : { status: "pending" },
    open?.code ?? "",
  );
  const words = open && live ? dialogWords(open, live, counts) : null;
  // The dialog's key: the question as last read. While a read is out it stays
  // the one drawn, so only a read that changes the question draws it anew.
  const wordsKey = words ? JSON.stringify(words) : "";

  function confirm(current: SwitchAsk, row: MarketRow, reason: string) {
    // The question does not show the state yet, so the press confirmed nothing.
    if (reading) {
      setWaiting({ key: wordsKey, early: true });
      return;
    }
    setWaiting(null);
    // The server refuses a longer reason; say so before sending it.
    if (!current.next && reason.length > HOLD_REASON_MAX) {
      setError(
        `Keep the reason to ${HOLD_REASON_MAX} characters or fewer. It has ${reason.length}.`,
      );
      return;
    }
    save.mutate({ ask: current, row, reason, key: wordsKey });
  }

  function ask(next: SwitchAsk) {
    const row = rowFor(next.code);
    if (!canEdit(next.code) || !stateKnown || !row?.state) return;
    // The home country is never closed: every account that cannot be placed falls back to it.
    if (next.kind === "signups" && row.isHome) return;
    save.reset();
    endQuestion();
    opener.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    setPending(next);
    readAgain(!next.next);
  }

  const shown =
    words && live ? (reading ? checkingWords(words, live.name) : words) : null;
  // A read the admin waited on has answered, and the question is as it was.
  const unchanged = waiting !== null && !reading && waiting.key === wordsKey;
  const shownError =
    live && waiting?.early && reading
      ? `Still checking the current state of ${live.name}. Nothing was sent: confirm again once the question shows it.`
      : live && unchanged
        ? `${error ? `${asSentence(error)} ` : ""}${live.name} was read again, and the question has not changed.`
        : error;
  const paused =
    overview.fetchStatus === "paused" ||
    (countsNeeded && summary.fetchStatus === "paused");
  const waitingLine =
    open && !drawn
      ? `Checking the current state of ${live?.name ?? open.code}…${paused ? " Waiting for the network to come back." : ""}`
      : null;

  const ui = (
    <>
      {open && drawn && live && shown ? (
        <ConfirmDialog
          key={wordsKey}
          open
          title={shown.title}
          consequence={shown.consequence}
          confirmLabel={shown.confirmLabel}
          tone={shown.tone}
          reason={shown.reason}
          check={shown.check}
          busy={save.isPending}
          error={shownError}
          onConfirm={(reason) => confirm(open, live, reason)}
          onCancel={endQuestion}
        />
      ) : null}
      <QuestionWaiting text={waitingLine} onCancel={cancelWaiting} />
      <Toast message={toast} onClose={() => setToast(null)} />
    </>
  );

  return { ask, ui };
}
