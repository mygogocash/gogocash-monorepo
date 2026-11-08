import { useEffect, useSyncExternalStore } from "react";

/**
 * Whether the redesigned frame is on screen right now, for the browser bar's
 * colour (#5705, review round 1 L3). The frame piece alone cannot say: sign-in,
 * the password pages and a bare 404 sit on the classic body with the piece on,
 * and `ThemeColorMeta` is rendered on every route from `ClientProviders`, above
 * the layout that draws the frame.
 *
 * A count, not a flag, so a remount's cleanup and its next mount cannot leave
 * it wrong in either order.
 */
let framesDrawn = 0;
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function isFrameDrawn() {
  return framesDrawn > 0;
}

/** Marks the frame drawn; the returned function, run once, unmarks it. */
function markFrameDrawn(): () => void {
  framesDrawn += 1;
  notify();
  let done = false;
  return () => {
    if (done) return;
    done = true;
    framesDrawn -= 1;
    notify();
  };
}

/** Called by `AdminFrame`: the frame counts as drawn while it is mounted. */
export function useMarkFrameDrawn(): void {
  useEffect(() => markFrameDrawn(), []);
}

/** True while a redesigned frame is mounted; false on the server. */
export function useIsFrameDrawn(): boolean {
  return useSyncExternalStore(subscribe, isFrameDrawn, () => false);
}
