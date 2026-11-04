import { Platform } from "react-native";

import type { HapticsPlatform } from "./hapticsPlatform";

/**
 * iOS and Android: the platform and, on Android, the API level that decides
 * which system haptic `lib/haptics` may ask for.
 *
 * A static NAMED import compiles to a single property read off react-native,
 * which is safe. What `lib/haptics` must never do is `import("react-native")`:
 * Metro turns that into metroImportAll, which enumerates the barrel's lazy
 * getters and aborts the process (#1302).
 */
export function readHapticsPlatform(): HapticsPlatform {
  if (Platform.OS !== "android") {
    return { androidApiLevel: null, os: Platform.OS };
  }
  const level = Number(Platform.Version);
  return {
    androidApiLevel: Number.isInteger(level) && level > 0 ? level : null,
    os: "android",
  };
}
