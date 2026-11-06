"use client";

import { useQuery } from "@tanstack/react-query";

import { isCreditScoreEnabled, isGoGoPassEnabled } from "@/config/featureFlags";
import {
  getMembershipUsers,
  getSubscriptions,
  getTrackingLinks,
  getUserReferralSummary,
} from "@/lib/api/adminModulesApi";
import { getMemberActivity } from "@/lib/api/memberActivityApi";
import { appLinks } from "@/lib/appLinks";
import { fetcher, fetcherPost } from "@/lib/axios/client";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { memberSubscriptionOf } from "@/lib/memberSubscription";
import { withdrawWalletLabel } from "@/lib/withdrawRowDisplay";
import type { UserMembership } from "@/types/adminModules";
import type { MyCashbackResponse } from "@/types/user";
import type {
  ResDataWithdrawsListByUser,
  ResMCBDetail,
} from "@/types/withdraw";

import type { MemberSource, MemberWithdrawal, WalletRead } from "./memberModel";
import {
  OPEN_CLAIMS,
  freezeLogQuery,
  memberClaimsQuery,
  memberDetailQuery,
  walletDetailQuery,
} from "./memberQueries";

export type MemberRecord =
  | { phase: "loading" }
  | {
      phase: "error";
      message: string;
      /** What the read failed with, so a 403 is drawn as a refusal (#5363). */
      error: unknown;
      retry: () => void;
    }
  | { phase: "ready"; source: MemberSource };

/**
 * The same reads as the current member page: list-check, withdrawable,
 * MyCashback, membership, subscription, referrals, and the wallet freeze
 * log (#3966). Query keys match that page so a later classic view is warm.
 * The hub adds the newest activity (#3477) and tracking links (#2882).
 */
export function useMemberRecord(
  userId: string,
  from: string | null,
): MemberRecord {
  const detailQ = useQuery(memberDetailQuery(userId));
  const mcbQ = useQuery<ResMCBDetail>({
    queryKey: ["MCBDetail", userId],
    queryFn: () => fetcherPost(`/withdraw/check-my-cashback-admin/${userId}`),
    enabled: Boolean(userId),
    refetchOnMount: "always",
  });
  const ggcQ = useQuery<{ netAmountTHB?: number | null }>({
    queryKey: ["ggcWithdrawable", userId],
    queryFn: () => fetcherPost(`/withdraw/check-admin/${userId}`),
    enabled: Boolean(userId),
    retry: false,
    refetchOnMount: "always",
  });
  const myCashbackQ = useQuery({
    queryKey: ["mycashbackUserProfile", userId],
    queryFn: () =>
      fetcher(`/admin/get-mycashback-user/${encodeURIComponent(userId)}`),
    enabled: Boolean(userId),
  });
  const username = detailQ.data?.user?.username ?? "";
  const gogoPass = isGoGoPassEnabled();
  const membershipQ = useQuery({
    queryKey: ["admin", "membership", "withdraw-detail", userId],
    queryFn: () => getMembershipUsers({ page: 1, limit: 20, search: username }),
    enabled: Boolean(userId) && Boolean(username) && gogoPass,
  });
  // By the member's own ID (#5514). Every list but MyCashback opens the
  // member by that ID, so the read starts at once, beside the record; from
  // the MyCashback list the route carries the MyCashback ID, so the read
  // waits for the record to name the member.
  const memberId =
    from === "mycashback" ? (detailQ.data?.user?._id?.trim() ?? "") : userId;
  const subscriptionQ = useQuery({
    queryKey: ["admin", "subscription", "withdraw-detail", memberId],
    queryFn: () => getSubscriptions({ page: 1, limit: 20, userId: memberId }),
    enabled: Boolean(memberId) && gogoPass,
  });
  const walletQ = useQuery(walletDetailQuery(userId));
  const freezeLogQ = useQuery(freezeLogQuery(userId));
  const referralQ = useQuery({
    queryKey: ["admin", "ref", "user", userId, 1],
    queryFn: () => getUserReferralSummary(userId, { page: 1, limit: 10 }),
    enabled: Boolean(userId),
  });
  // The hub's Activity card shows the newest 5 (#3477).
  const activityQ = useQuery({
    queryKey: ["admin", "member-activity", userId, "hub"],
    queryFn: () => getMemberActivity(userId, { page: 1, limit: 5 }),
    enabled: Boolean(userId),
  });
  // The Login and tracking card shows the newest 7 links opened (#2882).
  const trackingQ = useQuery({
    queryKey: ["admin", "tracking-links", "user", userId, "hub"],
    queryFn: () => getTrackingLinks({ userId, page: 1, limit: 7 }),
    enabled: Boolean(userId),
  });
  // The Wallet card's Missing claims row (#3481), shared with the wallet page.
  const claimsQ = useQuery(memberClaimsQuery(userId, OPEN_CLAIMS));

  if (!userId) {
    return {
      phase: "error",
      message: "This member could not be opened.",
      error: null,
      retry: () => undefined,
    };
  }
  if (detailQ.isPending && !detailQ.data) return { phase: "loading" };
  if (detailQ.isError && !detailQ.data) {
    return {
      phase: "error",
      message: getApiErrorMessage(detailQ.error, "Could not load this member."),
      error: detailQ.error,
      retry: () => {
        void detailQ.refetch();
      },
    };
  }
  if (!detailQ.data) return { phase: "loading" };

  const detail = detailQ.data;
  const ownerId = detail.user?._id ?? userId;
  const code = referralQ.data?.user.referralCode ?? "";
  const source: MemberSource = {
    routeUserId: detail.user?._id?.trim() || userId,
    fromMyCashback: from === "mycashback",
    creditScoreEnabled: isCreditScoreEnabled(),
    gogoPassEnabled: gogoPass,
    user: detail.user ?? null,
    myCashbackOnly: detail.myCashbackOnly === true,
    totals: detail.totalsByStatusAndCurrency ?? null,
    withdrawals: (detail.withdrawList ?? []).map(toWithdrawal),
    ggcPending: ggcQ.isPending && ggcQ.data == null,
    ggcError: ggcQ.isError,
    ggcNet:
      typeof ggcQ.data?.netAmountTHB === "number"
        ? ggcQ.data.netAmountTHB
        : null,
    mcb: {
      detail: mcbQ.data,
      isPending: mcbQ.isPending && mcbQ.data == null,
      isError: mcbQ.isError,
    },
    myCashback: firstMyCashback(myCashbackQ.data),
    myCashbackState: myCashbackQ.isPending
      ? "loading"
      : myCashbackQ.isError
        ? "error"
        : "ready",
    membership:
      (membershipQ.data?.data ?? []).find(
        (row: UserMembership) => row.userId === ownerId,
      ) ?? null,
    subscription: memberSubscriptionOf(subscriptionQ.data?.data, ownerId),
    wallet: walletRead(
      walletQ.isPending,
      walletQ.data?.wallet.status,
      freezeLogQ,
    ),
    referral: referralQ.isPending
      ? { state: "loading" }
      : referralQ.isError
        ? { state: "error" }
        : {
            state: "ready",
            friends: referralQ.data?.totals.friends ?? 0,
            conversions: referralQ.data?.totals.conversions ?? 0,
            earned: referralQ.data?.totals.earned ?? 0,
            inviteUrl: code ? appLinks.invite(code) : null,
          },
    activity: activityQ.isPending
      ? { state: "loading" }
      : activityQ.isError
        ? { state: "error" }
        : { state: "ready", events: activityQ.data?.data ?? [] },
    tracking: trackingQ.isPending
      ? { state: "loading" }
      : trackingQ.isError
        ? { state: "error" }
        : { state: "ready", links: trackingQ.data?.data ?? [] },
    claims: claimsQ.isPending
      ? { state: "loading" }
      : claimsQ.isError
        ? { state: "error" }
        : {
            state: "ready",
            open: claimsQ.data?.data.length ?? 0,
            fresh: (claimsQ.data?.data ?? []).filter(
              (claim) => claim.status === "pending",
            ).length,
          },
  };
  return { phase: "ready", source };
}

