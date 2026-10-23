import { useEffect, type ReactNode } from "react";
import type { StyleProp, ViewStyle } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withSequence, withSpring, withTiming } from "react-native-reanimated";

import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { motion } from "@mobile/theme/motion";
import { springConfig, timingConfig } from "@mobile/theme/reanimatedMotion";

/**
 * A tab's content after a switch: it fades up a few points into place over
 * the base duration, eased out, transform and opacity only. Key it by the tab
 * so each switch remounts it. `animate` is off for the content a page opens
 * on, and Reduce Motion shows the content at once. `gap` keeps the spacing the
 * parent gave its own children (a tab's content is often a fragment).
 */
export function GuideFadeIn({ animate, children, gap, testID }: { animate: boolean; children: ReactNode; gap?: number; testID?: string }) {
  const reducedMotion = useReducedMotion();
  const run = animate && !reducedMotion;
  const shown = useSharedValue(run ? 0 : 1);
  useEffect(() => {
    if (run) shown.value = withTiming(1, timingConfig(motion.duration.base, "out"));
  }, [run, shown]);
  const style = useAnimatedStyle(() => ({
    opacity: shown.value,
    // Half an entrance rise: a tab switch is a small move, not a new screen.
    transform: [{ translateY: (1 - shown.value) * (motion.distance.enterY / 2) }],
  }));
  return (
    <Animated.View style={[{ gap }, style]} testID={testID}>
      {children}
    </Animated.View>
  );
}

/**
 * A mark that pops into place as it mounts: from `from` of its size to full
 * size on a spring, transform only. Mount it when the mark appears (or key it
 * by the state) and pass `pop` from guidePop, so only a touch pops it.
 * `bouncy` is for good news only (a heart saved), as motion.spring says;
 * ordinary controls use `snappy`, which arrives and stops.
 */
export function GuidePopIn({
  children,
  from,
  pop,
  spring = "snappy",
  style,
  testID,
}: {
  children: ReactNode;
  from: number;
  pop: boolean;
  spring?: "snappy" | "bouncy";
  style?: StyleProp<ViewStyle>;
  testID?: string;
}) {
  const scale = useSharedValue(pop ? from : 1);
  useEffect(() => {
    if (pop) scale.value = withSpring(1, springConfig(spring));
    // Mount-only: a mark pops once, as it appears.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const animated = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));
  return (
    <Animated.View style={[style, animated]} testID={testID}>
      {children}
    </Animated.View>
  );
}

/** The bell's swing, in degrees: out, back past centre, smaller each way, still. */
export const GUIDE_RING_SWING = [-16, 13, -9, 5, 0] as const;
const RING_STEP_MS = 80;

/**
 * A bell rings when it is tapped (owner ask, 2026-10-18): a quick damped swing
 * from its top, about 0.4 s, transform only. `ring()` restarts it on every tap.
 * Reduce Motion: the bell stays still.
 */
export function useGuideRing() {
  const reducedMotion = useReducedMotion();
  const angle = useSharedValue(0);
  // Swings from the top, where a bell hangs.
  const style = useAnimatedStyle(() => ({ transform: [{ rotate: `${angle.value}deg` }], transformOrigin: "50% 15%" }));
  return {
    ring: () => {
      if (reducedMotion) return;
      angle.value = withSequence(...GUIDE_RING_SWING.map((to) => withTiming(to, { duration: RING_STEP_MS })));
    },
    style,
  };
}

/**
 * An icon that has just changed spins into place (the day/night button's sun
 * and moon, owner ask 2026-10-18): a quarter turn and a slight grow on the snappy
 * spring. Key it by the icon so each change remounts it; `spin` is off for the
 * icon a page opens with. Reduce Motion shows it at once.
 */
export function GuideSpinIn({ children, spin, testID }: { children: ReactNode; spin: boolean; testID?: string }) {
  const reducedMotion = useReducedMotion();
  const run = spin && !reducedMotion;
  const turn = useSharedValue(run ? 0 : 1);
  useEffect(() => {
    if (run) turn.value = withSpring(1, springConfig("snappy"));
    // Mount-only: the icon spins once, as it appears.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const animated = useAnimatedStyle(() => ({
    transform: [{ rotate: `${(1 - turn.value) * -90}deg` }, { scale: 0.6 + turn.value * 0.4 }],
  }));
  return (
    <Animated.View style={animated} testID={testID}>
      {children}
    </Animated.View>
  );
}

/**
 * A selected option's fill (founder option B, 2026-10-23): a chip, tab or row
 * that becomes the chosen one fades its fill (and edge) in over the base
 * duration instead of snapping. Put it first inside the option so the words
 * sit above it. Reduce Motion swaps it at once. The words' own colour still
 * switches instantly.
 */
export function GuideSelectedFill({
  borderColor,
  color,
  edgeWidth = 1,
  outset = 0,
  radius,
  selected,
  style,
  testID,
}: {
  borderColor?: string;
  color: string;
  /** The chosen edge's width (a radio tile draws 2). */
  edgeWidth?: number;
  /** Reach this far past the option's own edge (its border width), so a chosen option shows one edge. */
  outset?: number;
  radius: number;
  selected: boolean;
  /** Extra look that belongs to the chosen state (a raised pill's shadow); it fades with the fill. */
  style?: StyleProp<ViewStyle>;
  testID?: string;
}) {
  const reducedMotion = useReducedMotion();
  const shown = useSharedValue(selected ? 1 : 0);
  useEffect(() => {
    const target = selected ? 1 : 0;
    shown.value = reducedMotion ? target : withTiming(target, timingConfig(motion.duration.base, "out"));
  }, [reducedMotion, selected, shown]);
  const animated = useAnimatedStyle(() => ({ opacity: shown.value }));
  return (
    <Animated.View
      style={[
        { bottom: -outset, left: -outset, position: "absolute", right: -outset, top: -outset },
        { backgroundColor: color, borderRadius: radius, pointerEvents: "none" },
        borderColor ? { borderColor, borderWidth: edgeWidth } : null,
        style,
        animated,
      ]}
      testID={testID}
    />
  );
}
