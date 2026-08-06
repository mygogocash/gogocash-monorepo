import { useEffect } from "react";
import { Animated, type NativeScrollEvent, type NativeSyntheticEvent } from "react-native";

import { motion } from "@mobile/theme/motion";

/**
 * The bottom nav shrinks to icons-only while the page scrolls down, and reopens on
 * the way back up (owner-approved 2026-08-06).
 *
 * Note this is NOT Instagram's own collapse, which hides every tab except the
 * active one. With five destinations and a centre Wallet disc, the owner's call was
 * to keep all five icons and drop only the labels.
 *
 * ## Why a module singleton rather than context
 *
 * Exactly one bottom nav is on screen at a time, and the nav is rendered as a
 * SIBLING of the page ScrollView, not inside it — see the `overlay` note in
 * AccountPageShell. A provider would therefore have to wrap both at all thirteen
 * mount sites purely to connect two components that are already unique. The value
 * below is that connection.
 *
 * ## Why this is not expensive
 *
 * Two properties make an apparently costly layout animation cheap here:
 *
 * 1. The nav is an overlay, so its height change reflows nothing. Nothing else on
 *    the page measures against it.
 * 2. This is a direction TOGGLE, not a scroll-linked animation. It fires once per
 *    change of direction and settles in 220ms; it is not recomputed per frame.
 *
 * That is why the app's existing `Animated` is enough and Reanimated is not needed.
 * The tradeoff is real though: interpolating height keeps this off the native
 * driver, so a busy JS thread can stutter the 220ms transition. If that shows up on
 * a real device, Reanimated is the fix — do not paper over it by shortening the
 * duration.
 */

/** Below this offset the nav is always open, whichever way the finger moved. */
export const NAV_COLLAPSE_NEAR_TOP = 24;

/** Ignore movement smaller than this, or resting-finger jitter flips the state. */
export const NAV_COLLAPSE_DEADZONE = 8;

export type NavCollapseIntent = "collapse" | "expand" | "hold";

export type NavCollapseInput = {
  readonly collapsed: boolean;
  readonly lastOffsetY: number;
  readonly offsetY: number;
};

/**
 * Pure so the awkward cases are testable: deadzone jitter, iOS rubber banding past
 * the top (negative offsets), an Android NaN mid-fling, and a state that is already
 * correct and must not be re-animated.
 */
export function decideNavCollapse({
  collapsed,
  lastOffsetY,
  offsetY,
}: NavCollapseInput): NavCollapseIntent {
  if (!Number.isFinite(offsetY) || !Number.isFinite(lastOffsetY)) {
    return "hold";
  }

  // Near the top the nav is always open. Without this, a page that cannot scroll
  // far enough to trigger an upward gesture could strand the nav shrunk, leaving no
  // way back to the labels.
  if (offsetY <= NAV_COLLAPSE_NEAR_TOP) {
    return collapsed ? "expand" : "hold";
  }

  const delta = offsetY - lastOffsetY;

  if (Math.abs(delta) < NAV_COLLAPSE_DEADZONE) {
    return "hold";
  }

  const next = delta > 0;

  return next === collapsed ? "hold" : next ? "collapse" : "expand";
}

/**
 * 0 = open (icons + labels), 1 = shrunk (icons only). Every consumer interpolates
 * from this one value so the bar, the labels and the Wallet disc cannot drift out
 * of step with each other.
 */
const collapseProgress = new Animated.Value(0);

let collapsed = false;
let lastOffsetY = 0;
let reduceMotion = false;

function applyIntent(intent: NavCollapseIntent): void {
  if (intent === "hold") {
    return;
  }

  collapsed = intent === "collapse";

  const toValue = collapsed ? 1 : 0;

  if (reduceMotion) {
    // Snap. The state change still happens — reduce motion means no animation, not
    // a nav that stops responding.
    collapseProgress.setValue(toValue);
    return;
  }

  Animated.timing(collapseProgress, {
    duration: motion.duration.base,
    easing: motion.easing.out,
    toValue,
    // Height cannot run on the native driver. Deliberate, and the reason the
    // caveat above exists — do not "fix" this by flipping the flag, it throws.
    useNativeDriver: false,
  }).start();
}

/** Read side, for the nav itself. */
export function useBottomNavCollapseProgress(reducedMotion: boolean): Animated.Value {
  useEffect(() => {
    reduceMotion = reducedMotion;
  }, [reducedMotion]);

  // A newly mounted nav means a new screen: always start open. Without this, moving
  // from a scrolled page to a fresh one would show a shrunk bar over a page sitting
  // at the top, with nothing to scroll up from.
  useEffect(() => {
    collapsed = false;
    lastOffsetY = 0;
    collapseProgress.setValue(0);
  }, []);

  return collapseProgress;
}

function handleNavScroll(event: NativeSyntheticEvent<NativeScrollEvent>): void {
  const offsetY = event.nativeEvent?.contentOffset?.y ?? Number.NaN;

  applyIntent(decideNavCollapse({ collapsed, lastOffsetY, offsetY }));

  if (Number.isFinite(offsetY)) {
    lastOffsetY = offsetY;
  }
}

/**
 * Write side. Spread onto any ScrollView that sits under the bottom nav:
 *
 *     <ScrollView {...bottomNavScrollProps} />
 *
 * A plain object rather than a hook, deliberately. Thirteen screens render this nav
 * and a hook would need a correctly-placed call in each component body — inside the
 * right function, above the JSX. There is no React state here to justify that risk;
 * the handler only writes to the module value above. So wiring a screen is an import
 * and one spread, which is what makes doing all thirteen realistic. If only some
 * collapsed, it would read as a bug rather than a feature.
 *
 * 16ms ≈ one frame. The deadzone is what stops this animating constantly, not a
 * coarse sampling rate.
 */
export const bottomNavScrollProps = {
  onScroll: handleNavScroll,
  scrollEventThrottle: 16,
} as const;

/** Test seam — resets the module state between cases. */
export function resetBottomNavCollapseForTests(): void {
  collapsed = false;
  lastOffsetY = 0;
  reduceMotion = false;
  collapseProgress.setValue(0);
}
