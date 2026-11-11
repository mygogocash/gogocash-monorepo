import { Image } from "expo-image";
import { useRouter } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { memo, useCallback, useState } from "react";
import {
  Platform,
  StyleSheet,
  View,
  useWindowDimensions,
  type LayoutChangeEvent,
} from "react-native";
import { RefreshControl } from "@mobile/components/RefreshControl";
import Animated, {
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useSharedValue,
  type SharedValue,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  opaqueHexContrast,
  resolveFlashSaleAppearance,
  type FlashSaleItem,
  type FlashSalePresentation,
} from "@gogocash/contracts";

import { trackClientEvent } from "@mobile/analytics/bus";
import { deriveCatalogTint } from "@mobile/api/catalogMapper";
import { BrandCard } from "@mobile/components/BrandCard";
import { BrandDetailLink } from "@mobile/components/BrandDetailLink";
import { BrandLogoTile, brandInitials } from "@mobile/components/BrandLogoTile";
import { LinearGradientFill, type GradientFillStop } from "@mobile/components/GradientFill";
import { SpringPressable } from "@mobile/components/SpringPressable";
import {
  BRAND_CARD_GRID_GAP,
  brandCardGridMetrics,
  pairGridRows,
} from "@mobile/components/v2/brandCardGrid";
import { ShimmerBlock } from "@mobile/components/v2/ShimmerBlock";
import { SurfaceCard } from "@mobile/components/v2/SurfaceCard";
import { V2HeaderCircleButton } from "@mobile/components/v2/shops/SearchPillV2";
import {
  ShopListEmpty,
  ShopListErrorCard,
  ShopSkeletonGroup,
} from "@mobile/components/v2/shops/ShopListStates";
import { useSessionEntrance } from "@mobile/components/v2/useSessionEntrance";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { useLocale } from "@mobile/i18n/LocaleProvider";
import { useCopy } from "@mobile/i18n/useCopy";
import { useOpenCustomerV2Link } from "@mobile/navigation/useOpenCustomerV2Link";
import { FlashSaleCountdown, useFlashSaleRemainingMs } from "@mobile/screens/home/flashSale/FlashSaleCountdown";
import { FLASH_SALE_COPY } from "@mobile/screens/home/flashSale/flashSaleCopy";
import {
  flashSaleBrandAccessibilityLabel,
  flashSaleBrandRate,
  flashSaleClaimedPct,
  flashSaleItemAccessibilityLabel,
  flashSaleItemHref,
  flashSalePromise,
  formatFlashSaleDuration,
  formatFlashSalePromoValue,
  formatFlashSaleStart,
} from "@mobile/screens/home/flashSale/flashSaleModel";
import { FlashSaleLightningGlyph } from "@mobile/screens/home/flashSale/HomeV2FlashSaleBar";
import { useFlashSale, type UseFlashSaleResult } from "@mobile/screens/home/flashSale/useFlashSale";
import { Text } from "@mobile/theme/AppText";
import { elevationCss } from "@mobile/theme/elevation";
import { ChevronLeft, Ticket, WifiOff } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { getServiceTone } from "@mobile/theme/serviceColors";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Shape, v2Space, v2Surfaces } from "@mobile/theme/v2Tokens";

import {
  flashSaleBarTitleProgress,
  resolveFlashSaleBarTitleRange,
} from "./flashSaleTopBarModel";

/** Where "See all promotions" and a missing sale send the member. */
export const FLASH_SALE_PROMOTIONS_HREF = "/coupons";
const BACK_FALLBACK = "/";
const CONTENT_MAX_WIDTH = 720;
const LOGO = 56;
/** The pinned top bar under the status bar: a 40dp kit circle (44dp with its slop) plus air. */
const TOP_BAR_HEIGHT = 56;
/** How far the bar's page name rises into place as it fades in (the v2 collapsing-title rise). */
const BAR_TITLE_RISE = 6;

