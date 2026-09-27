import { StyleSheet, View } from "react-native";
import Animated, {
  useAnimatedStyle,
  type SharedValue,
} from "react-native-reanimated";
import Svg, { Path } from "react-native-svg";

import { sparkle } from "@mobile/components/v2/serviceArt/serviceArtShapes";
import { DECORATIVE } from "@mobile/launch/intro/decorative";
import {
  INTRO_RING_SIZE_DP,
  INTRO_SPARKLE_SIZE_DP,
  sparkleAngles,
} from "@mobile/launch/intro/introTimeline";
import { lightColors } from "@mobile/theme/colorPalettes";
import {
  SERVICE_ART_ACCENTS,
  getServiceTone,
  type ServiceToneId,
} from "@mobile/theme/serviceColors";

/*
 * A5, the burst (brief §4.1): a 2 dp brand-green shockwave ring and eight
 * four-point sparkles, one per service hue plus two gold, flying out radially.
 * "Every service fires." The sparkles use the same `sparkle()` path as the
 * service art and SparkleField; colours come from getServiceTone and
 * SERVICE_ART_ACCENTS (no hex here), and none is white, which would vanish on
 * the white ground.
 *
 * The eight share three shared values (travel, scale, opacity); each only
 * multiplies travel by its own direction.
 */

type BurstFieldProps = {
  ringScale: SharedValue<number>;
  ringOpacity: SharedValue<number>;
  /** Radial distance, dp. */
  travel: SharedValue<number>;
  scale: SharedValue<number>;
  opacity: SharedValue<number>;
};

type SparkleTone = ServiceToneId | "gold";

/** Round the circle from 22.5°; the two golds sit opposite each other. */
const TONES: readonly SparkleTone[] = [
  "shop",
  "travel",
  "gold",
  "deals",
  "quest",
  "golink",
  "gold",
  "gototrack",
];

function toneColor(tone: SparkleTone): string {
  return tone === "gold"
    ? SERVICE_ART_ACCENTS.gold
    : getServiceTone(lightColors, tone).gradient[0];
}

const SPARKLES = sparkleAngles().map((degrees, index) => {
  const radians = (degrees * Math.PI) / 180;
  return {
    dx: Math.cos(radians),
    dy: Math.sin(radians),
    color: toneColor(TONES[index % TONES.length]),
  };
});

const SPARKLE_SIZE = INTRO_SPARKLE_SIZE_DP;
const SPARKLE_PATH = sparkle(SPARKLE_SIZE / 2, SPARKLE_SIZE / 2, SPARKLE_SIZE / 2);
const RING_SIZE = INTRO_RING_SIZE_DP;

export function BurstField({
  ringScale,
  ringOpacity,
  travel,
  scale,
  opacity,
}: BurstFieldProps) {
  const ring = useAnimatedStyle(() => ({
    opacity: ringOpacity.value,
    transform: [{ scale: ringScale.value }],
  }));
  return (
    <View {...DECORATIVE} style={styles.field} testID="launch-intro-burst">
      <Animated.View style={[styles.ring, ring]} testID="launch-intro-ring" />
      {SPARKLES.map((spec, index) => (
        <Sparkle
          color={spec.color}
          dx={spec.dx}
          dy={spec.dy}
          index={index}
          // Index keys are stable: the burst is a constant list.
          key={index}
          opacity={opacity}
          scale={scale}
          travel={travel}
        />
      ))}
    </View>
  );
}

function Sparkle({
  color,
  dx,
  dy,
  index,
  opacity,
  scale,
  travel,
}: {
  color: string;
  dx: number;
  dy: number;
  index: number;
  opacity: SharedValue<number>;
  scale: SharedValue<number>;
  travel: SharedValue<number>;
}) {
  const animated = useAnimatedStyle(() => ({
    opacity: opacity.value,
    transform: [
      { translateX: dx * travel.value },
      { translateY: dy * travel.value },
      { scale: scale.value },
    ],
  }));
  return (
    <Animated.View
      style={[styles.sparkle, animated]}
      testID={`launch-intro-sparkle-${index}`}
    >
      <Svg
        height={SPARKLE_SIZE}
        viewBox={`0 0 ${SPARKLE_SIZE} ${SPARKLE_SIZE}`}
        width={SPARKLE_SIZE}
      >
        <Path d={SPARKLE_PATH} fill={color} />
      </Svg>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  /** Ring-sized, centred on the stage; sparkles centre inside it. */
  field: {
    position: "absolute",
    width: RING_SIZE,
    height: RING_SIZE,
    alignItems: "center",
    justifyContent: "center",
    pointerEvents: "none",
  },
  ring: {
    width: RING_SIZE,
    height: RING_SIZE,
    borderRadius: RING_SIZE / 2,
    borderWidth: 2,
    borderColor: lightColors.primary,
  },
  sparkle: {
    position: "absolute",
    width: SPARKLE_SIZE,
    height: SPARKLE_SIZE,
  },
});
