import { useMemo, type ReactNode } from "react";
import { Platform, ScrollView, StyleSheet, View } from "react-native";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSequence,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import Svg, { Circle, Line } from "react-native-svg";
import type { BrandDetailSourceSection } from "@gogocash/analytics-schema";

import { useFavoriteBrands } from "@mobile/account/FavoriteBrandsProvider";
import { resolveFavoriteOfferId } from "@mobile/account/resolveFavoriteOfferId";
import { BrandDetailLink } from "@mobile/components/BrandDetailLink";
import { BrandLogoTile, brandInitials } from "@mobile/components/BrandLogoTile";
import { LinearGradientFill, type GradientFillStop } from "@mobile/components/GradientFill";
import { SpringPressable } from "@mobile/components/SpringPressable";
import { StatusChip } from "@mobile/components/v2/StatusChip";
import { useSessionEntrance } from "@mobile/components/v2/useSessionEntrance";
import { getTopBrandHref } from "@mobile/design/webDesignParity";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { elevationCss } from "@mobile/theme/elevation";
import { Heart, Ticket } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { springConfig, timingConfig } from "@mobile/theme/reanimatedMotion";
import { getServiceTone } from "@mobile/theme/serviceColors";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Shape, v2Space, v2StatusTone, v2Surfaces } from "@mobile/theme/v2Tokens";

import {
  buildShelfCornerTag,
  buildShopRowTags,
  promoTagLabel,
  resolveListRate,
  shopFeatureHeroStops,
  shopRowAccessibilityLabel,
  shopShelfAccessibilityLabel,
  type ShopListStore,
  type ShopPromoTag,
} from "./shopListV2Model";

/*
 * THE v2 brand-card source (brand-card-single-source.test.ts): the v2 shop
 * list screens render brand rows and shelf cards only through these exports.
 * Legacy keeps BrandCard (sizes "L" / "S"), untouched.
 *
 * GoFood image-left row (SEEN 51e4b1e3, c2705c57, fe2da9f5) mapped to
 * GoGoCash truth: the logo on a white tile, the catalog's own rate
 * ("Cashback up to X", strong ink — colour never goes on the figure), and only
 * real promo tags (public coupons, Grab Coupon, expiry, Xtra). No rating,
 * ETA, distance, price or "popular" claim exists for a shop, so none is drawn.
 * Every link goes through BrandDetailLink so brand_detail_opened is tracked.
 */

/** Logo tiles stay white in both themes (spec: dark keeps white + #242A28 border). */
const LOGO_TILE_FILL = "#FFFFFF";
/** Initials on the deriveCatalogTint palette (all six clear 4.5:1 with white). */
const MONOGRAM_INK = "#FFFFFF";

const ROW = {
  padV: 16,
  padH: 16,
  gap: 12,
  tile: 72,
  tileRadius: v2Shape.card,
  logoInset: 8,
  nameLine: 24,
  categoryGap: 2,
  categoryLine: 18,
  dashBlock: 17,
  dashSpace: 8,
  rateLine: 24,
  tagsGap: 8,
  tagLine: 24,
  xtraBand: 20,
} as const;

const COMPACT = {
  padV: 12,
  tile: 48,
  tileRadius: v2Shape.logo,
  logoInset: 6,
  nameLine: 22,
  rateLine: 22,
} as const;

const HEART_BOX = 44;
const HEART_GLYPH = 22;

const SHELF = {
  width: 120,
  tileHeight: 80,
  gap: 12,
  logoInsetH: 16,
  logoInsetV: 16,
} as const;

export type ShopRowV2Variant = "default" | "compact";

/**
 * Nominal row height (the row's minHeight) from the data, so a FlatList's
 * getItemLayout stays exact at the default text size. Larger dynamic type
 * grows the row past this; the row never clips.
 */
export function shopRowV2Height({
  hasCategory,
  hasRate,
  hasTags,
  variant = "default",
}: {
  readonly hasCategory: boolean;
  readonly hasRate: boolean;
  readonly hasTags: boolean;
  readonly variant?: ShopRowV2Variant;
}): number {
  if (variant === "compact") {
    const text = COMPACT.nameLine + (hasRate ? COMPACT.rateLine : 0);
    return COMPACT.padV * 2 + Math.max(COMPACT.tile, text);
  }
  const text =
    ROW.nameLine +
    (hasCategory ? ROW.categoryGap + ROW.categoryLine : 0) +
    (hasRate || hasTags ? ROW.dashBlock : 0) +
    (hasRate ? ROW.rateLine : 0) +
    (hasTags ? (hasRate ? ROW.tagsGap : 0) + ROW.tagLine : 0);
  return ROW.padV * 2 + Math.max(ROW.tile, text);
}

