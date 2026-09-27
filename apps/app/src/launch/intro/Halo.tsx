import { StyleSheet } from "react-native";
import Animated, {
  useAnimatedStyle,
  type SharedValue,
} from "react-native-reanimated";
import Svg, { Circle, Defs, RadialGradient, Stop } from "react-native-svg";

import { DECORATIVE } from "@mobile/launch/intro/decorative";
import {
  INTRO_HALO_SIZE_DP,
  INTRO_TWEENS,
  lerp,
} from "@mobile/launch/intro/introTimeline";
import { lightColors } from "@mobile/theme/colorPalettes";

/*
 * The mint glow that blooms behind the tile in A1 (brief §4.1): a 176 dp
 * radial gradient, brand green at 30% in the middle, pale mint at 55% by
 * mid-radius, gone at the edge. Static SVG; only its wrapper animates.
 */

type HaloProps = {
  /** A1 bloom 0 → 1: opacity 0 → 1 and scale 0.70 → 1.00. */
  bloom: SharedValue<number>;
  /** A3 scale factor, 1 → 0.55. */
  squeeze: SharedValue<number>;
  /** Opacity factor, 1 → 0.6 (A3) → 0 (A5). */
  dim: SharedValue<number>;
};

const SIZE = INTRO_HALO_SIZE_DP;
const RADIUS = SIZE / 2;
const BLOOM_SCALE_FROM = INTRO_TWEENS.haloBloomScale.from;
const BLOOM_SCALE_TO = INTRO_TWEENS.haloBloomScale.to;
const GRADIENT_ID = "launchIntroHalo";

export function Halo({ bloom, squeeze, dim }: HaloProps) {
  const animated = useAnimatedStyle(() => ({
    opacity: bloom.value * dim.value,
    transform: [
      { scale: lerp(BLOOM_SCALE_FROM, BLOOM_SCALE_TO, bloom.value) * squeeze.value },
    ],
  }));
  return (
    <Animated.View
      {...DECORATIVE}
      testID="launch-intro-halo"
      style={[styles.halo, animated]}
    >
      <Svg height={SIZE} viewBox={`0 0 ${SIZE} ${SIZE}`} width={SIZE}>
        <Defs>
          <RadialGradient cx="50%" cy="50%" id={GRADIENT_ID} r="50%">
            <Stop offset="0" stopColor={lightColors.primary} stopOpacity={0.3} />
            <Stop offset="0.55" stopColor={lightColors.primarySoft} stopOpacity={0.55} />
            <Stop offset="1" stopColor={lightColors.white} stopOpacity={0} />
          </RadialGradient>
        </Defs>
        <Circle cx={RADIUS} cy={RADIUS} fill={`url(#${GRADIENT_ID})`} r={RADIUS} />
      </Svg>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  halo: {
    position: "absolute",
    width: SIZE,
    height: SIZE,
    pointerEvents: "none",
  },
});