/*
 * /flash-sale (plan D10, owner reference IMG_2203): the page the Home bar
 * opens. A deals-tinted hero with the campaign title, the live server-clock
 * countdown and the promise; then up to 12 items, two per row. Each item
 * opens `/shop/{brandId}` through BrandDetailLink (source `flash_sale`) —
 * nothing here opens a tracking URL. Brand items are Home's Top Brands card
 * (the shared BrandCard "L", owner 2026-09-27); coupons keep a coupon card.
 *
 * The back button sits in a top bar pinned under the status bar; the hero
 * (countdown included) and the grid scroll beneath it. The bar's page name
 * stays hidden while the hero title shows and comes in as that title scrolls
 * under the bar (owner 2026-09-27: no duplicate "Flash Sale" title).
 *
 * Product truth: values, the window and the optional claimed share are the
 * server's. `none` is an honest empty state with no teaser; a sale that ends
 * while the page is open says so and drops its items.
 *
 * Public: no sign-in. Offline with a cached response shows it, marked stale.
 */
export function FlashSaleScreenV2() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const sale = useFlashSale();
  const appearance = resolveFlashSaleAppearance(
    sale.view.kind === "none" ? null : sale.view.campaign.appearance,
    colors.isDark,
  );
  const [pulling, setPulling] = useState(false);
  const reducedMotion = useReducedMotion();
  const scrollY = useSharedValue(0);
  const onScroll = useAnimatedScrollHandler({
    onScroll: (event) => {
      scrollY.value = event.contentOffset.y;
    },
  });
  // The hero title's bottom edge in the scroll content, once laid out. The
  // hero is the content's first child and its body starts at the hero's top,
  // so the title row's frame in the body is its frame in the content.
  const [heroTitleBottom, setHeroTitleBottom] = useState<number | null>(null);
  const onHeroTitleLayout = useCallback((event: LayoutChangeEvent) => {
    const { y, height } = event.nativeEvent.layout;
    if (!(height > 0)) return;
    const bottom = y + height;
    setHeroTitleBottom((current) => (current === bottom ? current : bottom));
  }, []);

  const onBack = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace(BACK_FALLBACK as never);
  }, [router]);

  const onPull = useCallback(async () => {
    setPulling(true);
    try {
      await sale.refetch();
    } finally {
      setPulling(false);
    }
  }, [sale]);

  return (
    <View style={[styles.screen, { backgroundColor: surfaces.page }]} testID="flash-sale-v2-screen">
      <FlashSaleTopBar
        appearance={appearance}
        insetTop={insets.top}
        onBack={onBack}
        reducedMotion={reducedMotion}
        scrollY={scrollY}
        titleRange={resolveFlashSaleBarTitleRange(heroTitleBottom)}
      />
      <Animated.ScrollView
        contentContainerStyle={{ paddingBottom: insets.bottom + v2Space.module }}
        onScroll={onScroll}
        refreshControl={<RefreshControl onRefresh={onPull} refreshing={pulling} />}
        scrollEventThrottle={16}
        showsVerticalScrollIndicator={false}
        style={styles.scroll}
        testID="flash-sale-v2-scroll"
      >
        <FlashSaleHero onTitleLayout={onHeroTitleLayout} sale={sale} />
        <View style={styles.column}>
          {sale.stale ? <StaleNotice /> : null}
          <FlashSaleBody sale={sale} />
        </View>
      </Animated.ScrollView>
    </View>
  );
}

/* ------------------------------------------------------------- top bar */

/*
 * The back button is always there. The page name repeats the hero title, so
 * it stays hidden until that title scrolls under the bar, then fades and rises
 * in on the UI thread from the page's scroll offset; scrolling back hides it
 * again. Reduce Motion switches it at the threshold. The hero title stays the
 * page's one header: the bar's copy never joins the accessibility tree.
 */