/** Tags drawn as chips (Xtra is drawn as the tile band instead). */
function chipTags(tags: readonly ShopPromoTag[]): ShopPromoTag[] {
  return tags.filter((tag) => tag.kind !== "xtra");
}

/** shopRowV2Height for one store, with exactly the logic ShopRowV2 renders. */
export function shopRowV2HeightFor(
  store: ShopListStore,
  couponCount = 0,
  variant: ShopRowV2Variant = "default",
): number {
  return shopRowV2Height({
    hasCategory: Boolean(store.category?.trim()),
    hasRate: resolveListRate(store.cashback) !== null,
    hasTags:
      variant === "default" && chipTags(buildShopRowTags(store, couponCount)).length > 0,
    variant,
  });
}

function hrefFor(store: ShopListStore): string {
  return store.href ?? getTopBrandHref(store.brand);
}

/* --------------------------------------------------------------- PromoTag */

/*
 * 24dp promo pill. Coupons: deals tint with a Ticket glyph in the deals hue;
 * the label stays ink (deals fg on its tint is below 4.5:1 for text). Expiry:
 * StatusChip pending. Xtra: StatusChip success.
 */
export function PromoTag({
  tag,
  testID,
}: {
  readonly tag: ShopPromoTag;
  readonly testID?: string;
}) {
  const { colors } = useTheme();
  const tc = useCopy();
  const label = promoTagLabel(tag, tc);
  if (tag.kind === "expiry") {
    return <StatusChip label={label} testID={testID} tone="pending" />;
  }
  if (tag.kind === "xtra") {
    return <StatusChip label={label} testID={testID} tone="success" />;
  }
  const deals = getServiceTone(colors, "deals");
  return (
    <View style={[styles.promoTag, { backgroundColor: deals.tint }]} testID={testID}>
      <View
        accessibilityElementsHidden
        aria-hidden
        importantForAccessibility="no-hide-descendants"
      >
        <Ticket color={deals.fg} size={14} weight="fill" />
      </View>
      <Text numberOfLines={1} style={[styles.promoTagText, { color: colors.ink }]}>
        {label}
      </Text>
    </View>
  );
}

/* -------------------------------------------------------------- logo tile */

function ShopLogoTile({
  store,
  width,
  height,
  radius,
  insetH,
  insetV,
  monogramSize,
  children,
}: {
  readonly store: ShopListStore;
  readonly width: number;
  readonly height: number;
  readonly radius: number;
  readonly insetH: number;
  readonly insetV: number;
  readonly monogramSize: "large" | "small";
  readonly children?: ReactNode;
}) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const logoUri = store.logoUri?.trim() ? store.logoUri.trim() : null;
  const fill = logoUri ? LOGO_TILE_FILL : store.tint;
  return (
    <View
      style={[
        styles.logoTile,
        {
          width,
          height,
          borderRadius: radius,
          borderColor: surfaces.borderSubtle,
          backgroundColor: fill,
        },
      ]}
    >
      <BrandLogoTile
        brand={store.brand}
        containerStyle={{
          width: "100%",
          height: "100%",
          borderRadius: radius,
          backgroundColor: fill,
          paddingHorizontal: insetH,
          paddingVertical: insetV,
        }}
        fallbackText={brandInitials(store.brand)}
        fallbackTextStyle={[
          monogramSize === "large" ? styles.monogramLarge : styles.monogramSmall,
          // A logo that fails to load falls back on the WHITE tile: initials
          // take the (dark, saturated) catalog tint there instead of white.
          { color: logoUri ? store.tint : MONOGRAM_INK },
        ]}
        source={logoUri ? { uri: logoUri } : null}
        sourceKey={logoUri ?? undefined}
        tint={store.tint}
      />
      {children}
    </View>
  );
}

