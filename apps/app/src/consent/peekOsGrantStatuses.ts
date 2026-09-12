import { Platform } from "react-native";

import {
  isRewardedAdsEnabled,
  getGoGoTrackMode,
} from "@mobile/config/featureFlags";
import type { OsGrantDisplayStatus } from "@mobile/consent/osGrantChecklist";
import { peekCurrentPlatformPushPermissionStatus } from "@mobile/push/pushRegistration";
import { peekSpendMediaPermissionStatus } from "@mobile/spend/peekSpendMediaPermissionStatus";
import type { GoGoTrackDetector } from "@mobile/gototrack/detector";
import { createUnsupportedGoGoTrackDetector } from "@mobile/gototrack/detector";

export type PeekedOsGrantStatuses = {
  notifications: OsGrantDisplayStatus | null;
  media: OsGrantDisplayStatus | null;
  usageAccess: OsGrantDisplayStatus | null;
  tracking: OsGrantDisplayStatus | null;
};

function mapPushPeek(
  status: Awaited<ReturnType<typeof peekCurrentPlatformPushPermissionStatus>>,
): OsGrantDisplayStatus {
  switch (status) {
    case "granted":
      return "granted";
    case "denied":
      return "denied";
    case "undetermined":
      return "undetermined";
    case "unsupported":
    case "disabled":
      return "unavailable";
    default: {
      const _exhaustive: never = status;
      return _exhaustive;
    }
  }
}

function mapMediaPeek(
  camera: Awaited<ReturnType<typeof peekSpendMediaPermissionStatus>>,
  library: Awaited<ReturnType<typeof peekSpendMediaPermissionStatus>>,
): OsGrantDisplayStatus {
  if (camera === "unavailable" && library === "unavailable") {
    return "unavailable";
  }
  if (camera === "granted" || library === "granted") return "granted";
  if (camera === "denied" || library === "denied") return "denied";
  return "undetermined";
}

function mapAttStatus(status: string): OsGrantDisplayStatus {
  if (status === "granted") return "granted";
  if (status === "denied") return "denied";
  if (status === "restricted") return "denied";
  return "undetermined";
}

/**
 * Read OS grant statuses without prompting (#2652). Safe for Privacy /
 * Account Settings — never calls request* APIs.
 */
export async function peekOsGrantStatuses(options?: {
  platformOS?: string;
  detector?: GoGoTrackDetector;
}): Promise<PeekedOsGrantStatuses> {
  const platformOS = options?.platformOS ?? Platform.OS;
  const isNative = platformOS === "ios" || platformOS === "android";

  const notifications = mapPushPeek(
    await peekCurrentPlatformPushPermissionStatus(),
  );

  let media: OsGrantDisplayStatus | null = null;
  if (isNative) {
    const [camera, library] = await Promise.all([
      peekSpendMediaPermissionStatus("camera"),
      peekSpendMediaPermissionStatus("library"),
    ]);
    media = mapMediaPeek(camera, library);
  }

  let usageAccess: OsGrantDisplayStatus | null = null;
  if (platformOS === "android") {
    const mode = getGoGoTrackMode();
    if (mode === "catalog") {
      usageAccess = "supported_builds";
    } else if (mode === "automatic") {
      const detector =
        options?.detector ?? createUnsupportedGoGoTrackDetector();
      // Prefer an injected live detector (Android routes). When callers omit
      // it, try the native singleton lazily so happy-dom never loads
      // expo-modules-core at import time.
      let live = detector;
      if (!options?.detector) {
        try {
          const mod = await import("@mobile/gototrack/detectorInstance");
          live = mod.gototrackDetector;
        } catch {
          live = detector;
        }
      }
      if (live.isAndroidSupported()) {
        const granted = await live.hasUsageAccessPermission();
        usageAccess = granted ? "granted" : "denied";
      } else {
        usageAccess = "unavailable";
      }
    }
  }

  let tracking: OsGrantDisplayStatus | null = null;
  if (platformOS === "ios" && isRewardedAdsEnabled()) {
    try {
      const Tracking = await import("expo-tracking-transparency");
      const { status } = await Tracking.getTrackingPermissionsAsync();
      tracking = mapAttStatus(status);
    } catch {
      tracking = "unavailable";
    }
  }

  return {
    notifications:
      notifications === "unavailable" && !isNative ? null : notifications,
    media,
    usageAccess,
    tracking,
  };
}
