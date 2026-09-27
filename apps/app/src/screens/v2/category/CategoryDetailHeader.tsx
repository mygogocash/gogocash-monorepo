import { useEffect, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import Animated, {
  Extrapolation,
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  type SharedValue,
} from "react-native-reanimated";

import { LinearGradientFill } from "@mobile/components/GradientFill";
import { CategoryArt } from "@mobile/components/v2/categoryArt/CategoryArt";
import { V2HeaderCircleButton } from "@mobile/components/v2/shops/SearchPillV2";
import { Text } from "@mobile/theme/AppText";
import { getCategoryTone } from "@mobile/theme/categoryColors";
import type { IconComponent } from "@mobile/theme/icons";
import { springConfig } from "@mobile/theme/reanimatedMotion";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Space, v2Surfaces } from "@mobile/theme/v2Tokens";

import {
  CATEGORY_BAND_ART,
  CATEGORY_BAND_ART_OVERLAP,
  type CategoryHeaderMetrics,
} from "./categoryV2Model";

/** Gojek depth: the band drifts at half the page's speed. */
const PARALLAX_FACTOR = 0.5;
/** The collapsed title rises this far as it fades in. */
const TITLE_RISE = 6;

/* ------------------------------------------------------------------- band */

/*
 * Category band (GoFood's food-photo hero, c2705c57), drawn from the category's
 * own tone: its tint fading into the page. Decorative — the title block below
 * names the category. Scroll-linked on the UI thread: 0.5x parallax going up,
 * a top-anchored stretch on overscroll; static under Reduce Motion.
 *
 * Category uploads are off in category chrome (founder rule,
 * CATEGORY_UPLOADS_ENABLED), so there is no photo mode here.
 */
export function CategoryBand({
  iconKey,
  metrics,
  reducedMotion,
  scrollY,
}: {
  readonly iconKey: string;
  readonly metrics: CategoryHeaderMetrics;
  readonly reducedMotion: boolean;
  readonly scrollY: SharedValue<number>;
}) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const tone = getCategoryTone(colors, iconKey);
  const height = metrics.bandHeight;

  const depth = useAnimatedStyle(
    () => {
      if (reducedMotion) return { transform: [{ translateY: 0 }, { scale: 1 }] };
      const y = scrollY.value;
      return y < 0
        ? { transform: [{ translateY: y / 2 }, { scale: 1 + -y / height }] }
        : { transform: [{ translateY: y * PARALLAX_FACTOR }, { scale: 1 }] };
    },
    Platform.OS === "web" ? [height, reducedMotion] : undefined,
  );

  return (
    <View
      accessibilityElementsHidden
      aria-hidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.band, { height }]}
      testID="category-detail-v2-band"
    >
      <Animated.View style={[styles.bandLayer, depth]}>
        <LinearGradientFill
          direction="toBottom"
          stops={[
            ["0", tone.tint],
            ["1", surfaces.page],
          ]}
        />
      </Animated.View>
    </View>
  );
}

/*
 * The category art at 120dp, sitting 12dp past the band bottom (it plays
 * GoFood's food photo). It stops short of the 40dp search circle so the circle
 * never sits on the art. Rendered AFTER the title block so it stays on
 * top of the seam. Settles 0.96 → 1 on spring.gentle once per session per
 * category; still under Reduce Motion.
 */
const settledArt = new Set<string>();
const ART_CIRCLE_CLEARANCE = 40 + v2Space.xs;

export function CategoryBandArt({
  category,
  iconKey,
  metrics,
  reducedMotion,
}: {
  readonly category: string;
  readonly iconKey: string;
  readonly metrics: CategoryHeaderMetrics;
  readonly reducedMotion: boolean;
}) {
  const key = `category-art:${category}`;
  const [animate] = useState(() => !settledArt.has(key));
  const scale = useSharedValue(animate && !reducedMotion ? 0.96 : 1);

  useEffect(() => {
    if (!animate) return;
    settledArt.add(key);
    scale.value = reducedMotion ? 1 : withSpring(1, springConfig("gentle"));
  }, [animate, key, reducedMotion, scale]);

  const settle = useAnimatedStyle(
    () => ({ transform: [{ scale: scale.value }] }),
    Platform.OS === "web" ? [] : undefined,
  );

  return (
    <Animated.View
      accessibilityElementsHidden
      aria-hidden
      importantForAccessibility="no-hide-descendants"
      style={[
        styles.art,
        { top: metrics.bandHeight + CATEGORY_BAND_ART_OVERLAP - CATEGORY_BAND_ART },
        settle,
      ]}
    >
      <CategoryArt iconKey={iconKey} size={CATEGORY_BAND_ART} />
    </Animated.View>
  );
}

/* ------------------------------------------------------ collapsing top bar */

