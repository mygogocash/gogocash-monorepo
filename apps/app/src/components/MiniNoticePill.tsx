import { useEffect, useRef } from "react";
import { Animated, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Circle, Path } from "react-native-svg";

import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { runFadeSlideTiming } from "@mobile/theme/animatedMotion";
import { Text } from "@mobile/theme/AppText";
import { radii, shadows, spacing, typography } from "@mobile/theme/tokens";

export const MINI_NOTICE_DEFAULT_DURATION_MS = 2200;
export const MINI_NOTICE_PILL_DEFAULT_DURATION_MS = MINI_NOTICE_DEFAULT_DURATION_MS;

export type MiniNoticePillProps = {
  readonly visible: boolean;
  readonly message: string;
  readonly durationMs?: number;
  readonly onDismiss?: () => void;
  readonly testID?: string;
};

function CheckCircleWhiteIcon() {
  return (
    <View testID="mini-notice-pill-check-icon">
      <Svg
        accessibilityElementsHidden
        fill="none"
        height={18}
        importantForAccessibility="no-hide-descendants"
        viewBox="0 0 18 18"
        width={18}
      >
        <Circle cx={9} cy={9} fill="#FFFFFF" r={9} />
        <Path
          d="M5.5 9.2L7.8 11.5L12.6 6.7"
          stroke="#222222"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={2}
        />
      </Svg>
    </View>
  );
}

/**
 * Shared compact top-of-screen notice pill (#3414) — dark pill near the top of
 * the screen, white round check icon on the left, short white bold text, and
 * auto-dismiss after a short pause without blocking taps underneath.
 */
export function MiniNoticePill({
  visible,
  message,
  durationMs = MINI_NOTICE_DEFAULT_DURATION_MS,
  onDismiss,
  testID = "mini-notice-pill",
}: MiniNoticePillProps) {
  const insets = useSafeAreaInsets();
  const reducedMotion = useReducedMotion();
  const opacity = useRef(new Animated.Value(reducedMotion ? 1 : 0)).current;
  const translateY = useRef(new Animated.Value(reducedMotion ? 0 : -10)).current;

  useEffect(() => {
    if (!visible) return;
    if (reducedMotion) {
      opacity.setValue(1);
      translateY.setValue(0);
    } else {
      opacity.setValue(0);
      translateY.setValue(-10);
      const anim = runFadeSlideTiming({
        opacity,
        reducedMotion: false,
        translateY,
        visible: true,
      });
      anim.start();
    }
    if (!onDismiss || durationMs <= 0) return;
    const timer = setTimeout(() => {
      onDismiss();
    }, durationMs);
    return () => clearTimeout(timer);
  }, [durationMs, message, onDismiss, opacity, reducedMotion, translateY, visible]);

  if (!visible || !message.trim()) {
    return null;
  }

  return (
    <View
      style={[
        styles.overlay,
        { paddingTop: Math.max(insets.top, spacing.md) + spacing.xs },
      ]}
    >
      <Animated.View
        accessibilityLiveRegion="polite"
        accessibilityRole="alert"
        style={[styles.pill, { opacity, transform: [{ translateY }] }]}
        testID={testID}
      >
        <CheckCircleWhiteIcon />
        <Text numberOfLines={2} style={styles.label}>
          {message}
        </Text>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    alignItems: "center",
    left: 0,
    paddingHorizontal: spacing.lg,
    pointerEvents: "none",
    position: "absolute",
    right: 0,
    top: 0,
    zIndex: 9999,
  },
  pill: {
    alignItems: "center",
    backgroundColor: "#222222",
    borderRadius: radii.chip,
    boxShadow: shadows.cardCss,
    flexDirection: "row",
    gap: spacing.sm,
    maxWidth: 360,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
  },
  label: {
    color: "#FFFFFF",
    flexShrink: 1,
    fontFamily: typography.family,
    fontSize: typography.body,
    fontWeight: typography.actionWeight,
    lineHeight: typography.bodyLineHeight,
  },
});
