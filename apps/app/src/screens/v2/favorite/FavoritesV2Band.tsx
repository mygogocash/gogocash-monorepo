import { memo, useMemo } from "react";
import { Platform, StyleSheet, View } from "react-native";
import Animated, {
  Extrapolation,
  interpolate,
  useAnimatedStyle,
  type SharedValue,
} from "react-native-reanimated";

import { LinearGradientFill, type GradientFillStop } from "@mobile/components/GradientFill";
import { V2HeaderCircleButton } from "@mobile/components/v2/shops/SearchPillV2";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import {
  ChevronLeft,
  Heart,
  ShoppingBag,
  Tag,
  Ticket,
  type IconComponent,
} from "@mobile/theme/icons";
import { getServiceTone } from "@mobile/theme/serviceColors";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Space, v2Surfaces } from "@mobile/theme/v2Tokens";

import {
  buildBandGlyphGrid,
  FAVORITES_V2_BACK_TOP,
  FAVORITES_V2_PATTERN,
  type BandGlyphKind,
} from "./favoritesV2Model";

/** Rows of glyphs kept above the band so the parallax never shows an edge. */
const OVERSCAN_ROWS = 2;
/** Tint painted above the band so an iOS pull-down never flashes a gap. */
const OVERSCROLL_FILL = 600;

const GLYPHS: Readonly<Record<BandGlyphKind, IconComponent>> = {
  heart: Heart,
  tag: Tag,
  bag: ShoppingBag,
  ticket: Ticket,
};

/*
 * GoFood's doodle band (SEEN fe2da9f5) drawn from glyphs, no raster: the
 * favorite service gradient under a brick grid of duotone Heart / Tag /
 * ShoppingBag / Ticket at 12% white (8% in dark). Purely decorative — hidden
 * from assistive tech, never a touch target. Memoised: typing in the search
 * re-renders the screen, never these ~45 glyphs.
 */
const BandGlyphPattern = memo(function BandGlyphPattern({
  width,
  height,
  opacity,
}: {
  readonly width: number;
  readonly height: number;
  readonly opacity: number;
}) {
  const glyphs = useMemo(
    () =>
      buildBandGlyphGrid({
        width,
        height: height + OVERSCAN_ROWS * FAVORITES_V2_PATTERN.pitch,
        overscanRows: 0,
      }),
    [height, width],
  );
  return (
    <View style={[styles.patternLayer, { opacity }]}>
      {glyphs.map((glyph) => {
        const Icon = GLYPHS[glyph.kind];
        return (
          <View
            key={glyph.key}
            style={[
              styles.glyph,
              {
                left: glyph.x,
                top: glyph.y,
                transform: [{ rotate: `${glyph.rotate}deg` }],
              },
            ]}
          >
            <Icon color="#FFFFFF" size={FAVORITES_V2_PATTERN.glyph} weight="duotone" />
          </View>
        );
      })}
    </View>
  );
});

export function FavoritesV2Band({
  width,
  height,
  insetTop,
  scrollY,
  backLabel,
  onBack,
}: {
  /** Band width (the screen width). */
  readonly width: number;
  /** safeTop + FAVORITES_V2_BAND_BODY. */
  readonly height: number;
  readonly insetTop: number;
  /** Page scroll offset, read on the UI thread for the 0.3× parallax. */
  readonly scrollY: SharedValue<number>;
  readonly backLabel: string;
  readonly onBack: () => void;
}) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const reducedMotion = useReducedMotion();
  const tone = getServiceTone(colors, "favorite");
  // Dark: the favorite night tint fading into the page (#46172A → #0F1110).
  const stops: ReadonlyArray<GradientFillStop> = colors.isDark
    ? [
        ["0", tone.tint],
        ["1", surfaces.page],
      ]
    : [
        ["0", tone.gradient[0]],
        ["1", tone.gradient[1]],
      ];
  const patternHeight = height + OVERSCAN_ROWS * FAVORITES_V2_PATTERN.pitch;
  const travel = patternHeight * FAVORITES_V2_PATTERN.parallax;
  const parallax = useAnimatedStyle(
    () => ({
      transform: [
        {
          translateY: reducedMotion
            ? 0
            : interpolate(
                scrollY.value,
                [0, patternHeight],
                [0, travel],
                Extrapolation.CLAMP,
              ),
        },
      ],
    }),
    Platform.OS === "web" ? [patternHeight, reducedMotion, travel] : undefined,
  );

  return (
    <View style={[styles.band, { height }]} testID="favorites-v2-band">
      <View
        accessibilityElementsHidden
        aria-hidden
        importantForAccessibility="no-hide-descendants"
        style={[styles.overscrollFill, { backgroundColor: stops[0][1] }]}
      />
      <View
        accessibilityElementsHidden
        aria-hidden
        importantForAccessibility="no-hide-descendants"
        style={styles.art}
        testID="favorites-v2-band-art"
      >
        <LinearGradientFill direction="toBottom" stops={stops} />
        <Animated.View
          style={[
            styles.patternClip,
            { top: -OVERSCAN_ROWS * FAVORITES_V2_PATTERN.pitch, height: patternHeight },
            parallax,
          ]}
        >
          {width > 0 ? (
            <BandGlyphPattern
              height={height}
              opacity={
                colors.isDark
                  ? FAVORITES_V2_PATTERN.opacityDark
                  : FAVORITES_V2_PATTERN.opacityLight
              }
              width={width}
            />
          ) : null}
        </Animated.View>
      </View>
      <View style={[styles.backRow, { top: insetTop + FAVORITES_V2_BACK_TOP }]}>
        <V2HeaderCircleButton
          accessibilityLabel={backLabel}
          icon={ChevronLeft}
          onPress={onBack}
          testID="favorites-v2-back"
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  band: {
    position: "relative",
  },
  overscrollFill: {
    position: "absolute",
    left: 0,
    right: 0,
    top: -OVERSCROLL_FILL,
    height: OVERSCROLL_FILL,
    pointerEvents: "none",
  },
  art: {
    ...StyleSheet.absoluteFill,
    overflow: "hidden",
    pointerEvents: "none",
  },
  patternClip: {
    position: "absolute",
    left: 0,
    right: 0,
  },
  patternLayer: {
    ...StyleSheet.absoluteFill,
  },
  glyph: {
    position: "absolute",
    width: FAVORITES_V2_PATTERN.glyph,
    height: FAVORITES_V2_PATTERN.glyph,
  },
  backRow: {
    position: "absolute",
    left: v2Space.gutter,
  },
});
