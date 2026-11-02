"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState, type ReactNode } from "react";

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

export type SwitchAsk = { row: MarketRow; kind: SwitchKind; next: boolean };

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
        onChange={(next) => onAsk({ row, kind: "signups", next })}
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
          onChange={(next) => onAsk({ row, kind: "withdrawals", next })}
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

function dialogWords(ask: SwitchAsk, counts: MarketCounts): DialogWords {
  const name = ask.row.name;
  if (ask.kind === "signups") {
    return ask.next
      ? {
          title: `Open new sign-ups in ${name}?`,
          consequence: openConsequence(ask.row),
          confirmLabel: `Open new sign-ups in ${name}`,
          tone: "primary",
          check: openCheck(ask.row),
        }
      : {
          title: `Close new sign-ups in ${name}?`,
          consequence: closeConsequence(name, counts),
          confirmLabel: `Close new sign-ups in ${name}`,
          tone: "danger",
          reason: { required: true, label: "Why are new sign-ups closing?" },
        };
  }
  return ask.next
    ? {
        title: `Resume withdrawals in ${name}?`,
        consequence: resumeConsequence(ask.row),
        confirmLabel: `Resume withdrawals in ${name}`,
        tone: "primary",
        check: `I checked that ${name} has a fee rule and that a withdrawal there has gone through end to end.`,
      }
    : {
        title: `Pause withdrawals in ${name}?`,
        consequence: pauseConsequence(ask.row, counts),
        confirmLabel: `Pause withdrawals in ${name}`,
        tone: "danger",
        reason: { required: true, label: "Why are withdrawals pausing?" },
      };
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

function doneToast(ask: SwitchAsk, view: MarketAvailabilityView): ToastMessage {
  const name = ask.row.name;
  if (ask.kind === "signups") {
    return ask.next
      ? {
          title: `New sign-ups open in ${name}`,
          text: payoutsAfterOpening(view, ask.row.code),
        }
      : {
          title: `New sign-ups closed in ${name}`,
          text: "Members already there keep their accounts, but cannot ask for a withdrawal until it opens again.",
        };
  }
  if (!ask.next) return { title: `Withdrawals paused in ${name}` };
  // A closed country pays nothing out, so say when the resumed ones start.
  const closed =
    !ask.row.isHome && view.availability[ask.row.code]?.launched === false;
  return {
    title: `Withdrawals resumed in ${name}`,
    text: closed ? `They start when new sign-ups open in ${name}.` : undefined,
  };
}

/** The server's words as a sentence, so another can follow. */
function asSentence(text: string): string {
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

/**
 * One flow per page: `ask` opens the question, `ui` draws it and the toast.
 * A refusal stays in the dialog in the server's words, and the list is read
 * again so each switch shows what is stored. If that read fails too
 * (`stateKnown` false, the page shows 1F), the question closes, so nothing
 * can be sent again while the state is unknown, and the refusal moves to the
 * toast. A re-read that fails while nothing was sent says so instead.
 */
export function useMarketSwitchFlow(
  /** Whether this admin may flip this country's switches (`canSwitchMarket`). */
  canEdit: (code: string) => boolean,
  stateKnown: boolean,
): {
  ask: (ask: SwitchAsk) => void;
  ui: ReactNode;
} {
  const queryClient = useQueryClient();
  const [pending, setPending] = useState<SwitchAsk | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);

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
    mutationFn: ({ ask, reason }: { ask: SwitchAsk; reason: string }) =>
      setMarketSwitch({
        market: ask.row.code,
        ...(ask.kind === "signups"
          ? { launched: ask.next }
          : { withdrawalsEnabled: ask.next }),
        ...(ask.next ? {} : { holdReason: reason }),
      }),
    onSuccess: (view, { ask }) => {
      queryClient.setQueryData<MarketsOverview>(MARKETS_OVERVIEW_KEY, (old) =>
        old ? { ...old, view } : old,
      );
      // A re-read still out (one a refusal or Add a country started) may have
      // read before this write, and would draw the old state over it. Read
      // again: the new read cancels that one, so the newest read wins, and
      // what else it carries (a country just added) is not lost.
      if (queryClient.isFetching({ queryKey: MARKETS_OVERVIEW_KEY }) > 0) {
        void queryClient.invalidateQueries({ queryKey: MARKETS_OVERVIEW_KEY });
      }
      setPending(null);
      setError(null);
      setToast(doneToast(ask, view));
    },
    onError: (failure) => {
      setError(getApiErrorMessage(failure, "The change was not saved."));
      void queryClient.invalidateQueries({ queryKey: MARKETS_OVERVIEW_KEY });
    },
  });

  // 1F under an open question: close it during this render, before the
  // dialog can draw again, and keep the refusal in view. A write still out
  // keeps the question open until the server answers it.
  if (pending && !stateKnown && !save.isPending) {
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
  }

  function confirm(current: SwitchAsk, reason: string) {
    // The server refuses a longer reason; say so before sending it.
    if (!current.next && reason.length > HOLD_REASON_MAX) {
      setError(
        `Keep the reason to ${HOLD_REASON_MAX} characters or fewer. It has ${reason.length}.`,
      );
      return;
    }
    save.mutate({ ask: current, reason });
  }

  function ask(next: SwitchAsk) {
    if (!canEdit(next.row.code) || !stateKnown || !next.row.state) return;
    // The home country is never closed: every account that cannot be placed falls back to it.
    if (next.kind === "signups" && next.row.isHome) return;
    save.reset();
    setError(null);
    setPending(next);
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
    pending?.row.code ?? "",
  );
  const words = pending ? dialogWords(pending, counts) : null;

  const ui = (
    <>
      {pending && words ? (
        <ConfirmDialog
          open
          title={words.title}
          consequence={words.consequence}
          confirmLabel={words.confirmLabel}
          tone={words.tone}
          reason={words.reason}
          check={words.check}
          busy={save.isPending}
          error={error}
          onConfirm={(reason) => confirm(pending, reason)}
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
