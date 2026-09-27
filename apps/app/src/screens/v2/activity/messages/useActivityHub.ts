import type { ChatEntryPoint } from "@gogocash/analytics-schema";
import type { CampaignUpdatesSummary } from "@gogocash/contracts";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";

import {
  useCampaignUpdatesSummary,
  type ChatSummaryState,
} from "@mobile/chat/campaignUpdatesResource";
import { trackChatHubOpened } from "@mobile/chat/chatTelemetry";
import { useSupportChatSummary } from "@mobile/chat/supportChatSummaryResource";
import { isSupportChatEnabled } from "@mobile/config/featureFlags";
import { useSessionAppChromeStatus } from "@mobile/navigation/appChrome";
import { useQuestRouteRefreshActive } from "@mobile/quest/useQuestRouteRefreshActive";
import {
  ACTIVITY_HUB_MESSAGES_TAB,
  ACTIVITY_HUB_TAB_PARAM,
  isSupportThreadRouteAvailable,
  parseActivityHubTab,
  resolveActivityHubView,
  resolveChatEntryPoint,
  resolveChatGate,
  supportUnreadCount,
  updatesUnreadCount,
  type ActivityHubSegment,
  type ActivityHubView,
  type SupportChatSummary,
} from "@mobile/screens/v2/activity/messages/activityMessagesModel";

export type ActivityHub = {
  readonly view: ActivityHubView;
  readonly updates: ChatSummaryState<CampaignUpdatesSummary>;
  readonly support: ChatSummaryState<SupportChatSummary>;
  readonly selectSegment: (next: ActivityHubSegment) => void;
  readonly refresh: () => Promise<void>;
};

/**
 * State for the Activity tab hub. Mounted only when `EXPO_PUBLIC_ENABLE_CHAT_HUB`
 * is "1" (the screen checks the flag), so a build without it runs none of this.
 *
 * - The segment lives in the URL (`?tab=messages`). Switching rewrites the
 *   current entry's params (`router.setParams`), so Back leaves `/wallet`
 *   instead of cycling segments.
 * - Summaries load when the hub mounts and on focus/resume; they poll every
 *   30s only while Messages is shown and the route is focused and visible.
 * - `chat_hub_opened` fires once per showing of Messages, after the summaries
 *   settle, with banded counts only.
 */
export function useActivityHub(): ActivityHub {
  const router = useRouter();
  const params = useLocalSearchParams<{ tab?: string | string[]; src?: string | string[] }>();
  const requested = parseActivityHubTab(params[ACTIVITY_HUB_TAB_PARAM]);
  const { chrome, settled } = useSessionAppChromeStatus();
  const gate = resolveChatGate(true, chrome.features.chat, settled);
  const supportEnabled =
    gate === "on" &&
    isSupportChatEnabled() &&
    chrome.features.support_chat === "live" &&
    isSupportThreadRouteAvailable();
  const live = useQuestRouteRefreshActive();
  const messagesRequested = gate === "on" && requested === "messages";

  const updatesResult = useCampaignUpdatesSummary({
    enabled: gate === "on",
    live,
    poll: messagesRequested && live,
  });
  const supportResult = useSupportChatSummary({
    enabled: supportEnabled,
    live,
    poll: messagesRequested && live,
  });
  const updates = updatesResult.state;
  const support = supportResult.state;
  const view = resolveActivityHubView({ gate, requested, updates, support });

  // How Messages came to be shown: the member's own pill tap, else the link
  // that opened `/wallet?tab=messages` (a mapped `?src=`, or a deep link).
  const entryRef = useRef<ChatEntryPoint | null>(null);
  const selectSegment = useCallback(
    (next: ActivityHubSegment) => {
      if (next === "messages") entryRef.current = "activity_tab";
      router.setParams({
        [ACTIVITY_HUB_TAB_PARAM]: next === "messages" ? ACTIVITY_HUB_MESSAGES_TAB : undefined,
      });
    },
    [router],
  );

  const messagesShown = view.segment === "messages";
  const [reportPending, setReportPending] = useState(false);
  const wasShownRef = useRef(false);
  useEffect(() => {
    if (messagesShown && !wasShownRef.current) setReportPending(true);
    wasShownRef.current = messagesShown;
  }, [messagesShown]);
  const settledForReport = updates.kind !== "loading" && support.kind !== "loading";
  const src = params.src;
  useEffect(() => {
    if (!reportPending || !messagesShown || !settledForReport) return;
    setReportPending(false);
    const entryPoint = entryRef.current ?? resolveChatEntryPoint(src, "deep_link");
    entryRef.current = null;
    trackChatHubOpened({
      entryPoint,
      supportUnread: supportUnreadCount(support),
      updatesUnread: updatesUnreadCount(updates),
    });
  }, [messagesShown, reportPending, settledForReport, src, support, updates]);

  const refetchUpdates = updatesResult.refetch;
  const refetchSupport = supportResult.refetch;
  const refresh = useCallback(async () => {
    await Promise.allSettled([refetchUpdates(), refetchSupport()]);
  }, [refetchSupport, refetchUpdates]);

  return { view, updates, support, selectSegment, refresh };
}
