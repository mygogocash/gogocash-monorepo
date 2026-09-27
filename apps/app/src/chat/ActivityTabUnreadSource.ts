import { useEffect } from "react";

import {
  resolveActivityTabUnread,
  type ActivityTabUnread,
} from "@mobile/chat/activityTabUnread";
import { useCampaignUpdatesSummary } from "@mobile/chat/campaignUpdatesResource";
import { useSupportChatSummary } from "@mobile/chat/supportChatSummaryResource";
import { isChatHubEnabled, isSupportChatEnabled } from "@mobile/config/featureFlags";
import { useSessionAppChromeStatus } from "@mobile/navigation/appChrome";
import { useQuestRouteRefreshActive } from "@mobile/quest/useQuestRouteRefreshActive";
import {
  isSupportThreadRouteAvailable,
  resolveChatGate,
} from "@mobile/screens/v2/activity/messages/activityMessagesModel";

/**
 * The Activity tab's unread total (in-app support chat plan §6.1, §10.1).
 *
 * Reads the same two server summaries as the Messages segment (same query
 * keys, so one request serves both), behind the same gates: the build flag,
 * the market's `feature.chat` slot, and for support its own flag, slot and
 * route. No interval: the summaries refresh when the bar mounts, when its
 * route regains focus or the app returns to the foreground (`live`), and when
 * a push arrives while the app is open (the push bridge invalidates them).
 */
function useActivityTabUnread(): ActivityTabUnread | null {
  const { chrome, settled } = useSessionAppChromeStatus();
  const gate = resolveChatGate(isChatHubEnabled(), chrome.features.chat, settled);
  const supportEnabled =
    gate === "on" &&
    isSupportChatEnabled() &&
    chrome.features.support_chat === "live" &&
    isSupportThreadRouteAvailable();
  const live = useQuestRouteRefreshActive();
  const updates = useCampaignUpdatesSummary({
    enabled: gate === "on",
    live,
    poll: false,
  }).state;
  const support = useSupportChatSummary({
    enabled: supportEnabled,
    live,
    poll: false,
  }).state;
  return resolveActivityTabUnread({ gate, updates, support });
}

/**
 * Renders nothing; reports the Activity tab's unread total to the bottom bar.
 *
 * A component rather than a hook in the bar so a build without
 * `EXPO_PUBLIC_ENABLE_CHAT_HUB` (and the legacy shell) mounts none of this:
 * no queries, no chrome read, no focus listener. Only primitives drive the
 * report, so a re-render with the same count never re-reports.
 */
export function ActivityTabUnreadSource({
  onChange,
}: {
  readonly onChange: (unread: ActivityTabUnread | null) => void;
}): null {
  const unread = useActivityTabUnread();
  const count = unread?.count ?? null;
  const hasMore = unread?.hasMore ?? false;
  useEffect(() => {
    onChange(count === null ? null : { count, hasMore });
  }, [count, hasMore, onChange]);
  // Unmounted (flag off at runtime, shell switched): the bar must not keep a
  // count nothing is refreshing any more.
  useEffect(() => () => onChange(null), [onChange]);
  return null;
}
