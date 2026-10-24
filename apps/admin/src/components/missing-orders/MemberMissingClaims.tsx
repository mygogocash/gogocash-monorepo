"use client";

import Link from "next/link";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { AdminQueryError } from "@/components/common/AdminQueryError";
import Badge from "@/components/ui/badge/Badge";
import SecondaryButton from "@/components/ui/button/SecondaryButton";
import {
  getMissingOrders,
  putMissingOrderSubmit,
} from "@/lib/api/adminModulesApi";
import { formatMoney } from "@/lib/currencyFormat";
import { formatDate } from "@/lib/dateFormat";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import type { MissingOrderClaim } from "@/types/adminModules";

import { claimStatusLabel, submittedLine } from "./partnerTrackingText";

/** New and Submitted: the claims still waiting for the partner. */
export const OPEN_CLAIM_STATUSES = "pending,under_review";
/** Approved and Rejected: the partner's record has answered (#3115). */
export const RESOLVED_CLAIM_STATUSES = "approved,rejected";

/** Enough for every claim one member has; claims per member are a handful. */
const MEMBER_CLAIMS_LIMIT = 50;

type BadgeColor = "warning" | "info" | "success" | "error" | "light";

const CLAIM_BADGE_COLORS: Record<string, BadgeColor> = {
  pending: "warning",
  under_review: "info",
  approved: "success",
  rejected: "error",
};

export function memberClaimsQueryKey(userId: string, statuses: string) {
  return ["admin", "mo", "member", userId, statuses] as const;
}

function useMemberClaims(userId: string, statuses: string) {
  return useQuery({
    queryKey: memberClaimsQueryKey(userId, statuses),
    queryFn: () =>
      getMissingOrders({
        userId,
        status: statuses,
        page: 1,
        limit: MEMBER_CLAIMS_LIMIT,
      }),
    enabled: Boolean(userId),
  });
}

function ClaimBadge({ status }: { status: string }) {
  return (
    <Badge size="sm" color={CLAIM_BADGE_COLORS[status] ?? "light"}>
      {claimStatusLabel(status)}
    </Badge>
  );
}

/** Order id, shop, amount and filed date: the same facts in both lists. */
function ClaimFacts({ claim }: { claim: MissingOrderClaim }) {
  return (
    <div className="min-w-0">
      <Link
        href={`/missing-orders?claim=${encodeURIComponent(claim.id)}`}
        className="text-head-sm text-brand-500 dark:text-brand-400 font-mono break-all"
      >
        {claim.orderId || claim.id}
      </Link>
      <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
        {claim.merchantName || "—"} · {formatMoney(claim.orderAmount)} · filed{" "}
        {formatDate(claim.submittedDate)}
      </p>
    </div>
  );
}

function OpenClaimRow({
  claim,
  userId,
}: {
  claim: MissingOrderClaim;
  userId: string;
}) {
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const submit = useMutation({
    mutationFn: () => putMissingOrderSubmit(claim.id),
    onSuccess: () => {
      setError(null);
      void queryClient.invalidateQueries({
        queryKey: ["admin", "mo", "member", userId],
      });
    },
    // The API's own words, as is: a 409 names the conversion that already
    // tracks the order (#3094), and the claim stays New.
    onError: (failure) => setError(getApiErrorMessage(failure)),
  });
  const noPartner =
    claim.partnerTracking != null && !claim.partnerTracking.partner;
  return (
    <li className="flex flex-wrap items-start justify-between gap-3 py-3">
      <ClaimFacts claim={claim} />
      <div className="flex flex-col items-end gap-1">
        <ClaimBadge status={claim.status} />
        {claim.status === "under_review" ? (
          <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
            {submittedLine(claim)}
          </p>
        ) : (
          // A read-only admin gets the API's 403 in the alert below, the
          // same as on the Missing conversions page.
          <SecondaryButton
            variant="blue"
            disabled={noPartner || submit.isPending}
            onClick={() => submit.mutate()}
          >
            Submit to partner
          </SecondaryButton>
        )}
        {error ? (
          <p
            role="alert"
            className="text-head-sm-desc text-red-600 dark:text-red-300"
          >
            {error}
          </p>
        ) : null}
      </div>
    </li>
  );
}

/**
 * #3481 — this member's open missing-conversion claims, New and Submitted, on
 * the member page. Founder rule: a claim goes to the partner only, so the one
 * action here is Submit to partner on a New claim. There is no approve,
 * reject, pay or credit.
 */
export function MemberOpenClaims({ userId }: { userId: string }) {
  const claims = useMemberClaims(userId, OPEN_CLAIM_STATUSES);
  const rows = claims.data?.data ?? [];
  return (
    <section aria-labelledby="member-open-claims-heading">
      <h2
        id="member-open-claims-heading"
        className="text-head-md text-gray-900 dark:text-white"
      >
        Missing conversions
      </h2>
      <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
        Claims still waiting for the partner. Approved and rejected claims are
        listed with All Conversions.
      </p>
      {claims.isLoading ? (
        <p className="text-head-sm mt-3 text-gray-600 dark:text-gray-400">
          Loading claims…
        </p>
      ) : claims.isError ? (
        <div className="mt-3">
          <AdminQueryError
            title="Could not load this member's claims"
            message={getApiErrorMessage(claims.error)}
            onRetry={() => void claims.refetch()}
          />
        </div>
      ) : rows.length === 0 ? (
        <p className="text-head-sm mt-3 text-gray-600 dark:text-gray-400">
          No open claims.
        </p>
      ) : (
        <ul className="mt-1 divide-y divide-gray-200 dark:divide-gray-800">
          {rows.map((claim) => (
            <OpenClaimRow key={claim.id} claim={claim} userId={userId} />
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * #3481 — this member's approved and rejected claims, shown with All
 * Conversions and tagged Claim. Read only: the partner's record decided them.
 */
export function MemberResolvedClaims({ userId }: { userId: string }) {
  const claims = useMemberClaims(userId, RESOLVED_CLAIM_STATUSES);
  const rows = claims.data?.data ?? [];
  if (claims.isError) {
    return (
      <AdminQueryError
        title="Could not load this member's resolved claims"
        message={getApiErrorMessage(claims.error)}
        onRetry={() => void claims.refetch()}
      />
    );
  }
  // Nothing to add to All Conversions while loading or when there are none.
  if (rows.length === 0) return null;
  return (
    <section aria-label="Resolved missing-conversion claims">
      <ul className="divide-y divide-gray-200 dark:divide-gray-800">
        {rows.map((claim) => (
          <li
            key={claim.id}
            className="flex flex-wrap items-start justify-between gap-3 py-3"
          >
            <ClaimFacts claim={claim} />
            <div className="flex items-center gap-2">
              <Badge size="sm" color="light">
                Claim
              </Badge>
              <ClaimBadge status={claim.status} />
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
