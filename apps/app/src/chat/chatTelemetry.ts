import {
  unreadCountBand,
  type ChatEntryPoint,
  type UpdateCategory,
  type UpdateCtaState,
} from "@gogocash/analytics-schema";

import { trackClientEvent } from "@mobile/analytics/bus";

/*
 * Typed producers for the Activity tab's Messages segment and the "GoGoCash
 * updates" feed (in-app support chat plan §15). Payloads are enums, bands and
 * the opaque campaign id only: never a title, body, button label or path, and
 * never an exact unread count. Consent gating is the bus's own.
 */

const CAMPAIGN_ID_PATTERN = /^[a-f0-9]{24}$/i;

/** Only a campaign ObjectId may ride an event; anything else is dropped. */
function safeCampaignId(value: string): string | null {
  return CAMPAIGN_ID_PATTERN.test(value) ? value.toLowerCase() : null;
}

/** Messages segment shown. A count the server has not given bands as "unknown". */
export function trackChatHubOpened(args: {
  readonly entryPoint: ChatEntryPoint;
  readonly supportUnread: number | null;
  readonly updatesUnread: number | null;
}): void {
  trackClientEvent("chat_hub_opened", {
    entry_point: args.entryPoint,
    support_unread_band: unreadCountBand(args.supportUnread),
    updates_unread_band: unreadCountBand(args.updatesUnread),
  });
}

export function trackUpdatesFeedOpened(args: {
  readonly entryPoint: ChatEntryPoint;
  readonly unreadCount: number | null;
}): void {
  trackClientEvent("updates_feed_opened", {
    entry_point: args.entryPoint,
    unread_band: unreadCountBand(args.unreadCount),
  });
}

export function trackUpdateViewed(args: {
  readonly campaignId: string;
  readonly category: UpdateCategory;
}): void {
  const campaignId = safeCampaignId(args.campaignId);
  if (!campaignId) return;
  trackClientEvent("update_viewed", {
    campaign_id: campaignId,
    category: args.category,
  });
}

export function trackUpdateCtaTapped(args: {
  readonly campaignId: string;
  readonly category: UpdateCategory;
  readonly state: UpdateCtaState;
}): void {
  const campaignId = safeCampaignId(args.campaignId);
  if (!campaignId) return;
  trackClientEvent("update_cta_tapped", {
    campaign_id: campaignId,
    category: args.category,
    state: args.state,
  });
}
