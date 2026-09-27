import { Image } from "expo-image";
import { useState } from "react";
import {
  Linking,
  Platform,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
  type LayoutChangeEvent,
} from "react-native";
import Animated from "react-native-reanimated";
import Svg, { Circle } from "react-native-svg";

import type { HomeHeroBanner } from "@mobile/account/homeBannerResource";
import { trackBrandDetailNavigation } from "@mobile/analytics/brandDetailNavigation";
import { trackPromotionSelect } from "@mobile/analytics/events";
import { safeHttpsUrl } from "@mobile/api/safeHttpUrl";
import { LinearGradientFill, type GradientFillStop } from "@mobile/components/GradientFill";
import { SpringPressable } from "@mobile/components/SpringPressable";
import { SectionHeaderV2 } from "@mobile/components/v2/SectionHeaderV2";
import { ShimmerBlock } from "@mobile/components/v2/ShimmerBlock";
import { ServiceArt } from "@mobile/components/v2/serviceArt/ServiceArt";
import { useSessionEntrance } from "@mobile/components/v2/useSessionEntrance";
import { mobileShellLayout } from "@mobile/design/webDesignParity";
import { useCopy } from "@mobile/i18n/useCopy";
import { useSessionAppChrome } from "@mobile/navigation/appChrome";
import { useOpenCustomerV2Link } from "@mobile/navigation/useOpenCustomerV2Link";
import { resolveHeroBannerImageSource } from "@mobile/screens/home/homeHelpers";
import { useHomeV2PromoBanners } from "@mobile/screens/home/HomeV2HeroCarousel";
import { Text } from "@mobile/theme/AppText";
import { motion } from "@mobile/theme/motion";
import { getServiceTone, type ServiceToneId } from "@mobile/theme/serviceColors";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Shape, v2Space, v2Surfaces } from "@mobile/theme/v2Tokens";

/** Share of the section width one card takes; the rest is the next card's peek. */
export const SEARCH_DISCOVER_CARD_SHARE = 0.84;
/**
 * Banners are designed at the CMS ratio (1920x1080, the v2 Home carousel's
 * ratio). Destination cards take the same box so the row snaps evenly.
 */
export const SEARCH_DISCOVER_ASPECT_RATIO = mobileShellLayout.homeBannerAspectRatio;
/**
 * select_promotion creative slot for a banner tapped here, so Search taps are
 * never counted as Home "main" carousel taps.
 */
export const SEARCH_DISCOVER_CREATIVE_SLOT = "search_discover";

const CARD_GAP = v2Space.sm;
const TRACK_INSET = v2Space.gutter;
/** Title 24 + subtitle up to 2 x 18 + 2 gap + 12 padding each side. */
const DESTINATION_BODY_MIN_HEIGHT = 86;
const ART_MIN = 56;
const ART_MAX = 96;
const isWeb = Platform.OS === "web";

export type SearchDiscoverDestination = {
  readonly id: string;
  readonly href: string;
  /** Service hue for the gradient panel, and the ServiceArt drawn on it. */
  readonly tone: ServiceToneId;
  /** Existing catalogue English, passed through tc(). */
  readonly title: string;
  readonly subtitle: string;
  /** Present only when the market's app chrome has this product live. */
  readonly feature?: "quest";
};

/*
 * Real pages only, each with copy that makes no count or claim the page cannot
 * back. GoGoQuest follows the same `features.quest === "live"` gate as the
 * service launcher, so a market without quests never gets a dead card.
 */
