import {
  getMissingOrders,
  getWalletDetail,
  getWalletFreezeLog,
} from "@/lib/api/adminModulesApi";
import client, { fetcherPost } from "@/lib/axios/client";
import type { ResDataWithdrawsListByUser } from "@/types/withdraw";

import {
  readMemberBillingPayload,
  type MemberBillingRead,
} from "./memberBenefits";

/**
 * Reads the member record and the section pages share, under the classic
 * page's keys, so a section page reuses what the record already loaded.
 */

/** The member's list-check read. */
export const memberDetailQuery = (userId: string) => ({
  queryKey: ["getWithdrawDetail", userId],
  queryFn: (): Promise<ResDataWithdrawsListByUser> =>
    fetcherPost(`/withdraw/list-check-admin/${userId}`),
  enabled: Boolean(userId),
  refetchOnMount: "always" as const,
});

export const walletDetailQuery = (userId: string) => ({
  queryKey: ["admin", "wallet", "detail", userId],
  queryFn: () => getWalletDetail(userId),
  enabled: Boolean(userId),
});

/** New and Submitted, then Approved and Rejected (#3481, #3115). */
export const OPEN_CLAIMS = "pending,under_review";
export const RESOLVED_CLAIMS = "approved,rejected";

/** One member's claims in those states; a member has a handful at most. */
export const memberClaimsQuery = (userId: string, statuses: string) => ({
  queryKey: ["admin", "mo", "member", userId, statuses],
  queryFn: () =>
    getMissingOrders({ userId, status: statuses, page: 1, limit: 50 }),
  enabled: Boolean(userId),
});

/**
 * One member's GoGoPass billing page (#4069). `page=1&limit=100` is the
 * admin read's contract: newest first, at most one hundred rows.
 */
export async function getMemberBilling(
  userId: string,
): Promise<MemberBillingRead> {
  const { data } = await client.get<unknown>(
    `/admin/members/${encodeURIComponent(userId)}/billing?page=1&limit=100`,
  );
  return readMemberBillingPayload(data);
}

export const memberBillingQuery = (userId: string) => ({
  queryKey: ["admin", "member-billing", userId] as const,
  queryFn: () => getMemberBilling(userId),
  enabled: Boolean(userId),
});

export const freezeLogQuery = (userId: string) => ({
  queryKey: ["admin", "wallet", "freeze-log", userId],
  queryFn: () => getWalletFreezeLog(userId),
  enabled: Boolean(userId),
});
