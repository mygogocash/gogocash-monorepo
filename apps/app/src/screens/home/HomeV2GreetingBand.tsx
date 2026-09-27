import { useState } from "react";
import { StyleSheet, View, type LayoutChangeEvent } from "react-native";

import { LinearGradientFill } from "@mobile/components/GradientFill";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2HomeGreetingBandGradient, v2Space } from "@mobile/theme/v2Tokens";

import { HOME_V2_HEADER_TUCK } from "./HomeV2Header";

/** How far the ads carousel below rides up over the band's mint end. */
export const HOME_V2_GREETING_OVERLAP = 44;

/**
 * v2 Home green band under the pinned header. The greeting itself moved INTO
 * the header (LINE-style top, owner 2026-09-27); this band keeps the green the
 * members loved as the backdrop the CMS carousel overlaps, brightening to the
 * legacy mint behind it. No copy sits on it.
 */
export function HomeV2GreetingBand() {
  const { colors } = useTheme();
  const stops = v2HomeGreetingBandGradient(colors);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      onLayout={(event: LayoutChangeEvent) => {
        const { width, height } = event.nativeEvent.layout;
        setSize((prev) => (prev && prev.width === width && prev.height === height ? prev : { width, height }));
      }}
      style={[styles.band, { backgroundColor: stops[0]?.[1] }]}
      testID="home-v2-greeting"
    >
      {size ? <LinearGradientFill direction="toBottom" size={size} stops={stops} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  band: {
    // Tuck under the pinned header's rounded bottom so no page shows between.
    marginTop: -HOME_V2_HEADER_TUCK,
    paddingTop: HOME_V2_HEADER_TUCK,
    height: HOME_V2_HEADER_TUCK + HOME_V2_GREETING_OVERLAP + v2Space.md,
    overflow: "hidden",
  },
});
