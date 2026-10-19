import { Platform } from "react-native";

/*
 * The native splash, behind a lazy require: render tests and the web never load
 * expo-splash-screen's native module. Every call is best-effort; a failure must
 * never keep the launch screen up or crash boot.
 */

type SplashModule = {
  hide: () => void;
  preventAutoHideAsync: () => Promise<boolean | undefined>;
};

function loadSplash(): SplashModule | null {
  if (Platform.OS === "web") return null;
  try {
    return require("expo-splash-screen") as SplashModule;
  } catch {
    return null;
  }
}

/** Keep the native splash up until the launch overlay has drawn its first frame. Module scope only. */
export function preventNativeSplashAutoHide(): void {
  const splash = loadSplash();
  if (!splash) return;
  void splash.preventAutoHideAsync().catch(() => undefined);
}

export function hideNativeSplash(): void {
  const splash = loadSplash();
  if (!splash) return;
  try {
    splash.hide();
  } catch {
    // The splash may already be gone (fast refresh, OTA reload); nothing to do.
  }
}
