import { useEffect } from "react";

import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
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
  resolveChatsAvailability,
  type ChatsAvailability,
} from "@mobile/screens/v2/activity/messages/activityMessagesModel";

type MessageTabReport = {
  readonly unread: ActivityTabUnread | null;
  readonly chats: ChatsAvailability;
};

/**
 * The Message tab's unread total and whether Messages exists at all (in-app
 * support chat plan §6.1, §10.1).
 *
 * Reads the same two server summaries as the Messages tab (same query keys,
 * so one request serves both), behind the same gates: the build flag, the
 * market's `feature.chat` slot, and for support its own flag, slot and route.
 * No interval: the summaries refresh when the bar mounts, when its route
 * regains focus or the app returns to the foreground (`live`), and when a push
 * arrives while the app is open (the push bridge invalidates them).
 */
function useMessageTabReport(): MessageTabReport {
  const { chrome, settled } = useSessionAppChromeStatus();
  const { isAuthed, ready } = useAuthGuardSession();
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
  return {
    unread: resolveActivityTabUnread({ gate, updates, support }),
    chats: resolveChatsAvailability({ gate, signedIn: ready && isAuthed, updates, support }),
  };
}

/*
 * The last availability any bar reported. Every menu screen mounts its own
 * dock, so a new dock starts from this rather than a guess: the tab keeps its
 * name ("Message" or "Activity") across screens instead of flashing the other
 * one for a frame. Before the first report the build flag is on (this source
 * only mounts then), so "pending" names the tab Message.
 */
let lastReportedChats: ChatsAvailability = "pending";

/** Where a newly mounted bar starts (see `lastReportedChats`). */
export function lastReportedChatsAvailability(): ChatsAvailability {
  return lastReportedChats;
}

/** Test seam: forget the last report between cases. */
export function resetReportedChatsAvailability(): void {
  lastReportedChats = "pending";
}

/**
 * Renders nothing; reports the Message tab's unread total and availability to
 * the bottom bar.
 *
 * A component rather than a hook in the bar so a build without
 * `EXPO_PUBLIC_ENABLE_CHAT_HUB` (and the legacy shell) mounts none of this:
 * no queries, no chrome read, no focus listener. Only primitives drive the
 * report, so a re-render with the same values never re-reports.
 */
export function ActivityTabUnreadSource({
  onChange,
  onChatsChange,
}: {
  readonly onChange: (unread: ActivityTabUnread | null) => void;
  readonly onChatsChange?: (chats: ChatsAvailability) => void;
}): null {
  const { unread, chats } = useMessageTabReport();
  const count = unread?.count ?? null;
  const hasMore = unread?.hasMore ?? false;
  useEffect(() => {
    onChange(count === null ? null : { count, hasMore });
  }, [count, hasMore, onChange]);
  useEffect(() => {
    lastReportedChats = chats;
    onChatsChange?.(chats);
  }, [chats, onChatsChange]);
  // Unmounted (flag off at runtime, shell switched): the bar must not keep a
  // count nothing is refreshing any more.
  useEffect(() => () => onChange(null), [onChange]);
  return null;
}
