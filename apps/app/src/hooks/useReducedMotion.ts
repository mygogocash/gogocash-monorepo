import { useEffect, useState } from "react";
import { AccessibilityInfo } from "react-native";

// A1 — reduce-motion support. Returns whether the platform's "reduce motion"
// accessibility preference is enabled, and stays in sync with runtime changes.
//
// On native, AccessibilityInfo bridges the OS setting (isReduceMotionEnabled +
// the "reduceMotionChanged" event). On web, react-native-web's AccessibilityInfo
// is itself an adapter over `matchMedia("(prefers-reduced-motion: reduce)")`, so
// the same surface covers both platforms. The listener is removed on unmount to
// avoid a leak.
//
// A new instance starts from the setting the app last learned, not false: most
// guide sheets mount fresh when they open, and starting at false let their
// opening slide play for a Reduce Motion member before the query answered.
let lastKnownReduced = false;

export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(lastKnownReduced);

  useEffect(() => {
    let active = true;

    AccessibilityInfo.isReduceMotionEnabled()
      .then((enabled) => {
        lastKnownReduced = enabled;
        if (active) {
          setReduced(enabled);
        }
      })
      .catch(() => {
        // Treat a query failure as "no reduction" — never block motion on error.
        if (active) {
          setReduced(false);
        }
      });

    const subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", (enabled) => {
      lastKnownReduced = enabled;
      setReduced(enabled);
    });

    return () => {
      active = false;
      subscription.remove();
    };
  }, []);

  return reduced;
}
