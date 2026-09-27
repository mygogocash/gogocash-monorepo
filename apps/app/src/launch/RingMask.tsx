import { StyleSheet, View } from "react-native";
import Animated, {
  useAnimatedStyle,
  type SharedValue,
} from "react-native-reanimated";

import { LAUNCH_FRAME } from "@mobile/launch/launchContract";
import { launchFrameStyles } from "@mobile/launch/LaunchFrame";

/*
 * The minimal launch's white ground, drawn as a RING (splash brief §5.3).
 *
 * One `View` whose outer diameter is `92 + 2D` (D = window diagonal) with a
 * `D`-wide white border and a fully round radius. At scale 1 its hole is 92 dp,
 * hidden under the 96 dp splash tile (the tile is opaque edge to edge with
 * rounded corners, so its inscribed circle covers the hole with 2 dp to spare).
 * The exit scales ONLY this view: the hole grows from the tile's centre until it
 * uncovers the whole window — an iris onto Home, including a member's dark Home,
 * without animating `backgroundColor`, `width`, `height` or `borderRadius`.
 *
 * Centred by the same flex stage that centres the tile, not by window maths, so
 * the hole stays concentric with the tile even if the overlay is not exactly
 * the window's size. Flexbox centres the oversized ring with negative offsets.
 */

/** Scale at which the hole's radius clears the window's half-diagonal, + 5%. */
export function ringExitScale(windowDiagonal: number): number {
  return (windowDiagonal / LAUNCH_FRAME.ringHoleDiameter) * 1.05;
}

export function ringGeometry(windowDiagonal: number) {
  const border = Math.ceil(windowDiagonal);
  const outer = LAUNCH_FRAME.ringHoleDiameter + 2 * border;
  return { border, outer };
}

type RingMaskProps = {
  windowDiagonal: number;
  scale: SharedValue<number>;
};

export function RingMask({ windowDiagonal, scale }: RingMaskProps) {
  const { border, outer } = ringGeometry(windowDiagonal);
  const animated = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }],
  }));
  return (
    <View style={[launchFrameStyles.stage, styles.passThrough]}>
      <Animated.View
        testID="launch-ring"
        style={[
          {
            width: outer,
            height: outer,
            borderRadius: outer / 2,
            borderWidth: border,
            borderColor: LAUNCH_FRAME.ground,
          },
          animated,
        ]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  passThrough: { pointerEvents: "none" },
});
