"use client";

import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import { useId, useMemo, useState, type ReactNode } from "react";

import type { MarketAvailabilityView } from "@/lib/api";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

import ProviderSwitch from "../sign-in-options/ProviderSwitch";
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
export function SignupsControl({ row, canEdit, onAsk }: Props) {
  if (!row.state) return NOT_KNOWN;
  if (row.isHome) {
    return (
      <StatusPill
        label="Open"
        tone="positive"
        sub="Home country, always open"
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

/**
 * The question in words, from the country as the list reads now. While a read
 * of the list is out (`checking`), it says no state at all, so nothing on
 * screen can be older than that read.
 */
function dialogWords(
  ask: SwitchAsk,
  row: MarketRow,
  counts: MarketCounts,
  checking: boolean,
): DialogWords {
  const name = row.name;
  const words: DialogWords =
    ask.kind === "signups"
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
            confirmLabel: `Close new sign-ups in ${name}`,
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
            confirmLabel: `Pause withdrawals in ${name}`,
            tone: "danger",
            reason: { required: true, label: "Why are withdrawals pausing?" },
          };
  if (!checking) return words;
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
 * One flow per page: `ask` opens the question, `ui` draws it and the toast.
 *
 * The page does not read the list again on its own while it stays open, so
 * every question reads it again when it opens, and every refusal reads it
 * again too. The question is worded from the list each time it is drawn.
 * While any read of the list is out (or waits for the network), the question
 * says it is checking and shows no state, and a press sends nothing. Once
 * read, a question the list no longer supports (the country already reads as
 * asked, it can no longer resume, or it has no state) closes without sending.
 *
 * Each draw sees the query as it is at that moment (`useQuery` builds its
 * result from the cache on every render), so a read started in a click
 * handler already reads as out on the draw that click causes, and a read
 * that has answered is never drawn with the data from before it.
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
  // A press while the question was still checking: it sent nothing, and says so.
  const [pressedEarly, setPressedEarly] = useState(false);

  const stateKnown = !overview.isError;
  const { data } = overview;
  const rows = useMemo(
    () => (data ? buildMarketRows(data.countries, data.view, data.chrome) : []),
    [data],
  );
  const rowFor = (code: string) => rows.find((row) => row.code === code);

  // A read of the list is out, or paused until the network is back.
  const checking = overview.fetchStatus !== "idle";

  /** Reads the list again; the read starts before the next draw. */
  function readAgain() {
    void queryClient.refetchQueries({ queryKey: MARKETS_OVERVIEW_KEY });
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
      setPending(null);
      setError(null);
      setToast(doneToast(ask, row, view));
    },
    onError: (failure) => {
      setError(getApiErrorMessage(failure, "The change was not saved."));
      // So each switch, and the question, show what is stored.
      readAgain();
    },
  });

  const live = pending ? rowFor(pending.code) : undefined;

  // Both closings below run during this render, before the dialog can draw
  // again. A write still out keeps the question open until the server answers.
  if (pending && !save.isPending) {
    if (!stateKnown) {
      // 1F under an open question: keep the refusal in view.
      const unknown =
        "The switches could not be read again, so their state is unknown.";
      setPending(null);
      setError(null);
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
    } else if (!checking) {
      const gone = questionGone(pending, live, save.isError);
      if (gone) {
        setPending(null);
        setError(null);
        setToast(gone);
      }
    }
  }
  if (pressedEarly && !checking) setPressedEarly(false);

  function confirm(current: SwitchAsk, row: MarketRow, reason: string) {
    // The question has not shown the state yet, so the press confirmed nothing.
    if (checking) {
      setPressedEarly(true);
      return;
    }
    // The server refuses a longer reason; say so before sending it.
    if (!current.next && reason.length > HOLD_REASON_MAX) {
      setError(
        `Keep the reason to ${HOLD_REASON_MAX} characters or fewer. It has ${reason.length}.`,
      );
      return;
    }
    save.mutate({ ask: current, row, reason });
  }

  function ask(next: SwitchAsk) {
    const row = rowFor(next.code);
    if (!canEdit(next.code) || !stateKnown || !row?.state) return;
    // The home country is never closed: every account that cannot be placed falls back to it.
    if (next.kind === "signups" && row.isHome) return;
    save.reset();
    setError(null);
    setPressedEarly(false);
    setPending(next);
    readAgain();
  }

  // While this question's read is out, the last question's numbers are not shown.
  const counts = countsForCountry(
    summary.isFetching
      ? { status: "pending" }
      : summary.isError
        ? { status: "error", error: summary.error }
        : summary.data
          ? { status: "success", data: summary.data }
          : { status: "pending" },
    pending?.code ?? "",
  );
  const words =
    pending && live ? dialogWords(pending, live, counts, checking) : null;
  const shownError =
    pressedEarly && checking && live
      ? `Still checking the current state of ${live.name}. Nothing was sent: confirm again once the question shows it.`
      : error;

  const ui = (
    <>
      {pending && live && words ? (
        <ConfirmDialog
          open
          title={words.title}
          consequence={words.consequence}
          confirmLabel={words.confirmLabel}
          tone={words.tone}
          reason={words.reason}
          check={words.check}
          busy={save.isPending}
          error={shownError}
          onConfirm={(reason) => confirm(pending, live, reason)}
          onCancel={() => {
            setPending(null);
            setError(null);
          }}
        />
      ) : null}
      <Toast message={toast} onClose={() => setToast(null)} />
    </>
  );

  return { ask, ui };
}
