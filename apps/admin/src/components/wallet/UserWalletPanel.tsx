"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  getWalletDetail,
  postWalletAdjust,
  putWalletFreeze,
  putWalletUnfreeze,
} from "@/lib/api/adminModulesApi";
import {
  clearConfirmedWalletAdjustmentCommand,
  getOrCreatePendingWalletAdjustmentCommand,
} from "@/lib/walletAdjustmentCommandStorage";
import {
  WALLET_FREEZE_REASON_MAX,
  isValidRewardCredit,
  isValidWalletFreezeReason,
  type RewardCreditKind,
} from "@/lib/walletAdjustment";
import WalletFreezeLog from "./WalletFreezeLog";
import SecondaryButton from "@/components/ui/button/SecondaryButton";
import Switch from "@/components/form/switch/Switch";
import Input from "@/components/form/input/InputField";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import toast from "react-hot-toast";
import { useState } from "react";

type Props = {
  /** Wallet owner — the user whose balances/adjustments this panel manages. */
  userId: string;
  /** Called after a successful adjustment (e.g. to refresh related views). */
  onAdjusted?: () => void;
  /** Close the panel — fired by Cancel and after a successful Save. */
  onClose?: () => void;
};

const EMPTY_CREDIT: {
  amount: string;
  kind: RewardCreditKind | "";
  reason: string;
  reference: string;
} = { amount: "", kind: "", reason: "", reference: "" };

/**
 * Self-contained wallet controls for a single user: Freeze / Unfreeze and an
 * "add extra cashback" form. A credit is the one reward record (#3483): a
 * type (prize, giveaway, compensation), a free-text reason and a reference.
 * It shows in the member's All Conversions as "reason · given by <admin>".
 * Used in the user detail (Cashback Wallet) view.
 */
