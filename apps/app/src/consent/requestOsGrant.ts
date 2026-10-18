import type { OsGrantId } from "@mobile/consent/osGrantChecklist";

/**
 * Ask the phone for a grant the member tapped on the design-guide Settings
 * page (owner, 2026-10-18). Only ever called from that tap, never on launch or
 * on its own. Camera & photos asks for the camera, then the photo library;
 * App tracking shows the App Tracking Transparency prompt. Notifications go
 * through the push opt-in instead (its primer, then the device registration),
 * so they are not asked here.
 *
 * Resolves once the prompts are answered. Any failure is swallowed: the
 * caller re-reads the statuses, so the row shows what the phone really holds.
 */
export async function requestOsGrant(id: Exclude<OsGrantId, "notifications" | "usage_access">): Promise<void> {
  try {
    if (id === "media") {
      const ImagePicker = await import("expo-image-picker");
      const camera = await ImagePicker.getCameraPermissionsAsync();
      if (camera.status === "undetermined") await ImagePicker.requestCameraPermissionsAsync();
      const library = await ImagePicker.getMediaLibraryPermissionsAsync();
      if (library.status === "undetermined") await ImagePicker.requestMediaLibraryPermissionsAsync();
      return;
    }
    const Tracking = await import("expo-tracking-transparency");
    await Tracking.requestTrackingPermissionsAsync();
  } catch {
    // The status re-read decides what the row says.
  }
}
