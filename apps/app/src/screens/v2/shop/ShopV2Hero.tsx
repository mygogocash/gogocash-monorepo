import { Image as ExpoImage } from "expo-image";
import { Platform, StyleSheet, View } from "react-native";
import Animated, { useAnimatedStyle, type SharedValue } from "react-native-reanimated";
import Svg, { Circle } from "react-native-svg";

import { deriveCatalogTint } from "@mobile/api/catalogMapper";
import { BrandLogoTile } from "@mobile/components/BrandLogoTile";
import { LinearGradientFill } from "@mobile/components/GradientFill";
import { Text } from "@mobile/theme/AppText";
import { elevationCss } from "@mobile/theme/elevation";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { getServiceTone } from "@mobile/theme/serviceColors";
import { v2HeroGradient, v2Shape, v2Surfaces } from "@mobile/theme/v2Tokens";

import {
  SHOP_V2_CARD_OVERLAP,
  SHOP_V2_HERO_LOGO_TILE,
  shopV2TransparentOf,
  type ShopV2HeroMode,
} from "./shopDetailV2Model";

/** Gojek-style depth: the hero drifts at half the page's speed. */
const PARALLAX_FACTOR = 0.5;
/** Bottom fade into the dark page so the sheet seam is not a hard cut. */
const DARK_SEAM = 64;
/** Logo inset inside the 96dp tile. */
const TILE_INSET = 16;

/*
 * Hero, two modes:
 * - photo: the merchant's banner, cover-fit, with a top scrim for the status bar.
 * - band (no banner, a failed one, or a logo-shaped one): a gradient in the shop
 *   service hue with soft white circles and the brand's logo on a large white
 *   tile, centred in the visible band. The hue is the page's service tone —
 *   decoration, never a brand-colour claim — and `logoBackground` /
 *   deriveCatalogTint never paint the band (research finding).
 * Decorative: the brand name lives in the identity sheet, so the whole hero is
 * hidden from assistive tech (on the wrapping View, never on svg elements).
 *
 * Scroll-linked on the UI thread: 0.5x parallax going up, a top-anchored
 * stretch on overscroll. The logo tile only translates (it keeps its size and
 * stays centred in the stretched band). Reduce Motion: static.
 */
