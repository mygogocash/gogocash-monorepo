import { isPushNotificationsEnabled } from "@mobile/config/featureFlags";
import type { PushRegistrationOutcome } from "@mobile/push/pushOptIn";
import {
  mapWebNotificationPermissionToPeek,
  type PeekPushPermissionStatus,
} from "@mobile/push/peekPushPermission";
import { unregisterPushDevice } from "@mobile/push/pushDeviceRegistry";
import {
  enableWebPushNotifications,
  readWebPushEnvironment,
  refreshWebPushRegistration,
  resolveCurrentWebPushDevice,
} from "@mobile/push/webPush";

/**
 * Read browser notification permission without prompting (#2650).
 * Same contract as the native peek — drives primer vs Open Settings.
 */
export async function peekCurrentPlatformPushPermissionStatus(): Promise<PeekPushPermissionStatus> {
  if (!isPushNotificationsEnabled()) {
    return "disabled";
  }
  const environment = readWebPushEnvironment();
  if (!environment?.serviceWorker || !environment.hasPushManager) {
    return "unsupported";
  }
  return mapWebNotificationPermissionToPeek(environment.permission);
}

export async function requestCurrentPlatformPushRegistration(
  locale: string,
): Promise<PushRegistrationOutcome> {
  const outcome = await enableWebPushNotifications({
    environment: readWebPushEnvironment(),
    enabled: isPushNotificationsEnabled(),
    vapidPublicKey: process.env.EXPO_PUBLIC_VAPID_PUBLIC_KEY,
    locale,
  });

  switch (outcome) {
    case "registered":
    case "denied":
    case "unsupported":
    case "disabled":
    case "failed":
      return outcome;
    case "misconfigured":
      return "disabled";
    default: {
      const exhaustive: never = outcome;
      return exhaustive;
    }
  }
}

export async function refreshCurrentPlatformPushRegistration(
  locale: string,
): Promise<PushRegistrationOutcome> {
  const outcome = await refreshWebPushRegistration({
    environment: readWebPushEnvironment(),
    enabled: isPushNotificationsEnabled(),
    vapidPublicKey: process.env.EXPO_PUBLIC_VAPID_PUBLIC_KEY,
    locale,
  });
  return outcome === "misconfigured" ? "disabled" : outcome;
}

export async function unregisterCurrentPlatformPushDevice(): Promise<boolean> {
  const target = await resolveCurrentWebPushDevice(readWebPushEnvironment());
  return target ? unregisterPushDevice(target) : false;
}