function FlashSaleTopBar({
  appearance,
  insetTop,
  onBack,
  reducedMotion,
  scrollY,
  titleRange,
}: {
  readonly appearance: FlashSalePresentation;
  readonly insetTop: number;
  readonly onBack: () => void;
  readonly reducedMotion: boolean;
  readonly scrollY: SharedValue<number>;
  readonly titleRange: readonly [start: number, end: number];
}) {
  const tc = useCopy();
  const [titleStart, titleEnd] = titleRange;
  const titleStyle = useAnimatedStyle(
    () => {
      const shown = flashSaleBarTitleProgress(scrollY.value, titleStart, titleEnd, reducedMotion);
      return { opacity: shown, transform: [{ translateY: (1 - shown) * BAR_TITLE_RISE }] };
    },
    Platform.OS === "web" ? [reducedMotion, titleStart, titleEnd] : undefined,
  );
  return (
    <View
      style={[styles.topBar, { paddingTop: insetTop, backgroundColor: appearance.background }]}
      testID="flash-sale-v2-top-bar"
    >
      <StatusBar style={opaqueHexContrast("#FFFFFF", appearance.background) > opaqueHexContrast("#000000", appearance.background) ? "light" : "dark"} />
      <View style={[styles.column, styles.topBarRow]}>
        <V2HeaderCircleButton
          accessibilityLabel={tc(FLASH_SALE_COPY.back)}
          icon={ChevronLeft}
          onPress={onBack}
          testID="flash-sale-v2-back"
        />
        {/* The hero title is the page header; this repeats the page name. */}
        <Animated.View
          accessibilityElementsHidden
          aria-hidden
          importantForAccessibility="no-hide-descendants"
          style={[styles.topBarTitleBox, titleStyle]}
          testID="flash-sale-v2-bar-title"
        >
          <Text numberOfLines={1} style={[styles.topBarTitle, { color: appearance.text }]}>
            {tc(FLASH_SALE_COPY.barTitle)}
          </Text>
        </Animated.View>
      </View>
    </View>
  );
}

/* ------------------------------------------------------------------ hero */