/*
 * The one top bar (63e2fecb): two 40dp kit circles (V2HeaderCircleButton) over
 * the band — back and the search toggle — whose fills fade out (fillStyle)
 * while the card-coloured bar fades in over the collapse range; the glyphs
 * stay, and the title (17/24) with its subtitle (13/18) rises 6 → 0 into it. The bar's title repeats the page title, so it stays out
 * of the accessibility tree. All of it runs on the UI thread; Reduce Motion
 * snaps between the two states at the end of the range.
 */
export function CategoryCollapsingBar({
  backLabel,
  backIcon,
  insetTop,
  metrics,
  onBack,
  onToggleSearch,
  reducedMotion,
  scrollY,
  searchIcon,
  searchLabel,
  searchOpen,
  subtitle,
  title,
}: {
  readonly backLabel: string;
  readonly backIcon: IconComponent;
  readonly insetTop: number;
  readonly metrics: CategoryHeaderMetrics;
  readonly onBack: () => void;
  readonly onToggleSearch: () => void;
  readonly reducedMotion: boolean;
  readonly scrollY: SharedValue<number>;
  readonly searchIcon: IconComponent;
  readonly searchLabel: string;
  readonly searchOpen: boolean;
  readonly subtitle?: string;
  readonly title: string;
}) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const start = metrics.collapseStart;
  const end = metrics.collapseEnd;

  const surfaceStyle = useAnimatedStyle(
    () => ({
      opacity: reducedMotion
        ? scrollY.value >= end
          ? 1
          : 0
        : interpolate(scrollY.value, [start, end], [0, 1], Extrapolation.CLAMP),
    }),
    Platform.OS === "web" ? [end, reducedMotion, start] : undefined,
  );
  const circleStyle = useAnimatedStyle(
    () => ({
      opacity: reducedMotion
        ? scrollY.value >= end
          ? 0
          : 1
        : interpolate(scrollY.value, [start, end], [1, 0], Extrapolation.CLAMP),
    }),
    Platform.OS === "web" ? [end, reducedMotion, start] : undefined,
  );
  const titleStyle = useAnimatedStyle(
    () => {
      const shown = reducedMotion
        ? scrollY.value >= end
          ? 1
          : 0
        : interpolate(scrollY.value, [start, end], [0, 1], Extrapolation.CLAMP);
      return { opacity: shown, transform: [{ translateY: (1 - shown) * TITLE_RISE }] };
    },
    Platform.OS === "web" ? [end, reducedMotion, start] : undefined,
  );

  return (
    <View
      style={[styles.bar, { height: metrics.barHeight, paddingTop: insetTop }]}
      testID="category-detail-v2-bar"
    >
      <Animated.View
        style={[
          styles.barSurface,
          { backgroundColor: colors.card, borderBottomColor: surfaces.borderSubtle },
          surfaceStyle,
        ]}
        testID="category-detail-v2-bar-surface"
      />
      <View style={styles.barRow}>
        <V2HeaderCircleButton
          accessibilityLabel={backLabel}
          fillStyle={circleStyle}
          icon={backIcon}
          onPress={onBack}
          testID="category-detail-v2-back"
        />
        <Animated.View
          accessibilityElementsHidden
          aria-hidden
          importantForAccessibility="no-hide-descendants"
          style={[styles.barTitleBox, titleStyle]}
        >
          <Text numberOfLines={1} style={[styles.barTitle, { color: surfaces.inkStrong }]}>
            {title}
          </Text>
          {subtitle ? (
            <Text numberOfLines={1} style={[styles.barSubtitle, { color: colors.muted }]}>
              {subtitle}
            </Text>
          ) : null}
        </Animated.View>
        <V2HeaderCircleButton
          accessibilityLabel={searchLabel}
          fillStyle={circleStyle}
          icon={searchIcon}
          onPress={onToggleSearch}
          selected={searchOpen}
          testID="category-detail-v2-search-toggle"
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  band: {
    width: "100%",
  },
  bandLayer: {
    ...StyleSheet.absoluteFill,
    overflow: "hidden",
  },
  art: {
    position: "absolute",
    // Clear the right header circle (40dp) plus an 8dp gap.
    right: v2Space.gutter + ART_CIRCLE_CLEARANCE,
    width: CATEGORY_BAND_ART,
    height: CATEGORY_BAND_ART,
    pointerEvents: "none",
  },
  bar: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    zIndex: 3,
    pointerEvents: "box-none",
  },
  barSurface: {
    ...StyleSheet.absoluteFill,
    borderBottomWidth: StyleSheet.hairlineWidth,
    pointerEvents: "none",
  },
  barRow: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: v2Space.xs,
    paddingHorizontal: v2Space.gutter,
    pointerEvents: "box-none",
  },
  barTitleBox: {
    flex: 1,
    minWidth: 0,
    pointerEvents: "none",
  },
  barTitle: {
    fontSize: 17,
    lineHeight: 24,
    fontWeight: "700",
  },
  barSubtitle: {
    fontSize: 13,
    lineHeight: 18,
  },
});
