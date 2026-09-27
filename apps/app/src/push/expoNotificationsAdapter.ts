import Constants from "expo-constants";
import * as Notifications from "expo-notifications";

import type {
  NativePushAdapter,
  NativePushPermissionStatus,
} from "@mobile/push/nativePush";

/**
 * The ONLY file in this app that imports `expo-notifications`.
 *
 * The package has no web implementation and pulls in `expo-modules-core`, which
 * crashes the happy-dom render harness. Keeping the import in one leaf module
 * means the web bundle and the test environments never load it unless a native
 * call site explicitly reaches for this adapter — and a source-grep test pins
 * that invariant so a future import cannot quietly widen it.
 */
function toStatus(value: string | undefined): NativePushPermissionStatus {
  if (value === "granted") return "granted";
  if (value === "denied") return "denied";
  return "undetermined";
}

/**
 * The EAS project id, which `getExpoPushTokenAsync` requires in a store build.
 * Read from the runtime config rather than hardcoded so a preview build and a
 * production build each resolve their own.
 */
function resolveProjectId(): string | undefined {
  const config = Constants.expoConfig as
    { extra?: { eas?: { projectId?: string } } } | null | undefined;
  const projectId =
    config?.extra?.eas?.projectId ??
    (Constants as unknown as { easConfig?: { projectId?: string } }).easConfig
      ?.projectId;
  return typeof projectId === "string" && projectId.length > 0
    ? projectId
    : undefined;
}

export function createExpoNotificationsAdapter(): NativePushAdapter {
  return {
    async getPermissionStatus() {
      const permissions = await Notifications.getPermissionsAsync();
      // iOS reports provisional/ephemeral grants through the top-level
      // `granted`, so read that rather than interpreting `ios.status`.
      return permissions.granted ? "granted" : toStatus(permissions.status);
    },
    async requestPermission() {
      const permissions = await Notifications.requestPermissionsAsync();
      return permissions.granted ? "granted" : toStatus(permissions.status);
    },
    async getExpoPushToken() {
      const projectId = resolveProjectId();
      const token = await Notifications.getExpoPushTokenAsync(
        projectId ? { projectId } : undefined,
      );
      return typeof token?.data === "string" ? token.data : null;
    },
  };
}

/**
 * `suppress` sees the notification's `data` and decides whether it stays
 * silent in the foreground (its own screen is open and refetches instead).
 * The policy lives in `pushLifecycle.ts`; this adapter only applies it, and a
 * throwing policy fails open to today's banner.
 */
export function configureForegroundNotificationHandler(
  suppress: (data: unknown) => boolean = () => false,
): void {
  Notifications.setNotificationHandler({
    handleNotification: async (notification) => {
      let silent = false;
      try {
        silent = suppress(notification?.request?.content?.data ?? null);
      } catch {
        silent = false;
      }
      return {
        shouldShowBanner: !silent,
        shouldShowList: !silent,
        shouldPlaySound: false,
        shouldSetBadge: false,
      };
    },
  });
}

/** A notification delivered while the app is in the foreground. */
export function addNotificationReceivedListener(
  listener: (notification: unknown) => void,
): () => void {
  const subscription = Notifications.addNotificationReceivedListener(listener);
  return () => subscription.remove();
}

export function addNotificationResponseListener(
  listener: (response: unknown) => void,
): () => void {
  const subscription =
    Notifications.addNotificationResponseReceivedListener(listener);
  return () => subscription.remove();
}

export async function getLastNotificationResponse(): Promise<unknown | null> {
  return Notifications.getLastNotificationResponseAsync();
}

export async function clearLastNotificationResponse(): Promise<void> {
  await Notifications.clearLastNotificationResponseAsync();
}

export function addPushTokenListener(listener: () => void): () => void {
  const subscription = Notifications.addPushTokenListener(() => listener());
  return () => subscription.remove();
}
