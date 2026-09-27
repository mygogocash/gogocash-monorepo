import { useEffect, useMemo, useState } from "react";
import { useRouter } from "expo-router";
import { StyleSheet, View, useWindowDimensions, type LayoutChangeEvent } from "react-native";

import {
  resolveTopBrands,
  type TopBrandCard,
  type TopBrandsPayload,
} from "@mobile/account/topBrandResource";
import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import { BrandCard } from "@mobile/components/BrandCard";
import {
  fitBrandCardColumns,
  getBrandCardLargeHeight,
  PHONE_CARD_SCALE,
} from "@mobile/components/brandCardMetrics";
import { SectionHeaderV2 } from "@mobile/components/v2/SectionHeaderV2";
import { resolveListRate } from "@mobile/components/v2/shops/shopListV2Model";
import { ShimmerBlock } from "@mobile/components/v2/ShimmerBlock";
import { getMobileEnv } from "@mobile/config/env";
import { webTopBrandCards } from "@mobile/design/webDesignParity";
import { useCopy } from "@mobile/i18n/useCopy";
import { useCatalogCountry } from "@mobile/i18n/useCatalogCountry";
import { prefetchRemoteImages } from "@mobile/lib/prefetchRemoteImages";
import { v2Shape, v2Space } from "@mobile/theme/v2Tokens";
import { HOME_V2_TOP_BRANDS_TEST_ID } from "@mobile/screens/home/homeSectionFocus";

/** Most cards the Home grid shows; the rest are one tap away in View all. */
export const HOME_TOP_BRANDS_MAX = 6;

/** Presentational grid; `brands` must already be the resolved catalog list. */
export function HomeV2BrandRail({
  brands,
  loading = false,
}: {
  brands: readonly TopBrandCard[];
  loading?: boolean;
}) {
  const tc = useCopy();
  const router = useRouter();
  const { fontScale, width: windowWidth } = useWindowDimensions();
  // Measured grid width (tablets / split view); the phone width until layout.
  const [frameWidth, setFrameWidth] = useState(() =>
    Math.max(0, windowWidth - v2Space.gutter * 2),
  );
  const { cardWidth, cardHeight } = useMemo(() => {
    const fitted = fitBrandCardColumns({
      contentWidth: frameWidth,
      gap: GRID_GAP,
      maxColumns: 2,
      minColumns: 2,
      size: "L",
    });
    return {
      cardWidth: fitted.cardWidth,
      // Large OS text grows the card instead of cutting its rate in half
      // (200% device pass 2026-09-27); the rows below are plain flex rows.
      cardHeight: getBrandCardLargeHeight(fitted.cardWidth, {
        ...PHONE_CARD_SCALE,
        fontScale,
      }),
    };
  }, [fontScale, frameWidth]);
  // The previous card always prints its figure, so a brand without a real
  // rate (blank, "0%") is left out rather than shown with "0%" or nothing.
  const shown = brands
    .filter((card) => resolveListRate(card.cashback) !== null)
    .slice(0, HOME_TOP_BRANDS_MAX);
  const rows: TopBrandCard[][] = [];
  for (let i = 0; i < shown.length; i += 2) rows.push(shown.slice(i, i + 2));
  if (brands.length === 0 && !loading) return null;
  return (
    <View style={styles.section} testID={HOME_V2_TOP_BRANDS_TEST_ID}>
      <View style={styles.header}>
        <SectionHeaderV2
          actionLabel={tc("View all")}
          onAction={() => router.push("/brand" as never)}
          title={tc("Top Brands")}
        />
      </View>
      {brands.length === 0 ? (
        <View
          accessibilityLabel={tc("Loading…")}
          accessibilityRole="progressbar"
          style={styles.grid}
        >
          <View style={styles.row}>
            {[0, 1].map((index) => (
              <ShimmerBlock
                height={cardHeight}
                key={index}
                radius={v2Shape.card}
                width={cardWidth}
              />
            ))}
          </View>
        </View>
      ) : (
        <View
          onLayout={(event: LayoutChangeEvent) => {
            const width = event.nativeEvent.layout.width - v2Space.gutter * 2;
            if (width > 0 && Math.abs(width - frameWidth) > 0.5) setFrameWidth(width);
          }}
          style={styles.grid}
        >
          {rows.map((row) => (
            <View key={row.map((card) => card.id ?? card.brand).join("|")} style={styles.row}>
              {row.map((card) => (
                // Owner 2026-09-27: members loved the previous brand card, so v2
                // Home uses the shared BrandCard "L" (big logo tile, heart, rate).
                <BrandCard
                  brandDetailSourceSection="home"
                  cardHeight={cardHeight}
                  cardWidth={cardWidth}
                  key={card.id ?? card.brand}
                  {...card}
                  scaleWithWidth
                  size="L"
                />
              ))}
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

const GRID_GAP = v2Space.sm;

/*
 * v2 Top Brands: the admin-curated list in a two-up grid of the shared
 * BrandCard "L" — the previous design members asked to keep (owner 2026-09-27).
 * Same data path as the legacy TopBrandSection, which stays untouched.
 */
export function HomeV2TopBrandsRail({
  brandCatalogData,
}: {
  brandCatalogData: unknown;
}) {
  const region = useCatalogCountry();
  const resource = useCustomerAccountResource<readonly TopBrandCard[], TopBrandsPayload>({
    fixtureData: webTopBrandCards,
    resourceId: "topBrand",
  });
  const apiBaseUrl = useMemo(() => getMobileEnv().apiUrl, []);
  const brands = useMemo(
    () =>
      resolveTopBrands(
        resource.source,
        resource.data,
        webTopBrandCards,
        brandCatalogData,
        region,
        apiBaseUrl,
        "mobile",
      ),
    [apiBaseUrl, brandCatalogData, region, resource.data, resource.source],
  );
  useEffect(() => {
    prefetchRemoteImages(brands.map((brand) => brand.logoUri));
  }, [brands]);
  return <HomeV2BrandRail brands={brands} loading={resource.status === "loading"} />;
}

const styles = StyleSheet.create({
  section: {
    gap: v2Space.sm,
  },
  header: {
    paddingHorizontal: v2Space.gutter,
  },
  grid: {
    gap: GRID_GAP,
    paddingHorizontal: v2Space.gutter,
  },
  row: {
    flexDirection: "row",
    gap: GRID_GAP,
  },
});