export function ShopV2Hero({
  bannerUri,
  brand,
  height,
  logoText,
  logoUri,
  mode,
  onBannerError,
  onBannerLoad,
  reducedMotion,
  scrollY,
  topInset,
}: {
  readonly bannerUri: string | undefined;
  readonly brand: string;
  readonly height: number;
  readonly logoText: string;
  readonly logoUri: string | undefined;
  readonly mode: ShopV2HeroMode;
  readonly onBannerError: () => void;
  /** The loaded banner's intrinsic size, so a logo-shaped fallback can drop to the band. */
  readonly onBannerLoad?: (width: number | undefined, height: number | undefined) => void;
  readonly reducedMotion: boolean;
  readonly scrollY: SharedValue<number>;
  readonly topInset: number;
}) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const tone = getServiceTone(colors, "shop");
  const bandStops = colors.isDark
    ? v2HeroGradient(colors)
    : ([
        ["0", tone.gradient[0]],
        ["1", tone.gradient[1]],
      ] as const);
  const bubbleOpacity = colors.isDark ? 0.06 : 0.16;
  // Centre the tile in the band the sheet leaves visible below the status bar.
  const visibleBand = height - topInset - SHOP_V2_CARD_OVERLAP;
  const tileTop = topInset + Math.max(8, (visibleBand - SHOP_V2_HERO_LOGO_TILE) / 2);
  const logo = logoUri?.trim() ? logoUri.trim() : null;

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
  // Parallax (y * 0.5) and "stay centred while stretched" (y / 2) are the same
  // offset, so the tile needs a single translate and never scales.
  const tileDepth = useAnimatedStyle(
    () => ({ transform: [{ translateY: reducedMotion ? 0 : scrollY.value * PARALLAX_FACTOR }] }),
    Platform.OS === "web" ? [reducedMotion] : undefined,
  );

  return (
    <View
      accessibilityElementsHidden
      aria-hidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.hero, { height }]}
      testID={mode === "photo" ? "shop-detail-v2-hero-photo" : "shop-detail-v2-hero-band"}
    >
      <Animated.View style={[styles.layer, depth]}>
        {/* The band is the base in both modes: it shows while a photo loads. */}
        <LinearGradientFill direction="diagonal135" stops={bandStops} />
        {mode === "photo" && bannerUri ? (
          <>
            <ExpoImage
              cachePolicy="memory-disk"
              contentFit="cover"
              onError={onBannerError}
              onLoad={(event) => onBannerLoad?.(event?.source?.width, event?.source?.height)}
              recyclingKey={bannerUri}
              source={{ uri: bannerUri }}
              style={styles.fill}
              transition={200}
            />
            {/* Status-bar legibility over any photo. */}
            <View style={[styles.topScrim, { height: topInset + 56 }]}>
              <LinearGradientFill
                direction="toBottom"
                stops={[
                  ["0", "rgba(0, 0, 0, 0.32)"],
                  ["1", "rgba(0, 0, 0, 0)"],
                ]}
              />
            </View>
            {colors.isDark ? (
              <View style={styles.bottomSeam}>
                <LinearGradientFill
                  direction="toBottom"
                  // Both stops derive from the page token, so the seam
                  // follows it through any retune.
                  stops={[
                    ["0", shopV2TransparentOf(surfaces.page)],
                    ["1", surfaces.page],
                  ]}
                />
              </View>
            ) : null}
          </>
        ) : (
          <View style={styles.bubbles}>
            <Svg height="100%" width="100%">
              <Circle cx="88%" cy="20%" fill={colors.white} fillOpacity={bubbleOpacity} r={64} />
              <Circle cx="6%" cy="96%" fill={colors.white} fillOpacity={bubbleOpacity * 0.75} r={84} />
              <Circle cx="70%" cy="92%" fill={colors.white} fillOpacity={bubbleOpacity} r={22} />
            </Svg>
          </View>
        )}
      </Animated.View>
      {mode === "band" ? (
        <Animated.View style={[styles.tileRow, { top: tileTop }, tileDepth]}>
          <View
            style={[
              styles.tile,
              {
                backgroundColor: colors.white,
                borderColor: surfaces.borderSubtle,
                boxShadow: colors.isDark ? "none" : elevationCss(colors, "raised"),
              },
            ]}
            testID="shop-detail-v2-logo-plate"
          >
            {logo ? (
              <BrandLogoTile
                brand={brand}
                containerStyle={[styles.tileLogo, { backgroundColor: colors.white }]}
                fallbackText={logoText}
                // A logo that fails falls back on the WHITE tile, so the
                // initials take the saturated catalog tint instead of white.
                fallbackTextStyle={[styles.monogram, { color: deriveCatalogTint(brand) }]}
                source={{ uri: logo }}
                sourceKey={logo}
                tint={colors.white}
              />
            ) : (
              <Text
                numberOfLines={1}
                style={[styles.monogram, { color: deriveCatalogTint(brand) }]}
                testID="shop-detail-v2-logo-monogram"
              >
                {logoText}
              </Text>
            )}
          </View>
        </Animated.View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  hero: {
    width: "100%",
  },
  layer: {
    ...StyleSheet.absoluteFill,
    overflow: "hidden",
  },
  fill: {
    width: "100%",
    height: "100%",
  },
  topScrim: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
  },
  bottomSeam: {
    position: "absolute",
    bottom: 0,
    left: 0,
    right: 0,
    height: DARK_SEAM,
  },
  bubbles: {
    ...StyleSheet.absoluteFill,
  },
  tileRow: {
    position: "absolute",
    left: 0,
    right: 0,
    alignItems: "center",
  },
  tile: {
    width: SHOP_V2_HERO_LOGO_TILE,
    height: SHOP_V2_HERO_LOGO_TILE,
    borderRadius: v2Shape.sheet,
    borderWidth: 1,
    padding: TILE_INSET,
    alignItems: "center",
    justifyContent: "center",
  },
  tileLogo: {
    width: "100%",
    height: "100%",
    borderRadius: v2Shape.logo,
  },
  monogram: {
    fontSize: 28,
    lineHeight: 34,
    fontWeight: "800",
    textAlign: "center",
    paddingHorizontal: 0,
  },
});
