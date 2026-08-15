import { useEffect } from "react";
import {
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import {
  Easing,
  makeMutable,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";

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
 * ## Why this runs on the UI thread (2026-08-15)
 *
 * The first implementation used RN's own Animated with `useNativeDriver: false` —
 * height cannot ride the native driver — and its header predicted the consequence
 * verbatim: "a busy JS thread can stutter the 220ms transition. If that shows up
 * on a real device, Reanimated is the fix — do not paper over it by shortening
 * the duration." It showed up, on Android, where list mounts own the JS thread
 * mid-scroll and the shrink visibly hitched while iOS glossed over it.
 *
 * So this is now a Reanimated shared value: the toggle still fires once per
 * direction change, but the 220ms tween itself runs on the UI thread, where no
 * amount of JS work — list virtualization, bridge traffic, a busy render — can
 * drop its frames. The scroll HANDLER stays on JS deliberately: it does one
 * comparison per event and only writes on a direction flip, which is not the
 * part that stuttered.
 */

/** Below this offset the nav is always open, whichever way the finger moved. */
export const NAV_COLLAPSE_NEAR_TOP = 24;

/** Ignore movement smaller than this, or resting-finger jitter flips the state. */
export const NAV_COLLAPSE_DEADZONE = 8;

/**
 * How far the shrunk bar pulls in from each side, as a share of the width it has.
 *
 * A ratio rather than a fixed number: an inset that looks right on a 430pt phone
 * would leave a 320pt one with unreachable tabs.
 */
export const NAV_COLLAPSED_WIDTH_RATIO = 0.08;

/** Floor for a shrunk tab's width. Below this the bar is prettier and less usable. */
export const NAV_COLLAPSED_MIN_TAP_TARGET = 44;

/**
 * The Wallet tab is wider than its neighbours (owner-approved 2026-08-06: a fully
 * rounded mint frame holding the icon AND the title, so the title lines up with the
 * other four instead of hanging below a raised disc).
 *
 * Exported because the collapsed-width floor has to know about it — see below.
 */
export const WALLET_TAB_FLEX = 1.5;

/**
 * Inset for the shrunk bar, so it loses LENGTH as well as height (owner request,
 * matching Instagram's minimised bar).
 *
 * Instagram can shrink dramatically because it keeps only the active tab. This nav
 * keeps all five icons, so the shrink is bounded from below and on a narrow phone it
 * is the shrink that gives way, never the reachability.
 *
 * `flexUnits` is the SUM of the tabs' flex, not a count. That distinction is the
 * whole point: with a 1.5-wide Wallet, four ordinary tabs plus Wallet is 5.5 units,
 * so the narrowest tab gets availableWidth / 5.5. Counting tabs instead put a 320pt
 * phone at 43.99pt per neighbour — under the minimum by a hair, which is exactly the
 * kind of miss a count hides. featureFlags can also hide tabs, so this has to be the
 * real total rather than an assumed five.
 */
export function resolveCollapsedNavInset({
  availableWidth,
  chromeWidth,
  flexUnits,
}: {
  readonly availableWidth: number;
  /**
   * The part of the bar the tabs never get: the pill's own horizontal padding and
   * borders, plus the Wallet frame's margins.
   *
   * Reserving this is not a refinement, it is the difference between passing and
   * failing. Measured on a 320pt phone, a floor that divided the whole bar width put
   * the neighbours at 38.2pt while the arithmetic claimed 44.0 — the tabs were
   * sharing 224pt, not 242pt. The browser caught what the sums did not.
   */
  readonly chromeWidth: number;
  readonly flexUnits: number;
}): number {
  if (
    !Number.isFinite(availableWidth) ||
    availableWidth <= 0 ||
    !Number.isFinite(flexUnits) ||
    flexUnits <= 0
  ) {
    return 0;
  }

  const chrome =
    Number.isFinite(chromeWidth) && chromeWidth > 0 ? chromeWidth : 0;
  const minBarWidth = flexUnits * NAV_COLLAPSED_MIN_TAP_TARGET + chrome;
  const maxInset = Math.max(0, (availableWidth - minBarWidth) / 2);

  return Math.min(availableWidth * NAV_COLLAPSED_WIDTH_RATIO, maxInset);
}

export type NavCollapseIntent = "collapse" | "expand" | "hold";

export type BottomNavReselectAction = "scroll-to-top" | "refresh" | "hold";

/**
 * Resolve a repeated press on the route that is already open.
 *
 * The first press while scrolled restores context by returning to the page top.
 * Once the page is already at the top, the same gesture asks the owning screen for
 * fresh data. Keeping this pure makes iOS rubber-banding and rapid-repeat guards
 * deterministic instead of spreading threshold checks across every screen.
 */
export function resolveBottomNavReselectAction({
  canRefresh,
  offsetY,
  refreshing,
}: {
  readonly canRefresh: boolean;
  readonly offsetY: number;
  readonly refreshing: boolean;
}): BottomNavReselectAction {
  if (!Number.isFinite(offsetY)) {
    return "hold";
  }
  if (offsetY > NAV_COLLAPSE_NEAR_TOP) {
    return "scroll-to-top";
  }
  if (!canRefresh || refreshing) {
    return "hold";
  }
  return "refresh";
}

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
 *
 * `makeMutable` rather than `useSharedValue` because this is a module singleton —
 * there is no component to own the hook, and the nav plus thirteen screens all
 * reach it through the module.
 */
const collapseProgress = makeMutable(0);

/**
 * motion.easing.out's control points, restated for Reanimated's own worklet
 * easing (an RN easing function cannot cross the thread boundary). The
 * scroll-collapse suite pins these numbers against src/theme/motion.ts so they
 * cannot drift.
 */
const collapseEasing = Easing.bezier(0.16, 1, 0.3, 1);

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
    // a nav that stops responding. Direct assignment also cancels any tween in
    // flight, so a fast direction flip cannot leave a stale animation running.
    collapseProgress.value = toValue;
    return;
  }

  collapseProgress.value = withTiming(toValue, {
    duration: motion.duration.base,
    easing: collapseEasing,
  });
}

/** Read side, for the nav itself. */
export function useBottomNavCollapseProgress(
  reducedMotion: boolean,
): SharedValue<number> {
  useEffect(() => {
    reduceMotion = reducedMotion;
  }, [reducedMotion]);

  // A newly mounted nav means a new screen: always start open. Without this, moving
  // from a scrolled page to a fresh one would show a shrunk bar over a page sitting
  // at the top, with nothing to scroll up from.
  useEffect(() => {
    collapsed = false;
    lastOffsetY = 0;
    collapseProgress.value = 0;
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
  collapseProgress.value = 0;
}
