import { useEffect } from "react";
import { AppState, Platform, type AppStateStatus } from "react-native";

import { isIosLiveActivityEnabled } from "@mobile/config/featureFlags";

import {
  bindDefaultClickoutLiveActivityLoader,
  endClickoutLiveActivities,
} from "./clickoutLiveActivityBridge";

/**
 * Closes the click-out card when the customer comes back.
 *
 * WHY A FOREGROUND SWEEP IS THE ONLY END MECHANISM
 * ------------------------------------------------
 * ActivityKit has no API to schedule an unattended end, and with no APNs and
 * no background execution nothing of ours runs while the customer is away. So
 * "the card goes away" is delivered opportunistically: the next time the app
 * is foregrounded we clear whatever is on the Lock Screen. If they never come
 * back, iOS's own 8-hour active / 12-hour total cap is the backstop — which is
 * exactly why the active frame is written to be safe as a FINAL frame (past
 * tense, and carrying the real 30-day count).
 *
 * It sweeps `getInstances()` rather than a remembered handle because iOS may
 * have terminated the app while it was backgrounded, in which case no
 * in-memory state survived but the card did.
 *
 * Renders nothing. Mounted once, beside AppLifecycleTracker.
 */
export function ClickoutLiveActivityLifecycle(): null {
  useEffect(() => {
    if (Platform.OS !== "ios" || !isIosLiveActivityEnabled()) {
      return;
    }

    bindDefaultClickoutLiveActivityLoader();

    // Cover the cold-start case too: the app may have been killed while a card
    // was live, so "active" never fires but the card is still on screen.
    endClickoutLiveActivities();

    const subscription = AppState.addEventListener(
      "change",
      (next: AppStateStatus) => {
        if (next === "active") {
          endClickoutLiveActivities();
        }
      },
    );

    return () => subscription.remove();
  }, []);

  return null;
}
