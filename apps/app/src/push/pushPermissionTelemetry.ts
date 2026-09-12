import { trackClientEvent } from "@mobile/analytics/bus";
import {
  trackSystemPermissionOutcome,
  type SystemPermissionOpenSettingsResult,
} from "@mobile/consent/systemPermissionTelemetry";

/**
 * Push OS-permission telemetry (#2650 hooks + T6 #2653).
 *
 * Emits legacy `push_permission_*` (existing insights) plus the cross-surface
 * `system_permission_outcome` for grant / deny / open_settings.
 */

const PROMPT_CONTEXT = "account_settings";
const PERMISSION = "notifications" as const;

export function trackPushPermissionRequested(input?: {
  isReprompt?: boolean;
}): void {
  trackClientEvent("push_permission_requested", {
    prompt_context: PROMPT_CONTEXT,
    ...(input?.isReprompt !== undefined
      ? { is_reprompt: input.isReprompt }
      : {}),
  });
}

export function trackPushPermissionGranted(input?: {
  isReprompt?: boolean;
}): void {
  trackClientEvent("push_permission_granted", {
    prompt_context: PROMPT_CONTEXT,
    ...(input?.isReprompt !== undefined
      ? { is_reprompt: input.isReprompt }
      : {}),
  });
  trackSystemPermissionOutcome({
    permission: PERMISSION,
    outcome: "grant",
    promptContext: PROMPT_CONTEXT,
    ...(input?.isReprompt !== undefined
      ? { isReprompt: input.isReprompt }
      : {}),
  });
}

export function trackPushPermissionDenied(input?: {
  isReprompt?: boolean;
}): void {
  trackClientEvent("push_permission_denied", {
    prompt_context: PROMPT_CONTEXT,
    ...(input?.isReprompt !== undefined
      ? { is_reprompt: input.isReprompt }
      : {}),
  });
  trackSystemPermissionOutcome({
    permission: PERMISSION,
    outcome: "deny",
    promptContext: PROMPT_CONTEXT,
    ...(input?.isReprompt !== undefined
      ? { isReprompt: input.isReprompt }
      : {}),
  });
}

export type PushOpenSettingsOutcome = SystemPermissionOpenSettingsResult;

/**
 * Call when the member taps Open Settings after a push deny.
 */
export function trackPushOpenSettings(input: {
  outcome: PushOpenSettingsOutcome;
  method?: string;
}): void {
  trackSystemPermissionOutcome({
    permission: PERMISSION,
    outcome: "open_settings",
    promptContext: PROMPT_CONTEXT,
    openSettingsResult: input.outcome,
    ...(input.method !== undefined
      ? { openSettingsMethod: input.method }
      : {}),
  });
}