export default function UserWalletPanel({
  userId,
  onAdjusted,
  onClose,
}: Props) {
  const qc = useQueryClient();
  const [adj, setAdj] = useState(EMPTY_CREDIT);
  // Pending Freeze/Unfreeze choice — applied on Save, not immediately.
  // `null` means "follow the loaded wallet status" (no change yet).
  const [freezeChecked, setFreezeChecked] = useState<boolean | null>(null);
  // #3479: a freeze or unfreeze must say why (5-500 characters).
  const [freezeReason, setFreezeReason] = useState("");

  const detailQ = useQuery({
    queryKey: ["admin", "wallet", "detail", userId],
    queryFn: () => getWalletDetail(userId),
    enabled: Boolean(userId),
  });

  const freeze = useMutation({
    mutationFn: putWalletFreeze,
    onSuccess: () => {
      toast.success("Frozen");
      void qc.invalidateQueries({ queryKey: ["admin", "wallet"] });
    },
  });
  const unfreeze = useMutation({
    mutationFn: putWalletUnfreeze,
    onSuccess: () => {
      toast.success("Unfrozen");
      void qc.invalidateQueries({ queryKey: ["admin", "wallet"] });
    },
  });
  const addCashback = useMutation({
    mutationFn: async () => {
      if (!adj.kind) throw new Error("Choose a type for the credit.");
      const reference = adj.reference.trim();
      const effect = {
        amount: Number(adj.amount),
        currency: "THB",
        reason: adj.reason.trim(),
        type: "credit",
        reward_kind: adj.kind,
        ...(reference ? { reference } : {}),
      } as const;
      // Persist before the request so a lost response or panel remount retries
      // the exact server command instead of issuing a second wallet credit.
      const command = await getOrCreatePendingWalletAdjustmentCommand(
        userId,
        effect,
      );
      const data = await postWalletAdjust(
        userId,
        {
          ...effect,
        },
        command.key,
      );
      // A generic 2xx is not enough evidence to forget the retry key. The API
      // must echo the same durable command and canonical effect binding.
      clearConfirmedWalletAdjustmentCommand(command, data);
      return data;
    },
    onSuccess: () => {
      toast.success("Cashback added");
      setAdj(EMPTY_CREDIT);
      onAdjusted?.();
      void qc.invalidateQueries({ queryKey: ["admin", "wallet"] });
      onClose?.();
    },
  });
  const isSaving =
    freeze.isPending || unfreeze.isPending || addCashback.isPending;

  if (!detailQ.data) {
    return <p className="text-sm text-gray-500">Loading…</p>;
  }
  const frozen = detailQ.data.wallet.status === "frozen";
  // The Freeze toggle and the cashback form are both committed by Save.
  const freezeChanged = freezeChecked !== null && freezeChecked !== frozen;
  const freezeReasonValid = isValidWalletFreezeReason(freezeReason);
  // A freeze change without a valid reason blocks Save entirely.
  const freezeBlocked = freezeChanged && !freezeReasonValid;
  const validCashback = isValidRewardCredit(adj);
  // Partially-typed cashback (some fields, but not a valid credit) — block
  // Save so a half-entered cashback request isn't silently dropped.
  const cashbackPartial =
    !validCashback &&
    (adj.amount.trim() !== "" ||
      adj.kind !== "" ||
      adj.reason.trim() !== "" ||
      adj.reference.trim() !== "");

  const handleSave = async () => {
    if (isSaving) return;
    if (cashbackPartial) {
      toast.error(
        "Enter an amount (at most 2 decimals), a type and a reason, plus a reference for compensation, or clear the fields",
      );
      return;
    }
    if (freezeBlocked) {
      toast.error(
        "Enter a reason of 5 to 500 characters for the freeze change",
      );
      return;
    }
    if (!freezeChanged && !validCashback) return;
    if (!confirm("Save changes to this user's wallet?")) return;
    try {
      if (freezeChanged) {
        await (freezeChecked ? freeze : unfreeze).mutateAsync({
          userId,
          reason: freezeReason.trim(),
        });
        setFreezeReason("");
      }
      if (validCashback) {
        // addCashback.onSuccess resets the form, refreshes, and closes.
        await addCashback.mutateAsync();
      } else {
        // Freeze-only save: addCashback didn't run, so finish up here.
        onAdjusted?.();
        onClose?.();
      }
    } catch (err) {
      toast.error(
        getApiErrorMessage(
          err,
          "Could not save the wallet changes. Please try again.",
        ),
      );
    }
  };

  return (
    <div className="space-y-4 text-sm">
      <div className="rounded-xl border border-gray-200 p-3 dark:border-gray-700">
        <Switch
          label="Freeze wallet"
          defaultChecked={frozen}
          activeLabelClassName="text-brand-500 dark:text-brand-400"
          disabled={isSaving}
          onChange={setFreezeChecked}
        />
        {freezeChanged && (
          <Input
            className="mt-2"
            disabled={isSaving}
            ariaLabel={
              freezeChecked
                ? "Reason for freezing (required)"
                : "Reason for unfreezing (required)"
            }
            placeholder={
              freezeChecked
                ? "Reason for freezing (required, 5-500 characters)"
                : "Reason for unfreezing (required, 5-500 characters)"
            }
            maxLength={WALLET_FREEZE_REASON_MAX}
            value={freezeReason}
            error={freezeReason !== "" && !freezeReasonValid}
            onChange={(e) => setFreezeReason(e.target.value)}
          />
        )}
        <div className="mt-4 flex flex-wrap items-baseline gap-2">
          <p className="font-medium text-gray-900 dark:text-white">
            Add extra cashback
          </p>
          <p className="text-xs text-gray-500 dark:text-gray-400">
            Credits the cashback balance for a specific reason.
          </p>
        </div>
        <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
          <Input
            disabled={isSaving}
            type="number"
            placeholder="Amount"
            value={adj.amount}
            onChange={(e) => setAdj({ ...adj, amount: e.target.value })}
          />
          <select
            disabled={isSaving}
            className={`focus:border-brand-300 focus:ring-brand-500/10 h-11 w-full rounded-lg border border-gray-300 bg-white px-3 text-sm focus:ring-3 dark:border-gray-700 dark:bg-gray-900 ${
              adj.kind === ""
                ? "text-gray-500 dark:text-gray-400"
                : "text-gray-800 dark:text-white/90"
            }`}
            aria-label="Type (required)"
            value={adj.kind}
            onChange={(e) =>
              setAdj({
                ...adj,
                kind: e.target.value as RewardCreditKind | "",
              })
            }
          >
            <option value="">Type (required)</option>
            <option value="prize">Prize</option>
            <option value="giveaway">Giveaway</option>
            <option value="compensation">Compensation</option>
          </select>
        </div>
        <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
          <Input
            disabled={isSaving}
            placeholder="Reason (required)"
            maxLength={500}
            value={adj.reason}
            onChange={(e) => setAdj({ ...adj, reason: e.target.value })}
          />
          <Input
            disabled={isSaving}
            placeholder={
              adj.kind === "compensation"
                ? "Reference (required), e.g. partner + order number"
                : "Reference (optional)"
            }
            maxLength={200}
            value={adj.reference}
            onChange={(e) => setAdj({ ...adj, reference: e.target.value })}
          />
        </div>
        <div className="mt-2 flex gap-2">
          <SecondaryButton
            disabled={isSaving}
            onClick={() => {
              setAdj(EMPTY_CREDIT);
              setFreezeChecked(null);
              setFreezeReason("");
              onClose?.();
            }}
          >
            Cancel
          </SecondaryButton>
          <SecondaryButton
            variant="blue"
            disabled={
              isSaving || freezeBlocked || !(freezeChanged || validCashback)
            }
            onClick={() => void handleSave()}
          >
            Save
          </SecondaryButton>
        </div>
        <WalletFreezeLog userId={userId} frozen={frozen} />
      </div>
    </div>
  );
}