function DashedHairline() {
  const { colors } = useTheme();
  return (
    <View
      accessibilityElementsHidden
      aria-hidden
      importantForAccessibility="no-hide-descendants"
      style={styles.dashBox}
    >
      {/* RN dashed single-side borders render solid on Android; svg does not. */}
      <Svg height={1} width="100%">
        <Line
          stroke={colors.border}
          strokeDasharray={[4, 3]}
          strokeWidth={1}
          x1="0"
          x2="100%"
          y1="0.5"
          y2="0.5"
        />
      </Svg>
    </View>
  );
}

/* ------------------------------------------------------------ favourites */

function ShopFavoriteHeart({
  store,
  sourceSection,
  top,
}: {
  readonly store: ShopListStore;
  readonly sourceSection: string;
  readonly top: number;
}) {
  const { colors } = useTheme();
  const tc = useCopy();
  const reducedMotion = useReducedMotion();
  const { isFavorite, toggleFavorite } = useFavoriteBrands();
  const offerId = resolveFavoriteOfferId({
    id: store.id,
    href: hrefFor(store),
    brand: store.brand,
  });
  const saved = isFavorite(offerId);
  const hue = getServiceTone(colors, "favorite").fg;
  const pop = useSharedValue(1);
  const popStyle = useAnimatedStyle(
    () => ({ transform: [{ scale: pop.value }] }),
    Platform.OS === "web" ? [] : undefined,
  );

  return (
    <SpringPressable
      accessibilityLabel={
        saved
          ? `${tc("Remove from saved brands")}: ${store.brand}`
          : `${tc("Save brand")}: ${store.brand}`
      }
      accessibilityRole="button"
      accessibilityState={{ selected: saved }}
      {...(Platform.OS === "web" ? ({ "aria-pressed": saved } as const) : null)}
      contentStyle={styles.heartBox}
      haptic="toggle"
      onPress={() => {
        // Saving is good news: the one bouncy beat. Removing never bounces.
        if (!saved && !reducedMotion) {
          pop.value = withSequence(
            withTiming(1.2, timingConfig(motion.duration.micro, "out")),
            withSpring(1, springConfig("bouncy")),
          );
        }
        toggleFavorite(offerId, { sourceSection });
      }}
      pressScale={motion.scale.tabIconPress}
      style={[styles.heart, { top }]}
      testID={`shop-row-v2-heart-${offerId}`}
    >
      <Animated.View style={popStyle}>
        <Heart
          color={hue}
          fill={saved ? hue : undefined}
          size={HEART_GLYPH}
          weight={saved ? "fill" : "bold"}
        />
      </Animated.View>
    </SpringPressable>
  );
}

/* -------------------------------------------------------------- ShopRowV2 */

export type ShopRowV2Props = {
  readonly store: ShopListStore;
  /** brand_detail_opened source, e.g. store.isXtra ? "xtra" : "explore". */
  readonly sourceSection: BrandDetailSourceSection;
  /** Public coupons for this brand (usePublicCouponCounts + couponCountFor). */
  readonly couponCount?: number;
  /** "compact" (search suggestions): tile 48, row 72, no divider, no tags. */
  readonly variant?: ShopRowV2Variant;
  /** Trailing heart, a SIBLING of the link. Pass true only for signed-in members (#432). */
  readonly showFavoriteHeart?: boolean;
  /** favorite_added / favorite_removed source; defaults to `sourceSection`. */
  readonly favoriteSourceSection?: string;
  /** Extra press work (e.g. trackSearchResultClicked); navigation still happens. */
  readonly onPress?: () => void;
  readonly testID?: string;
};

/*
 * paddingV 16 / H 16, gap 12; 72dp white logo tile (radius 16, logo contained
 * in 56) with the Xtra band pinned to its bottom; name 17/24 700, category
 * 13/18 muted, a dashed svg hairline, then one Text: "Cashback up to " muted
 * + the rate 17/24 800 strong ink (tabular-nums); up to two promo chips.
 */
