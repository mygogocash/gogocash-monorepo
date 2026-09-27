import { StyleSheet, View } from "react-native";
import Animated, {
  useAnimatedStyle,
  type SharedValue,
} from "react-native-reanimated";

import { LAUNCH_HANDOFF_GROUND } from "@mobile/launch/launchContract";
import { DECORATIVE } from "@mobile/launch/intro/decorative";
import { INTRO_ZOOM_DISC_DP } from "@mobile/launch/intro/introTimeline";
import { SERVICE_ART_ACCENTS } from "@mobile/theme/serviceColors";

/*
 * A6, the zoom-through (brief §4.1): the camera flies through the coin. Two
 * stacked plain circular Views, 60 dp, gold over the handoff ground. The pair
 * scales to 1.1 window diagonals (plain Views scale cheaply and crisply; an SVG
 * would not) while the gold fades, so the screen fills with the colour the
 * Welcome screen's top ground matches.
 */

type ZoomDiscProps = {
  /** 0 until the zoom starts, then 1. */
  opacity: SharedValue<number>;
  scale: SharedValue<number>;
  /** Gold layer, 1 → 0. */
  gold: SharedValue<number>;
};

const SIZE = INTRO_ZOOM_DISC_DP;

export function ZoomDisc({ opacity, scale, gold }: ZoomDiscProps) {
  const disc = useAnimatedStyle(() => ({
    opacity: opacity.value,
    transform: [{ scale: scale.value }],
  }));
  const goldLayer = useAnimatedStyle(() => ({ opacity: gold.value }));
  return (
    <Animated.View {...DECORATIVE} style={[styles.disc, disc]} testID="launch-intro-disc">
      <View style={[styles.face, styles.ground]} />
      <Animated.View
        style={[styles.face, styles.gold, goldLayer]}
        testID="launch-intro-disc-gold"
      />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  disc: {
    position: "absolute",
    width: SIZE,
    height: SIZE,
    pointerEvents: "none",
  },
  face: {
    ...StyleSheet.absoluteFill,
    borderRadius: SIZE / 2,
  },
  ground: {
    backgroundColor: LAUNCH_HANDOFF_GROUND,
  },
  gold: {
    backgroundColor: SERVICE_ART_ACCENTS.gold,
  },
});
