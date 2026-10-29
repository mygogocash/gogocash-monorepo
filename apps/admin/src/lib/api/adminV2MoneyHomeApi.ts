/**
 * Admin redesign v2 Phase 4 pages (#4378): typed calls for the Money list
 * reads in `packages/contracts/src/admin-v2-money-home.ts`. Mock mode answers
 * from `@/lib/mockAdminV2MoneyHome`. Errors are not caught, so a page shows
 * the API's `message`.
 */
import client from "@/lib/axios/client";
import {
  ADMIN_V2_REFERRAL_UNPAID_PATH,
  ADMIN_V2_STRANDED_ACCOUNTS_PATH,
  ADMIN_V2_TRANSACTIONS_PATH,
  type AdminV2ReferralUnpaidQuery,
  type AdminV2ReferralUnpaidResponse,
  type AdminV2StrandedAccountsQuery,
  type AdminV2StrandedAccountsResponse,
  type AdminV2TransactionsQuery,
  type AdminV2TransactionsResponse,
} from "@gogocash/contracts";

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