export function ShopRowV2({
  store,
  sourceSection,
  couponCount = 0,
  variant = "default",
  showFavoriteHeart = false,
  favoriteSourceSection,
  onPress,
  testID,
}: ShopRowV2Props) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const tc = useCopy();
  const compact = variant === "compact";
  const rate = resolveListRate(store.cashback);
  const tags = useMemo(() => buildShopRowTags(store, couponCount), [couponCount, store]);
  const chips = compact ? [] : chipTags(tags);
  const category = store.category?.trim() ? tc(store.category.trim()) : null;
  const xtra = store.isXtra === true;
  const tagLabels = [
    ...chips.map((tag) => promoTagLabel(tag, tc)),
    ...(xtra ? [promoTagLabel({ kind: "xtra" }, tc)] : []),
  ];
  const label = shopRowAccessibilityLabel({ brand: store.brand, rate, tagLabels }, tc);
  const minHeight = shopRowV2Height({
    hasCategory: !compact && Boolean(category),
    hasRate: rate !== null,
    hasTags: chips.length > 0,
    variant,
  });
  const successTone = v2StatusTone(colors, "success");
  const tile = compact ? COMPACT.tile : ROW.tile;
  const padV = compact ? COMPACT.padV : ROW.padV;

  return (
    <View style={styles.rowShell} testID={testID ?? `shop-row-v2-${store.id ?? store.brand}`}>
      <BrandDetailLink href={hrefFor(store)} onPress={onPress} sourceSection={sourceSection}>
        <SpringPressable
          accessibilityLabel={label}
          accessibilityRole="link"
          contentStyle={[
            styles.row,
            {
              minHeight,
              paddingVertical: padV,
              paddingRight: showFavoriteHeart ? ROW.padH + HEART_BOX : ROW.padH,
            },
          ]}
          pressScale={motion.scale.press}
          style={styles.rowPress}
        >
          <ShopLogoTile
            height={tile}
            insetH={compact ? COMPACT.logoInset : ROW.logoInset}
            insetV={compact ? COMPACT.logoInset : ROW.logoInset}
            monogramSize={compact ? "small" : "large"}
            radius={compact ? COMPACT.tileRadius : ROW.tileRadius}
            store={store}
            width={tile}
          >
            {xtra && !compact ? (
              <View
                style={[styles.xtraBand, { backgroundColor: successTone.tint }]}
                testID="shop-row-v2-xtra-band"
              >
                <Text numberOfLines={1} style={[styles.xtraText, { color: successTone.fg }]}>
                  {tc("Xtra")}
                </Text>
              </View>
            ) : null}
          </ShopLogoTile>
          <View style={styles.textColumn}>
            <Text
              numberOfLines={1}
              style={[compact ? styles.nameCompact : styles.name, { color: colors.ink }]}
            >
              {store.brand}
            </Text>
            {!compact && category ? (
              <Text numberOfLines={1} style={[styles.category, { color: colors.muted }]}>
                {category}
              </Text>
            ) : null}
            {!compact && (rate || chips.length > 0) ? <DashedHairline /> : null}
            {rate ? (
              <Text
                numberOfLines={1}
                style={[styles.rateCaption, { color: colors.muted }]}
                testID="shop-row-v2-rate"
              >
                {`${tc("Cashback up to")} `}
                <Text
                  style={[
                    compact ? styles.rateValueCompact : styles.rateValue,
                    { color: surfaces.inkStrong },
                  ]}
                >
                  {rate}
                </Text>
              </Text>
            ) : null}
            {chips.length > 0 ? (
              <View style={[styles.tags, rate ? styles.tagsAfterRate : null]}>
                {chips.map((tag) => (
                  <PromoTag key={tag.kind} tag={tag} testID={`shop-row-v2-tag-${tag.kind}`} />
                ))}
              </View>
            ) : null}
          </View>
        </SpringPressable>
      </BrandDetailLink>
      {showFavoriteHeart ? (
        <ShopFavoriteHeart
          sourceSection={favoriteSourceSection ?? sourceSection}
          store={store}
          top={padV + (tile - HEART_BOX) / 2}
        />
      ) : null}
    </View>
  );
}

/* ---------------------------------------------------------- ShopShelfCard */

export type ShopShelfCardProps = {
  readonly store: ShopListStore;
  readonly sourceSection: BrandDetailSourceSection;
  readonly couponCount?: number;
  readonly onPress?: () => void;
  readonly testID?: string;
};

/*
 * Carousel card (SEEN aa661f19; ShopBack 52399892): width 120, a 120×80 white
 * logo tile (logo contained in 88×48), the name 13/18 600, "Up to {rate}"
 * 15/22 800 in strong ink, then one optional tag (coupons or Xtra) under the
 * rate — GoFood's promo line. The tag sits below the tile, never on it: a
 * 120dp tile has no free corner, and a tag there covered the logo. The label
 * never ends with "cashback", so it cannot double the row's e2e match.
 */
