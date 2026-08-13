import { useEffect, useState } from "react";
import { Platform } from "react-native";

import { probeNativeFirebaseAuth } from "@mobile/auth/nativeFirebaseAuthModule";

/**
 * Whether this binary can reach @react-native-firebase/auth, for gating what the
 * sign-in screen advertises.
 *
 * #1782 — nativeFacebookAuth already established the principle: "keeps an
 * incompletely configured binary from advertising a broken button." Native Google
 * was never held to it. Its gate checks only the env client IDs, so on a binary
 * that cannot reach RNFB the button rendered, the member completed the Google
 * account picker, and only then hit the same failure phone OTP hits — after the
 * work, not before it.
 *
 * Defaults to `true` and only flips false on a PROVEN failure. The alternative
 * (assume unavailable until the probe resolves) would blink the button out of
 * existence on every healthy launch to guard a state almost no binary is in. A
 * briefly-visible button on a broken build is the cheaper error.
 *
 * Web never probes: the RNFB module is absent from the web bundle by design, so
 * probing there would report `module-missing` and hide a Google button that works
 * perfectly through the Firebase JS SDK.
 */
export function useNativeFirebaseAuthAvailable(): boolean {
  const [available, setAvailable] = useState(true);

  useEffect(() => {
    if (Platform.OS === "web") {
      return;
    }
    let active = true;
    void probeNativeFirebaseAuth().then((reason) => {
      if (active) {
        setAvailable(reason === null);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  return available;
}
