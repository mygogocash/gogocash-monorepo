import { useCallback, useEffect, useRef, useState } from "react";
import { Animated, Easing, Pressable, StatusBar, StyleSheet } from "react-native";

import goMarkImage from "../../assets/splash-go-mark.png";
import { GuideGradientFill } from "@mobile/design/guide/GuideGradient";
import { GUIDE_BAND_STOPS } from "@mobile/design/guide/guideTokens";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { runOpacityTiming, runTransformTiming } from "@mobile/theme/animatedMotion";

import { hideNativeSplash } from "./nativeSplash";
import {
  LAUNCH_GROUND,
  LAUNCH_MARK_HEIGHT,
  LAUNCH_MARK_WIDTH,
  LAUNCH_TIMING,
  LAUNCH_ZOOM,
  LAUNCH_ZOOM_ORIGIN_X,
  launchRevealDurationMs,
} from "./launchRevealModel";

type IdleScheduler = {
  cancelIdleCallback?: (handle: number) => void;
  requestIdleCallback?: (run: () => void, options?: { timeout: number }) => number;
};

/**
 * Run once the JS thread is idle, but never later than `maxWaitMs`: an idle
 * callback alone can be starved on a busy screen (see deferRootNavigation).
 */
function whenIdle(run: () => void, maxWaitMs: number): () => void {
  const scheduler = globalThis as IdleScheduler;
  if (typeof scheduler.requestIdleCallback !== "function") {
    // No idle signal to wait for (React Native always has one): start now.
    const now = setTimeout(run, 0);
    return () => clearTimeout(now);
  }
  let done = false;
  const fire = () => {
    if (done) return;
    done = true;
    run();
  };
  const cap = setTimeout(fire, maxWaitMs);
  const handle = scheduler.requestIdleCallback(fire, { timeout: maxWaitMs });
  return () => {
    done = true;
    clearTimeout(cap);
    scheduler.cancelIdleCallback?.(handle);
  };
}

type Props = {
  /** Decided once by the caller (shouldShowLaunchReveal); false renders nothing. */
  enabled: boolean;
  /** The app has drawn its first route underneath (fonts and session ready). */
  ready: boolean;
  /** Called once the overlay is gone. */
  onDone?: () => void;
};

/**
 * The in-app half of the launch screen. It covers the app until `ready`, then
 * GO breathes in, grows bigger and bigger through the O, and the green fades to
 * show Home already drawn underneath. Transform and opacity only.
 *
 * It can never hold the app: a tap skips it, `readyCapMs` starts the reveal
 * without `ready`, and a timer unmounts it even if an animation callback is lost.
 */
