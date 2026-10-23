import { useEffect } from "react";
import { StyleSheet, View, type TextStyle, type ViewStyle } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withDelay, withSequence, withTiming } from "react-native-reanimated";

import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { motion } from "@mobile/theme/motion";
import { timingConfig } from "@mobile/theme/reanimatedMotion";

import { formatCountUp } from "./countUpModel";
import { GText, type GTextProps } from "./GuideText";
import { GUIDE_ROUND, type GuideSize } from "./guideTokens";
import { useAnimatedFraction, useCountUp } from "./useCountUp";

/** Same-width digits, so a counting figure does not shuffle its neighbours on every step. */
const TABULAR: TextStyle = { fontVariant: ["tabular-nums"] };

/**
 * A guide figure that counts to `value` instead of jumping (see useCountUp).
 * Screen readers get the final figure, not the steps.
 */
export function GuideAnimatedNumber({
  durationMs,
  format = formatCountUp,
  memoryKey,
  reward,
  style,
  value,
  ...text
}: Omit<GTextProps, "children"> & {
  /** The count's length, when the caller picks it (see countUpDurationFor). */
  durationMs?: number;
  /** How each step reads; grouped whole numbers by default ("1,250"). */
  format?: (value: number) => string;
  /** Remember the figure under this key so a re-mount starts from it (see useCountUp). */
  memoryKey?: string;
  /** A figure the member earns: a rise plays rewardLanded as it lands (see useCountUp). */
  reward?: boolean;
  value: number;
}) {
  const count = useCountUp(value, { durationMs, memoryKey, reward });
  return (
    <GText accessibilityLabel={format(value)} {...text} style={[TABULAR, style]}>
      {format(count.value)}
    </GText>
  );
}

/**
 * "+N" that rises and fades once over a figure that just went up. Mount it with
 * `key={gain.id}` from useCountUp so each rise plays once. Decorative (the
 * figure itself carries the value), no haptic of its own: the count under it
 * plays rewardLanded as it lands (useCountUp `reward`). Reduce Motion shows
 * nothing.
 */
export function GuideGainPop({ amount, color, size = 16, style }: { amount: number; color: string; size?: GuideSize; style?: ViewStyle }) {
  const reducedMotion = useReducedMotion();
  const t = useSharedValue(0);
  useEffect(() => {
    if (reducedMotion) return;
    t.value = withSequence(
      withTiming(1, timingConfig(motion.duration.emphasis)),
      withDelay(motion.duration.emphasis, withTiming(2, timingConfig(motion.duration.emphasis, "in"))),
    );
  }, [reducedMotion, t]);
  const animated = useAnimatedStyle(() => ({
    opacity: t.value <= 1 ? t.value : 2 - t.value,
    transform: [{ translateY: -motion.distance.enterY * Math.min(1, t.value) - 4 * Math.max(0, t.value - 1) }],
  }));
  if (reducedMotion) return null;
  return (
    <Animated.View aria-hidden importantForAccessibility="no-hide-descendants" style={[{ pointerEvents: "none" }, style, animated]}>
      <GText bold color={color} size={size} style={TABULAR}>
        {`+${formatCountUp(amount)}`}
      </GText>
    </Animated.View>
  );
}

/**
 * A rounded bar whose fill eases to `fraction` (0–1). The fill slides in on a
 * transform (the motion contract keeps width off the animated list), so it is
 * measured first and hidden until then. Reads as a progress bar.
 */
export function GuideProgressBar({
  color,
  fraction,
  height,
  memoryKey,
  testID,
  track,
}: {
  color: string;
  fraction: number;
  height: number;
  memoryKey?: string;
  testID?: string;
  track: string;
}) {
  const clamped = Math.min(1, Math.max(0, fraction));
  const shown = useAnimatedFraction(clamped, { memoryKey });
  const width = useSharedValue(0);
  const fill = useAnimatedStyle(() => ({
    opacity: width.value > 0 ? 1 : 0,
    transform: [{ translateX: (shown.value - 1) * width.value }],
  }));
  return (
    <View
      accessibilityRole="progressbar"
      // RN's cross-platform aria-value* (0.71+); react-native-web drops accessibilityValue.
      aria-valuemax={100}
      aria-valuemin={0}
      aria-valuenow={Math.round(clamped * 100)}
      onLayout={(event) => {
        width.value = event.nativeEvent.layout.width;
      }}
      style={{ backgroundColor: track, borderRadius: GUIDE_ROUND, height, overflow: "hidden" }}
      testID={testID}
    >
      <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: color, borderRadius: GUIDE_ROUND }, fill]} />
    </View>
  );
}
