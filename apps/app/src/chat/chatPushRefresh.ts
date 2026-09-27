import {
  CAMPAIGN_UPDATES_QUERY_ROOT,
  SUPPORT_CHAT_QUERY_ROOT,
} from "@mobile/chat/chatQueryKeys";
import type { PushClassification } from "@mobile/push/pushLifecycle";

/**
 * The chat queries a push received in the foreground makes stale (in-app
 * support chat plan §6.1 "Any screen"): an updates push refreshes this
 * member's updates summary and feed, a support reply their support thread and
 * summary. Keyed `[root, scope]`, so only the signed-in member's cache is
 * touched; no scope (signed out, still resolving) touches nothing. Other
 * pushes change no chat data.
 */
export function chatQueryPrefixesForPush(
  push: Pick<PushClassification, "surface">,
  scope: string | null,
): ReadonlyArray<readonly [string, string]> {
  if (!scope) return [];
  if (push.surface === "updates") return [[CAMPAIGN_UPDATES_QUERY_ROOT, scope]];
  if (push.surface === "support") return [[SUPPORT_CHAT_QUERY_ROOT, scope]];
  return [];
}
