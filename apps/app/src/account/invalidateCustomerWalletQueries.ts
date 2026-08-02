import type { QueryClient } from "@tanstack/react-query";

const WALLET_MONEY_RESOURCE_IDS = new Set([
  "wallet",
  "walletTransactions",
  "walletMyCashback",
]);

/**
 * Invalidate every customer-account query that feeds wallet money surfaces.
 *
 * Total Accumulated / pending / withdrawn come from list-check
 * (`walletTransactions`); linked MyCashback from `walletMyCashback`. Invalidating
 * only `wallet` left those caches stale for up to the 5-minute staleTime and
 * could desync the summary after a withdraw (#1196).
 */
export function invalidateCustomerWalletQueries(queryClient: QueryClient): Promise<void> {
  return queryClient.invalidateQueries({
    predicate: (query) =>
      Array.isArray(query.queryKey) &&
      query.queryKey[0] === "customer-account-resource" &&
      typeof query.queryKey[1] === "string" &&
      WALLET_MONEY_RESOURCE_IDS.has(query.queryKey[1]),
  });
}