export const SEARCH_DISCOVER_DESTINATIONS: readonly SearchDiscoverDestination[] = [
  {
    id: "promotions",
    href: "/coupons",
    tone: "deals",
    title: "Promotions",
    subtitle: "Coupons and codes from partner brands",
  },
  {
    id: "top-brands",
    href: "/brand",
    tone: "shop",
    title: "Top brands",
    subtitle: "Brands to explore",
  },
  {
    id: "all-shops",
    href: "/shops",
    tone: "shop",
    title: "All shops",
    subtitle: "Earn cashback at partner shops",
  },
  {
    id: "categories",
    href: "/category",
    tone: "more",
    title: "Categories",
    subtitle: "Browse all categories",
  },
  {
    id: "quest",
    href: "/quest",
    tone: "quest",
    title: "GoGoQuest",
    subtitle: "Complete quests to earn rewards",
    feature: "quest",
  },
];

export function selectDiscoverDestinations(
  questLive: boolean,
): readonly SearchDiscoverDestination[] {
  return SEARCH_DISCOVER_DESTINATIONS.filter(
    (destination) => destination.feature !== "quest" || questLive,
  );
}

export type DiscoverBannerAction =
  | { readonly kind: "app"; readonly href: string }
  | { readonly kind: "external"; readonly url: string }
  | { readonly kind: "none" };

/**
 * HeroBannerLink's branching (#1412), unchanged: an admin `app` destination
 * and every relative href route in-app; an absolute partner URL opens over
 * https; a URL that fails safeHttpsUrl (credentials, bad scheme) opens nothing.
 */
export function resolveDiscoverBannerAction(banner: HomeHeroBanner): DiscoverBannerAction {
  const isAbsoluteUrl = /^https?:\/\//i.test(banner.href);
  if (banner.linkKind !== "app" && isAbsoluteUrl) {
    const url = safeHttpsUrl(banner.href);
    return url ? { kind: "external", url } : { kind: "none" };
  }
  return { kind: "app", href: banner.href };
}

export function discoverCardSize(
  frameWidth: number,
  aspectRatio: number = SEARCH_DISCOVER_ASPECT_RATIO,
): { readonly width: number; readonly height: number } {
  const width = Math.max(0, Math.round(frameWidth * SEARCH_DISCOVER_CARD_SHARE));
  return { width, height: Math.round(width / aspectRatio) };
}

type CardSize = { readonly width: number; readonly height: number };

function DiscoverBannerCard({
  banner,
  index,
  size,
  total,
}: {
  banner: HomeHeroBanner;
  index: number;
  size: CardSize;
  total: number;
}) {
  const tc = useCopy();
  const { colors } = useTheme();
  const openLink = useOpenCustomerV2Link();
  const { style: entrance } = useSessionEntrance(`search:discover:${banner.id}`, index, "pop");
  // The CMS banner has no title or alt text: name it by its place in the row.
  const label = tc("Promotion {current} of {total}", { current: index + 1, total });
  const action = resolveDiscoverBannerAction(banner);
  // select_promotion carries the banner id and slot only — never its URL.
  const track = () =>
    trackPromotionSelect(null, {
      promotionId: banner.id,
      promotionName: banner.id,
      creativeSlot: SEARCH_DISCOVER_CREATIVE_SLOT,
    });
  const frame = StyleSheet.flatten([styles.cell, size, isWeb ? webSnapSlide : null]);
  const testID = `search-v2-discover-banner-${index}`;
  const surface = (
    <Animated.View
      style={[styles.bannerSurface, { backgroundColor: colors.fieldMuted }, entrance]}
    >
      <Image
        accessible={false}
        cachePolicy="memory-disk"
        contentFit="cover"
        contentPosition="center"
        recyclingKey={banner.imageUri ?? banner.asset ?? banner.id}
        source={resolveHeroBannerImageSource(banner)}
        style={styles.fill}
        transition={motion.duration.fast}
      />
    </Animated.View>
  );

  if (action.kind === "none") {
    return (
      <View accessibilityLabel={label} accessibilityRole="image" style={frame} testID={testID}>
        {surface}
      </View>
    );
  }

  if (action.kind === "external") {
    return (
      <SpringPressable
        accessibilityLabel={label}
        accessibilityRole="link"
        contentStyle={styles.fill}
        onPress={() => {
          track();
          void Linking.openURL(action.url);
        }}
        pressScale={motion.scale.subtlePress}
        style={frame}
        testID={testID}
      >
        {surface}
      </SpringPressable>
    );
  }

  /*
   * In-app: HeroBannerLink's tracking (brand_detail_opened for a /shop/{id}
   * destination, then select_promotion), navigated the v2 way — Search is a
   * root-stack screen, so a tab-root banner (/shops, /quest) returns to the
   * tab navigator instead of stacking a second one (ShopsExplorePromoBanner
   * precedent).
   */
  return (
    <SpringPressable
      accessibilityLabel={label}
      accessibilityRole="link"
      contentStyle={styles.fill}
      onPress={() => {
        trackBrandDetailNavigation({ href: action.href, sourceSection: "search" });
        track();
        openLink(action.href);
      }}
      pressScale={motion.scale.subtlePress}
      style={frame}
      testID={testID}
    >
      {surface}
    </SpringPressable>
  );
}

