import { useMemo, useState, useEffect } from "react";
import { Link } from "expo-router";
import { Animated, View } from "react-native";
import {
  resolveTopBrands,
  type TopBrandsPayload,
} from "@mobile/account/topBrandResource";
import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import { BrandCard } from "@mobile/components/BrandCard";
import { CarouselRail } from "@mobile/components/CarouselRail";
import { MotionPressable } from "@mobile/components/MotionPressable";
import {
  minimumTapTargetStyle,
  TAP_TARGET_HIT_SLOP,
} from "@mobile/theme/tapTarget";
import { Text } from "@mobile/theme/AppText";
import { getMobileEnv } from "@mobile/config/env";
import { useCopy } from "@mobile/i18n/useCopy";
import { useCatalogCountry } from "@mobile/i18n/useCatalogCountry";
import { prefetchRemoteImages } from "@mobile/lib/prefetchRemoteImages";
import { webTopBrandCards } from "@mobile/design/webDesignParity";
import { motion } from "@mobile/theme/motion";
import { isDesignMixOn } from "@mobile/design/designMix";
import { withDesignMixBankSectionType } from "@mobile/design/designMixBank";
import {
  arrangeTopBrandCardsRowMajor,
  getTopBrandGridMetrics,
  getTopBrandSectionLayoutMode,
} from "./homeHelpers";
import { useHomeScreenColors, useHomeScreenStyles } from "./homeScreenHooks";
import { type HomeLayoutMetrics, type TopBrandCardProps } from "./homeTypes";

