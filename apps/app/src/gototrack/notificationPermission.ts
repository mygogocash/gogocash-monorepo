import type { GoGoTrackDetector } from "./detector";

/** The first Android version with a runtime notifications permission (13, Tiramisu). */
const ANDROID_RUNTIME_NOTIFICATIONS_API = 33;

/**
 * Whether GoGoCash may post notifications, as the phone holds it: true, false,
 * or null when it cannot be read (no native module, or the bridge failed). The
 * GoGoTrack reminder switch shows On only when this is not false.
 */
export async function readGoGoTrackNotificationPermission(
  detector: GoGoTrackDetector,
): Promise<boolean | null> {
  if (!detector.hasNotificationPermission) return null;
  try {
    return await detector.hasNotificationPermission();
  } catch {
    return null;
  }
}

/**
 * Asks for the notifications permission from the reminder switch's tap.
 * Resolves true when GoGoCash may post now; false when the member still has to
 * allow it, in which case Android's notification settings for GoGoCash are open
 * and the caller re-reads the permission when the app comes back.
 *
 * On 13+ the native ask itself opens that screen (GototrackDetectorModule.kt:
 * a module has no Activity result pipe for the runtime dialog). Below 13 there
 * is no runtime permission, so the native ask only reports the switch and the
 * screen is opened here. Without the native bridge there is nothing to ask:
 * true, and the native monitor still checks before it posts.
 */
export async function askGoGoTrackNotificationPermission(
  detector: GoGoTrackDetector,
  androidApiLevel: number | null,
): Promise<boolean> {
  if (!detector.requestNotificationPermission) return true;
  try {
    if (await detector.requestNotificationPermission()) return true;
    if (androidApiLevel !== null && androidApiLevel < ANDROID_RUNTIME_NOTIFICATIONS_API) {
      await detector.openNotificationSettings?.();
    }
  } catch {
    // The re-read on return decides what the switch shows.
  }
  return false;
}
