import { memo, useCallback, useEffect, useState, type ReactNode } from "react";
import { StyleSheet, View, type LayoutChangeEvent, type StyleProp, type ViewStyle } from "react-native";
import { Image } from "expo-image";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import type { HomeFeedItem } from "@gogocash/contracts";

import { deriveCatalogTint } from "@mobile/api/catalogMapper";
import { BrandCard } from "@mobile/components/BrandCard";
import { BrandDetailLink } from "@mobile/components/BrandDetailLink";
import { BrandLogoTile, brandInitials } from "@mobile/components/BrandLogoTile";
import { LinearGradientFill, type GradientFillStop } from "@mobile/components/GradientFill";
import { SpringPressable } from "@mobile/components/SpringPressable";
import { StatusChip } from "@mobile/components/v2/StatusChip";
import { resolveListRate, shopFeatureHeroStops } from "@mobile/components/v2/shops/shopListV2Model";
import { useSessionEntrance } from "@mobile/components/v2/useSessionEntrance";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { elevationCss } from "@mobile/theme/elevation";
import { Ticket } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { timingConfig } from "@mobile/theme/reanimatedMotion";
import { getServiceTone } from "@mobile/theme/serviceColors";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Shape, v2Space, v2Surfaces } from "@mobile/theme/v2Tokens";

import {
  feedCardAccessibilityLabel,
  feedItemMeta,
  feedPromoLabel,
  feedTitleRepeatsBrand,
  type HomeFeedEntry,
} from "./homeFeedModel";
import { MORE_FEED_COPY } from "./moreFeedCopy";

/*
 * One "More from GoGoCash" card (Grab-style two-up feed, IMG_2204): a square
 * image, one promo tag built from server numbers, the brand caption, a
 * two-line title and a muted meta line. The whole card is a single
 * BrandDetailLink to `/shop/{brandId}` (source `home_feed`), so tapping it
 * never opens a partner or tracking URL.
 *
 * Brand items are not drawn here: they use Home's Top Brands card
 * (`HomeFeedBrandSlot`, the shared BrandCard "L", owner 2026-09-27).
 */

/** Logo tiles stay white in both themes (v2 spec: dark keeps white + hairline). */
const LOGO_TILE_FILL = "#FFFFFF";
const FALLBACK_LOGO = 56;
/** Entrance stagger repeats every six cards so a long page never waits. */
const ENTRANCE_STAGGER_WINDOW = 6;

/**
 * Card body height beside its square image: padding, caption, two title lines,
 * meta and gaps. The shimmer uses it so the reveal does not shift the layout.
 */
export const HOME_FEED_CARD_BODY_HEIGHT =
  v2Space.sm + 18 + v2Space.xxs + 44 + v2Space.xxs + 18 + v2Space.sm;

export type HomeFeedCardProps = {
  readonly entry: HomeFeedEntry;
  /** Bangkok-day clock for the expiry line. */
  readonly now: number;
  /** Analytics hook for the tap; navigation belongs to the link. */
  readonly onOpen: (entry: HomeFeedEntry) => void;
};

function HomeFeedCardView({ entry, now, onOpen }: HomeFeedCardProps) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const tc = useCopy();
  const { item } = entry;
  const meta = feedItemMeta(item, now, tc);
  const lifted = colors.isDark ? null : { boxShadow: elevationCss(colors, "card") };
  const frameStyle: StyleProp<ViewStyle> = [
    styles.card,
    { backgroundColor: colors.card, borderColor: surfaces.borderSubtle },
    lifted,
  ];
  const handlePress = useCallback(() => onOpen(entry), [entry, onOpen]);

  const content = (
    <>
      <FeedMedia item={item} />
      <View style={styles.body}>
        {item.brandName && !feedTitleRepeatsBrand(item) ? (
          <Text numberOfLines={1} style={[styles.brand, { color: colors.muted }]}>
            {item.brandName}
          </Text>
        ) : null}
        <Text numberOfLines={2} style={[styles.title, { color: colors.ink }]}>
          {item.title}
        </Text>
        {meta?.kind === "text" ? (
          <Text numberOfLines={1} style={[styles.meta, { color: colors.muted }]}>
            {meta.text}
          </Text>
        ) : null}
        {meta?.kind === "rate" ? (
          <Text numberOfLines={1} style={[styles.meta, { color: colors.muted }]}>
            {`${tc(MORE_FEED_COPY.cashbackUpTo)} `}
            {/* Money-adjacent figure: strong ink, never a colour. */}
            <Text style={[styles.rate, { color: surfaces.inkStrong }]}>{meta.rate}</Text>
          </Text>
        ) : null}
      </View>
    </>
  );

  return (
    <BrandDetailLink href={`/shop/${item.brandId}`} onPress={handlePress} sourceSection="home_feed">
      <SpringPressable
        accessibilityLabel={feedCardAccessibilityLabel(item, now, tc)}
        accessibilityRole="link"
        // Both boxes fill: the row stretches the pressable, and its springing
        // surface must grow too so every card is as tall as its row.
        contentStyle={styles.cell}
        pressScale={motion.scale.tilePress}
        style={styles.cell}
        testID={`home-v2-feed-card-${entry.key}`}
      >
        {entry.pageIndex === 0 ? (
          <EntranceFrame index={entry.position - 1} sessionKey={entry.key} style={frameStyle}>
            {content}
          </EntranceFrame>
        ) : (
          <FadeInFrame style={frameStyle}>{content}</FadeInFrame>
        )}
      </SpringPressable>
    </BrandDetailLink>
  );
}