export function LaunchReveal({ enabled, onDone, ready }: Props) {
  const [visible, setVisible] = useState(enabled);
  const [revealing, setRevealing] = useState(false);
  const reducedMotion = useReducedMotion();
  const nativeHidden = useRef(false);
  const finished = useRef(false);
  const settle = useRef(new Animated.Value(0)).current;
  const ground = useRef(new Animated.Value(1)).current;
  const markOpacity = useRef(new Animated.Value(1)).current;
  const markScale = useRef(new Animated.Value(1)).current;

  const hideNative = useCallback(() => {
    if (nativeHidden.current) return;
    nativeHidden.current = true;
    hideNativeSplash();
    runOpacityTiming(settle, { duration: LAUNCH_TIMING.settleMs, toValue: 1 }).start();
  }, [settle]);

  const finish = useCallback(() => {
    if (finished.current) return;
    finished.current = true;
    setVisible(false);
    onDone?.();
  }, [onDone]);

  // The first layout normally hides the native splash; this covers a layout that never reports.
  useEffect(() => {
    if (!enabled) return;
    const timer = setTimeout(hideNative, LAUNCH_TIMING.nativeHideFallbackMs);
    return () => clearTimeout(timer);
  }, [enabled, hideNative]);

  // Start on `ready`: two frames later so Home has painted, then once the app is
  // idle (bounded), so the zoom does not share frames with Home's first render.
  // Without `ready`, the cap starts it anyway.
  useEffect(() => {
    if (!enabled || revealing) return;
    if (!ready) {
      const cap = setTimeout(() => setRevealing(true), LAUNCH_TIMING.readyCapMs);
      return () => clearTimeout(cap);
    }
    let second = 0;
    let cancelIdle: (() => void) | null = null;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => {
        cancelIdle = whenIdle(() => setRevealing(true), LAUNCH_TIMING.idleMaxWaitMs);
      });
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
      cancelIdle?.();
    };
  }, [enabled, ready, revealing]);

  useEffect(() => {
    if (!revealing) return;
    hideNative();
    const animation = reducedMotion
      ? Animated.parallel([
          runOpacityTiming(ground, { duration: LAUNCH_TIMING.reducedFadeMs, toValue: 0 }),
          runOpacityTiming(markOpacity, { duration: LAUNCH_TIMING.reducedFadeMs, toValue: 0 }),
        ])
      : Animated.sequence([
          runTransformTiming(markScale, {
            duration: LAUNCH_TIMING.breathMs,
            easing: Easing.out(Easing.quad),
            toValue: LAUNCH_ZOOM.breathScale,
          }),
          Animated.parallel([
            runTransformTiming(markScale, {
              duration: LAUNCH_TIMING.zoomMs,
              easing: Easing.in(Easing.cubic),
              toValue: LAUNCH_ZOOM.finalScale,
            }),
            Animated.sequence([
              Animated.delay(LAUNCH_TIMING.groundFadeDelayMs),
              runOpacityTiming(ground, {
                duration: LAUNCH_TIMING.groundFadeMs,
                easing: Easing.in(Easing.quad),
                toValue: 0,
              }),
            ]),
            Animated.sequence([
              Animated.delay(LAUNCH_TIMING.markFadeDelayMs),
              runOpacityTiming(markOpacity, {
                duration: LAUNCH_TIMING.markFadeMs,
                easing: Easing.linear,
                toValue: 0,
              }),
            ]),
          ]),
        ]);
    animation.start(finish);
    const safety = setTimeout(finish, launchRevealDurationMs(reducedMotion) + LAUNCH_TIMING.safetyMarginMs);
    return () => {
      clearTimeout(safety);
      animation.stop();
    };
  }, [finish, ground, hideNative, markOpacity, markScale, reducedMotion, revealing]);

  if (!enabled || !visible) return null;

  return (
    <Pressable
      accessibilityLabel="GoGoCash"
      accessibilityRole="button"
      accessibilityViewIsModal
      onLayout={hideNative}
      onPress={() => setRevealing(true)}
      style={styles.root}
      testID="launch-reveal"
    >
      <StatusBar barStyle="light-content" />
      <Animated.View style={[styles.ground, { opacity: ground }]} testID="launch-reveal-ground">
        <Animated.View style={[StyleSheet.absoluteFill, { opacity: settle }]}>
          <GuideGradientFill stops={GUIDE_BAND_STOPS} />
        </Animated.View>
      </Animated.View>
      <Animated.Image
        resizeMode="contain"
        source={goMarkImage}
        style={[
          styles.mark,
          {
            opacity: markOpacity,
            // Scale about the O's counter: translate there, scale, translate back.
            transform: [
              { translateX: LAUNCH_ZOOM_ORIGIN_X },
              { scale: markScale },
              { translateX: -LAUNCH_ZOOM_ORIGIN_X },
            ],
          },
        ]}
        testID="launch-reveal-mark"
      />
    </Pressable>
  );
}

// Spelled out: React Native 0.88 dropped StyleSheet.absoluteFillObject (react-native-web
// still has it, so a render test would not notice the overlay collapsing).
const fill = { bottom: 0, left: 0, position: "absolute", right: 0, top: 0 } as const;

const styles = StyleSheet.create({
  ground: {
    ...fill,
    backgroundColor: LAUNCH_GROUND,
  },
  mark: {
    height: LAUNCH_MARK_HEIGHT,
    width: LAUNCH_MARK_WIDTH,
  },
  root: {
    ...fill,
    alignItems: "center",
    justifyContent: "center",
    zIndex: 1000,
  },
});