export function ShopShelfCard({
  store,
  sourceSection,
  couponCount = 0,
  onPress,
  testID,
}: ShopShelfCardProps) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const tc = useCopy();
  const rate = resolveListRate(store.cashback);
  const corner = buildShelfCornerTag(store, couponCount);
  const cornerLabel = corner ? promoTagLabel(corner, tc) : null;
  const label = shopShelfAccessibilityLabel(
    { brand: store.brand, rate, tagLabel: cornerLabel },
    tc,
  );

  return (
    <BrandDetailLink href={hrefFor(store)} onPress={onPress} sourceSection={sourceSection}>
      <SpringPressable
        accessibilityLabel={label}
        accessibilityRole="link"
        contentStyle={styles.shelfContent}
        pressScale={motion.scale.tilePress}
        style={styles.shelfCell}
        testID={testID ?? `shop-shelf-card-${store.id ?? store.brand}`}
      >
        <ShopLogoTile
          height={SHELF.tileHeight}
          insetH={SHELF.logoInsetH}
          insetV={SHELF.logoInsetV}
          monogramSize="large"
          radius={v2Shape.card}
          store={store}
          width={SHELF.width}
        />
        <Text numberOfLines={1} style={[styles.shelfName, { color: colors.ink }]}>
          {store.brand}
        </Text>
        {rate ? (
          <Text numberOfLines={1} style={[styles.shelfRate, { color: surfaces.inkStrong }]}>
            {tc("Up to {rate}", { rate })}
          </Text>
        ) : null}
        {corner ? (
          <View style={styles.shelfTag}>
            <PromoTag tag={corner} />
          </View>
        ) : null}
      </SpringPressable>
    </BrandDetailLink>
  );
}

/*
 * Shelf carousel: gap 12, snapToInterval 132, decelerationRate "fast", inset
 * 16. No scale or zoom effect.
 */
export function ShopShelfRail({
  stores,
  sourceSection,
  couponCounts,
  accessibilityLabel,
  testID,
}: {
  readonly stores: readonly ShopListStore[];
  /** One section for the shelf, or per store (e.g. s => s.isXtra ? "xtra" : "explore"). */
  readonly sourceSection:
    | BrandDetailSourceSection
    | ((store: ShopListStore) => BrandDetailSourceSection);
  readonly couponCounts?: ReadonlyMap<string, number> | null;
  readonly accessibilityLabel?: string;
  readonly testID?: string;
}) {
  return (
    <ScrollView
      accessibilityLabel={accessibilityLabel}
      contentContainerStyle={styles.shelfRail}
      decelerationRate="fast"
      horizontal
      showsHorizontalScrollIndicator={false}
      snapToInterval={SHELF.width + SHELF.gap}
      testID={testID}
    >
      {stores.map((store) => (
        <ShopShelfCard
          couponCount={store.id ? (couponCounts?.get(store.id) ?? 0) : 0}
          key={store.id ?? store.brand}
          sourceSection={
            typeof sourceSection === "function" ? sourceSection(store) : sourceSection
          }
          store={store}
        />
      ))}
    </ScrollView>
  );
}

/* -------------------------------------------------------- ShopFeatureCard */

const FEATURE = {
  heroHeight: 88,
  logo: 56,
  logoInset: 8,
  /** How far the logo tile hangs below the hero. */
  overlap: 28,
  pad: 12,
  gap: 12,
} as const;

export type ShopFeatureCardProps = {
  readonly store: ShopListStore;
  readonly sourceSection: BrandDetailSourceSection;
  readonly couponCount?: number;
  /** Position in its grid: the entrance stagger (never the hero colour). */
  readonly index: number;
  readonly entranceKey?: string;
  readonly testID?: string;
};

/*
 * Grab-style two-up card (SEEN GrabRewards ef598a16, GrabMart f35e1cba): a
 * colourful hero panel with one real badge (public coupons, else Grab Coupon
 * or Xtra), the white logo tile hanging off the hero's bottom edge, then the
 * name and the catalog's own rate large in strong ink. The hero is the
 * store's own catalog tint (store.tint, the monogram's ground) lifted toward
 * white → the tint (shopFeatureHeroStops): never a service hue, since each
 * service owns one, and never a position-cycled colour. No rank, popularity or
 * sales figure is drawn because none exists.
 */
