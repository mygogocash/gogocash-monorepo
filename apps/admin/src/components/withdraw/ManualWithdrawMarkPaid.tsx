"use client";

/**
 * Admin action card for MiniPay-style manual withdraw requests.
 *
 * Renders inside WithdrawDetail only when the row is
 * `withdraw_mode === "manual"` and `status === "pending"`. Captures the
 * transaction hash of the admin-initiated payout and POSTs to
 * `PATCH /withdraw/:id/mark-paid` (admin-guarded on the backend).
 *
 * The UI displays and explicitly acknowledges the exact payout tuple. The
 * server compares that acknowledgement with the pending record before it
 * accepts the tx hash.
 */

import { apiClient } from "@/lib/api";
import { isValidTxHash } from "@/lib/formValidation";
import { Status, type WithdrawList } from "@/types/withdraw";
import { normalizeManualWithdrawCurrency } from "@gogocash/contracts";
import { useState } from "react";

type Props = {
  withdraw: WithdrawList;
  /** Called after a successful mark-paid so the page can refetch the row. */
  onMarkedPaid?: () => void;
};

export function ManualWithdrawMarkPaid({ withdraw, onMarkedPaid }: Props) {
  const [txHash, setTxHash] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmStep, setConfirmStep] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);

  if (
    withdraw.withdraw_mode !== "manual" ||
    withdraw.status !== Status.Pending
  ) {
    return null;
  }

  const tokenLabel = normalizeManualWithdrawCurrency(withdraw.currency);
  const amount = Number(withdraw.amount_net);
  const recipient = String(withdraw.address ?? "")
    .trim()
    .toLowerCase();
  const chain = String(withdraw.chain ?? "")
    .trim()
    .toUpperCase();
  const payoutTupleIsValid =
    chain === "CELO" &&
    tokenLabel !== null &&
    Number.isFinite(amount) &&
    amount > 0 &&
    /^0x[0-9a-f]{40}$/.test(recipient);

  if (!payoutTupleIsValid || tokenLabel === null) {
    return (
      <div className="rounded-2xl border-2 border-red-300 bg-red-50 p-4 text-sm text-red-800 md:p-6 dark:border-red-400/40 dark:bg-red-900/20 dark:text-red-200">
        This manual payout is missing a valid chain, currency, amount, or
        recipient. It cannot be marked paid; escalate it for review.
      </div>
    );
  }

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isValidTxHash(txHash)) {
      setError(
        "Enter a valid transaction hash (0x followed by 64 hex characters).",
      );
      return;
    }
    if (!acknowledged) {
      setError("Acknowledge the exact payout tuple before confirming.");
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      await apiClient.markWithdrawPaid(withdraw._id, {
        txHash: txHash.trim(),
        chain: "CELO",
        currency: tokenLabel,
        amount,
        recipient,
      });
      onMarkedPaid?.();
    } catch (err) {
      // Money action: never surface the raw status/message — show a plain,
      // actionable line and let the admin retry or escalate. A 403 is the one
      // exception: retrying cannot fix it, and the API's permission copy is
      // written for operators — with Accountant-only approval on (#3113) it
      // names the role to ask for.
      const { status, message } = (err ?? {}) as {
        status?: unknown;
        message?: unknown;
      };
      setError(
        status === 403 && typeof message === "string" && message.trim()
          ? message
          : "Couldn't mark this withdrawal as paid. Please try again, or contact an administrator if it keeps failing.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="rounded-2xl border-2 border-amber-300 bg-amber-50 p-4 md:p-6 dark:border-amber-400/40 dark:bg-amber-900/20">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <span className="rounded-full bg-amber-500 px-2.5 py-0.5 text-xs font-bold text-white uppercase">
          Manual payout
        </span>
        <span className="rounded-full bg-[#00AA80] px-2.5 py-0.5 text-xs font-bold text-white uppercase">
          {tokenLabel}
        </span>
        <span className="text-xs text-amber-700 dark:text-amber-300">
          {chain} · send externally then record the tx hash here
        </span>
      </div>

      <dl className="mb-4 grid grid-cols-1 gap-3 text-sm md:grid-cols-2">
        <div>
          <dt className="text-xs font-medium text-gray-500 uppercase dark:text-gray-400">
            Recipient wallet
          </dt>
          <dd className="font-mono break-all text-gray-900 dark:text-gray-100">
            {recipient || "—"}
          </dd>
        </div>
        <div>
          <dt className="text-xs font-medium text-gray-500 uppercase dark:text-gray-400">
            Amount to send
          </dt>
          <dd className="font-semibold text-gray-900 dark:text-gray-100">
            {amount} {tokenLabel}
          </dd>
        </div>
      </dl>

      {!confirmStep ? (
        <button
          type="button"
          onClick={() => setConfirmStep(true)}
          className="rounded-lg bg-amber-500 px-4 py-2 text-sm font-semibold text-white hover:bg-amber-600"
        >
          Mark as paid
        </button>
      ) : (
        <form onSubmit={onSubmit} className="flex flex-col gap-3">
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium text-gray-900 dark:text-gray-100">
              Tx hash of the {tokenLabel} payout on {chain}
            </span>
            <input
              type="text"
              value={txHash}
              onChange={(e) => setTxHash(e.target.value)}
              placeholder="0x…"
              autoFocus
              className="rounded-lg border border-gray-300 bg-white px-3 py-2 font-mono text-sm outline-none focus:border-amber-500 focus:ring-2 focus:ring-amber-500/30 dark:border-gray-600 dark:bg-white/[0.03] dark:text-gray-100"
            />
            {error ? (
              <span className="text-xs font-medium text-red-600">{error}</span>
            ) : null}
          </label>
          <label className="flex items-start gap-2 rounded-lg border border-amber-300 bg-white/70 p-3 text-sm text-gray-900 dark:border-amber-400/40 dark:bg-white/[0.03] dark:text-gray-100">
            <input
              type="checkbox"
              checked={acknowledged}
              onChange={(event) => setAcknowledged(event.target.checked)}
              disabled={submitting}
              className="mt-0.5 h-4 w-4"
            />
            <span>
              I verified the exact tuple: {chain} · {amount} {tokenLabel} ·{" "}
              <span className="font-mono break-all">{recipient}</span>.
            </span>
          </label>
          <div className="flex gap-2">
            <button
              type="submit"
              disabled={submitting || !acknowledged}
              className="rounded-lg bg-amber-500 px-4 py-2 text-sm font-semibold text-white hover:bg-amber-600 disabled:cursor-not-allowed disabled:opacity-70"
            >
              {submitting ? "Saving…" : "Confirm paid"}
            </button>
            <button
              type="button"
              onClick={() => {
                setConfirmStep(false);
                setTxHash("");
                setError(null);
                setAcknowledged(false);
              }}
              disabled={submitting}
              className="rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-70 dark:border-gray-600 dark:bg-white/[0.03] dark:text-gray-200"
            >
              Cancel
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
