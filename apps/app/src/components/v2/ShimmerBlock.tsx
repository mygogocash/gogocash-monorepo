import { useContext, useEffect, useState } from "react";
import { NavigationContext } from "expo-router/react-navigation";
import {
  Platform,
  StyleSheet,
  View,
  type DimensionValue,
  type LayoutChangeEvent,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import Animated, {
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from "react-native-reanimated";

import { LinearGradientFill } from "@mobile/components/GradientFill";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { motion } from "@mobile/theme/motion";
import { timingConfig } from "@mobile/theme/reanimatedMotion";
import { v2Surfaces } from "@mobile/theme/v2Tokens";

type ShimmerBlockProps = {
  readonly width?: DimensionValue;
  readonly height: number;
  readonly radius?: number;
  readonly style?: StyleProp<ViewStyle>;
  readonly testID?: string;
};

/*
 * Shape-matched v2 placeholder with a diagonal light sweep (Grab / Careem
 * pattern): a soft band crosses the block left to right, then rests, on the
 * UI thread. Size the block exactly like the content it stands for so the
 * reveal causes no layout shift. Reduce Motion: a static block, no loop. The
 * loop stops while its screen is unfocused (retained tabs) and resumes on focus.
 * Decorative — hidden from screen readers; the container owns the
 * progressbar role and label.
 */
export function ShimmerBlock({
  width = "100%",
  height,
  radius = 8,
  style,
  testID,
}: ShimmerBlockProps) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const reducedMotion = useReducedMotion();
  const [blockWidth, setBlockWidth] = useState(0);
  // Plain context read (undefined outside a navigator = treat as focused), so the
  // primitive needs no router hook and works in any tree.
  const navigation = useContext(NavigationContext);
  const [focused, setFocused] = useState(() => navigation?.isFocused() ?? true);
  useEffect(() => {
    if (!navigation) return;
    const offFocus = navigation.addListener("focus", () => setFocused(true));
    const offBlur = navigation.addListener("blur", () => setFocused(false));
    return () => {
      offFocus();
      offBlur();
    };
  }, [navigation]);
  const progress = useSharedValue(0);
  const band = Math.max(80, blockWidth * 0.4);

  useEffect(() => {
    if (reducedMotion || blockWidth === 0 || !focused) {
      cancelAnimation(progress);
      return;
    }
    progress.value = 0;
    progress.value = withRepeat(
      withTiming(1, timingConfig(motion.duration.shimmer, "standard")),
      -1,
      false,
    );
    return () => cancelAnimation(progress);
  }, [blockWidth, focused, progress, reducedMotion]);

  const sweepStyle = useAnimatedStyle(
    () => ({
      // 0-0.8 sweeps across; 0.8-1 rests off the right edge.
      transform: [
        {
          translateX:
            -band + Math.min(progress.value / 0.8, 1) * (blockWidth + band * 2),
        },
        { skewX: "-15deg" },
      ],
    }),
    Platform.OS === "web" ? [band, blockWidth] : undefined,
  );

  return (
    <View
      accessibilityElementsHidden
      aria-hidden
      importantForAccessibility="no-hide-descendants"
      onLayout={(event: LayoutChangeEvent) =>
        setBlockWidth(event.nativeEvent.layout.width)
      }
      style={[
        styles.block,
        { width, height, borderRadius: radius, backgroundColor: surfaces.skeletonBase },
        style,
      ]}
      testID={testID}
    >
      {!reducedMotion && blockWidth > 0 ? (
        <Animated.View style={[styles.band, { width: band }, sweepStyle]}>
          <LinearGradientFill
            direction="toRight"
            stops={[
              ["0", "rgba(255, 255, 255, 0)"],
              ["0.5", surfaces.sheen],
              ["1", "rgba(255, 255, 255, 0)"],
            ]}
          />
        </Animated.View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  block: {
    overflow: "hidden",
  },
  band: {
    position: "absolute",
    top: 0,
    bottom: 0,
    left: 0,
  },
});