export function ShopFeatureCard({
  store,
  sourceSection,
  couponCount = 0,
  index,
  entranceKey = "shop-feature",
  testID,
}: ShopFeatureCardProps) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const tc = useCopy();
  const rate = resolveListRate(store.cashback);
  const badge = buildShelfCornerTag(store, couponCount);
  const badgeLabel = badge ? promoTagLabel(badge, tc) : null;
  const label = shopShelfAccessibilityLabel({ brand: store.brand, rate, tagLabel: badgeLabel }, tc);
  const { style: entrance } = useSessionEntrance(
    `${entranceKey}:${store.id ?? store.brand}`,
    index,
    "pop",
  );
  const [heroLight, heroTint] = shopFeatureHeroStops(store);
  const heroStops: ReadonlyArray<GradientFillStop> = [
    ["0", heroLight],
    ["1", heroTint],
  ];
  const lifted = colors.isDark ? null : { boxShadow: elevationCss(colors, "card") };

  return (
    <BrandDetailLink href={hrefFor(store)} sourceSection={sourceSection}>
      <SpringPressable
        accessibilityLabel={label}
        accessibilityRole="link"
        pressScale={motion.scale.tilePress}
        style={styles.featureCell}
        testID={testID ?? `shop-feature-card-${store.id ?? store.brand}`}
      >
        <Animated.View
          style={[
            styles.featureCard,
            { backgroundColor: colors.card, borderColor: surfaces.borderSubtle },
            lifted,
            entrance,
          ]}
        >
          <View style={styles.featureHero}>
            <LinearGradientFill direction="diagonal135" stops={heroStops} />
            {/* The View hides the decoration: react-native-svg would pass these
                props straight to the web DOM. */}
            <View
              accessibilityElementsHidden
              aria-hidden
              importantForAccessibility="no-hide-descendants"
              style={styles.featureBubbles}
            >
              <Svg height="100%" width="100%">
                <Circle cx="88%" cy="12%" fill={LOGO_TILE_FILL} fillOpacity={0.18} r={34} />
                <Circle cx="64%" cy="112%" fill={LOGO_TILE_FILL} fillOpacity={0.12} r={40} />
              </Svg>
            </View>
            {badge ? (
              <View style={styles.featureBadge}>
                <PromoTag tag={badge} />
              </View>
            ) : null}
          </View>
          <View style={[styles.featureLogo, lifted]}>
            <ShopLogoTile
              height={FEATURE.logo}
              insetH={FEATURE.logoInset}
              insetV={FEATURE.logoInset}
              monogramSize="small"
              radius={v2Shape.logo}
              store={store}
              width={FEATURE.logo}
            />
          </View>
          <View style={styles.featureBody}>
            <Text numberOfLines={1} style={[styles.featureName, { color: colors.ink }]}>
              {store.brand}
            </Text>
            {rate ? (
              <>
                <Text numberOfLines={1} style={[styles.featureCaption, { color: colors.muted }]}>
                  {tc("Cashback up to")}
                </Text>
                <Text numberOfLines={1} style={[styles.featureRate, { color: surfaces.inkStrong }]}>
                  {rate}
                </Text>
              </>
            ) : null}
          </View>
        </Animated.View>
      </SpringPressable>
    </BrandDetailLink>
  );
}

/** Two cards per row; an odd last card keeps its half width. */
export function ShopFeatureGrid({
  stores,
  sourceSection,
  couponCounts,
  entranceKey,
  testID,
}: {
  readonly stores: readonly ShopListStore[];
  readonly sourceSection: BrandDetailSourceSection;
  readonly couponCounts?: ReadonlyMap<string, number> | null;
  readonly entranceKey?: string;
  readonly testID?: string;
}) {
  const rows: ShopListStore[][] = [];
  for (let i = 0; i < stores.length; i += 2) rows.push(stores.slice(i, i + 2));
  return (
    <View style={styles.featureGrid} testID={testID}>
      {rows.map((row, rowIndex) => (
        <View key={row.map((store) => store.id ?? store.brand).join("|")} style={styles.featureRow}>
          {row.map((store, column) => (
            <ShopFeatureCard
              couponCount={store.id ? (couponCounts?.get(store.id) ?? 0) : 0}
              entranceKey={entranceKey}
              index={rowIndex * 2 + column}
              key={store.id ?? store.brand}
              sourceSection={sourceSection}
              store={store}
            />
          ))}
          {row.length === 1 ? <View style={styles.featureCell} /> : null}
        </View>
      ))}
    </View>
  );
}

