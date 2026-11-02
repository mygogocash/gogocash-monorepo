"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";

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
  closeConsequence,
  countsForCountry,
  feeRuleWords,
  pauseConsequence,
  type MarketCounts,
  type MarketRow,
} from "./marketsModel";

/**
 * The two switches of a country and the question each flip asks first.
 * Close new sign-ups (1D) and pause withdrawals (1E) ask for a reason and
 * show the counts; opening and resuming ask too, without a reason. Every flip
 * takes effect right away on the server (`PATCH /admin/market-availability`,
 * Super Admin only).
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
        <ProviderSwitch
          label={`Withdrawals in ${row.name}`}
          checked={running}
          disabled={cannotResume}
          onChange={(next) => onAsk({ row, kind: "withdrawals", next })}
        />
        <span className="text-ggc-body text-ggc-ink">
          {running ? "Running" : "Paused"}
        </span>
      </span>
      {note ? (
        <span className="text-ggc-caption text-ggc-ink-faint">{note}</span>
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
          consequence: `New members who pick ${name} are placed there from now on.`,
          confirmLabel: `Open new sign-ups in ${name}`,
          tone: "primary",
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
        consequence: `Members in ${name} can ask for a withdrawal again from now on.`,
        confirmLabel: `Resume withdrawals in ${name}`,
        tone: "primary",
        check: `I checked that ${name} has a fee rule and that a withdrawal there has gone through end to end.`,
      }
    : {
        title: `Pause withdrawals in ${name}?`,
        consequence: pauseConsequence(name, counts),
        confirmLabel: `Pause withdrawals in ${name}`,
        tone: "danger",
        reason: { required: true, label: "Why are withdrawals pausing?" },
      };
}

function doneToast(ask: SwitchAsk): ToastMessage {
  const name = ask.row.name;
  if (ask.kind === "signups") {
    return ask.next
      ? { title: `New sign-ups open in ${name}` }
      : {
          title: `New sign-ups closed in ${name}`,
          text: "Members already there keep their accounts.",
        };
  }
  return ask.next
    ? { title: `Withdrawals resumed in ${name}` }
    : { title: `Withdrawals paused in ${name}` };
}

/**
 * One flow per page: `ask` opens the question, `ui` draws it and the toast.
 * A refusal stays in the dialog in the server's words, and the list is read
 * again so each switch shows what is stored.
 */
export function useMarketSwitchFlow(canEdit: boolean): {
  ask: (ask: SwitchAsk) => void;
  ui: ReactNode;
} {
  const queryClient = useQueryClient();
  const [pending, setPending] = useState<SwitchAsk | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);

  // The counts only matter to close and pause, so they are read when one asks.
  const summary = useQuery({
    queryKey: MARKETS_SUMMARY_KEY,
    queryFn: loadMarketsSummary,
    enabled: pending !== null && !pending.next,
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
      setPending(null);
      setError(null);
      setToast(doneToast(ask));
    },
    onError: (failure) => {
      setError(getApiErrorMessage(failure, "The change was not saved."));
      void queryClient.invalidateQueries({ queryKey: MARKETS_OVERVIEW_KEY });
    },
  });

  function ask(next: SwitchAsk) {
    if (!canEdit || !next.row.state) return;
    // The home country is never closed: every account that cannot be placed falls back to it.
    if (next.kind === "signups" && next.row.isHome) return;
    setError(null);
    setPending(next);
  }

  const counts = countsForCountry(
    summary.isError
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
          onConfirm={(reason) => save.mutate({ ask: pending, reason })}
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
