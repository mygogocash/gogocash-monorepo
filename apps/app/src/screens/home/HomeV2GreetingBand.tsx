import { useState } from "react";
import { StyleSheet, View, type LayoutChangeEvent } from "react-native";
import Animated from "react-native-reanimated";

import { LinearGradientFill } from "@mobile/components/GradientFill";
import { useSessionEntrance } from "@mobile/components/v2/useSessionEntrance";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { useTheme } from "@mobile/theme/ThemeProvider";
import {
  v2HomeGreetingBandGradient,
  v2OnHomeGreen,
  v2Space,
} from "@mobile/theme/v2Tokens";

import { HOME_V2_HEADER_TUCK } from "./HomeV2Header";

/** How far the ads carousel below rides up over the band's mint end. */
export const HOME_V2_GREETING_OVERLAP = 44;

/**
 * v2 Home greeting band (owner 2026-09-27 — members loved the legacy "Hi
 * {name}!" on the green header). It continues the pinned header's green,
 * scrolls away under it, greets the member by name ("Hi!" for guests) and
 * brightens to the legacy mint where the CMS carousel overlaps it. Copy sits
 * only on the deep stops that pass AA for white.
 */
export function HomeV2GreetingBand({ greetingName }: { greetingName?: string }) {
  const { colors } = useTheme();
  const tc = useCopy();
  const stops = v2HomeGreetingBandGradient(colors);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const { style: entrance } = useSessionEntrance("home:greeting", 0, "rise");
  const name = greetingName?.trim();
  return (
    <View
      onLayout={(event: LayoutChangeEvent) => {
        const { width, height } = event.nativeEvent.layout;
        setSize((prev) => (prev && prev.width === width && prev.height === height ? prev : { width, height }));
      }}
      style={[styles.band, { backgroundColor: stops[0]?.[1] }]}
      testID="home-v2-greeting"
    >
      {size ? <LinearGradientFill direction="toBottom" size={size} stops={stops} /> : null}
      <Animated.View style={[styles.copy, entrance]}>
        <Text
          accessibilityRole="header"
          numberOfLines={2}
          style={[styles.greeting, { color: v2OnHomeGreen }]}
        >
          {name ? tc("Hi {name}!").replaceAll("{name}", name) : tc("Hi!")}
        </Text>
        <Text numberOfLines={2} style={[styles.tagline, { color: v2OnHomeGreen }]}>
          {tc("Every shop starts here.")}
        </Text>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  band: {
    // Tuck under the pinned header's rounded bottom so no page shows between.
    marginTop: -HOME_V2_HEADER_TUCK,
    paddingTop: HOME_V2_HEADER_TUCK + v2Space.md,
    paddingBottom: HOME_V2_GREETING_OVERLAP + v2Space.md,
    paddingHorizontal: v2Space.gutter,
    overflow: "hidden",
  },
  copy: {
    gap: 2,
  },
  greeting: {
    fontSize: 28,
    lineHeight: 34,
    fontWeight: "800",
  },
  tagline: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "600",
  },
});
