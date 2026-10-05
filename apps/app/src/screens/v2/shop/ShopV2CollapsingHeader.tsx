import { Platform, StyleSheet, View } from "react-native";
import Animated, {
  Extrapolation,
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withSequence,
  withSpring,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";

import { useFavoriteBrands } from "@mobile/account/FavoriteBrandsProvider";
import { deriveCatalogTint } from "@mobile/api/catalogMapper";
import { BrandLogoTile } from "@mobile/components/BrandLogoTile";
import { SpringPressable } from "@mobile/components/SpringPressable";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { ChevronLeft, Heart } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { springConfig, timingConfig } from "@mobile/theme/reanimatedMotion";
import { TAP_TARGET_HIT_SLOP } from "@mobile/theme/tapTarget";
import { v2Shape, v2Surfaces } from "@mobile/theme/v2Tokens";

import {
  SHOP_V2_HEADER_BAR,
  SHOP_V2_HEADER_LOGO,
  type ShopV2HeaderThresholds,
} from "./shopDetailV2Model";

const CIRCLE = 40;

/*
 * Compact title bar over the hero (Gojek store pattern): transparent while the
 * hero shows, then the card surface fades in and the brand's small logo tile
 * plus its name rise as the sheet's own name slides beneath it (GoFood's
 * collapsed restaurant bar). All of it runs on the UI thread from the
 * page's scroll offset. Owner, 2026-10-03: a back button sits top-left (this
 * supersedes #1090, which left the dock and the OS gesture as the only exits);
 * the favourite heart sits top-right, for signed-in members only (#432).
 *
 * The title repeats the sheet's name, so it stays out of the accessibility tree.
 * The back button and the heart keep their 40dp circles. Reduce Motion: the bar snaps between its
 * two states.
 */
export function ShopV2CollapsingHeader({
  brand,
  logoText,
  logoUri,
  onBack,
  showFavorite,
  shopId,
  reducedMotion,
  scrollY,
  thresholds,
  topInset,
}: {
  readonly brand: string;
  readonly logoText: string;
  readonly logoUri: string | undefined;
  /** Back to the previous page; Home when there is no history. */
  readonly onBack: () => void;
  readonly showFavorite: boolean;
  readonly shopId: string;
  readonly reducedMotion: boolean;
  readonly scrollY: SharedValue<number>;
  readonly thresholds: ShopV2HeaderThresholds;
  readonly topInset: number;
}) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const logo = logoUri?.trim() ? logoUri.trim() : null;
  const [surfaceStart, surfaceEnd] = thresholds.surface;
  const [titleStart, titleEnd] = thresholds.title;

  const surfaceStyle = useAnimatedStyle(
    () => ({
      opacity: reducedMotion
        ? scrollY.value >= surfaceEnd
          ? 1
          : 0
        : interpolate(scrollY.value, [surfaceStart, surfaceEnd], [0, 1], Extrapolation.CLAMP),
    }),
    Platform.OS === "web" ? [reducedMotion, surfaceStart, surfaceEnd] : undefined,
  );
  const circleStyle = useAnimatedStyle(
    () => ({
      opacity: reducedMotion
        ? scrollY.value >= surfaceEnd
          ? 0
          : 1
        : interpolate(scrollY.value, [surfaceStart, surfaceEnd], [1, 0], Extrapolation.CLAMP),
    }),
    Platform.OS === "web" ? [reducedMotion, surfaceStart, surfaceEnd] : undefined,
  );
  const titleStyle = useAnimatedStyle(
    () => {
      const shown = reducedMotion
        ? scrollY.value >= titleEnd
          ? 1
          : 0
        : interpolate(scrollY.value, [titleStart, titleEnd], [0, 1], Extrapolation.CLAMP);
      return { opacity: shown, transform: [{ translateY: (1 - shown) * 6 }] };
    },
    Platform.OS === "web" ? [reducedMotion, titleStart, titleEnd] : undefined,
  );

  return (
    <View
      style={[styles.bar, { height: topInset + SHOP_V2_HEADER_BAR, paddingTop: topInset }]}
      testID="shop-detail-v2-header"
    >
      <Animated.View
        style={[
          styles.surface,
          { backgroundColor: colors.card, borderBottomColor: surfaces.borderSubtle },
          surfaceStyle,
        ]}
      />
      <View style={styles.row}>
        <View style={styles.side}>
          <BackButton circleStyle={circleStyle} onBack={onBack} />
        </View>
        <Animated.View
          accessibilityElementsHidden
          aria-hidden
          importantForAccessibility="no-hide-descendants"
          style={[styles.titleWrap, titleStyle]}
          testID="shop-detail-v2-header-title"
        >
          <View
            style={[
              styles.logo,
              { backgroundColor: colors.white, borderColor: surfaces.borderSubtle },
            ]}
          >
            {logo ? (
              <BrandLogoTile
                brand={brand}
                containerStyle={[styles.logoInner, { backgroundColor: colors.white }]}
                fallbackText={logoText}
                fallbackTextStyle={[styles.logoMonogram, { color: deriveCatalogTint(brand) }]}
                source={{ uri: logo }}
                sourceKey={logo}
                tint={colors.white}
              />
            ) : (
              <Text
                numberOfLines={1}
                style={[styles.logoMonogram, { color: deriveCatalogTint(brand) }]}
              >
                {logoText}
              </Text>
            )}
          </View>
          <Text numberOfLines={1} style={[styles.title, { color: surfaces.inkStrong }]}>
            {brand}
          </Text>
        </Animated.View>
        <View style={styles.side}>
          {showFavorite ? (
            <FavoriteHeart brand={brand} circleStyle={circleStyle} reducedMotion={reducedMotion} shopId={shopId} />
          ) : null}
        </View>
      </View>
    </View>
  );
}

