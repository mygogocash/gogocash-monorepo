import { Platform } from "react-native";

const MYCASHBACK_SETUP_NUDGE_DISMISSED_KEY = "gogocash.mycashbackSetupNudgeDismissed";

/** One-time MyCashBack Setup home nudge: dismissed forever once true (#1119). */
export async function readMyCashbackSetupNudgeDismissed(): Promise<boolean> {
  try {
    if (Platform.OS === "web") {
      return globalThis.localStorage?.getItem(MYCASHBACK_SETUP_NUDGE_DISMISSED_KEY) === "1";
    }
    const secureStore = await import("expo-secure-store");
    return (await secureStore.getItemAsync?.(MYCASHBACK_SETUP_NUDGE_DISMISSED_KEY)) === "1";
  } catch {
    return false;
  }
}

export async function writeMyCashbackSetupNudgeDismissed(): Promise<void> {
  try {
    if (Platform.OS === "web") {
      globalThis.localStorage?.setItem(MYCASHBACK_SETUP_NUDGE_DISMISSED_KEY, "1");
      return;
    }
    const secureStore = await import("expo-secure-store");
    await secureStore.setItemAsync?.(MYCASHBACK_SETUP_NUDGE_DISMISSED_KEY, "1");
  } catch {
    // Non-fatal: the nudge may reappear next launch.
  }
}
