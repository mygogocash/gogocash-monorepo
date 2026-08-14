import { useEffect, useState } from "react";
import { Platform } from "react-native";

/**
 * Whether this binary can offer Sign in with Apple, for gating what the sign-in
 * screen advertises.
 *
 * Mirrors `useNativeFirebaseAuthAvailable`: defaults to `true` on iOS and flips
 * false only on a PROVEN failure. The reasoning is stronger here than for Google
 * — App Review Guideline 4.8 *requires* the button to be present, and the
 * `version` bump that ships the native module guarantees it is in the binary, so
 * a button that blinks out on a healthy launch is the worse error by a distance.
 *
 * Never true off iOS: `expo-apple-authentication` has no Android implementation,
 * and Apple's own guidance is not to show the button where it cannot be honoured.
 * The import is dynamic so the module is never pulled into the web or Android
 * bundle just to answer "no".
 */
export function useNativeAppleSignInAvailable(): boolean {
  const [available, setAvailable] = useState(Platform.OS === "ios");

  useEffect(() => {
    if (Platform.OS !== "ios") {
      return;
    }
    let active = true;
    void (async () => {
      try {
        const AppleAuthentication = await import("expo-apple-authentication");
        const supported = await AppleAuthentication.isAvailableAsync();
        if (active) {
          setAvailable(supported);
        }
      } catch {
        // Module missing from the binary, or the check itself threw: that is a
        // proven failure, so stop advertising the button.
        if (active) {
          setAvailable(false);
        }
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  return available;
}
