import type { QueryClient } from "@tanstack/react-query";
import { clearFirebaseIdTokenCache } from "@mobile/auth/firebaseIdTokenCache";
import { subscribeMobileSessionChange } from "@mobile/auth/session";
import {
  CAMPAIGN_UPDATES_QUERY_ROOT,
  SUPPORT_CHAT_QUERY_ROOT,
} from "@mobile/chat/chatQueryKeys";
import { clearWithdrawCouponHandoff } from "@mobile/withdraw/withdrawCouponHandoff";

import { SAVED_ITEMS_QUERY_ROOT } from "./savedItemsResource";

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
    // v2 Home engagement (plan 2026-09-27-v2-engagement). The Daily Rewards
    // status holds the member's live fee-coupon code, so it must not outlive
    // the session. The public feed, Flash Sale and widget caches start fresh
    // with each session as well.
    queryClient.removeQueries({ queryKey: ["daily-checkin"] });
    queryClient.removeQueries({ queryKey: ["home-feed"] });
    queryClient.removeQueries({ queryKey: ["flash-sale"] });
    queryClient.removeQueries({ queryKey: ["floating-widget"] });
    // รายการโปรด: one member's saved shops and products never reach the next.
    queryClient.removeQueries({ queryKey: [SAVED_ITEMS_QUERY_ROOT] });
    // The same coupon code can sit in the one-shot withdraw handoff when Use
    // was tapped but /withdraw never mounted (for example, an expired session
    // sent the member to sign-in). It must not reach the next member's screen.
    clearWithdrawCouponHandoff();
    // In-app chat (T13): updates feed/summary and the support thread summary.
    queryClient.removeQueries({ queryKey: [CAMPAIGN_UPDATES_QUERY_ROOT] });
    queryClient.removeQueries({ queryKey: [SUPPORT_CHAT_QUERY_ROOT] });
  });
}
