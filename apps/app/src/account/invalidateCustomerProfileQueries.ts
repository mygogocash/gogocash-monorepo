import type { QueryClient } from "@tanstack/react-query";

import {
  resolveMobileSessionAccountScope,
  type MobileSessionIdentity,
} from "@mobile/auth/session";
import type { UserProfileResponse } from "@mobile/api/profileTypes";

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

/**
 * Replace only the profile cache entries owned by the account that initiated a
 * successful save. The session scope lives at index 4 of the canonical account
 * resource key; matching it prevents an account-A response from touching B.
 */
export function setCustomerProfileQueryData(
  queryClient: QueryClient,
  requestIdentity: MobileSessionIdentity,
  profile: UserProfileResponse,
): void {
  const ownerScope = resolveMobileSessionAccountScope(requestIdentity);
  const responseId = profile._id.trim();
  if (
    !ownerScope ||
    !responseId ||
    (ownerScope !== responseId && ownerScope !== `jwt-sub:${responseId}`)
  ) {
    return;
  }

  queryClient.setQueriesData(
    {
      predicate: (query) =>
        Array.isArray(query.queryKey) &&
        query.queryKey[0] === "customer-account-resource" &&
        query.queryKey[1] === "profile" &&
        query.queryKey[4] === ownerScope,
    },
    profile,
  );
}
