import { Platform } from "react-native";

import { isPushNotificationsEnabled } from "@mobile/config/featureFlags";
import { createExpoNotificationsAdapter } from "@mobile/push/expoNotificationsAdapter";
import {
  enableNativePushNotifications,
  refreshNativePushRegistration,
  resolveCurrentNativePushDevice,
} from "@mobile/push/nativePush";
import {
  mapNativePermissionToPeek,
  type PeekPushPermissionStatus,
} from "@mobile/push/peekPushPermission";
import { unregisterPushDevice } from "@mobile/push/pushDeviceRegistry";
import type { PushRegistrationOutcome } from "@mobile/push/pushOptIn";

/**
 * Read OS notification permission without prompting (#2650).
 * Used so Account Settings can show a primer before the first OS sheet, and
 * route permanently-denied members to Open Settings instead of Retry.
 */
export async function peekCurrentPlatformPushPermissionStatus(): Promise<PeekPushPermissionStatus> {
  if (!isPushNotificationsEnabled()) {
    return "disabled";
  }
  if (Platform.OS !== "ios" && Platform.OS !== "android") {
    return "unsupported";
  }
  try {
    const status = await createExpoNotificationsAdapter().getPermissionStatus();
    return mapNativePermissionToPeek(status);
  } catch {
    return "unsupported";
  }
}

export async function requestCurrentPlatformPushRegistration(
  locale: string,
): Promise<PushRegistrationOutcome> {
  const outcome = await enableNativePushNotifications({
    adapter: createExpoNotificationsAdapter(),
    platformOS: Platform.OS,
    enabled: isPushNotificationsEnabled(),
    locale,
  });

  switch (outcome) {
    case "registered":
    case "already-granted-registered":
    case "denied":
    case "disabled":
    case "failed":
      return outcome;
    case "unsupported-platform":
      return "unsupported";
    default: {
      const exhaustive: never = outcome;
      return exhaustive;
    }
  }
}

export async function refreshCurrentPlatformPushRegistration(
  locale: string,
): Promise<PushRegistrationOutcome> {
  const outcome = await refreshNativePushRegistration({
    adapter: createExpoNotificationsAdapter(),
    platformOS: Platform.OS,
    enabled: isPushNotificationsEnabled(),
    locale,
  });
  return outcome === "unsupported-platform" ? "unsupported" : outcome;
}

export async function unregisterCurrentPlatformPushDevice(): Promise<boolean> {
  const adapter = createExpoNotificationsAdapter();
  const target = await resolveCurrentNativePushDevice({
    adapter,
    platformOS: Platform.OS,
  });
  return target ? unregisterPushDevice(target) : false;
}
