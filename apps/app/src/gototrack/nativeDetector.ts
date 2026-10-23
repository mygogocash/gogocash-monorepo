import type { GoGoTrackDetector } from "./detector";

/**
 * JS surface of the `GototrackDetector` Expo native module (Android-only, MVP:
 * UsageStats foreground detection). Notification-listener + screenshot signals
 * are intentionally NOT part of this surface — see the adapter below.
 */
export interface GototrackNativeModule {
  isAndroidSupported(): boolean;
  hasUsageAccessPermission(): Promise<boolean>;
  openUsageAccessSettings(): Promise<void>;
  getCurrentForegroundPackage(): Promise<string | null>;
  startDetection(): Promise<void>;
  stopDetection(): Promise<void>;
  dismissPromptNotification?(): Promise<void>;
  // F3 (GototrackDetectorModule.kt): the notifications permission the
  // background reminder needs. Optional so a module without them still loads.
  hasNotificationPermission?(): Promise<boolean>;
  requestNotificationPermission?(): Promise<boolean>;
  openNotificationSettings?(): Promise<void>;
  syncBackgroundPromptConfig?(config: {
    enabled: boolean;
    authToken?: string | null;
    apiBaseUrl?: string | null;
    merchantPackages?: readonly string[];
  }): Promise<void>;
  addListener?(
    eventName: "onMerchantMatch",
    listener: (event: Record<string, unknown>) => void,
  ): { remove(): void };
}

/**
 * Adapts the Android-native `GototrackDetector` module to the platform-agnostic
 * `GoGoTrackDetector` interface consumed by the detection runner. The native
 * surface only covers UsageStats (the locked MVP scope); the notification-listener
 * methods are filled with safe no-ops here so the full interface is satisfied
 * without shipping the Play-restricted NotificationListenerService yet.
 */
export function createNativeAndroidDetector(
  native: GototrackNativeModule,
): GoGoTrackDetector {
  return {
    isAndroidSupported: () => native.isAndroidSupported(),
    hasUsageAccessPermission: () => native.hasUsageAccessPermission(),
    openUsageAccessSettings: () => native.openUsageAccessSettings(),
    getCurrentForegroundPackage: () => native.getCurrentForegroundPackage(),
    startDetection: () => native.startDetection(),
    stopDetection: () => native.stopDetection(),
    dismissPromptNotification: () =>
      native.dismissPromptNotification?.() ?? Promise.resolve(),
    syncBackgroundPromptConfig: (config) =>
      native.syncBackgroundPromptConfig?.(config) ?? Promise.resolve(),
    // Forwarded only where the native module has them, so "unknown" stays
    // distinguishable from "not allowed".
    ...(native.hasNotificationPermission
      ? { hasNotificationPermission: () => native.hasNotificationPermission!() }
      : {}),
    ...(native.requestNotificationPermission
      ? {
          requestNotificationPermission: () =>
            native.requestNotificationPermission!(),
        }
      : {}),
    ...(native.openNotificationSettings
      ? { openNotificationSettings: () => native.openNotificationSettings!() }
      : {}),
    // Deferred (UsageStats-only MVP): no NotificationListenerService shipped yet.
    hasNotificationListenerPermission: async () => false,
    openNotificationListenerSettings: async () => undefined,
  };
}
