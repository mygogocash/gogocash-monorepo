export type GoGoTrackDetector = {
  isAndroidSupported(): boolean;
  hasUsageAccessPermission(): Promise<boolean>;
  openUsageAccessSettings(): Promise<void>;
  hasNotificationListenerPermission(): Promise<boolean>;
  openNotificationListenerSettings(): Promise<void>;
  getCurrentForegroundPackage(): Promise<string | null>;
  startDetection(): Promise<void>;
  stopDetection(): Promise<void>;
  /**
   * #2379 — clears the native activation prompt (Android notification 7102).
   * Optional so iOS/web stubs stay untouched; absent there by construction.
   */
  dismissPromptNotification?(): Promise<void>;
  /**
   * Android: whether GoGoCash may post notifications (POST_NOTIFICATIONS on
   * 13+, the app's notification switch before). The background reminder needs
   * it. Optional: absent without the native module, which callers read as
   * unknown. Read it through `notificationPermission.ts`.
   */
  hasNotificationPermission?(): Promise<boolean>;
  /**
   * Android: ask for it. On 13+ the native side opens the app's notification
   * settings and resolves false until the member allows it; below 13 it only
   * reports the switch. Ask through `askGoGoTrackNotificationPermission`.
   */
  requestNotificationPermission?(): Promise<boolean>;
  openNotificationSettings?(): Promise<void>;
  syncBackgroundPromptConfig?(config: {
    enabled: boolean;
    authToken?: string | null;
    apiBaseUrl?: string | null;
    /** #973 — enabled-merchant packages; empty fails closed on the native monitor. */
    merchantPackages?: readonly string[];
  }): Promise<void>;
};

export function createUnsupportedGoGoTrackDetector(): GoGoTrackDetector {
  return {
    isAndroidSupported: () => false,
    hasUsageAccessPermission: async () => false,
    openUsageAccessSettings: async () => undefined,
    hasNotificationListenerPermission: async () => false,
    openNotificationListenerSettings: async () => undefined,
    getCurrentForegroundPackage: async () => null,
    startDetection: async () => undefined,
    stopDetection: async () => undefined,
    dismissPromptNotification: async () => undefined,
  };
}

// The live, platform-selected singleton lives in detectorInstance.ts (it imports
// react-native + the native module and is kept out of the pure node test path).