function firstMyCashback(payload: unknown): MyCashbackResponse | null {
  if (!payload) return null;
  if (Array.isArray(payload)) {
    return (payload[0] as MyCashbackResponse | undefined) ?? null;
  }
  return payload as MyCashbackResponse;
}

/** `{ rejectionCode }` when the row carries a rejection code, else nothing. */
function rejectionCodeOf(row: object): { rejectionCode?: string } {
  const code = (row as { rejection_code?: unknown }).rejection_code;
  return typeof code === "string" && code ? { rejectionCode: code } : {};
}

function toWithdrawal(
  row: ResDataWithdrawsListByUser["withdrawList"][number],
): MemberWithdrawal {
  return {
    id: row._id,
    status: String(row.status ?? ""),
    createdAt: row.createdAt,
    amountNet: typeof row.amount_net === "number" ? row.amount_net : null,
    amountTotal: typeof row.amount_total === "number" ? row.amount_total : null,
    // #3106 owner call 3: the member overview prints a token row at six decimals.
    currency: row.currency ?? null,
    wallet: withdrawWalletLabel(row.mycashback_id),
    destination: row.bank_name?.trim() || row.method?.trim() || "",
    // #3473: WithdrawList does not declare rejection_code, but the API sends it.
    ...rejectionCodeOf(row),
  };
}

function walletRead(
  pending: boolean,
  status: "active" | "frozen" | undefined,
  log: {
    isPending: boolean;
    isError: boolean;
    data?: { data: { action: string; reason: string | null }[] };
  },
): WalletRead {
  if (status === "active") return { state: "active" };
  if (status === "frozen") {
    if (log.isError)
      return { state: "frozen", reason: null, reasonError: true };
    if (log.isPending && !log.data) {
      return { state: "frozen", reason: null, reasonError: false };
    }
    const latest = log.data?.data[0];
    const reason =
      latest?.action === "wallet.frozen"
        ? (latest.reason ?? "Not recorded")
        : null;
    return { state: "frozen", reason, reasonError: false };
  }
  if (pending) return { state: "loading" };
  return { state: "unknown" };
}
