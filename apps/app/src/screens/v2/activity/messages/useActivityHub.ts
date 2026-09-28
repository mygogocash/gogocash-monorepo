import type { ChatEntryPoint } from "@gogocash/analytics-schema";
import type { CampaignUpdatesSummary } from "@gogocash/contracts";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";

import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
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
  ACTIVITY_HUB_TAB_PARAM,
  activityHubTabParam,
  isSupportThreadRouteAvailable,
  parseActivityHubTab,
  resolveActivityHubView,
  resolveChatEntryPoint,
  resolveChatGate,
  resolveChatsAvailability,
  supportUnreadCount,
  updatesUnreadCount,
  type ActivityHubSegment,
  type ActivityHubView,
  type ChatsAvailability,
  type SupportChatSummary,
} from "@mobile/screens/v2/activity/messages/activityMessagesModel";

/** The Messages rows' state, present only in a build with the chat flag. */
export type ActivityHubChat = {
  readonly updates: ChatSummaryState<CampaignUpdatesSummary>;
  readonly support: ChatSummaryState<SupportChatSummary>;
  readonly refresh: () => Promise<void>;
};

export type ActivityHub = {
  readonly view: ActivityHubView;
  readonly chats: ChatsAvailability;
  /** False for a guest (only v2 `/coupons` is public) and while hydrating: Promos only. */
  readonly signedIn: boolean;
  /** The tab a bare URL opens on this host (`/wallet` Activity, `/coupons` Promos). */
  readonly hostDefault: ActivityHubSegment;
  readonly selectSegment: (next: ActivityHubSegment) => void;
  readonly chat: ActivityHubChat | null;
};

type ModuleTab = {
  readonly requested: ActivityHubSegment;
  readonly signedIn: boolean;
  readonly src: string | string[] | undefined;
  readonly select: (next: ActivityHubSegment) => void;
};

/**
 * The tab lives in the URL (`?tab=`). Switching rewrites the current entry's
 * params (`router.setParams`), so Back leaves the module instead of cycling
 * tabs, and the host's own tab writes no param at all.
 *
 * `signedIn` needs a ready session: a guest, or anyone still hydrating, has
 * only Promos (see `resolveActivityHubView`), so there is no tab to switch to
 * and nothing here ever navigates away.
 */
function useModuleTab(hostDefault: ActivityHubSegment): ModuleTab {
  const router = useRouter();
  const params = useLocalSearchParams<{ tab?: string | string[]; src?: string | string[] }>();
  const requested = parseActivityHubTab(params[ACTIVITY_HUB_TAB_PARAM], hostDefault);
  const { isAuthed, ready } = useAuthGuardSession();
  const signedIn = ready && isAuthed;
  const select = useCallback(
    (next: ActivityHubSegment) => {
      router.setParams({ [ACTIVITY_HUB_TAB_PARAM]: activityHubTabParam(next, hostDefault) });
    },
    [hostDefault, router],
  );
  return { requested, signedIn, src: params.src, select };
}

/**
 * The module in a build without `EXPO_PUBLIC_ENABLE_CHAT_HUB`: Promos |
 * Activity, and none of the chat queries, chrome reads or focus listeners.
 */
export function useMessageModuleWithoutChats(hostDefault: ActivityHubSegment): ActivityHub {
  const tab = useModuleTab(hostDefault);
  const view = resolveActivityHubView({
    chats: "hidden",
    requested: tab.requested,
    signedIn: tab.signedIn,
  });
  return {
    view,
    chats: "hidden",
    signedIn: tab.signedIn,
    hostDefault,
    selectSegment: tab.select,
    chat: null,
  };
}

/**
 * State for the Message module with its Messages tab. Mounted only when
 * `EXPO_PUBLIC_ENABLE_CHAT_HUB` is "1" (the screen checks the flag), so a
 * build without it runs none of this.
 *
 * - Summaries load when the module mounts and on focus/resume; they poll
 *   every 30s only while Messages is asked for and the route is focused and
 *   visible.
 * - `chat_hub_opened` fires once per showing of Messages, after the summaries
 *   settle, with banded counts only.
 */
export function useActivityHub(hostDefault: ActivityHubSegment): ActivityHub {
  const tab = useModuleTab(hostDefault);
  const { requested, signedIn } = tab;
  const { chrome, settled } = useSessionAppChromeStatus();
  const gate = resolveChatGate(true, chrome.features.chat, settled);
  const supportEnabled =
    gate === "on" &&
    isSupportChatEnabled() &&
    chrome.features.support_chat === "live" &&
    isSupportThreadRouteAvailable();
  const live = useQuestRouteRefreshActive();
  const messagesRequested = gate === "on" && signedIn && requested === "messages";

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
  const chats = resolveChatsAvailability({ gate, signedIn, updates, support });
  const view = resolveActivityHubView({ chats, requested, signedIn });

  // How Messages came to be shown: the member's own tab tap, else the link
  // that opened `?tab=messages` (a mapped `?src=`, or a deep link). The
  // `activity_tab` value predates the rename and stays: it is the analytics
  // contract.
  const entryRef = useRef<ChatEntryPoint | null>(null);
  const selectTab = tab.select;
  const selectSegment = useCallback(
    (next: ActivityHubSegment) => {
      if (next === "messages" && signedIn) entryRef.current = "activity_tab";
      selectTab(next);
    },
    [selectTab, signedIn],
  );

  const messagesShown = view.segment === "messages";
  const [reportPending, setReportPending] = useState(false);
  const wasShownRef = useRef(false);
  useEffect(() => {
    if (messagesShown && !wasShownRef.current) setReportPending(true);
    wasShownRef.current = messagesShown;
  }, [messagesShown]);
  const settledForReport = updates.kind !== "loading" && support.kind !== "loading";
  const src = tab.src;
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

  return {
    view,
    chats,
    signedIn,
    hostDefault,
    selectSegment,
    chat: { updates, support, refresh },
  };
}
