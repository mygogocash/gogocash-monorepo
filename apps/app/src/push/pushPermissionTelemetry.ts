import { trackClientEvent } from "@mobile/analytics/bus";

/**
 * Push OS-permission telemetry (#2650 hooks for T6 #2653).
 *
 * Emits existing schema events (`push_permission_*`). `open_settings` is not
 * in analytics-schema yet — `trackPushOpenSettings` is the call-site hook T6
 * fills in without rewriting Account Settings.
 */

const PROMPT_CONTEXT = "account_settings";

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
}

export type PushOpenSettingsOutcome = "opened" | "failed" | "unsupported";

/**
 * Call when the member taps Open Settings after a push deny.
 * No-op until T6 lands a schema event (e.g. `push_open_settings`).
 */
export function trackPushOpenSettings(_input: {
  outcome: PushOpenSettingsOutcome;
  method?: string;
}): void {
  // T6 (#2653): replace with trackClientEvent once analytics-schema adds it.
  void _input;
}
