/**
 * Read the camera or photo-library permission without prompting (#2651), for
 * the Camera & photos row of the OS grant checklist (#2652). Never calls a
 * request* API.
 *
 * Moved from `src/spend/` when the GoGoSpend tracker left the member app
 * (#6834); the behaviour is unchanged.
 */
export type PeekMediaPermissionStatus =
  | "granted"
  | "denied"
  | "undetermined"
  | "unavailable";

/**
 * Pure mapping from an expo-image-picker permission string. Free of expo and
 * DOM imports so node unit tests can assert it without native modules.
 */
export function mapImagePickerPermissionToPeek(
  status: string,
): Exclude<PeekMediaPermissionStatus, "unavailable"> {
  if (status === "granted" || status === "limited") return "granted";
  if (status === "denied") return "denied";
  return "undetermined";
}

/**
 * Returns `unavailable` when expo-image-picker is missing from the binary, or
 * when reading the permission throws.
 */
export async function peekMediaPermissionStatus(
  source: "library" | "camera",
): Promise<PeekMediaPermissionStatus> {
  let ImagePicker: typeof import("expo-image-picker");
  try {
    ImagePicker = await import("expo-image-picker");
  } catch {
    return "unavailable";
  }
  try {
    const permission =
      source === "camera"
        ? await ImagePicker.getCameraPermissionsAsync()
        : await ImagePicker.getMediaLibraryPermissionsAsync();
    return mapImagePickerPermissionToPeek(permission.status);
  } catch {
    return "unavailable";
  }
}
