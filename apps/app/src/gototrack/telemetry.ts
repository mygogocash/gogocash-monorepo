import { activationDetailProperties } from "@gogocash/analytics-schema";

import { presentGoGoTrackPostActivationSurvey } from "@mobile/analytics/presentGoGoTrackPostActivationSurvey";
import { getRegisteredAnalyticsAdapter } from "@mobile/analytics/adapters";
import { trackClientEvent } from "@mobile/analytics/bus";
import {
  consumeDueSurvey,
  writePending,
} from "@mobile/analytics/goGoTrackSurveyPending";
import { trackSystemPermissionOutcome } from "@mobile/consent/systemPermissionTelemetry";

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

function mapUsageAccessPermission(
  permissionType: PermissionType,
): "usage_access" | "notifications" | null {
  if (permissionType === "usage_access") return "usage_access";
  if (permissionType === "notifications") return "notifications";
  // notification_listener is not implemented / not in the T6 matrix
  return null;
}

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
  const permission = mapUsageAccessPermission(input.permissionType);
  if (permission) {
    trackSystemPermissionOutcome({
      permission,
      outcome: "grant",
      promptContext: "gototrack",
    });
  }
}

export function trackGoGoTrackPermissionDenied(input: {
  permissionType: PermissionType;
}): void {
  trackClientEvent("gototrack_permission_denied", {
    permission_type: input.permissionType,
  });
  const permission = mapUsageAccessPermission(input.permissionType);
  if (permission) {
    trackSystemPermissionOutcome({
      permission,
      outcome: "deny",
      promptContext: "gototrack",
    });
  }
}

/**
 * Drop-off signal: the user opened Usage Access settings, came back, and the
 * grant is still missing. The PostHog drop-off survey arms on this event.
 * Never throws into the permission flow.
 */
export function trackGoGoTrackSettingsReturnedWithoutGrant(input: {
  permissionType: "usage_access";
  attempts: number;
}): void {
  try {
    trackClientEvent("gototrack_settings_returned_without_grant", {
      permission_type: input.permissionType,
      attempts: input.attempts,
    });
  } catch {
    // Telemetry must never throw into the permission flow.
  }
}

/**
 * Usage Access hand-off opens the system settings list (not Linking.openSettings).
 * Emit the shared open_settings outcome so dashboards can align with push/spend.
 */
export function trackGoGoTrackOpenSettings(input?: {
  permissionType?: PermissionType;
  outcome?: "opened" | "failed" | "unsupported";
}): void {
  const permissionType = input?.permissionType ?? "usage_access";
  const permission = mapUsageAccessPermission(permissionType);
  if (!permission) return;
  trackSystemPermissionOutcome({
    permission,
    outcome: "open_settings",
    promptContext: "gototrack",
    openSettingsResult: input?.outcome ?? "opened",
    openSettingsMethod: "usage_access_settings",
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
 * Client capture of the activation. The API also emits this event
 * (source: both) as the mint receipt. The survey no longer arms on it: we
 * persist a pending record and `armGoGoTrackPostActivationSurveyIfDue` emits
 * `gototrack_post_activation_survey_ready` on a session starting 12h+ later.
 */
export function trackGoGoTrackActivationCompleted(input: {
  merchantId: string;
  activationEventId: string;
  offerId?: string | number;
  networkMerchantId?: string | number;
  source?: string;
  merchantName?: string;
}): void {
  trackClientEvent("gototrack_activation_completed", {
    merchant_id: input.merchantId,
    activation_event_id: input.activationEventId,
    ...(input.offerId !== undefined ? { offer_id: input.offerId } : {}),
    ...(input.networkMerchantId !== undefined
      ? { network_merchant_id: input.networkMerchantId }
      : {}),
    ...(input.source !== undefined ? { source: input.source } : {}),
    ...activationDetailProperties({
      brandName: input.merchantName,
      inventoryKind: "gototrack",
    }),
  });
  try {
    void Promise.resolve(
      writePending({
        merchantId: input.merchantId,
        activationEventId: input.activationEventId,
        completedAt: Date.now(),
      }),
    ).catch(() => undefined);
  } catch {
    // Telemetry must never throw into the activation flow.
  }
  presentGoGoTrackPostActivationSurvey();
}

/**
 * Called on session start (after analytics consent is granted). When a pending
 * activation is 12h+ old, emits the event the PostHog survey arms on — once,
 * since the pending record is cleared before the capture. Without a registered
 * PostHog adapter nothing is consumed.
 */
export async function armGoGoTrackPostActivationSurveyIfDue(
  now: number = Date.now(),
): Promise<void> {
  try {
    // `trackClientEvent` silently no-ops without a PostHog adapter, so consuming
    // the pending record first would lose the survey. Keep it for a later session.
    if (!getRegisteredAnalyticsAdapter("PH")) return;
    const ready = await consumeDueSurvey(now);
    if (!ready) return;
    trackClientEvent("gototrack_post_activation_survey_ready", {
      merchant_id: ready.merchantId,
      activation_event_id: ready.activationEventId,
      delay_hours: ready.delayHours,
    });
  } catch {
    // Fire-and-forget: a storage failure must never reach the user.
  }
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
