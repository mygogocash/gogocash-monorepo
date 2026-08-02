import { Animated, Dimensions, StyleSheet } from "react-native";

import type { RevealOrigin } from "@mobile/hooks/useWalletReveal";
import { useThemeColors } from "@mobile/theme/ThemeProvider";

type WalletRevealOverlayProps = {
  readonly origin: RevealOrigin | null;
  readonly progress: Animated.Value;
  readonly active: boolean;
};

/**
 * Brand-green circle that expands from the Wallet FAB to cover the screen.
 * Scale and opacity only, so the caller's Animated.timing can use the native
 * driver. `style.pointerEvents: "none"` (styles.circle below) keeps it from
 * eating the tap that started it — react-native-web 0.21 deprecates the
 * `pointerEvents` PROP in favor of the style property, and RN 0.85 supports
 * `style.pointerEvents` on both web and native.
 */
export function WalletRevealOverlay({
  origin,
  progress,
  active,
}: WalletRevealOverlayProps) {
  const colors = useThemeColors();

  if (!active || !origin) {
    return null;
  }

  const { width, height } = Dimensions.get("window");
  // Radius that guarantees coverage from any origin: the full diagonal.
  const radius = Math.ceil(Math.sqrt(width * width + height * height));

  const scale = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [0, 1],
  });

  return (
    <Animated.View
      testID="wallet-reveal-circle"
      style={[
        styles.circle,
        {
          backgroundColor: colors.primaryDark,
          width: radius * 2,
          height: radius * 2,
          borderRadius: radius,
          left: origin.x - radius,
          top: origin.y - radius,
          transform: [{ scale }],
        },
      ]}
    />
  );
}

const styles = StyleSheet.create({
  circle: {
    position: "absolute",
    zIndex: 100,
    // In style (not the deprecated prop): non-interactive on web/native so
    // the circle never eats the tap that started it.
    pointerEvents: "none",
  },
});