/** Owner, 2026-10-03: back to the previous page, on the same circle as the heart. */
function BackButton({
  circleStyle,
  onBack,
}: {
  readonly circleStyle: ReturnType<typeof useAnimatedStyle>;
  readonly onBack: () => void;
}) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const tc = useCopy();

  return (
    <SpringPressable
      accessibilityLabel={tc("Back")}
      accessibilityRole="button"
      hitSlop={TAP_TARGET_HIT_SLOP}
      onPress={onBack}
      contentStyle={styles.circle}
      testID="shop-detail-v2-back"
    >
      <Animated.View
        style={[
          styles.circleFill,
          { backgroundColor: colors.card, borderColor: surfaces.borderSubtle },
          circleStyle,
        ]}
      />
      <ChevronLeft color={surfaces.inkStrong} size={22} />
    </SpringPressable>
  );
}

function FavoriteHeart({
  brand,
  circleStyle,
  reducedMotion,
  shopId,
}: {
  readonly brand: string;
  readonly circleStyle: ReturnType<typeof useAnimatedStyle>;
  readonly reducedMotion: boolean;
  readonly shopId: string;
}) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const tc = useCopy();
  const { isFavorite, toggleFavorite } = useFavoriteBrands();
  const favorited = isFavorite(shopId);
  const pop = useSharedValue(1);
  const popStyle = useAnimatedStyle(() => ({ transform: [{ scale: pop.value }] }));

  return (
    <SpringPressable
      accessibilityLabel={
        favorited
          ? `${tc("Remove from saved brands")}: ${brand}`
          : `${tc("Save brand")}: ${brand}`
      }
      accessibilityRole="button"
      accessibilityState={{ selected: favorited }}
      haptic="toggle"
      hitSlop={TAP_TARGET_HIT_SLOP}
      onPress={() => {
        // Saving is good news, so it earns the one bouncy beat.
        if (!favorited && !reducedMotion) {
          pop.value = withSequence(
            withTiming(1.2, timingConfig(motion.duration.micro, "out")),
            withSpring(1, springConfig("bouncy")),
          );
        }
        toggleFavorite(shopId, { sourceSection: "shop_detail" });
      }}
      contentStyle={styles.circle}
      testID="shop-detail-v2-favorite"
    >
      <Animated.View
        style={[
          styles.circleFill,
          { backgroundColor: colors.card, borderColor: surfaces.borderSubtle },
          circleStyle,
        ]}
      />
      <Animated.View style={popStyle}>
        <Heart
          color={favorited ? colors.primary : surfaces.inkStrong}
          fill={favorited ? colors.primary : undefined}
          size={22}
          weight={favorited ? "fill" : undefined}
        />
      </Animated.View>
    </SpringPressable>
  );
}

const styles = StyleSheet.create({
  bar: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    pointerEvents: "box-none",
  },
  surface: {
    ...StyleSheet.absoluteFill,
    borderBottomWidth: StyleSheet.hairlineWidth,
    pointerEvents: "none",
  },
  row: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    gap: 8,
    pointerEvents: "box-none",
  },
  side: {
    width: CIRCLE,
    alignItems: "center",
    pointerEvents: "box-none",
  },
  titleWrap: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    pointerEvents: "none",
  },
  logo: {
    width: SHOP_V2_HEADER_LOGO,
    height: SHOP_V2_HEADER_LOGO,
    borderRadius: 8,
    borderWidth: 1,
    padding: 3,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  logoInner: {
    width: "100%",
    height: "100%",
    borderRadius: 5,
  },
  logoMonogram: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "800",
    paddingHorizontal: 0,
    textAlign: "center",
  },
  title: {
    flexShrink: 1,
    fontSize: 17,
    lineHeight: 24,
    fontWeight: "700",
  },
  circle: {
    width: CIRCLE,
    height: CIRCLE,
    borderRadius: v2Shape.pill,
    alignItems: "center",
    justifyContent: "center",
  },
  circleFill: {
    ...StyleSheet.absoluteFill,
    borderRadius: v2Shape.pill,
    borderWidth: 1,
  },
});
