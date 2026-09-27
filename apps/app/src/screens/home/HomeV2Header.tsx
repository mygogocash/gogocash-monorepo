import { useContext, useEffect, useState } from "react";
import { Platform, StyleSheet, View, type LayoutChangeEvent, type ScrollView } from "react-native";
import Animated, {
  Extrapolation,
  interpolate,
  useAnimatedStyle,
  useScrollOffset,
  type AnimatedRef,
} from "react-native-reanimated";
import { StatusBar } from "expo-status-bar";
import { NavigationContext } from "expo-router/react-navigation";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { LinearGradientFill } from "@mobile/components/GradientFill";
import { SpringPressable } from "@mobile/components/SpringPressable";
import { useCopy } from "@mobile/i18n/useCopy";
import { pickThemed } from "@mobile/theme/colorPalettes";
import { elevationCss } from "@mobile/theme/elevation";
import { Text } from "@mobile/theme/AppText";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { Search } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { v2HomeHeaderGradient, v2OnHomeGreen, v2Shape, v2Space } from "@mobile/theme/v2Tokens";

import { HomeSearchTypingHint } from "./HomeSearchTypingHint";
import { resolveHomeGreetingName } from "./homeGreeting";
import { HomeV2ProfileButton } from "./HomeV2ProfileButton";
import { HomeV2QuestBadge } from "./HomeV2QuestBadge";

/** Search pill and profile button share one 44pt row (tap-target floor). */
const HEADER_ROW = 44;
const HEADER_BOTTOM = 12;
/** The pill's hairline border (styles.search) and the hint's line box (styles.searchText). */
const SEARCH_BORDER = 1;
const SEARCH_HINT_LINE = 20;

/**
 * OS text-size cap for the search pill's typing hint. The pill stays one 44dp
 * row, because the pinned header height and Home's scroll offsets are built on
 * it, so the cap is the largest multiplier at which the hint's line box still
 * fits inside the border, less 1dp for pixel rounding:
 * (44 - 2 - 1) / 20 = 2.05. Uncapped, iOS accessibility sizes (2.643 at AX
 * Extra Large) cut the bottom off the hint (device pass 2026-09-27). The hint
 * is decorative; the button keeps its full accessibility label.
 */
const SEARCH_HINT_MAX_FONT_SCALE =
  Math.floor(((HEADER_ROW - SEARCH_BORDER * 2 - 1) / SEARCH_HINT_LINE) * 100) / 100;

/** Top padding: clear the status bar, or keep a little air when there is none. */
export function homeV2HeaderPaddingTop(insetTop: number): number {
  const safeTop = Number.isFinite(insetTop) && insetTop > 0 ? insetTop : 0;
  return safeTop > 0 ? safeTop + 4 : v2Space.sm;
}

/** The "Hi {name}!" row above the search row; it folds away as Home scrolls. */
export const HOME_V2_GREETING_ROW = 64;

/** The greeting row's two line boxes and the gap between them (styles below). */
const GREETING_LINE = 34;
const TAGLINE_LINE = 20;
const GREETING_GAP = 2;

/**
 * OS text-size cap for the greeting and the tagline. The row stays a fixed
 * 64dp, because the fold animation and Home's scroll offsets are built on it,
 * so the cap is the largest multiplier at which both lines still fit, less 1dp
 * per line for pixel rounding: (64 - 2 - 2) / (34 + 20) = 1.11. Uncapped, 200%
 * text cut the tagline and pushed it into the search pill (device pass
 * 2026-09-27). Both lines are decorative; the search and profile keep scaling.
 */
const GREETING_MAX_FONT_SCALE =
  Math.floor(((HOME_V2_GREETING_ROW - GREETING_GAP - 2) / (GREETING_LINE + TAGLINE_LINE)) * 100) /
  100;