export function TopBrandSection({
  brandCatalogData,
  homeLayout,
}: {
  brandCatalogData: unknown;
  homeLayout: HomeLayoutMetrics;
}) {
  const homeStyles = useHomeScreenStyles();
  const colors = useHomeScreenColors();
  const tc = useCopy();
  const region = useCatalogCountry();
  // Local design mix: the bank apps' section sizes (owner, 2026-10-07).
  const bankType = isDesignMixOn("homeBankType");
  const styles = useMemo(
    () => (bankType ? withDesignMixBankSectionType(homeStyles) : homeStyles),
    [bankType, homeStyles],
  );
  const topBrandResource = useCustomerAccountResource<readonly TopBrandCardProps[], TopBrandsPayload>({
    fixtureData: webTopBrandCards,
    resourceId: "topBrand",
  });
  const apiBaseUrl = useMemo(() => getMobileEnv().apiUrl, []);
  const topBrands = resolveTopBrands(
    topBrandResource.source,
    topBrandResource.data,
    webTopBrandCards,
    brandCatalogData,
    region,
    apiBaseUrl,
    homeLayout.isDesktop ? "desktop" : "mobile",
  );
  // Top Brands is intentionally unique on the phone home page: every curated brand
  // expands into the two-column vertical grid. Tablet and desktop keep their existing
  // adaptive rail/pager behavior, and PromoSection remains unchanged.
  const layoutMode = getTopBrandSectionLayoutMode(
    homeLayout,
    topBrands.length,
  );
  const isPager = layoutMode === "pager";
  const topBrandColumns = arrangeTopBrandCardsRowMajor(
    topBrands,
    homeLayout.topBrandRowsPerPage,
  );
  const gridMetrics = getTopBrandGridMetrics(homeLayout);
  const topBrandScrollX = useMemo(() => new Animated.Value(0), []);
  // #498 — the rail is proportional, so it needs the real scroll geometry rather than a
  // page count. Measured from the ScrollView instead of derived, so it stays correct
  // whatever the column count works out to be.
  const [railContentWidth, setRailContentWidth] = useState(0);
  const [railVisibleWidth, setRailVisibleWidth] = useState(0);

  useEffect(() => {
    prefetchRemoteImages(topBrands.map((brand) => brand.logoUri));
  }, [topBrands]);

  // When the resolved brand list is empty, collapse the whole section instead of
  // leaving a blank block. The pager path (always on desktop) wraps its scroller in
  // a fixed `topBrandGridHeight` View, so with zero cards it used to reserve a large
  // empty dark area between the hero and the category buttons. Mirror the sibling
  // BrandCategorySection, which returns null on empty tiles.
  //
  // Keep the section mounted while a backend request is still in flight: during that
  // window `resolveTopBrands` reports [] with source "backend", and collapsing then
  // popping the section back in would shift the page (CLS). Once the resource
  // resolves empty/error/offline (any non-loading state), the section is gone for good.
  if (topBrands.length === 0 && topBrandResource.status !== "loading") {
    return null;
  }

  return (
    <View style={styles.section} testID="home-top-brands">
      <View style={styles.sectionHeader}>
        <View style={styles.titleRow}>
          <Text ellipsizeMode="tail" numberOfLines={1} style={styles.sectionTitle}>
            {tc("Top Brands")}
          </Text>
          <Text style={styles.topBrandEmoji}>🔥</Text>
        </View>
        <Link asChild href="/brand">
          <MotionPressable
            hitSlop={TAP_TARGET_HIT_SLOP}
            pressScale={motion.scale.subtlePress}
            style={minimumTapTargetStyle}
          >
            {/* Only the words go through tc — the arrow suffix breaks the catalog match. */}
            <Text style={styles.sectionAction}>{`${tc("View all")}  →`}</Text>
          </MotionPressable>
        </Link>
      </View>

      <View style={styles.topBrandPager}>
        {layoutMode === "grid" ? (
          <View
            style={[
              styles.brandGrid,
              {
                alignSelf: gridMetrics.frameWidth ? "center" : undefined,
                gap: homeLayout.topBrandGap,
                justifyContent: gridMetrics.columns === 1 ? "center" : "flex-start",
                width: gridMetrics.frameWidth ?? "100%",
              },
            ]}
          >
            {topBrands.map((card) => (
              <BrandCard
                brandDetailSourceSection="home"
                cardHeight={gridMetrics.cardHeight}
                cardWidth={gridMetrics.cardWidth}
                key={card.id ?? card.brand}
                {...card}
                // This branch is reached only when designVersion === "mobile"
                // (getTopBrandGridMetrics returns early otherwise), and
                // gridMetrics.cardHeight was reserved with the same opt-in.
                scaleWithWidth
                size="L"
              />
            ))}
          </View>
        ) : (
        <View style={{ height: homeLayout.topBrandGridHeight, overflow: "hidden", width: "100%" }}>
        <Animated.ScrollView
          contentContainerStyle={[
            styles.topBrandPagerContent,
            { gap: homeLayout.topBrandGap },
          ]}
          decelerationRate="normal"

          horizontal
          onScroll={Animated.event(
            [{ nativeEvent: { contentOffset: { x: topBrandScrollX } } }],
            { useNativeDriver: motion.useNativeDriver }
          )}

          onContentSizeChange={(width) => setRailContentWidth(width)}
          onLayout={(event) => setRailVisibleWidth(event.nativeEvent.layout.width)}
          scrollEventThrottle={16}
          showsHorizontalScrollIndicator={false}

          style={[styles.topBrandScroll, { height: homeLayout.topBrandGridHeight }]}
        >
          {/* One continuous group, laid out row-major from the saved admin order.
              The renderer uses vertical columns, so the adapter keeps each first-row
              position adjacent on screen instead of transposing the saved sequence:
                row 1: [1] [2] [3] [4] [5] [6]
                row 2: [7] [8] [9] [10] [11]          */}
          {topBrandColumns.map((columnCards, columnIndex) => (
            <View
              key={`top-brand-column-${columnIndex}`}
              style={{ gap: homeLayout.topBrandGap }}
            >
              {columnCards.map((card) => (
                <BrandCard
                  brandDetailSourceSection="home"
                  cardHeight={homeLayout.topBrandCardHeight}
                  cardWidth={homeLayout.topBrandCardWidth}
                  key={card.id ?? card.brand}
                  {...card}
                  size="L"
                />
              ))}
            </View>
          ))}
        </Animated.ScrollView>
        </View>
        )}
        {isPager ? (
          <CarouselRail
            color={colors.primary}
            containerStyle={styles.topBrandDots}
            contentWidth={railContentWidth}
            scrollX={topBrandScrollX}
            visibleWidth={railVisibleWidth}
          />
        ) : null}
      </View>
    </View>
  );
}