function DiscoverDestinationCard({
  destination,
  index,
  size,
}: {
  destination: SearchDiscoverDestination;
  index: number;
  size: CardSize;
}) {
  const tc = useCopy();
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  // Tab roots (/shops, /quest) return to the tab navigator instead of stacking one.
  const openLink = useOpenCustomerV2Link();
  const tone = getServiceTone(colors, destination.tone);
  const { style: entrance } = useSessionEntrance(
    `search:discover:${destination.id}`,
    index,
    "pop",
  );
  const title = tc(destination.title);
  const subtitle = tc(destination.subtitle);
  const artSize = Math.round(Math.min(ART_MAX, Math.max(ART_MIN, size.height * 0.4)));
  const stops: ReadonlyArray<GradientFillStop> = [
    ["0", tone.gradient[0]],
    ["1", tone.gradient[1]],
  ];

  return (
    <SpringPressable
      accessibilityLabel={`${title}, ${subtitle}`}
      accessibilityRole="link"
      contentStyle={styles.fill}
      onPress={() => openLink(destination.href)}
      pressScale={motion.scale.subtlePress}
      style={StyleSheet.flatten([styles.cell, size, isWeb ? webSnapSlide : null])}
      testID={`search-v2-discover-${destination.id}`}
    >
      <Animated.View
        style={[
          styles.destinationSurface,
          { backgroundColor: colors.card, borderColor: surfaces.borderSubtle },
          entrance,
        ]}
      >
        <View style={styles.panel}>
          <LinearGradientFill direction="diagonal135" stops={stops} />
          <View
            accessibilityElementsHidden
            aria-hidden
            importantForAccessibility="no-hide-descendants"
            style={styles.panelArt}
          >
            <View style={StyleSheet.absoluteFill}>
              <Svg height="100%" width="100%">
                <Circle cx="90%" cy="10%" fill={tone.onSolid} fillOpacity={0.16} r={40} />
                <Circle cx="6%" cy="100%" fill={tone.onSolid} fillOpacity={0.12} r={48} />
              </Svg>
            </View>
            <ServiceArt id={destination.tone} size={artSize} />
          </View>
        </View>
        <View style={styles.destinationBody}>
          <Text numberOfLines={1} style={[styles.destinationTitle, { color: surfaces.inkStrong }]}>
            {title}
          </Text>
          <Text numberOfLines={2} style={[styles.destinationSubtitle, { color: colors.muted }]}>
            {subtitle}
          </Text>
        </View>
      </Animated.View>
    </SpringPressable>
  );
}

/*
 * Gojek search "Discover": one horizontal row that snaps card by card with the
 * next card peeking. The CMS campaign banners come first — the same resource,
 * resolver and slot rules as the v2 Home ads carousel, so a banner the admin
 * disabled or scheduled out never shows here either — then colourful cards
 * for real pages. No autoplay: this row moves only when the member moves it.
 * No stock art: with no banners, the destination cards alone fill the row;
 * while the first banner answer loads, one shimmer card holds the banner slot.
 */
