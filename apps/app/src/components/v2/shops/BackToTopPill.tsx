import { useEffect } from "react";
import { Platform, StyleSheet, View } from "react-native";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";

import { SpringPressable } from "@mobile/components/SpringPressable";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { ArrowUp } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { timingConfig } from "@mobile/theme/reanimatedMotion";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Shape, v2Space, v2Surfaces } from "@mobile/theme/v2Tokens";

/*
 * Floating "Back to top" pill (SEEN GoFood 4a58a34d): 36dp, strong-ink fill,
 * ArrowUp 16 and the label 13/18 700 in the card colour. It fades and rises
 * (enterY) over duration.base once the list passes three viewports
 * (shouldShowBackToTop) and asks the screen to scroll up — instantly under
 * Reduce Motion. The visible pill keeps a 44dp touch target via hitSlop.
 */

const PILL_HEIGHT = 36;
const PILL_HIT_SLOP = 4;

export function BackToTopPill({
  visible,
  onScrollToTop,
  bottomOffset = v2Space.md,
  testID = "shops-v2-back-to-top",
}: {
  /** Usually shouldShowBackToTop(scrollY, viewportHeight). */
  readonly visible: boolean;
  /** `animated` is false under Reduce Motion: jump, do not scroll. */
  readonly onScrollToTop: (options: { readonly animated: boolean }) => void;
  /** Distance from the bottom edge (bottom-nav inset + gap). */
  readonly bottomOffset?: number;
  readonly testID?: string;
}) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const tc = useCopy();
  const reducedMotion = useReducedMotion();
  const shown = useSharedValue(visible ? 1 : 0);

  useEffect(() => {
    const target = visible ? 1 : 0;
    shown.value = reducedMotion
      ? target
      : withTiming(target, timingConfig(motion.duration.base, "out"));
  }, [reducedMotion, shown, visible]);

  const motionStyle = useAnimatedStyle(
    () => ({
      opacity: shown.value,
      transform: [{ translateY: (1 - shown.value) * motion.distance.enterY }],
    }),
    Platform.OS === "web" ? [] : undefined,
  );

  return (
    <View
      accessibilityElementsHidden={!visible}
      importantForAccessibility={visible ? "auto" : "no-hide-descendants"}
      style={[
        styles.anchor,
        { bottom: bottomOffset },
        visible ? styles.interactive : styles.passThrough,
      ]}
      testID={testID}
    >
      <Animated.View style={motionStyle}>
        <SpringPressable
          accessibilityLabel={tc("Back to top")}
          accessibilityRole="button"
          contentStyle={[styles.pill, { backgroundColor: surfaces.inkStrong }]}
          disabled={!visible}
          hitSlop={PILL_HIT_SLOP}
          onPress={() => onScrollToTop({ animated: !reducedMotion })}
          pressScale={motion.scale.press}
          testID={`${testID}-button`}
        >
          <View
            accessibilityElementsHidden
            aria-hidden
            importantForAccessibility="no-hide-descendants"
          >
            <ArrowUp color={colors.card} size={16} weight="bold" />
          </View>
          <Text numberOfLines={1} style={[styles.label, { color: colors.card }]}>
            {tc("Back to top")}
          </Text>
        </SpringPressable>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  anchor: {
    position: "absolute",
    left: 0,
    right: 0,
    alignItems: "center",
  },
  interactive: {
    pointerEvents: "box-none",
  },
  passThrough: {
    pointerEvents: "none",
  },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    height: PILL_HEIGHT,
    paddingHorizontal: v2Space.md,
    borderRadius: v2Shape.pill,
  },
  label: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "700",
  },
});