/** Full (expanded) pinned-header height; Home offsets its scroll content by this. */
export function homeV2HeaderHeight(insetTop: number): number {
  return homeV2HeaderPaddingTop(insetTop) + HOME_V2_GREETING_ROW + HEADER_ROW + HEADER_BOTTOM;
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
export function HomeV2Header({
  greetingName,
  onSearch,
  scrollRef,
}: {
  greetingName?: string;
  onSearch: () => void;
  /** Home's scroll view: the greeting row folds away with the first 64dp of scroll. */
  scrollRef?: AnimatedRef<ScrollView>;
}) {
  const { colors } = useTheme();
  const tc = useCopy();
  const insets = useSafeAreaInsets();
  const stops = v2HomeHeaderGradient(colors);
  // The gradient is sized once to the EXPANDED header (width from layout):
  // a "100%" svg keeps its first size on native, and re-measuring on every
  // fold frame would re-render the header 60 times a second.
  const [width, setWidth] = useState<number | null>(null);
  const expandedHeight = homeV2HeaderHeight(insets.top);
  const focused = useHomeFocused();
  // First name only, never contact data (an email/phone username greets as "Hi!").
  const name = resolveHomeGreetingName(greetingName);
  const fold = useGreetingFold(scrollRef);
  return (
    <View
      onLayout={(event: LayoutChangeEvent) => {
        const next = event.nativeEvent.layout.width;
        setWidth((prev) => (prev === next ? prev : next));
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
      {width ? (
        <LinearGradientFill
          direction="diagonal135"
          size={{ width, height: expandedHeight }}
          stops={stops}
        />
      ) : null}
      {/* LINE-style top (owner 2026-09-27): greeting left, profile right. */}
      <Animated.View style={[styles.greetingRow, fold]} testID="home-v2-greeting-row">
        <View style={styles.greetingCopy}>
          <Text
            accessibilityRole="header"
            maxFontSizeMultiplier={GREETING_MAX_FONT_SCALE}
            numberOfLines={1}
            style={[styles.greeting, { color: v2OnHomeGreen }]}
          >
            {name ? tc("Hi {name}!").replaceAll("{name}", name) : tc("Hi!")}
          </Text>
          <Text
            maxFontSizeMultiplier={GREETING_MAX_FONT_SCALE}
            numberOfLines={1}
            style={[styles.tagline, { color: v2OnHomeGreen }]}
          >
            {tc("Every shop starts here.")}
          </Text>
        </View>
        <HomeV2ProfileButton />
      </Animated.View>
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
            maxFontSizeMultiplier={SEARCH_HINT_MAX_FONT_SCALE}
            style={[
              styles.searchText,
              // Muted grey clears 4.5:1 on the light field only a shade darker.
              { color: pickThemed(colors, "#6B6B6B", colors.muted) },
            ]}
          />
        </SpringPressable>
        <HomeV2QuestBadge />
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
  greetingRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: v2Space.sm,
    overflow: "hidden",
  },
  greetingCopy: {
    flex: 1,
    gap: GREETING_GAP,
  },
  greeting: {
    fontSize: 28,
    lineHeight: GREETING_LINE,
    fontWeight: "800",
  },
  tagline: {
    fontSize: 15,
    lineHeight: TAGLINE_LINE,
    fontWeight: "600",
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
    borderWidth: SEARCH_BORDER,
    borderRadius: v2Shape.pill,
  },
  searchText: {
    flex: 1,
    fontSize: 15,
    lineHeight: SEARCH_HINT_LINE,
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

/**
 * Folds the greeting row away over the first HOME_V2_GREETING_ROW of scroll
 * (height and opacity follow the scroll on the UI thread), leaving the search
 * row pinned. Scroll-linked, so it simply follows the finger — nothing plays
 * on its own for Reduce Motion to stop.
 */
function useGreetingFold(scrollRef?: AnimatedRef<ScrollView>) {
  const scrollY = useScrollOffset(scrollRef ?? null);
  return useAnimatedStyle(
    () => {
      const y = scrollRef ? scrollY.value : 0;
      return {
        height: interpolate(y, [0, HOME_V2_GREETING_ROW], [HOME_V2_GREETING_ROW, 0], Extrapolation.CLAMP),
        opacity: interpolate(y, [0, HOME_V2_GREETING_ROW * 0.6], [1, 0], Extrapolation.CLAMP),
      };
    },
    Platform.OS === "web" ? [scrollRef] : undefined,
  );
}
