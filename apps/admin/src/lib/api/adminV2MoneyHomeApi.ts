/**
 * Admin redesign v2 Phase 4 pages (#4378): typed calls for the Money list
 * reads and the dashboard insights read in
 * `packages/contracts/src/admin-v2-money-home.ts`. Mock mode answers
 * from `@/lib/mockAdminV2MoneyHome`. Errors are not caught, so a page shows
 * the API's `message`.
 */
import client from "@/lib/axios/client";
import {
  ADMIN_V2_DASHBOARD_INSIGHTS_PATH,
  ADMIN_V2_REFERRAL_UNPAID_PATH,
  ADMIN_V2_STRANDED_ACCOUNTS_PATH,
  ADMIN_V2_TRANSACTIONS_PATH,
  type AdminV2DashboardInsightsMoney,
  type AdminV2DashboardInsightsQuery,
  type AdminV2ReferralUnpaidQuery,
  type AdminV2ReferralUnpaidResponse,
  type AdminV2StrandedAccountsQuery,
  type AdminV2StrandedAccountsResponse,
  type AdminV2TransactionsQuery,
  type AdminV2TransactionsResponse,
} from "@gogocash/contracts";
import type { DashboardInsightsResponse } from "@/types/api";

/**
 * What `getStrandedMyCashbackAccounts` throws when the API answered a search
 * without applying it. Today's API (before #4195) ignores `q` and sends the
 * whole list; those rows must never read as search results.
 */
export const STRANDED_SEARCH_NOT_APPLIED_MESSAGE =
  "Search is not available on this server yet. Find the account in the full list.";

export async function getStrandedMyCashbackAccounts(
  query: AdminV2StrandedAccountsQuery = {},
): Promise<AdminV2StrandedAccountsResponse> {
  const { data } = await client.get<AdminV2StrandedAccountsResponse>(
    ADMIN_V2_STRANDED_ACCOUNTS_PATH,
    { params: query },
  );
  const sent = query.q?.trim() ?? "";
  if (sent && data.q !== sent) {
    throw new Error(STRANDED_SEARCH_NOT_APPLIED_MESSAGE);
  }
  return data;
}

export async function getUnpaidReferralBonuses(
  query: AdminV2ReferralUnpaidQuery = {},
): Promise<AdminV2ReferralUnpaidResponse> {
  const { data } = await client.get<AdminV2ReferralUnpaidResponse>(
    ADMIN_V2_REFERRAL_UNPAID_PATH,
    { params: query },
  );
  return data;
}

export async function getTransactionList(
  query: AdminV2TransactionsQuery = {},
): Promise<AdminV2TransactionsResponse> {
  const { data } = await client.get<AdminV2TransactionsResponse>(
    ADMIN_V2_TRANSACTIONS_PATH,
    { params: query },
  );
  return data;
}

/**
 * The dashboard read (pages 7 and 10): the money blocks as the contract
 * types them, every other block as the admin types it today.
 */
export type AdminV2DashboardInsightsAnswer = Omit<
  DashboardInsightsResponse,
  keyof AdminV2DashboardInsightsMoney
> &
  AdminV2DashboardInsightsMoney;

/**
 * Sends `range`, `market` and `include` as given. An unknown `range` is not
 * refused (the answer's `range` names the window read); a bad `market` or
 * `include` is 400, and a market outside the admin's countries 403, each
 * with the API's words. `include: "share"` (#4366) adds GoGoCash's share to
 * the period lines at the cost of one more database read: only the
 * Executive overview (page 10) sends it, never the Platform dashboard.
 */
export async function getDashboardInsights(
  query: AdminV2DashboardInsightsQuery = {},
): Promise<AdminV2DashboardInsightsAnswer> {
  const { data } = await client.get<AdminV2DashboardInsightsAnswer>(
    ADMIN_V2_DASHBOARD_INSIGHTS_PATH,
    { params: query },
  );
  return data;
}
