import type { QueryClient } from "@tanstack/react-query";
import { clearFirebaseIdTokenCache } from "@mobile/auth/firebaseIdTokenCache";
import {
  subscribeMobileSessionChange,
  type MobileSessionChange,
} from "@mobile/auth/session";
import {
  CAMPAIGN_UPDATES_QUERY_ROOT,
  SUPPORT_CHAT_QUERY_ROOT,
} from "@mobile/chat/chatQueryKeys";

const IDENTITY_SCOPED_QUERY_ROOTS = [
  "customer-account-resource",
  "user-rating",
  "payout-methods",
  "missing-orders",
  "linkedMyCashbackAccounts",
  "gototrack-settings",
  "gototrack-merchants",
  "quest-live-rank",
  "quest-my-rank",
  "quest-my-point-sum",
  "quest-task-progress",
  // In-app chat (T13): updates feed/summary and the support thread summary.
  CAMPAIGN_UPDATES_QUERY_ROOT,
  SUPPORT_CHAT_QUERY_ROOT,
] as const;

/**
 * Removes identity-scoped resource queries whenever the session changes.
 *
 * Auth-scoped resources include the session identity in their queryKey so a
 * different signed-in user never reads another user's cached wallet/profile
 * payload. removeQueries clears the previous identity on logout/login churn.
 *
 * A write that keeps the account (the profile sync merging wallet/avatar into
 * the session, a phone or email link, a token refresh) only marks that
 * account's queries stale: what is on screen stays while it refetches.
 * Removing them there sent every screen back to loading right after a first
 * sign-in, to refetch data that had only just arrived.
 */
export function createSessionQueryCacheBridge({
  queryClient,
  subscribe = subscribeMobileSessionChange,
}: {
  queryClient: QueryClient;
  subscribe?: (listener: (change?: MobileSessionChange) => void) => () => void;
}): () => void {
  return subscribe((change) => {
    clearFirebaseIdTokenCache();
    for (const root of IDENTITY_SCOPED_QUERY_ROOTS) {
      if (change?.sameAccount) {
        void queryClient.invalidateQueries({ queryKey: [root] });
      } else {
        queryClient.removeQueries({ queryKey: [root] });
      }
    }
  });
}
