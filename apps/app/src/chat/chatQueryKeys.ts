/**
 * React Query keys for the in-app chat surfaces (in-app support chat plan §6.1).
 *
 * Every key starts with its root and the member's account scope
 * (`resolveMobileSessionAccountScope`), so:
 * - `sessionQueryCacheBridge` removes every chat query on identity churn by
 *   root alone (T13: nothing from one member survives into the next);
 * - a push received in the foreground (S9) can invalidate one member's chat
 *   data with `[root, scope]`.
 *
 * Nothing here is persisted: the app keeps no chat cache on disk.
 */

export const CAMPAIGN_UPDATES_QUERY_ROOT = "campaign-updates";
export const SUPPORT_CHAT_QUERY_ROOT = "support-chat";

export function campaignUpdatesSummaryQueryKey(
  scope: string,
  apiUrl: string,
  locale: string,
) {
  return [CAMPAIGN_UPDATES_QUERY_ROOT, scope, "summary", apiUrl, locale] as const;
}

export function campaignUpdatesFeedQueryKey(
  scope: string,
  apiUrl: string,
  locale: string,
) {
  return [CAMPAIGN_UPDATES_QUERY_ROOT, scope, "feed", apiUrl, locale] as const;
}

export function supportChatSummaryQueryKey(scope: string, apiUrl: string) {
  return [SUPPORT_CHAT_QUERY_ROOT, scope, "summary", apiUrl] as const;
}
