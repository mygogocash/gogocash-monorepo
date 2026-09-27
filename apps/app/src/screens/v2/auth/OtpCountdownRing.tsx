import { useEffect } from "react";
import { View } from "react-native";
import Animated, {
  Easing,
  ReduceMotion,
  useAnimatedProps,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import Svg, { Circle } from "react-native-svg";

import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Surfaces } from "@mobile/theme/v2Tokens";

import { otpCountdownFraction, otpRingGeometry } from "./otpCountdown";

/*
 * The resend lock as a ring that empties (Gojek P7, SEEN
 * gojek-otp-countdown-ring). It never owns a timer: the screen's existing
 * countdown hands in the seconds left, and between two ticks the arc glides
 * for exactly one tick (1000ms, linear) so it reads as continuous. Under
 * Reduce Motion it steps once per tick instead.
 *
 * Decorative: the "Resend code in 00:43" text beside it is what assistive
 * tech reads, so the Svg sits inside a View hidden on every platform (the
 * ArtSvg pattern; react-native-svg a11y props would otherwise leak to the web
 * DOM).
 */

const TICK_MS = 1000;
const DEFAULT_SIZE = 16;
const DEFAULT_STROKE = 2.5;

const AnimatedCircle = Animated.createAnimatedComponent(Circle);

export type OtpCountdownRingProps = {
  /** Seconds left on the resend lock (the screen's own countdown). */
  readonly remaining: number;
  /** Length of the lock in seconds; the full ring. */
  readonly total: number;
  readonly size?: number;
  readonly strokeWidth?: number;
  readonly testID?: string;
};

export function OtpCountdownRing({
  remaining,
  total,
  size = DEFAULT_SIZE,
  strokeWidth = DEFAULT_STROKE,
  testID = "auth-v2-otp-ring",
}: OtpCountdownRingProps) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const reducedMotion = useReducedMotion();
  const { center, radius, circumference } = otpRingGeometry(size, strokeWidth);
  const fraction = otpCountdownFraction(remaining, total);
  const progress = useSharedValue(fraction);

  useEffect(() => {
    progress.value = reducedMotion
      ? fraction
      : withTiming(fraction, {
          duration: TICK_MS,
          easing: Easing.linear,
          reduceMotion: ReduceMotion.System,
        });
  }, [fraction, progress, reducedMotion]);

  const arcProps = useAnimatedProps(() => ({
    strokeDashoffset: circumference * (1 - progress.value),
  }));

  return (
    <View
      accessible={false}
      accessibilityElementsHidden
      aria-hidden
      importantForAccessibility="no-hide-descendants"
      style={{
        height: size,
        pointerEvents: "none",
        // Start the arc at 12 o'clock; an Svg circle path begins at 3.
        transform: [{ rotate: "-90deg" }],
        width: size,
      }}
      testID={testID}
    >
      <Svg height={size} viewBox={`0 0 ${size} ${size}`} width={size}>
        <Circle
          cx={center}
          cy={center}
          fill="none"
          r={radius}
          stroke={surfaces.borderSubtle}
          strokeWidth={strokeWidth}
        />
        <AnimatedCircle
          animatedProps={arcProps}
          cx={center}
          cy={center}
          fill="none"
          r={radius}
          stroke={colors.accentSoft}
          strokeDasharray={`${circumference} ${circumference}`}
          strokeLinecap="round"
          strokeWidth={strokeWidth}
        />
      </Svg>
    </View>
  );
}