/** Memoised: appending a page re-renders only the new cards. */
export const HomeFeedCard = memo(HomeFeedCardView);

type HomeFeedBrandSlotProps = HomeFeedCardProps & {
  /** Home's Top Brands card size for this grid (`brandCardGridMetrics`). */
  readonly cardWidth: number;
  readonly cardHeight: number;
};

/**
 * A brand item: Home's Top Brands card (owner 2026-09-27), the shared
 * BrandCard "L" with its favourite heart and "Cashback up to" plus the
 * catalog rate — no "off" tag. A brand without a real rate shows no rate line.
 * Same link (`/shop/{brandId}`, source `home_feed`) and tap analytics as the
 * feed card.
 */
function HomeFeedBrandSlotView({ entry, now, onOpen, cardWidth, cardHeight }: HomeFeedBrandSlotProps) {
  const tc = useCopy();
  const { item } = entry;
  const handleOpen = useCallback(() => onOpen(entry), [entry, onOpen]);
  const brand = item.brandName || item.title;
  return (
    <BrandCard
      accessibilityLabel={feedCardAccessibilityLabel(item, now, tc)}
      brand={brand}
      brandDetailSourceSection="home_feed"
      cardHeight={cardHeight}
      cardWidth={cardWidth}
      cashback={item.kind === "brand" ? resolveListRate(item.cashbackRate) : null}
      href={`/shop/${item.brandId}`}
      id={item.brandId}
      logoUri={item.logoUrl ?? undefined}
      onOpenDetail={handleOpen}
      scaleWithWidth
      size="L"
      sourceSection="home_feed"
      testID={`home-v2-feed-brand-${entry.key}`}
      tint={deriveCatalogTint(brand)}
    />
  );
}

export const HomeFeedBrandSlot = memo(HomeFeedBrandSlotView);

/** Page 1 only: the once-per-session v2 "pop" entrance. */
function EntranceFrame({
  children,
  index,
  sessionKey,
  style,
}: {
  readonly children: ReactNode;
  readonly index: number;
  readonly sessionKey: string;
  readonly style: StyleProp<ViewStyle>;
}) {
  const { style: entrance } = useSessionEntrance(
    `home:feed:${sessionKey}`,
    index % ENTRANCE_STAGGER_WINDOW,
    "pop",
  );
  return <Animated.View style={[style, entrance]}>{children}</Animated.View>;
}

/** Later pages: a plain fade, instant under Reduce Motion. */
function FadeInFrame({
  children,
  style,
}: {
  readonly children: ReactNode;
  readonly style: StyleProp<ViewStyle>;
}) {
  const reducedMotion = useReducedMotion();
  const opacity = useSharedValue(reducedMotion ? 1 : 0);
  useEffect(() => {
    opacity.value = reducedMotion ? 1 : withTiming(1, timingConfig(motion.duration.base, "out"));
  }, [opacity, reducedMotion]);
  const fade = useAnimatedStyle(() => ({ opacity: opacity.value }));
  return <Animated.View style={[style, fade]}>{children}</Animated.View>;
}