function FlashSaleHero({
  sale,
  onTitleLayout,
}: {
  readonly sale: UseFlashSaleResult;
  /** Reports the title row's frame, which sets when the bar's page name comes in. */
  readonly onTitleLayout: (event: LayoutChangeEvent) => void;
}) {
  const tc = useCopy();
  const { locale } = useLocale();
  const { colors } = useTheme();
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const onLayout = useCallback((event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    setSize((current) =>
      current && current.width === width && current.height === height ? current : { width, height },
    );
  }, []);
  const { view, offsetMs, active } = sale;
  const campaign = view.kind === "none" ? null : view.campaign;
  const appearance = resolveFlashSaleAppearance(campaign?.appearance, colors.isDark);
  const live = view.kind === "live";
  const minuteRemainingMs = useFlashSaleRemainingMs(
    live ? view.endsAtMs : null,
    offsetMs,
    "minute",
    !active,
  );
  // Upcoming: re-render each minute so "Starts tomorrow at …" becomes "Starts
  // at …" once local midnight passes while the page stays open.
  useFlashSaleRemainingMs(
    view.kind === "upcoming" ? view.startsAtMs : null,
    offsetMs,
    "minute",
    !active,
  );
  const serverNowMs = Date.now() + offsetMs;
  const stops: ReadonlyArray<GradientFillStop> = [
    ["0", appearance.background],
    ["1", appearance.backgroundEnd],
  ];

  return (
    <View style={[styles.hero, { backgroundColor: appearance.background }]} testID="flash-sale-v2-hero">
      <View
        accessibilityElementsHidden
        aria-hidden
        importantForAccessibility="no-hide-descendants"
        onLayout={onLayout}
        style={styles.heroArt}
      >
        {size && !appearance.solid ? <LinearGradientFill direction="toBottom" size={size} stops={stops} /> : null}
      </View>
      <View style={[styles.column, styles.heroBody]}>
        <View onLayout={onTitleLayout} style={styles.heroTitleRow}>
          <View
            accessibilityElementsHidden
            aria-hidden
            importantForAccessibility="no-hide-descendants"
          >
            <FlashSaleLightningGlyph color={appearance.accent} size={32} />
          </View>
          <Text
            accessibilityRole="header"
            numberOfLines={2}
            style={[styles.heroTitle, { color: appearance.text }]}
            testID="flash-sale-v2-title"
          >
            {campaign?.title ?? tc(FLASH_SALE_COPY.barTitle)}
          </Text>
        </View>
        {view.kind === "live" ? (
          <View
            accessibilityLabel={tc(FLASH_SALE_COPY.endsInLabel, {
              duration: formatFlashSaleDuration(minuteRemainingMs, tc),
            })}
            accessible
            style={styles.heroCountdownRow}
            testID="flash-sale-v2-ends-in"
          >
            <Text style={[styles.heroCaption, { color: appearance.text }]}>
              {tc(FLASH_SALE_COPY.endsIn)}
            </Text>
            <FlashSaleCountdown
              appearance={appearance}
              endsAtMs={view.endsAtMs}
              offsetMs={offsetMs}
              paused={!active}
              size="hero"
              testID="flash-sale-v2-countdown"
            />
          </View>
        ) : null}
        {view.kind === "upcoming" ? (
          <Text style={[styles.heroCaption, { color: appearance.text }]} testID="flash-sale-v2-starts">
            {formatFlashSaleStart(view.startsAtMs, serverNowMs, locale, undefined, tc, "short")}
          </Text>
        ) : null}
        {campaign && view.kind !== "ended" ? (
          <Text style={[styles.heroPromise, { color: appearance.text }]} testID="flash-sale-v2-promise">
            {flashSalePromise(campaign, serverNowMs, undefined, tc)}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

/* ------------------------------------------------------------------ body */

function FlashSaleBody({ sale }: { readonly sale: UseFlashSaleResult }) {
  const tc = useCopy();
  const openLink = useOpenCustomerV2Link();
  const seeAll = {
    label: tc(FLASH_SALE_COPY.seeAllPromotions),
    onPress: () => openLink(FLASH_SALE_PROMOTIONS_HREF),
    variant: "primary" as const,
    testID: "flash-sale-v2-see-all",
  };
  const retry = {
    label: tc(FLASH_SALE_COPY.retry),
    onPress: () => void sale.refetch(),
    variant: "secondary" as const,
    testID: "flash-sale-v2-retry",
  };

  if (sale.status === "loading") return <FlashSaleSkeleton />;
  if (sale.status === "error") {
    return (
      <View style={styles.section}>
        <ShopListErrorCard
          message={tc(FLASH_SALE_COPY.errorTitle)}
          onRetry={() => void sale.refetch()}
          retryLabel={tc(FLASH_SALE_COPY.retry)}
          testID="flash-sale-v2-error"
        />
      </View>
    );
  }
  if (sale.status === "offline") {
    return (
      <ShopListEmpty
        actions={[retry]}
        body={tc(FLASH_SALE_COPY.offlineBody)}
        testID="flash-sale-v2-offline"
        title={tc(FLASH_SALE_COPY.offlineTitle)}
      />
    );
  }

  const { view } = sale;
  if (view.kind === "live") {
    return <FlashSaleGrid campaignId={view.campaign.id} items={view.items} />;
  }
  if (view.kind === "upcoming") {
    return (
      // The hero already says when it starts; items arrive with `live`.
      <ShopListEmpty
        actions={[seeAll]}
        testID="flash-sale-v2-upcoming"
        title={tc(FLASH_SALE_COPY.upcomingBody)}
      />
    );
  }
  return (
    <ShopListEmpty
      actions={[seeAll]}
      body={tc(FLASH_SALE_COPY.noneBody)}
      testID={view.kind === "ended" ? "flash-sale-v2-ended" : "flash-sale-v2-none"}
      title={tc(view.kind === "ended" ? FLASH_SALE_COPY.endedTitle : FLASH_SALE_COPY.noneTitle)}
    />
  );
}

const itemKey = (item: FlashSaleItem) => `${item.kind}:${item.id}`;
const isBrandItem = (item: FlashSaleItem) => item.kind === "brand";

function FlashSaleGrid({
  items,
  campaignId,
}: {
  readonly items: readonly FlashSaleItem[];
  readonly campaignId: string;
}) {
  const tc = useCopy();
  const { fontScale, width: windowWidth } = useWindowDimensions();
  // Measured grid width (tablets, split view); the phone width until layout.
  const [gridWidth, setGridWidth] = useState(() =>
    Math.max(0, Math.min(windowWidth, CONTENT_MAX_WIDTH) - v2Space.gutter * 2),
  );
  // Large OS text grows every brand card alike, as on Home's Top Brands, so
  // the name and rate are never clipped and a brand row stays one height.
  const { cardWidth, cardHeight } = brandCardGridMetrics(gridWidth, { fontScale });
  // Analytics keep the admin's 1-based order, whatever row a card lands in.
  const positions = new Map(items.map((item, index) => [itemKey(item), index + 1]));
  // A fixed-height brand card never shares a row with a coupon card.
  const rows = pairGridRows(items, isBrandItem);
  return (
    <View
      accessibilityLabel={tc(FLASH_SALE_COPY.gridLabel)}
      accessibilityRole="list"
      onLayout={(event: LayoutChangeEvent) => {
        const width = event.nativeEvent.layout.width - v2Space.gutter * 2;
        if (width > 0 && Math.abs(width - gridWidth) > 0.5) setGridWidth(width);
      }}
      style={styles.grid}
      testID="flash-sale-v2-grid"
    >
      {rows.map((row, rowIndex) => (
        <View
          key={row.map(itemKey).join("|")}
          style={styles.gridRow}
          testID={`flash-sale-v2-row-${rowIndex}`}
        >
          {row.map((item) =>
            item.kind === "brand" ? (
              <FlashSaleBrandSlot
                campaignId={campaignId}
                cardHeight={cardHeight}
                cardWidth={cardWidth}
                item={item}
                key={itemKey(item)}
                position={positions.get(itemKey(item)) ?? 0}
              />
            ) : (
              <FlashSaleItemCard
                campaignId={campaignId}
                item={item}
                key={itemKey(item)}
                position={positions.get(itemKey(item)) ?? 0}
              />
            ),
          )}
          {row.length === 1 ? <View style={styles.cell} /> : null}
        </View>
      ))}
    </View>
  );
}

/**
 * A brand item: Home's Top Brands card (owner 2026-09-27), the shared
 * BrandCard "L" at Home's size with its favourite heart and "Cashback up to"
 * plus the brand's own catalog rate. It never shows an "off" tag.
 */
const FlashSaleBrandSlot = memo(function FlashSaleBrandSlot({
  item,
  campaignId,
  position,
  cardWidth,
  cardHeight,
}: {
  readonly item: FlashSaleItem;
  readonly campaignId: string;
  readonly position: number;
  readonly cardWidth: number;
  readonly cardHeight: number;
}) {
  const tc = useCopy();
  const onOpen = useCallback(() => {
    trackClientEvent("flash_sale_item_clicked", {
      campaign_id: campaignId,
      item_kind: item.kind,
      position,
    });
  }, [campaignId, item.kind, position]);
  return (
    <BrandCard
      accessibilityLabel={flashSaleBrandAccessibilityLabel(item, tc)}
      brand={item.brandName}
      brandDetailSourceSection="flash_sale"
      cardHeight={cardHeight}
      cardWidth={cardWidth}
      cashback={flashSaleBrandRate(item)}
      href={flashSaleItemHref(item)}
      id={item.brandId}
      logoUri={item.logoUrl ?? undefined}
      onOpenDetail={onOpen}
      scaleWithWidth
      size="L"
      sourceSection="flash_sale"
      testID={`flash-sale-v2-brand-${item.id}`}
      tint={deriveCatalogTint(item.brandName)}
    />
  );
});

const FlashSaleItemCard = memo(function FlashSaleItemCard({
  item,
  campaignId,
  position,
}: {
  readonly item: FlashSaleItem;
  readonly campaignId: string;
  readonly position: number;
}) {
  const tc = useCopy();
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const deals = getServiceTone(colors, "deals");
  const value = formatFlashSalePromoValue(item.value);
  const claimed = flashSaleClaimedPct(item.claimedPct);
  const tint = deriveCatalogTint(item.brandName);
  const { style: entrance } = useSessionEntrance(
    `flash-sale:${campaignId}:${item.kind}:${item.id}`,
    position - 1,
    "pop",
  );
  const lifted = colors.isDark ? null : { boxShadow: elevationCss(colors, "card") };
  const onOpen = useCallback(() => {
    trackClientEvent("flash_sale_item_clicked", {
      campaign_id: campaignId,
      item_kind: item.kind,
      position,
    });
  }, [campaignId, item.kind, position]);

  return (
    <BrandDetailLink href={flashSaleItemHref(item)} onPress={onOpen} sourceSection="flash_sale">
      <SpringPressable
        accessibilityLabel={flashSaleItemAccessibilityLabel(item, tc)}
        accessibilityRole="link"
        // Both boxes fill: the row stretches the pressable, and its springing
        // surface must grow too so every card is as tall as its row.
        contentStyle={styles.cell}
        pressScale={motion.scale.tilePress}
        style={styles.cell}
        testID={`flash-sale-v2-item-${item.kind}-${item.id}`}
      >
        <Animated.View
          style={[
            styles.card,
            { backgroundColor: colors.card, borderColor: surfaces.borderSubtle },
            lifted,
            entrance,
          ]}
        >
          <View style={[styles.media, { backgroundColor: item.imageUrl ? surfaces.skeletonBase : tint }]}>
            {item.imageUrl ? (
              <Image
                accessibilityElementsHidden
                cachePolicy="memory-disk"
                contentFit="cover"
                priority="low"
                recyclingKey={item.id}
                source={{ uri: item.imageUrl }}
                style={styles.mediaImage}
              />
            ) : (
              <View
                accessibilityElementsHidden
                aria-hidden
                importantForAccessibility="no-hide-descendants"
                style={[styles.logoTile, { borderColor: surfaces.borderSubtle }]}
              >
                <BrandLogoTile
                  brand={item.brandName}
                  containerStyle={styles.logoInner}
                  fallbackText={brandInitials(item.brandName)}
                  fallbackTextStyle={[styles.monogram, { color: tint }]}
                  source={item.logoUrl ? { uri: item.logoUrl } : null}
                  sourceKey={item.logoUrl ?? undefined}
                  tint={tint}
                />
              </View>
            )}
            {value ? (
              <View style={[styles.valueTag, { backgroundColor: deals.tint }]}>
                <View
                  accessibilityElementsHidden
                  aria-hidden
                  importantForAccessibility="no-hide-descendants"
                >
                  <Ticket color={deals.fg} size={14} weight="fill" />
                </View>
                <Text numberOfLines={1} style={[styles.valueText, { color: colors.ink }]}>
                  {tc(FLASH_SALE_COPY.valueOff, { value })}
                </Text>
              </View>
            ) : null}
          </View>
          <View style={styles.body}>
            <Text numberOfLines={1} style={[styles.brand, { color: colors.muted }]}>
              {item.brandName}
            </Text>
            <Text numberOfLines={2} style={[styles.itemTitle, { color: colors.ink }]}>
              {item.title}
            </Text>
            {claimed !== null ? (
              <View style={styles.claimed} testID={`flash-sale-v2-claimed-${item.id}`}>
                <View
                  accessibilityElementsHidden
                  aria-hidden
                  importantForAccessibility="no-hide-descendants"
                  style={[styles.claimedTrack, { backgroundColor: surfaces.skeletonBase }]}
                >
                  <View
                    style={[
                      styles.claimedFill,
                      { backgroundColor: deals.fg, width: `${claimed}%` },
                    ]}
                  />
                </View>
                <Text style={[styles.claimedText, { color: colors.muted }]}>
                  {tc(FLASH_SALE_COPY.claimed, { n: claimed })}
                </Text>
              </View>
            ) : null}
          </View>
        </Animated.View>
      </SpringPressable>
    </BrandDetailLink>
  );
});

/* --------------------------------------------------------------- states */

function StaleNotice() {
  const tc = useCopy();
  const { colors } = useTheme();
  return (
    <View style={styles.section}>
      <SurfaceCard style={styles.stale} testID="flash-sale-v2-stale">
        <View
          accessibilityElementsHidden
          aria-hidden
          importantForAccessibility="no-hide-descendants"
        >
          <WifiOff color={colors.muted} size={18} />
        </View>
        <Text style={[styles.staleText, { color: colors.ink }]}>
          {tc(FLASH_SALE_COPY.offlineStale)}
        </Text>
      </SurfaceCard>
    </View>
  );
}

function FlashSaleSkeleton() {
  const tc = useCopy();
  return (
    <ShopSkeletonGroup
      accessibilityLabel={tc(FLASH_SALE_COPY.loading)}
      style={styles.grid}
      testID="flash-sale-v2-loading"
    >
      {[0, 1].map((row) => (
        <View key={row} style={styles.gridRow}>
          {[0, 1].map((column) => (
            <View key={column} style={styles.cell}>
              <ShimmerBlock height={160} radius={v2Shape.card} />
              <ShimmerBlock height={14} radius={6} style={styles.skeletonLine} width="50%" />
              <ShimmerBlock height={18} radius={6} style={styles.skeletonLine} width="85%" />
            </View>
          ))}
        </View>
      ))}
    </ShopSkeletonGroup>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  scroll: {
    flex: 1,
  },
  topBar: {
    zIndex: 1,
  },
  topBarRow: {
    height: TOP_BAR_HEIGHT,
    flexDirection: "row",
    alignItems: "center",
    gap: v2Space.xs,
    paddingHorizontal: v2Space.gutter,
  },
  topBarTitleBox: {
    flexShrink: 1,
  },
  topBarTitle: {
    fontSize: 17,
    lineHeight: 24,
    fontWeight: "700",
  },
  column: {
    width: "100%",
    maxWidth: CONTENT_MAX_WIDTH,
    alignSelf: "center",
  },
  hero: {
    paddingBottom: v2Space.lg,
  },
  heroArt: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
  heroBody: {
    paddingHorizontal: v2Space.gutter,
    paddingTop: v2Space.xs,
    gap: v2Space.xs,
  },
  heroTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: v2Space.xs,
  },
  heroTitle: {
    flexShrink: 1,
    fontSize: 28,
    lineHeight: 34,
    fontWeight: "800",
  },
  heroCountdownRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: v2Space.xs,
  },
  heroCaption: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "600",
  },
  heroPromise: {
    fontSize: 15,
    lineHeight: 22,
  },
  section: {
    paddingHorizontal: v2Space.gutter,
    marginTop: v2Space.sm,
  },
  stale: {
    flexDirection: "row",
    alignItems: "center",
    gap: v2Space.xs,
    padding: v2Space.sm,
  },
  staleText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
  },
  // Home's Top Brands gutters (16dp edge, 12dp between cards and rows).
  grid: {
    paddingHorizontal: v2Space.gutter,
    marginTop: v2Space.md,
    gap: BRAND_CARD_GRID_GAP,
  },
  gridRow: {
    flexDirection: "row",
    gap: BRAND_CARD_GRID_GAP,
  },
  cell: {
    flex: 1,
    minWidth: 0,
  },
  card: {
    flex: 1,
    borderRadius: v2Shape.card,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  media: {
    width: "100%",
    aspectRatio: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  mediaImage: {
    width: "100%",
    height: "100%",
  },
  logoTile: {
    width: LOGO,
    height: LOGO,
    borderRadius: v2Shape.logo,
    borderWidth: 1,
    overflow: "hidden",
    backgroundColor: "#FFFFFF",
  },
  logoInner: {
    width: "100%",
    height: "100%",
    borderRadius: v2Shape.logo,
    backgroundColor: "#FFFFFF",
    padding: 6,
  },
  monogram: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "800",
  },
  valueTag: {
    position: "absolute",
    left: v2Space.xs,
    bottom: v2Space.xs,
    maxWidth: "90%",
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    minHeight: 24,
    paddingHorizontal: v2Space.xs,
    borderRadius: v2Shape.pill,
  },
  valueText: {
    flexShrink: 1,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
  },
  body: {
    padding: v2Space.sm,
    gap: 2,
  },
  brand: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
  },
  itemTitle: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "700",
  },
  claimed: {
    marginTop: v2Space.xs,
    gap: 4,
  },
  claimedTrack: {
    height: 6,
    borderRadius: 3,
    overflow: "hidden",
  },
  claimedFill: {
    height: 6,
    borderRadius: 3,
  },
  claimedText: {
    fontSize: 13,
    lineHeight: 18,
    fontVariant: ["tabular-nums"],
  },
  skeletonLine: {
    marginTop: v2Space.xs,
  },
});
