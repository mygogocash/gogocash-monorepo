import { trackClientEvent } from "@mobile/analytics/bus";
import type { PushClassification } from "@mobile/push/pushLifecycle";

/**
 * `push_opened` (in-app support chat plan §15): the push type and, for a
 * campaign, its opaque id. Never the title, body, path or any member data.
 * `hours_since_sent` is left out: pushes carry no sent time, and the schema
 * asks for absence over a guess. Consent gating is the bus's own.
 */
export function trackPushOpened(push: Pick<PushClassification, "type" | "campaignId">): void {
  trackClientEvent("push_opened", {
    notification_type: push.type,
    ...(push.type === "campaign" && push.campaignId ? { campaign_id: push.campaignId } : {}),
  });
}
