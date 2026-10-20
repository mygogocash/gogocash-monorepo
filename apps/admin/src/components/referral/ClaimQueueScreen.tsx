"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import toast from "react-hot-toast";

import ClaimQueuePanel, {
  type ClaimDecision,
} from "@/components/referral/ClaimQueuePanel";
import {
  decideReferralClaim,
  getReferralClaims,
} from "@/lib/api/adminModulesApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

/**
 * The screen around the claim queue (A3).
 *
 * Pending first, because that is the work. The settled tabs are there so a
 * decision can be looked up afterwards — this is the audit trail for a change
 * to who earns from whom, and a queue that forgot its own decisions would be a
 * poor one.
 *
 * A REFUSED APPROVAL IS NOT AN ERROR. "The friend gained an inviter while this
 * waited" is a real outcome an operator has to read and act on, so the server
 * answers it as a status and this screen says it in words rather than showing a
 * failure toast that hides what happened.
 */

const TABS = [
  { label: "Waiting", value: "pending" },
  { label: "Approved", value: "approved" },
  { label: "Rejected", value: "rejected" },
];

const REFUSALS: Record<string, string> = {
  already_referred:
    "Not approved — this friend already has an inviter. Nothing was changed.",
  no_account:
    "Not approved — there is no account with that User ID. Nothing was changed.",
  not_found: "That claim no longer exists.",
  not_pending: "Somebody else already settled this claim.",
  referral_cycle:
    "Not approved — this friend invited the inviter, directly or further up, so it would make a referral loop. Nothing was changed.",
  self_referral:
    "Not approved — that User ID is the inviter's own account. Nothing was changed.",
};

export default function ClaimQueueScreen() {
  const [status, setStatus] = useState("pending");
  const queryClient = useQueryClient();

  const claimsQ = useQuery({
    queryKey: ["admin", "ref", "claims", status],
    queryFn: () => getReferralClaims({ status }),
  });

  const decide = useMutation({
    mutationFn: (decision: ClaimDecision) =>
      decideReferralClaim(decision.claimId, {
        approve: decision.approve,
        ...(decision.friendId ? { friend_id: decision.friendId } : {}),
        ...(decision.reason ? { reason: decision.reason } : {}),
      }),
    onError: (error) => toast.error(getApiErrorMessage(error)),
    onSuccess: (result) => {
      if (result.settled) {
        toast.success(
          result.status === "approved"
            ? "Approved. The inviter earns from this friend's next purchase."
            : "Rejected.",
        );
      } else {
        toast.error(REFUSALS[result.status] ?? "That claim was not settled.");
      }
      void queryClient.invalidateQueries({
        queryKey: ["admin", "ref", "claims"],
      });
    },
  });

  return (
    <div className="min-w-0">
      <div className="mb-4 flex flex-wrap gap-2">
        {TABS.map((tab) => (
          <button
            className={
              tab.value === status
                ? "bg-brand-500 text-head-sm rounded-lg px-4 py-2 font-medium text-white"
                : "text-head-sm rounded-lg border border-gray-200 px-4 py-2 font-medium text-gray-900 dark:border-gray-800 dark:text-white"
            }
            key={tab.value}
            onClick={() => setStatus(tab.value)}
            type="button"
          >
            {tab.label}
          </button>
        ))}
      </div>

      {claimsQ.isError ? (
        <p className="text-head-sm text-red-600 dark:text-red-500">
          Could not load the claim queue.
        </p>
      ) : (
        <ClaimQueuePanel
          claims={claimsQ.data?.items ?? []}
          onDecide={(decision) => decide.mutate(decision)}
        />
      )}
    </div>
  );
}