function FeedMedia({ item }: { readonly item: HomeFeedItem }) {
  const tc = useCopy();
  const [failedUri, setFailedUri] = useState<string | null>(null);
  const image = item.imageUrl && item.imageUrl !== failedUri ? item.imageUrl : null;
  const promo = feedPromoLabel(item, tc);
  return (
    <View style={styles.media}>
      {image ? (
        <Image
          cachePolicy="memory-disk"
          contentFit="cover"
          onError={() => setFailedUri(image)}
          priority="low"
          recyclingKey={item.id}
          source={{ uri: image }}
          style={styles.image}
          testID={`home-v2-feed-image-${item.kind}:${item.id}`}
        />
      ) : (
        <FeedFallbackArt item={item} />
      )}
      {promo ? (
        <View style={styles.tagSlot}>
          <FeedPromoTag label={promo} />
        </View>
      ) : null}
      {item.sponsored ? (
        <View style={styles.adSlot}>
          <StatusChip label={tc(MORE_FEED_COPY.ad)} tone="neutral" />
        </View>
      ) : null}
    </View>
  );
}

/**
 * No image: the brand's own catalog tint (never a stock photo, never a service
 * hue) with its white logo tile, the same ground ShopFeatureCard uses.
 */
function FeedFallbackArt({ item }: { readonly item: HomeFeedItem }) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const brand = item.brandName || item.title;
  const tint = deriveCatalogTint(brand);
  const [light, dark] = shopFeatureHeroStops({ brand, tint });
  const stops: ReadonlyArray<GradientFillStop> = [
    ["0", light],
    ["1", dark],
  ];
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const onLayout = (event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    if (width > 0 && height > 0 && (width !== size?.width || height !== size?.height)) {
      setSize({ width, height });
    }
  };
  return (
    <View
      onLayout={onLayout}
      style={[styles.fallback, { backgroundColor: dark }]}
      testID={`home-v2-feed-fallback-${item.kind}:${item.id}`}
    >
      {size ? <LinearGradientFill direction="diagonal135" size={size} stops={stops} /> : null}
      <View style={[styles.fallbackLogo, { borderColor: surfaces.borderSubtle }]}>
        <BrandLogoTile
          brand={brand}
          containerStyle={styles.fallbackLogoInner}
          fallbackText={brandInitials(brand)}
          fallbackTextStyle={[styles.monogram, { color: tint }]}
          source={item.logoUrl ? { uri: item.logoUrl } : null}
          sourceKey={item.logoUrl ?? undefined}
          tint={tint}
        />
      </View>
    </View>
  );
}

/*
 * 24dp promo pill, the v2 PromoTag look (deals tint, Ticket glyph in the deals
 * hue, label in ink — the deals fg on its tint is below 4.5:1 for text). Local
 * because the shared PromoTag only knows shop tags (coupon counts, Xtra).
 */
function FeedPromoTag({ label }: { readonly label: string }) {
  const { colors } = useTheme();
  const deals = getServiceTone(colors, "deals");
  return (
    <View style={[styles.tag, { backgroundColor: deals.tint }]}>
      <View
        accessibilityElementsHidden
        aria-hidden
        importantForAccessibility="no-hide-descendants"
      >
        <Ticket color={deals.fg} size={14} weight="fill" />
      </View>
      <Text numberOfLines={1} style={[styles.tagText, { color: colors.ink }]}>
        {label}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  cell: {
    flex: 1,
  },
  card: {
    flex: 1,
    borderRadius: v2Shape.card,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  media: {
    aspectRatio: 1,
    overflow: "hidden",
  },
  image: {
    width: "100%",
    height: "100%",
  },
  fallback: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  fallbackLogo: {
    width: FALLBACK_LOGO,
    height: FALLBACK_LOGO,
    borderRadius: v2Shape.logo,
    borderWidth: 1,
    backgroundColor: LOGO_TILE_FILL,
    overflow: "hidden",
  },
  fallbackLogoInner: {
    width: "100%",
    height: "100%",
    padding: 6,
    backgroundColor: LOGO_TILE_FILL,
  },
  monogram: {
    fontSize: 17,
    lineHeight: 22,
    fontWeight: "800",
  },
  tagSlot: {
    position: "absolute",
    left: v2Space.xs,
    bottom: v2Space.xs,
    maxWidth: "88%",
  },
  adSlot: {
    position: "absolute",
    top: v2Space.xs,
    right: v2Space.xs,
  },
  tag: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    height: 24,
    paddingHorizontal: v2Space.xs,
    borderRadius: v2Shape.pill,
  },
  tagText: {
    flexShrink: 1,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
  },
  body: {
    flex: 1,
    gap: v2Space.xxs,
    padding: v2Space.sm,
  },
  brand: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
  },
  title: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "700",
  },
  meta: {
    marginTop: "auto",
    fontSize: 13,
    lineHeight: 18,
  },
  rate: {
    fontWeight: "700",
  },
});