/** Loading placeholder with the card's real footprint. */
export const SHOP_FEATURE_CARD_HEIGHT =
  FEATURE.heroHeight + FEATURE.overlap + v2Space.xs + 22 + 18 + 28 + FEATURE.pad;

const styles = StyleSheet.create({
  rowShell: {
    position: "relative",
  },
  rowPress: {
    width: "100%",
  },
  row: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: ROW.gap,
    paddingLeft: ROW.padH,
  },
  logoTile: {
    borderWidth: 1,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
  },
  monogramLarge: {
    fontSize: 20,
    lineHeight: 26,
    fontWeight: "800",
    paddingHorizontal: 0,
  },
  monogramSmall: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "800",
    paddingHorizontal: 0,
  },
  xtraBand: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    height: ROW.xtraBand,
    alignItems: "center",
    justifyContent: "center",
  },
  xtraText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "700",
  },
  textColumn: {
    flex: 1,
    minWidth: 0,
  },
  name: {
    fontSize: 17,
    lineHeight: 24,
    fontWeight: "700",
  },
  nameCompact: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "700",
  },
  category: {
    marginTop: ROW.categoryGap,
    fontSize: 13,
    lineHeight: 18,
  },
  dashBox: {
    height: ROW.dashBlock,
    paddingVertical: ROW.dashSpace,
    justifyContent: "center",
  },
  rateCaption: {
    fontSize: 13,
    lineHeight: 18,
  },
  rateValue: {
    fontSize: 17,
    lineHeight: 24,
    fontWeight: "800",
    fontVariant: ["tabular-nums"],
  },
  rateValueCompact: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "800",
    fontVariant: ["tabular-nums"],
  },
  tags: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: ROW.tagsGap,
  },
  tagsAfterRate: {
    marginTop: ROW.tagsGap,
  },
  promoTag: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: v2Space.xxs,
    minHeight: 24,
    paddingHorizontal: v2Space.xs,
    borderRadius: v2Shape.pill,
    maxWidth: 200,
  },
  promoTagText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
    flexShrink: 1,
  },
  heart: {
    position: "absolute",
    right: v2Space.xxs,
    width: HEART_BOX,
    height: HEART_BOX,
  },
  heartBox: {
    width: HEART_BOX,
    height: HEART_BOX,
    alignItems: "center",
    justifyContent: "center",
  },
  shelfCell: {
    width: SHELF.width,
  },
  shelfContent: {
    width: SHELF.width,
    gap: v2Space.xxs,
  },
  shelfTag: {
    alignSelf: "flex-start",
    marginTop: v2Space.xxs,
    maxWidth: SHELF.width,
  },
  shelfName: {
    marginTop: v2Space.xxs,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
  },
  shelfRate: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "800",
    fontVariant: ["tabular-nums"],
  },
  shelfRail: {
    flexDirection: "row",
    gap: SHELF.gap,
    paddingHorizontal: v2Space.gutter,
  },
  featureGrid: {
    gap: FEATURE.gap,
    paddingHorizontal: v2Space.gutter,
  },
  featureRow: {
    flexDirection: "row",
    gap: FEATURE.gap,
  },
  featureCell: {
    flex: 1,
  },
  featureCard: {
    flex: 1,
    borderRadius: v2Shape.card,
    borderWidth: 1,
    overflow: "hidden",
  },
  featureHero: {
    height: FEATURE.heroHeight,
    overflow: "hidden",
  },
  featureBubbles: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    pointerEvents: "none",
  },
  featureBadge: {
    position: "absolute",
    top: v2Space.xs,
    left: v2Space.xs,
    right: v2Space.xs,
    alignItems: "flex-start",
  },
  featureLogo: {
    position: "absolute",
    top: FEATURE.heroHeight - FEATURE.overlap,
    left: FEATURE.pad,
    borderRadius: v2Shape.logo,
  },
  featureBody: {
    paddingTop: FEATURE.overlap + v2Space.xs,
    paddingHorizontal: FEATURE.pad,
    paddingBottom: FEATURE.pad,
  },
  featureName: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "700",
  },
  featureCaption: {
    fontSize: 13,
    lineHeight: 18,
  },
  featureRate: {
    fontSize: 22,
    lineHeight: 28,
    fontWeight: "800",
    fontVariant: ["tabular-nums"],
  },
});
