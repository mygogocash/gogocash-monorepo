"use client";

import { useId, useState } from "react";
import { useSession } from "next-auth/react";
import { ADMIN_V2_QUEST_PRIZE_REASON_MAX_LENGTH } from "@gogocash/contracts";
import Label from "@/components/form/Label";
import TextArea from "@/components/form/input/TextArea";
import { ControlButton, ControlLink } from "@/components/ui/control/Control";
import { Modal } from "@/components/ui/modal";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { isValidRewardMemberId } from "@/lib/rewardGrantCommand";
import { distributeQuestRank } from "@/lib/query/questQueries";
import type { QuestLeaderboardRow } from "@/types/quest";

function questRankPayoutKey(
  questId: string,
  userId: string,
  rank: number,
): string {
  return `legacy:quest:${questId}:rank:${rank}:user:${userId}`;
}

function formatPrize(amount: number, currency: string): string {
  return `${Number(amount).toLocaleString()} ${currency}`;
}

function conversionTransactionHref(row: QuestLeaderboardRow): string | null {
  if (row.payout_status !== "paid") return null;
  const conversionNumber = Number(row.payout_conversion_number);
  if (Number.isFinite(conversionNumber)) {
    return `/conversion?key=conversion_id&search=${encodeURIComponent(String(conversionNumber))}`;
  }
  if (row.user_id) {
    return `/conversion?search=${encodeURIComponent(row.user_id)}`;
  }
  return null;
}

export default function QuestWinnerPayoutCell({
  questId,
  row,
  canPay,
  onPaid,
}: {
  questId: string;
  row: QuestLeaderboardRow;
  canPay: boolean;
  onPaid: () => void;
}) {
  const { data: session, status } = useSession();
  const ownerId = session?.user?.id ?? "";
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // #4368: the API refuses a prize credit without a reason and keeps it on
  // the Platform activity event.
  const reasonId = useId();
  const [reason, setReason] = useState("");
  const trimmedReason = reason.trim();

  const unpaid =
    row.payout_status !== "paid" && row.payout_status !== "not_funded";
  const statusLabel =
    row.payout_status === "paid"
      ? "Paid"
      : row.payout_status === "not_funded"
        ? "No prize"
        : "Unpaid";
  const showPay =
    canPay &&
    unpaid &&
    row.reward > 0 &&
    isValidRewardMemberId(row.user_id) &&
    status === "authenticated" &&
    Boolean(ownerId);
  const transactionHref = conversionTransactionHref(row);

  const pay = async () => {
    if (busy || !trimmedReason) return;
    setBusy(true);
    setError(null);
    try {
      await distributeQuestRank(
        {
          quest_id: questId,
          rank: row.rank,
          user: row.user_id,
          expected_amount: row.reward,
          expected_currency: row.currency,
          reason: trimmedReason,
        },
        questRankPayoutKey(questId, row.user_id, row.rank),
        ownerId,
      );
      setConfirmOpen(false);
      onPaid();
    } catch (cause) {
      setError(
        getApiErrorMessage(cause, "Could not credit this prize to the wallet."),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col items-end gap-1">
      <span
        className={
          row.payout_status === "paid"
            ? "text-head-sm-desc dark:text-success-600 font-semibold text-green-700"
            : "text-head-sm-desc text-gray-600 dark:text-gray-400"
        }
      >
        {statusLabel}
      </span>
      {showPay ? (
        <ControlButton
          size="S"
          type="button"
          onClick={() => {
            setError(null);
            setConfirmOpen(true);
          }}
        >
          Distribute
        </ControlButton>
      ) : null}
      {transactionHref ? (
        <ControlLink size="S" role="secondary" href={transactionHref}>
          Check transaction
        </ControlLink>
      ) : null}
      <Modal
        isOpen={confirmOpen}
        onClose={() => {
          if (!busy) setConfirmOpen(false);
        }}
      >
        <div className="p-6">
          <h2 className="text-head-sm font-semibold text-gray-900 dark:text-white">
            Credit wallet?
          </h2>
          <p className="text-head-sm-desc mt-2 text-gray-600 dark:text-gray-400">
            Pay {formatPrize(row.reward, row.currency)} to{" "}
            {row.username || "this member"} (rank {row.rank}). This writes an
            approved quest conversion into their wallet. It cannot be undone
            from this screen.
          </p>
          <div className="mt-4">
            <Label htmlFor={reasonId} required>
              Reason
            </Label>
            <TextArea
              id={reasonId}
              rows={3}
              value={reason}
              onChange={setReason}
              disabled={busy}
              placeholder="Why this prize is paid by hand"
              hint="Saved to Platform activity."
              maxLength={ADMIN_V2_QUEST_PRIZE_REASON_MAX_LENGTH}
            />
          </div>
          {error ? (
            <p
              role="alert"
              className="text-head-sm mt-3 text-red-600 dark:text-red-500"
            >
              {error}
            </p>
          ) : null}
          <div className="mt-5 flex justify-end gap-2">
            <ControlButton
              role="secondary"
              type="button"
              disabled={busy}
              onClick={() => setConfirmOpen(false)}
            >
              Cancel
            </ControlButton>
            <ControlButton
              type="button"
              disabled={busy || !trimmedReason}
              onClick={() => void pay()}
            >
              {busy ? "Paying…" : "Credit wallet"}
            </ControlButton>
          </div>
        </div>
      </Modal>
    </div>
  );
}
