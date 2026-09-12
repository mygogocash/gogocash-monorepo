import { trackClientEvent } from "@mobile/analytics/bus";
// From `eventNames`, not `events`: importing the tracker here closes a
// require cycle (events -> notifyClickout -> here -> events).
import { ANALYTICS_EVENTS } from "@mobile/analytics/eventNames";

/**
 * Telemetry chokepoint for the click-out Live Activity.
 *
 * Call sites pass camelCase; the snake_case wire names live in the schema and
 * are applied here once. Mirrors `src/gototrack/telemetry.ts`.
 *
 * Payload rules, enforced by test:
 *   - No URL, host, or order value. `FORBIDDEN_PII_KEYS` already bans
 *     destination_url / deeplink / tracking_link, and a Lock Screen card is
 *     not a place to widen what we collect.
 *   - Every key must also appear in EVENT_PAYLOAD_KEYS (project.ts) or
 *     projectEventPayload silently strips it and the event lands empty.
 */

export type LiveActivityBlockedReason =
  | "not_ios"
  | "feature_disabled"
  | "unsupported_surface"
  | "missing_brand"
  | "start_failed";

export type LiveActivityEndReason =
  | "app_foregrounded"
  | "replaced_by_new_clickout"
  | "signed_out";

export function trackLiveActivityStarted(args: {
  brandId: string;
  openMethod: "inapp_browser" | "external" | "app_deeplink" | "web_same_tab";
  trackingDays?: number;
  locale?: string;
}): void {
  trackClientEvent(ANALYTICS_EVENTS.liveActivityStarted, {
    brand_id: args.brandId,
    open_method: args.openMethod,
    tracking_days: args.trackingDays,
    locale: args.locale,
  });
}

export function trackLiveActivityEnded(args: {
  brandId: string;
  endReason: LiveActivityEndReason;
}): void {
  trackClientEvent(ANALYTICS_EVENTS.liveActivityEnded, {
    brand_id: args.brandId,
    end_reason: args.endReason,
  });
}

export function trackLiveActivityBlocked(args: {
  brandId: string;
  blockedReason: LiveActivityBlockedReason;
}): void {
  trackClientEvent(ANALYTICS_EVENTS.liveActivityBlocked, {
    brand_id: args.brandId,
    blocked_reason: args.blockedReason,
  });
}
