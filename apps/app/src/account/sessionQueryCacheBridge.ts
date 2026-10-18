import type { QueryClient } from "@tanstack/react-query";
import { clearFirebaseIdTokenCache } from "@mobile/auth/firebaseIdTokenCache";
import { subscribeMobileSessionChange } from "@mobile/auth/session";
import {
  CAMPAIGN_UPDATES_QUERY_ROOT,
  SUPPORT_CHAT_QUERY_ROOT,
} from "@mobile/chat/chatQueryKeys";

/**
 * Removes identity-scoped resource queries whenever the session changes.
 *
 * Auth-scoped resources include the session identity in their queryKey so a
 * different signed-in user never reads another user's cached wallet/profile
 * payload. removeQueries clears the previous identity on logout/login churn.
 */
export function createSessionQueryCacheBridge({
  queryClient,
  subscribe = subscribeMobileSessionChange,
}: {
  queryClient: QueryClient;
  subscribe?: (listener: () => void) => () => void;
}): () => void {
  return subscribe(() => {
    clearFirebaseIdTokenCache();
    queryClient.removeQueries({ queryKey: ["customer-account-resource"] });
    queryClient.removeQueries({ queryKey: ["user-rating"] });
    queryClient.removeQueries({ queryKey: ["payout-methods"] });
    queryClient.removeQueries({ queryKey: ["missing-orders"] });
    queryClient.removeQueries({ queryKey: ["linkedMyCashbackAccounts"] });
    queryClient.removeQueries({ queryKey: ["gototrack-settings"] });
    queryClient.removeQueries({ queryKey: ["gototrack-merchants"] });
    queryClient.removeQueries({ queryKey: ["quest-live-rank"] });
    queryClient.removeQueries({ queryKey: ["quest-my-rank"] });
    queryClient.removeQueries({ queryKey: ["quest-my-point-sum"] });
    queryClient.removeQueries({ queryKey: ["quest-task-progress"] });
    // In-app chat (T13): updates feed/summary and the support thread summary.
    queryClient.removeQueries({ queryKey: [CAMPAIGN_UPDATES_QUERY_ROOT] });
    queryClient.removeQueries({ queryKey: [SUPPORT_CHAT_QUERY_ROOT] });
  });
}
