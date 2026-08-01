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
 * driver. `pointerEvents="none"` keeps it from eating the tap that started it.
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
      pointerEvents="none"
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
  },
});
