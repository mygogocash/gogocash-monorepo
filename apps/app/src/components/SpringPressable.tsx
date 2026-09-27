import {
  Pressable,
  type GestureResponderEvent,
  type PressableProps,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import type { ReactNode } from "react";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";

import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { playHaptic, type HapticMoment } from "@mobile/lib/hapticMoment";
import { motion } from "@mobile/theme/motion";
import { springConfig, timingConfig } from "@mobile/theme/reanimatedMotion";

type SpringPressableProps = Omit<PressableProps, "style" | "children"> & {
  children: ReactNode;
  /** Press depth; `motion.scale.press` by default. */
  pressScale?: number;
  /** Named moment from `motion.haptic`; the table decides the verb (or none). */
  haptic?: HapticMoment;
  /** Outer box (layout: width, margins, flex). */
  style?: StyleProp<ViewStyle>;
  /** The surface that springs (background, radius, padding). */
  contentStyle?: StyleProp<ViewStyle>;
};

/*
 * A press that springs on the UI thread: the surface dips on touch-down over
 * `motion.duration.micro` and settles back on `motion.spring.press`
 * (critically damped — arrives and stops; overshoot stays rationed to
 * good-news moments).
 *
 * MotionPressable swaps a static pressed style, which reads as a flicker on a
 * large colourful tile. This keeps the same scale token and reduce-motion
 * rule: with Reduce Motion on, the surface never moves.
 */
export function SpringPressable({
  children,
  contentStyle,
  disabled,
  haptic,
  onPress,
  onPressIn,
  onPressOut,
  pressScale = motion.scale.press,
  style,
  ...rest
}: SpringPressableProps) {
  const reducedMotion = useReducedMotion();
  const scale = useSharedValue(1);
  const animatedStyle = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }],
  }));

  const pressIn = () => {
    scale.value = reducedMotion
      ? 1
      : withTiming(pressScale, timingConfig(motion.duration.micro, "out"));
  };
  const release = () => {
    scale.value = reducedMotion ? 1 : withSpring(1, springConfig("press"));
  };

  return (
    <Pressable
      {...rest}
      disabled={disabled}
      onPress={(event: GestureResponderEvent) => {
        if (haptic) playHaptic(haptic);
        onPress?.(event);
      }}
      onPressIn={(event: GestureResponderEvent) => {
        pressIn();
        onPressIn?.(event);
      }}
      onPressOut={(event: GestureResponderEvent) => {
        release();
        onPressOut?.(event);
      }}
      style={style}
    >
      <Animated.View style={[contentStyle, animatedStyle]}>
        {children}
      </Animated.View>
    </Pressable>
  );
}
