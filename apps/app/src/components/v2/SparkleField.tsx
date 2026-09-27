import { memo, useEffect } from "react";
import { StyleSheet, View } from "react-native";
import Animated, {
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withTiming,
} from "react-native-reanimated";
import Svg, { Path } from "react-native-svg";

import { sparkle } from "@mobile/components/v2/serviceArt/serviceArtShapes";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { motion } from "@mobile/theme/motion";
import { timingConfig } from "@mobile/theme/reanimatedMotion";
import { SERVICE_ART_ACCENTS } from "@mobile/theme/serviceColors";

export type SparkleTone = "shine" | "goldLight";

export type SparkleSpec = {
  /** Centre, as a fraction of the field width. May sit just past 0 or 1. */
  readonly x: number;
  /** Centre, as a fraction of the field height. */
  readonly y: number;
  /** Box size in dp. */
  readonly size: number;
  readonly tone: SparkleTone;
};

type SparkleFieldProps = {
  readonly width: number;
  readonly height: number;
  readonly sparkles: readonly SparkleSpec[];
  /**
   * Run the twinkle loop. The caller passes true only for the surface on
   * screen, while it is focused and the app is in the foreground; Reduce Motion
   * is checked here and always wins.
   */
  readonly animated: boolean;
  readonly testID?: string;
};

/*
 * Gojek's white four-point stars around an illustration, drawn with the same
 * sparkle() path the service art uses and coloured only from
 * SERVICE_ART_ACCENTS (no hex here).
 *
 * The field is absolutely positioned over its parent's box (0,0 to width x
 * height), so a sparkle at x = 1.05 floats just past the right edge. It is
 * decorative only: hidden from assistive tech on every platform (the ArtSvg
 * pattern: the Svg sits inside a hidden View so no a11y prop reaches the web
 * DOM through react-native-svg) and never takes touches.
 */
function SparkleFieldImpl({
  width,
  height,
  sparkles,
  animated,
  testID,
}: SparkleFieldProps) {
  const reducedMotion = useReducedMotion();
  const twinkle = animated && !reducedMotion;
  return (
    <View
      accessible={false}
      accessibilityElementsHidden
      aria-hidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.field, { height, width }]}
      testID={testID}
    >
      {sparkles.map((spec, index) => (
        <Sparkle
          count={sparkles.length}
          fieldHeight={height}
          fieldWidth={width}
          index={index}
          // Index keys are stable: each field's sparkle list is a constant.
          key={index}
          spec={spec}
          twinkle={twinkle}
        />
      ))}
    </View>
  );
}

function Sparkle({
  count,
  fieldHeight,
  fieldWidth,
  index,
  spec,
  twinkle,
}: {
  count: number;
  fieldHeight: number;
  fieldWidth: number;
  index: number;
  spec: SparkleSpec;
  twinkle: boolean;
}) {
  // 1 is fully lit. The loop runs 1 -> 0 -> 1 over one status pulse.
  const lit = useSharedValue(1);

  useEffect(() => {
    if (!twinkle) {
      cancelAnimation(lit);
      lit.value = 1;
      return;
    }
    const leg = motion.duration.statusPulse / 2;
    // Spread across one leg so the stars never blink in unison.
    lit.value = withDelay(
      (index * leg) / Math.max(1, count),
      withRepeat(withTiming(0, timingConfig(leg, "standard")), -1, true),
    );
    return () => {
      cancelAnimation(lit);
    };
  }, [count, index, lit, twinkle]);

  const style = useAnimatedStyle(() => ({
    opacity: 0.45 + 0.55 * lit.value,
    transform: [{ scale: 0.85 + 0.15 * lit.value }],
  }));

  const radius = spec.size / 2;
  return (
    <Animated.View
      style={[
        styles.sparkle,
        style,
        {
          height: spec.size,
          left: spec.x * fieldWidth - radius,
          top: spec.y * fieldHeight - radius,
          width: spec.size,
        },
      ]}
    >
      <Svg
        height={spec.size}
        viewBox={`0 0 ${spec.size} ${spec.size}`}
        width={spec.size}
      >
        <Path
          d={sparkle(radius, radius, radius)}
          fill={SERVICE_ART_ACCENTS[spec.tone]}
        />
      </Svg>
    </Animated.View>
  );
}

export const SparkleField = memo(SparkleFieldImpl);

const styles = StyleSheet.create({
  field: {
    left: 0,
    pointerEvents: "none",
    position: "absolute",
    top: 0,
  },
  sparkle: { position: "absolute" },
});
