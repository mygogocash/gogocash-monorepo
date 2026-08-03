import { useEffect, useState } from "react";
import { AppState, Platform, type AppStateStatus } from "react-native";

/**
 * Whole seconds left until `deadlineMs`, never negative. A `null` deadline means
 * "nothing pending" and reads as 0.
 */
export function secondsUntilDeadline(
  deadlineMs: number | null,
  nowMs: number,
): number {
  if (deadlineMs === null) {
    return 0;
  }

  return Math.max(0, Math.ceil((deadlineMs - nowMs) / 1000));
}

/**
 * Countdown anchored to an absolute deadline instead of a count of fired timers.
 *
 * Reading an OTP SMS means leaving the app, and a backgrounded JS thread stops
 * firing timeouts. A decrement-per-tick counter therefore under-reports elapsed
 * time: the closed-beta report behind this hook showed `00:42` on screen while
 * the provider's verification session had already expired, which left Resend
 * disabled and the member with no way forward. Recomputing from the wall clock —
 * on every tick, and again the moment the app returns to the foreground — keeps
 * the displayed countdown honest across that trip.
 */
export function useDeadlineCountdown(deadlineMs: number | null): number {
  const [, setTick] = useState(0);

  // Derived during render, not held in state: the caller sets a deadline and
  // renders the label in the same commit, so an effect-driven value would lag by
  // one render. Reading the clock here is the point of the hook — the timer below
  // only exists to schedule re-renders.
  const secondsRemaining = secondsUntilDeadline(deadlineMs, Date.now());

  useEffect(() => {
    if (deadlineMs === null) {
      return undefined;
    }

    let timeoutId: ReturnType<typeof setTimeout> | undefined;

    const clearPendingTick = () => {
      if (timeoutId !== undefined) {
        clearTimeout(timeoutId);
        timeoutId = undefined;
      }
    };

    // Re-render, then aim the next tick at the following whole second so the
    // rendered label never skips a value.
    const resync = () => {
      clearPendingTick();
      setTick((tick) => tick + 1);
      const now = Date.now();
      if (secondsUntilDeadline(deadlineMs, now) <= 0) {
        return;
      }
      const msIntoCurrentSecond = (((deadlineMs - now) % 1000) + 1000) % 1000;
      timeoutId = setTimeout(resync, msIntoCurrentSecond || 1000);
    };

    // Schedule the first tick without forcing an extra render up front — the
    // value returned above is already current for this commit.
    const now = Date.now();
    if (secondsUntilDeadline(deadlineMs, now) > 0) {
      const msIntoCurrentSecond = (((deadlineMs - now) % 1000) + 1000) % 1000;
      timeoutId = setTimeout(resync, msIntoCurrentSecond || 1000);
    }

    if (Platform.OS === "web") {
      if (typeof document === "undefined") {
        return clearPendingTick;
      }
      const onVisibilityChange = () => {
        if (document.visibilityState === "visible") {
          resync();
        }
      };
      document.addEventListener("visibilitychange", onVisibilityChange);
      return () => {
        document.removeEventListener("visibilitychange", onVisibilityChange);
        clearPendingTick();
      };
    }

    const subscription = AppState.addEventListener(
      "change",
      (nextState: AppStateStatus) => {
        if (nextState === "active") {
          resync();
        }
      },
    );
    return () => {
      subscription.remove();
      clearPendingTick();
    };
  }, [deadlineMs]);

  return secondsRemaining;
}
