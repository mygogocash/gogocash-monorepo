import type { CampaignUpdatesSummary } from "@gogocash/contracts";

import type { ChatSummaryState } from "@mobile/chat/campaignUpdatesResource";
import {
  messagesUnreadTotal,
  UNREAD_DISPLAY_CAP,
  type ChatGate,
  type SupportChatSummary,
} from "@mobile/screens/v2/activity/messages/activityMessagesModel";

/*
 * The unread badge on the v2 Message bottom-bar tab (in-app support chat plan
 * §10.1, S9; the tab was Activity until the owner's 2026-09-28 call). Pure: no
 * React, no network.
 *
 * Product truth: the badge is the same server total the Messages pill shows
 * (support unread + updates unread). Nothing is guessed: with the gate closed,
 * a count the server has not given, or a real 0, there is no badge at all.
 */

export type ActivityTabUnread = {
  readonly count: number;
  /** The server capped the updates count (99) and there are more. */
  readonly hasMore: boolean;
};

/** The badge shows 1–9, then "9+". */
const ACTIVITY_TAB_BADGE_CAP = 9;

export function resolveActivityTabUnread({
  gate,
  updates,
  support,
}: {
  readonly gate: ChatGate;
  readonly updates: ChatSummaryState<CampaignUpdatesSummary>;
  readonly support: ChatSummaryState<SupportChatSummary>;
}): ActivityTabUnread | null {
  if (gate !== "on") return null;
  const total = messagesUnreadTotal(updates, support);
  if (!total) return null;
  const count = Number.isFinite(total.count) ? Math.max(0, Math.floor(total.count)) : 0;
  if (count === 0 && !total.hasMore) return null;
  return { count, hasMore: total.hasMore };
}

/** Badge text, or null when there is nothing to show. */
export function formatActivityTabBadge(unread: ActivityTabUnread | null): string | null {
  if (!unread) return null;
  if (unread.hasMore || unread.count > ACTIVITY_TAB_BADGE_CAP) {
    return `${ACTIVITY_TAB_BADGE_CAP}+`;
  }
  return unread.count > 0 ? String(unread.count) : null;
}

const MESSAGE_TAB_LABEL = "Message";
const MESSAGE_TAB_LABEL_ONE = "Message, 1 unread message";
const MESSAGE_TAB_LABEL_MANY = "Message, {count} unread messages";

/**
 * The tab's screen-reader label. The badge itself is hidden from assistive
 * tech, so the label carries the count: "Message, 3 unread messages", plain
 * "Message" without a badge. Past the pill cap it reads "99+".
 *
 * Only the Message tab has a badge: the badge needs the chat gate on and a
 * server count, and the tab is named "Activity" only when Messages is hidden.
 */
export function messageTabAccessibilityLabel(
  tc: (english: string, values?: Readonly<Record<string, string | number>>) => string,
  unread: ActivityTabUnread | null,
): string {
  if (!unread || formatActivityTabBadge(unread) === null) return tc(MESSAGE_TAB_LABEL);
  if (unread.hasMore || unread.count > UNREAD_DISPLAY_CAP) {
    return tc(MESSAGE_TAB_LABEL_MANY, { count: `${UNREAD_DISPLAY_CAP}+` });
  }
  if (unread.count === 1) return tc(MESSAGE_TAB_LABEL_ONE);
  return tc(MESSAGE_TAB_LABEL_MANY, { count: unread.count });
}
