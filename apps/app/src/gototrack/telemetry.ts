import { activationDetailProperties } from "@gogocash/analytics-schema";

import { trackClientEvent } from "@mobile/analytics/bus";

/**
 * GoGoTrack telemetry — the DRY chokepoint every mobile call site imports.
 * Wraps `trackClientEvent` with typed, snake-cased payloads so:
 *   - `packages/analytics-schema` stays the single source of event names
 *   - callers pass camelCase (matching the rest of the mobile codebase)
 *   - a schema change (adding `disable_reason` values, etc.) is a one-file edit
 *
 * All emitters are fire-and-forget; `trackClientEvent` already guarantees no
 * telemetry error can crash a user flow.
 */

type PermissionType = "usage_access" | "notification_listener" | "notifications";

export function trackGoGoTrackPermissionRequested(input: {
  permissionType: PermissionType;
  isReprompt?: boolean;
}): void {
  trackClientEvent("gototrack_permission_requested", {
    permission_type: input.permissionType,
    ...(input.isReprompt !== undefined ? { is_reprompt: input.isReprompt } : {}),
  });
}

export function trackGoGoTrackPermissionGranted(input: {
  permissionType: PermissionType;
}): void {
  trackClientEvent("gototrack_permission_granted", {
    permission_type: input.permissionType,
  });
}

export function trackGoGoTrackPermissionDenied(input: {
  permissionType: PermissionType;
}): void {
  trackClientEvent("gototrack_permission_denied", {
    permission_type: input.permissionType,
  });
}

export function trackGoGoTrackPromptShown(input: {
  merchantId: string;
  promptType?: string;
  triggerSource?: string;
}): void {
  trackClientEvent("gototrack_prompt_shown", {
    merchant_id: input.merchantId,
    ...(input.promptType !== undefined ? { prompt_type: input.promptType } : {}),
    ...(input.triggerSource !== undefined
      ? { trigger_source: input.triggerSource }
      : {}),
  });
}

export function trackGoGoTrackPromptAccepted(input: {
  merchantId: string;
  timeToActionMs?: number;
}): void {
  trackClientEvent("gototrack_prompt_accepted", {
    merchant_id: input.merchantId,
    ...(input.timeToActionMs !== undefined
      ? { time_to_action_ms: input.timeToActionMs }
      : {}),
  });
}

export function trackGoGoTrackActivationStarted(input: {
  merchantId: string;
  merchantName?: string;
}): void {
  trackClientEvent("cashback_activation_started", {
    brand_id: input.merchantId,
    source_section: "gototrack",
    ...activationDetailProperties({
      brandName: input.merchantName,
      inventoryKind: "gototrack",
    }),
  });
}

/**
 * Emitted when the user is handed off through a merchant deeplink after a
 * successful GoGoTrack activation. Piggybacks on `affiliate_link_opened` so
 * the affiliate funnel stays a single event — the `activation_event_id` field
 * on the schema is the one lever GoGoTrack needs to correlate back to its own
 * activation record.
 */
export function trackGoGoTrackDeeplinkOpened(input: {
  merchantId: string;
  activationEventId: string;
  merchantName?: string;
}): void {
  trackClientEvent("affiliate_link_opened", {
    brand_id: input.merchantId,
    open_method: "app_deeplink",
    activation_event_id: input.activationEventId,
    ...activationDetailProperties({
      brandName: input.merchantName,
      inventoryKind: "gototrack",
    }),
  });
}

export function trackGoGoTrackDisabled(input: {
  disableReason: "settings_toggle" | "self_disarm_l2" | "logout";
  daysActive?: number;
}): void {
  trackClientEvent("gototrack_disabled", {
    disable_reason: input.disableReason,
    ...(input.daysActive !== undefined ? { days_active: input.daysActive } : {}),
  });
}
