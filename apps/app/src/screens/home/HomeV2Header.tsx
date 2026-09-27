import { useContext, useEffect, useState } from "react";
import { StyleSheet, View, type LayoutChangeEvent } from "react-native";
import { StatusBar } from "expo-status-bar";
import { NavigationContext } from "expo-router/react-navigation";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { LinearGradientFill } from "@mobile/components/GradientFill";
import { SpringPressable } from "@mobile/components/SpringPressable";
import { useCopy } from "@mobile/i18n/useCopy";
import { pickThemed } from "@mobile/theme/colorPalettes";
import { elevationCss } from "@mobile/theme/elevation";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { Search } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { v2HomeHeaderGradient, v2Shape, v2Space } from "@mobile/theme/v2Tokens";

import { HomeSearchTypingHint } from "./HomeSearchTypingHint";
import { HomeV2ProfileButton } from "./HomeV2ProfileButton";
import { HomeV2QuestBadge } from "./HomeV2QuestBadge";

/** Search pill and profile button share one 44pt row (tap-target floor). */
const HEADER_ROW = 44;
const HEADER_BOTTOM = 12;

/** Top padding: clear the status bar, or keep a little air when there is none. */
export function homeV2HeaderPaddingTop(insetTop: number): number {
  const safeTop = Number.isFinite(insetTop) && insetTop > 0 ? insetTop : 0;
  return safeTop > 0 ? safeTop + 4 : v2Space.sm;
}

/** Full pinned-header height; Home offsets its scroll content by this. */
export function homeV2HeaderHeight(insetTop: number): number {
  return homeV2HeaderPaddingTop(insetTop) + HEADER_ROW + HEADER_BOTTOM;
}

/**
 * How far Home's scroll content tucks under the header's rounded bottom
 * corners, so the first section starts behind the curve instead of below it.
 */
export const HOME_V2_HEADER_TUCK = v2Shape.card;

/**
 * v2 Home pinned header: the search pill, the GoGoQuest badge and the profile
 * button on the legacy-loved brand green (owner 2026-09-27; v2HomeHeaderGradient,
 * white glyphs pass AA). The greeting band below continues the green and scrolls
 * away under it. Soft shadow in light, hairline in dark; white status-bar
 * glyphs only while Home is focused.
 */
export function HomeV2Header({ onSearch }: { onSearch: () => void }) {
  const { colors } = useTheme();
  const tc = useCopy();
  const insets = useSafeAreaInsets();
  const stops = v2HomeHeaderGradient(colors);
  // Sized from layout: a "100%" svg keeps its first size on native.
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const focused = useHomeFocused();
  return (
    <View
      onLayout={(event: LayoutChangeEvent) => {
        const { width, height } = event.nativeEvent.layout;
        setSize((prev) => (prev && prev.width === width && prev.height === height ? prev : { width, height }));
      }}
      style={[
        styles.header,
        {
          paddingTop: homeV2HeaderPaddingTop(insets.top),
          // The gradient's deep end underneath, so no light edge ever shows.
          backgroundColor: stops[stops.length - 1]?.[1],
          borderColor: colors.border,
          borderBottomWidth: colors.isDark ? 1 : 0,
          boxShadow: colors.isDark ? "none" : elevationCss(colors, "card"),
        },
      ]}
      testID="home-v2-header"
    >
      {/* White status-bar glyphs on the green, only while Home is in front. */}
      {focused ? <StatusBar style="light" /> : null}
      {size ? <LinearGradientFill direction="diagonal135" size={size} stops={stops} /> : null}
      <View style={styles.row}>
        <SpringPressable
          accessibilityRole="button"
          accessibilityLabel={tc(
            "Search brands, stores, products, and cashback offers",
          )}
          onPress={onSearch}
          pressScale={motion.scale.subtlePress}
          style={styles.searchBox}
          contentStyle={[
            styles.search,
            // A white pill on the green header (the legacy header's search look).
            { backgroundColor: colors.card, borderColor: colors.card },
          ]}
        >
          <Search size={20} color={colors.muted} weight="bold" />
          <HomeSearchTypingHint
            style={[
              styles.searchText,
              // Muted grey clears 4.5:1 on the light field only a shade darker.
              { color: pickThemed(colors, "#6B6B6B", colors.muted) },
            ]}
          />
        </SpringPressable>
        <HomeV2QuestBadge />
        <HomeV2ProfileButton />
      </View>
    </View>
  );
}
const styles = StyleSheet.create({
  header: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    zIndex: 10,
    paddingHorizontal: v2Space.gutter,
    paddingBottom: HEADER_BOTTOM,
    borderBottomLeftRadius: v2Shape.card,
    borderBottomRightRadius: v2Shape.card,
    overflow: "hidden",
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: v2Space.sm,
  },
  searchBox: {
    flex: 1,
  },
  search: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    height: HEADER_ROW,
    paddingLeft: 14,
    paddingRight: v2Space.md,
    borderWidth: 1,
    borderRadius: v2Shape.pill,
  },
  searchText: {
    flex: 1,
    fontSize: 15,
    lineHeight: 20,
  },
});

/** Whether the Home screen is the focused route (true outside navigation, e.g. tests). */
function useHomeFocused(): boolean {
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
  return focused;
}
