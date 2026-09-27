import { useEffect } from "react";
import { StyleSheet } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from "react-native-reanimated";

import {
  LAUNCH_MINIMAL_EXIT_MS,
  LAUNCH_MINIMAL_REDUCED_EXIT_MS,
  type LaunchMotion,
} from "@mobile/launch/launchContract";
import {
  LaunchFooterText,
  LaunchTile,
  launchFrameStyles,
} from "@mobile/launch/LaunchFrame";
import { RingMask, ringExitScale } from "@mobile/launch/RingMask";
import { timingConfig } from "@mobile/theme/reanimatedMotion";

/*
 * Variant B, "Sink In" (splash brief §5), and frame 0 while the host decides.
 *
 * Nothing moves while data loads. When the host says `exiting` (Home painted,
 * appReady + 800 ms, or the 6000 ms failsafe), in 280 ms: the ring's hole grows
 * from under the tile to uncover the window (`out`), the tile sinks to 0.88 and
 * fades (160 ms, `in`), the footer fades (120 ms, linear). Under Reduce Motion
 * or a screen reader the whole layer fades in 150 ms instead — no ring, no scale.
 *
 * B has no minimum duration and never holds after readiness. The host owns
 * timing and unmount; this component only animates what it is told.
 * Transform and opacity only, all on the UI thread.
 */

type MinimalLaunchProps = {
  exiting: boolean;
  motion: LaunchMotion;
  /** Calm 1.00 → 1.03 → 1.00 loop while still waiting past 1 s (full motion only). */
  breathe: boolean;
  windowDiagonal: number;
};

const BREATHE_HALF_PERIOD_MS = 700;
const TILE_EXIT_MS = 160;
const FOOTER_EXIT_MS = 120;
/** easeInOutSine — a sine breath without needing Easing.sin on the UI thread. */
const sine = Easing.bezier(0.37, 0, 0.63, 1);

export function MinimalLaunch({
  exiting,
  motion,
  breathe,
  windowDiagonal,
}: MinimalLaunchProps) {
  const ringScale = useSharedValue(1);
  const tileScale = useSharedValue(1);
  const tileOpacity = useSharedValue(1);
  const footerOpacity = useSharedValue(1);
  const layerOpacity = useSharedValue(1);
  const reduced = motion !== "full";

  useEffect(() => {
    if (!breathe || exiting || reduced) return;
    const half = {
      duration: BREATHE_HALF_PERIOD_MS,
      easing: sine,
      reduceMotion: ReduceMotion.System,
    };
    tileScale.value = withRepeat(
      withSequence(withTiming(1.03, half), withTiming(1, half)),
      -1,
    );
    return () => cancelAnimation(tileScale);
  }, [breathe, exiting, reduced, tileScale]);

  useEffect(() => {
    if (!exiting) return;
    cancelAnimation(tileScale);
    if (reduced) {
      // The fade IS the Reduce Motion treatment (brief §6.1 B, §6.2), so it
      // opts out of the System snap: an OS Reduce Motion user and a
      // screen-reader-only user both get the same 150 ms fade, not a cut.
      layerOpacity.value = withTiming(0, {
        ...timingConfig(LAUNCH_MINIMAL_REDUCED_EXIT_MS, "standard"),
        reduceMotion: ReduceMotion.Never,
      });
      return;
    }
    ringScale.value = withTiming(
      ringExitScale(windowDiagonal),
      timingConfig(LAUNCH_MINIMAL_EXIT_MS, "out"),
    );
    tileScale.value = withTiming(0.88, timingConfig(TILE_EXIT_MS, "in"));
    tileOpacity.value = withTiming(0, timingConfig(TILE_EXIT_MS, "in"));
    footerOpacity.value = withTiming(0, {
      duration: FOOTER_EXIT_MS,
      easing: Easing.linear,
      reduceMotion: ReduceMotion.System,
    });
  }, [
    exiting,
    reduced,
    windowDiagonal,
    footerOpacity,
    layerOpacity,
    ringScale,
    tileOpacity,
    tileScale,
  ]);

  useEffect(
    () => () => {
      for (const value of [
        ringScale,
        tileScale,
        tileOpacity,
        footerOpacity,
        layerOpacity,
      ]) {
        cancelAnimation(value);
      }
    },
    [footerOpacity, layerOpacity, ringScale, tileOpacity, tileScale],
  );

  const layerStyle = useAnimatedStyle(() => ({ opacity: layerOpacity.value }));
  const tileStyle = useAnimatedStyle(() => ({
    opacity: tileOpacity.value,
    transform: [{ scale: tileScale.value }],
  }));
  const footerStyle = useAnimatedStyle(() => ({
    opacity: footerOpacity.value,
  }));

  return (
    <Animated.View style={[StyleSheet.absoluteFill, layerStyle]}>
      <RingMask windowDiagonal={windowDiagonal} scale={ringScale} />
      <Animated.View style={[launchFrameStyles.stage, styles.passThrough]}>
        <Animated.View style={tileStyle}>
          <LaunchTile />
        </Animated.View>
        <Animated.View
          testID="launch-footer"
          style={[launchFrameStyles.footer, footerStyle]}
        >
          <LaunchFooterText />
        </Animated.View>
      </Animated.View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  passThrough: { pointerEvents: "none" },
});