export function SearchV2DiscoverBanners() {
  const tc = useCopy();
  const { width: windowWidth } = useWindowDimensions();
  const [measuredWidth, setMeasuredWidth] = useState(0);
  const { banners, loading } = useHomeV2PromoBanners(true);
  const chrome = useSessionAppChrome();
  const destinations = selectDiscoverDestinations(chrome.features.quest === "live");
  // The window is the first guess; the section's own width replaces it on layout.
  const size = discoverCardSize(measuredWidth > 0 ? measuredWidth : windowWidth);
  const pitch = size.width + CARD_GAP;
  const showShimmer = banners.length === 0 && loading;

  return (
    <View
      onLayout={(event: LayoutChangeEvent) => {
        const next = event.nativeEvent.layout.width;
        if (next > 0) setMeasuredWidth(next);
      }}
      style={styles.section}
      testID="search-v2-discover"
    >
      <View style={styles.gutter}>
        <SectionHeaderV2 testID="search-v2-discover-heading" title={tc("Discover")} />
      </View>
      {size.width > 0 ? (
        <ScrollView
          contentContainerStyle={styles.track}
          decelerationRate="fast"
          disableIntervalMomentum
          horizontal
          // The search field autofocuses: the first tap on a card must open it,
          // not only dismiss the keyboard.
          keyboardShouldPersistTaps="handled"
          showsHorizontalScrollIndicator={false}
          snapToAlignment="start"
          snapToInterval={pitch}
          style={isWeb ? webSnapTrack : undefined}
          testID="search-v2-discover-carousel"
        >
          {showShimmer ? (
            <View
              accessibilityLabel={tc("Loading…")}
              accessibilityRole="progressbar"
              style={StyleSheet.flatten([styles.cell, size, isWeb ? webSnapSlide : null])}
              testID="search-v2-discover-loading"
            >
              <ShimmerBlock height={size.height} radius={v2Shape.card} width={size.width} />
            </View>
          ) : null}
          {banners.map((banner, index) => (
            <DiscoverBannerCard
              banner={banner}
              index={index}
              key={banner.id}
              size={size}
              total={banners.length}
            />
          ))}
          {destinations.map((destination, index) => (
            <DiscoverDestinationCard
              destination={destination}
              index={banners.length + index}
              key={destination.id}
              size={size}
            />
          ))}
        </ScrollView>
      ) : null}
    </View>
  );
}

/*
 * Web-only CSS snapping (react-native-web ignores snapToInterval), as on the
 * Home carousel: scroll-padding puts the snap line on the page gutter.
 */
const webSnapTrack = {
  scrollSnapType: "x mandatory",
  scrollPaddingLeft: TRACK_INSET,
} as unknown as object;
const webSnapSlide = { scrollSnapAlign: "start" } as unknown as object;

const styles = StyleSheet.create({
  section: {
    gap: v2Space.sm,
  },
  gutter: {
    paddingHorizontal: v2Space.gutter,
  },
  track: {
    gap: CARD_GAP,
    paddingHorizontal: TRACK_INSET,
  },
  cell: {
    minHeight: 44,
  },
  fill: {
    flex: 1,
    height: "100%",
    width: "100%",
  },
  bannerSurface: {
    flex: 1,
    borderRadius: v2Shape.card,
    overflow: "hidden",
  },
  destinationSurface: {
    flex: 1,
    borderRadius: v2Shape.card,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  panel: {
    flex: 1,
  },
  panelArt: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  destinationBody: {
    gap: 2,
    justifyContent: "center",
    minHeight: DESTINATION_BODY_MIN_HEIGHT,
    paddingHorizontal: v2Space.sm,
    paddingVertical: v2Space.sm,
  },
  destinationTitle: {
    fontSize: 17,
    lineHeight: 24,
    fontWeight: "700",
  },
  destinationSubtitle: {
    fontSize: 13,
    lineHeight: 18,
  },
});
