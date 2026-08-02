import type { QueryClient } from "@tanstack/react-query";

/**
 * Drop the cached GET /user/profile payload after a self-service profile write (e.g. the age gate
 * persisting a verified birthdate) so the next read reflects what was just stored instead of the
 * pre-write doc that is still inside its stale window.
 */
export function invalidateCustomerProfileQueries(queryClient: QueryClient): Promise<void> {
  return queryClient.invalidateQueries({
    predicate: (query) =>
      Array.isArray(query.queryKey) &&
      query.queryKey[0] === "customer-account-resource" &&
      query.queryKey[1] === "profile",
  });
}
