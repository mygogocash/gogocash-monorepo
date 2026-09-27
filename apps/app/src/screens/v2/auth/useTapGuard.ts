import { useCallback, useRef } from "react";

/**
 * How long a first tap owns a screen's navigation CTAs. Longer than a screen
 * transition (the second tap of a double tap lands while the next screen is
 * still animating in), shorter than a member coming back and tapping again.
 */
export const TAP_GUARD_WINDOW_MS = 1_000;

/**
 * First tap wins, for a short window, across every action run through the
 * returned guard. Expo Router 58 pushes a new screen on every push call, so a
 * double tap on a navigation CTA stacks two copies of the next screen, and one
 * left behind keeps running (a sign-in screen left in the stack keeps holding
 * the consent alert and the push pre-prompt through the consent blockers).
 *
 * A window, not a latch: the CTA works again when the member comes back, with
 * no focus bookkeeping. No imports beyond React, so the v2 auth seam holds.
 */
export function useTapGuard(
  windowMs: number = TAP_GUARD_WINDOW_MS,
): (action: () => void) => void {
  const lastTapAt = useRef<number | null>(null);
  return useCallback(
    (action: () => void) => {
      const now = Date.now();
      if (lastTapAt.current !== null && now - lastTapAt.current < windowMs) return;
      lastTapAt.current = now;
      action();
    },
    [windowMs],
  );
}
