/**
 * Spend camera/photos OS-permission telemetry (#2651 hooks for T6 #2653).
 *
 * Call sites are wired now so T6 can fill `trackClientEvent` without rewriting
 * CustomerSpendScreen. Until analytics-schema adds spend media events, these
 * are intentional no-ops (same pattern as `trackPushOpenSettings`).
 */

export function trackSpendMediaPermissionRequested(_input?: {
  source?: "photos" | "camera";
  isReprompt?: boolean;
}): void {
  void _input;
}

export function trackSpendMediaPermissionGranted(_input?: {
  source?: "photos" | "camera";
  isReprompt?: boolean;
}): void {
  void _input;
}

export function trackSpendMediaPermissionDenied(_input?: {
  source?: "photos" | "camera";
  isReprompt?: boolean;
}): void {
  void _input;
}

export type SpendMediaOpenSettingsOutcome =
  | "opened"
  | "failed"
  | "unsupported";

/**
 * Call when the member taps Open Settings after a camera/photos deny.
 * No-op until T6 lands a schema event.
 */
export function trackSpendMediaOpenSettings(_input: {
  outcome: SpendMediaOpenSettingsOutcome;
  method?: string;
}): void {
  void _input;
}
