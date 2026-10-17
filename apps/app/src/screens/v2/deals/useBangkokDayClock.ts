import { useCallback, useState } from "react";
import { AppState } from "react-native";
import { useFocusEffect } from "expo-router";

import { nextBangkokMidnight } from "@mobile/screens/v2/deals/couponPresentation";

/**
 * One "now" for the whole Deals screen that follows the Bangkok calendar day,
 * so "Ends today / tomorrow" never outlives the day it describes.
 *
 * The coupon payload cannot carry the clock: a refresh that returns the same
 * rows keeps the same data reference (structural sharing), so a timestamp
 * memoised on it would survive midnight. Instead the clock is re-read when the
 * screen gains focus, when the app returns to the foreground (a suspended app
 * runs no timers), and once at each Bangkok midnight while the screen is
 * focused. Blur and unmount release the timer and the AppState listener.
 */
export function useBangkokDayClock(): number {
  const [now, setNow] = useState(() => Date.now());

  useFocusEffect(
    useCallback(() => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const tick = () => {
        const current = Date.now();
        setNow(current);
        if (timer !== undefined) clearTimeout(timer);
        // Always in the future, so this can never spin; an early wake-up just
        // re-reads the same day and waits again.
        timer = setTimeout(tick, nextBangkokMidnight(current) - current);
      };
      tick();
      const subscription = AppState.addEventListener("change", (status) => {
        if (status === "active") tick();
      });
      return () => {
        if (timer !== undefined) clearTimeout(timer);
        subscription.remove();
      };
    }, []),
  );

  return now;
}
