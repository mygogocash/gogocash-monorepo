import type { QueryClient } from "@tanstack/react-query";

/**
 * After a successful MyCashback claim (#957), drop:
 * - profile linked-account rows (GET /user/balance/me/mycashback)
 * - withdrawable MyCashback totals (POST /withdraw/check-my-cashback)
 *
 * Without this, Profile keeps showing "no link" / zero MyCashback until a
 * full remount past the stale window.
 */
export function invalidateLinkedMyCashbackQueries(
  queryClient: QueryClient,
): Promise<void> {
  return queryClient.invalidateQueries({
    predicate: (query) => {
      if (!Array.isArray(query.queryKey)) {
        return false;
      }
      if (query.queryKey[0] === "linkedMyCashbackAccounts") {
        return true;
      }
      return (
        query.queryKey[0] === "customer-account-resource" &&
        query.queryKey[1] === "walletMyCashback"
      );
    },
  });
}
