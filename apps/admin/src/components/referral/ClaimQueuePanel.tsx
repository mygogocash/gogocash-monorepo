"use client";

import { useState } from "react";

import type { ReferralClaim } from "@/types/adminModules";

/**
 * The missing-friend claim queue (A3).
 *
 * An INVITER says they invited somebody and it was never counted (owner call
 * 2026-09-17; the friend-side form it replaced had the friend naming their own
 * inviter). That happens for real — a link opened in one browser and finished
 * in another, or an app that strips the code — so the queue exists to let a
 * person judge it.
 *
 * THE ROW SAYS HOW THE FRIEND WAS NAMED. An inviter who quoted a User ID was
 * given it by the friend; one who typed a phone number might have guessed it.
 * That difference is most of the judgement, so it sits in the sentence rather
 * than behind a click.
 *
 * THE PANEL SAYS WHAT APPROVING DOES, beside the button. An operator who thinks
 * they are paying a bonus will approve differently from one who knows they are
 * setting who earns from this friend's NEXT purchase. Approval writes the
 * inviter onto the friend's account and nothing else; settled purchases are not
 * reopened.
 *
 * EVERY REPORT WAITS HERE (#3672). Since the owner's 2026-10-18 decision a
 * report is no longer credited on the spot. One that matched an account names
 * the friend; one that matched nobody (`unmatched`) shows only the masked
 * detail the inviter typed, and approving it needs the User ID of the account
 * staff found by hand. The API holds that account to every rule a matched
 * report meets.
 *
 * Oldest first, from the server, so nobody waits behind a newer claim.
 */

/** How the inviter named their friend, in an operator's words. */
const NAMED_BY_LABELS: Record<string, string> = {
  email: "by email",
  phone: "by phone number",
  user_id: "by User ID",
};

function namedByOf(claim: ReferralClaim): string {
  const label = NAMED_BY_LABELS[claim.namedBy];
  if (label) return label;
  // Filed through the friend-side form this replaced, which carried a code.
  return claim.referralCode ? `with code ${claim.referralCode}` : "";
}

function dateOf(iso: string | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

export type ClaimDecision = {
  approve: boolean;
  claimId: string;
  /** Only for an `unmatched` report: the account found by hand. */
  friendId?: string;
  reason: string;
};

/** A User ID as the API accepts it: 24 hexadecimal characters. */
const USER_ID = /^[a-f0-9]{24}$/i;

function ClaimRow({
  claim,
  onDecide,
}: {
  claim: ReferralClaim;
  onDecide: (decision: ClaimDecision) => void;
}) {
  const [reason, setReason] = useState("");
  const [friendId, setFriendId] = useState("");
  const unmatched = claim.status === "unmatched";
  const waiting = claim.status === "pending" || unmatched;
  const typedId = friendId.trim();
  const canApprove = !unmatched || USER_ID.test(typedId);

  return (
    <div className="rounded-xl border border-gray-200 p-4 dark:border-gray-800">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-head-sm font-semibold text-gray-900 dark:text-white">
          {claim.inviterName || "—"}
        </span>
        <span className="text-head-sm-desc text-gray-600 dark:text-gray-400">
          says they invited
        </span>
        <span className="text-head-sm font-semibold text-gray-900 dark:text-white">
          {unmatched ? "a friend" : claim.claimantName || "—"}
        </span>
        <span className="text-head-sm-desc text-gray-600 dark:text-gray-400">
          {namedByOf(claim)}
        </span>
      </div>
      <p className="text-head-sm-desc mt-1 text-gray-600 dark:text-gray-400">
        Filed {dateOf(claim.filedAt)}
        {claim.masked ? ` · Detail given: ${claim.masked}` : ""}
      </p>
      {unmatched ? (
        <p className="text-head-sm-desc mt-1 text-gray-600 dark:text-gray-400">
          No account matched this detail when it was sent. Look for the account
          by hand, or reject it so the member reads Not found.
        </p>
      ) : null}
      {claim.evidence === "route" ? (
        <p className="text-head-sm-desc mt-1 text-gray-600 dark:text-gray-400">
          Our invite tracking saw this friend arrive on this inviter&apos;s link
          before they signed up.
        </p>
      ) : null}

      {waiting ? (
        <>
          <p className="text-head-sm-desc mt-3 text-gray-600 dark:text-gray-400">
            Approving pays nothing now. It sets who earns from this
            friend&apos;s next approved purchase; anything already paid stays as
            it is.
          </p>
          <label
            className="text-head-sm-desc mt-3 block text-gray-600 dark:text-gray-400"
            htmlFor={`claim-reason-${claim.id}`}
          >
            Reason (optional)
          </label>
          <input
            className="text-head-sm mt-1 w-full rounded-lg border border-gray-200 bg-transparent px-3 py-2 text-gray-900 dark:border-gray-800 dark:text-white"
            id={`claim-reason-${claim.id}`}
            onChange={(event) => setReason(event.target.value)}
            placeholder="Why, in your own words"
            value={reason}
          />
          {unmatched ? (
            <>
              <label
                className="text-head-sm-desc mt-3 block text-gray-600 dark:text-gray-400"
                htmlFor={`claim-friend-${claim.id}`}
              >
                Friend&apos;s User ID (needed to approve)
              </label>
              <input
                className="text-head-sm mt-1 w-full rounded-lg border border-gray-200 bg-transparent px-3 py-2 text-gray-900 dark:border-gray-800 dark:text-white"
                id={`claim-friend-${claim.id}`}
                onChange={(event) => setFriendId(event.target.value)}
                placeholder="The account you found"
                value={friendId}
              />
            </>
          ) : null}
          <div className="mt-3 flex gap-2">
            <button
              className="bg-brand-500 text-head-sm rounded-lg px-4 py-2 font-medium text-white disabled:opacity-50"
              disabled={!canApprove}
              onClick={() =>
                onDecide({
                  approve: true,
                  claimId: claim.id,
                  ...(unmatched ? { friendId: typedId } : {}),
                  reason,
                })
              }
              type="button"
            >
              Approve
            </button>
            <button
              className="text-head-sm rounded-lg border border-gray-200 px-4 py-2 font-medium text-gray-900 dark:border-gray-800 dark:text-white"
              onClick={() =>
                onDecide({ approve: false, claimId: claim.id, reason })
              }
              type="button"
            >
              Reject
            </button>
          </div>
        </>
      ) : (
        <p className="text-head-sm-desc mt-3 text-gray-600 dark:text-gray-400">
          {claim.status === "approved" ? "Approved" : "Rejected"} on{" "}
          {dateOf(claim.decidedAt)} by {claim.decidedBy || "—"}
        </p>
      )}

      {claim.decidedReason ? (
        <p className="text-head-sm mt-1 text-gray-900 dark:text-white">
          {claim.decidedReason}
        </p>
      ) : null}
    </div>
  );
}

export default function ClaimQueuePanel({
  claims,
  onDecide,
}: {
  claims: ReferralClaim[];
  onDecide: (decision: ClaimDecision) => void;
}) {
  return (
    <div className="min-w-0">
      {claims.length === 0 ? (
        <p className="text-head-sm-desc rounded-xl border border-dashed border-gray-200 p-5 text-center text-gray-600 dark:border-gray-800 dark:text-gray-400">
          Nobody is waiting. Claims appear here when a member says an invitation
          of theirs was not counted.
        </p>
      ) : (
        <div className="space-y-3">
          {claims.map((claim) => (
            <ClaimRow claim={claim} key={claim.id} onDecide={onDecide} />
          ))}
        </div>
      )}
    </div>
  );
}
