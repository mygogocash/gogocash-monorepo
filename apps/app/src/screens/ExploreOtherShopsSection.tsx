import { StyleSheet, useWindowDimensions, View } from "react-native";
import { Link } from "expo-router";

import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import { resolveLiveBrandCards } from "@mobile/account/brandCatalogResource";
import { BrandCard } from "@mobile/components/BrandCard";
import { MotionPressable } from "@mobile/components/MotionPressable";
import {
  minimumTapTargetStyle,
  TAP_TARGET_HIT_SLOP,
} from "@mobile/theme/tapTarget";
import { Text } from "@mobile/theme/AppText";
import {
  getResponsiveHomeLayoutMetrics,
  getScaledCompactBrandCardMetrics,
  getShopDirectoryGridMetrics,
  webHomePromoSections,
} from "@mobile/design/webDesignParity";
import { useCopy } from "@mobile/i18n/useCopy";
import { useCatalogCountry } from "@mobile/i18n/useCatalogCountry";
import { chunkDirectoryGridRows } from "@mobile/screens/discovery/directoryVirtualizedGrid";
import { type ThemeColors } from "@mobile/theme/colorPalettes";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { spacing, typography } from "@mobile/theme/tokens";
import { sectionHeaderStyle } from "@mobile/theme/sectionHeader";

const exploreOtherShops = webHomePromoSections.find((section) => section.id === "travel");

/**
 * THE "Explore other Shops" section — a grid of standard compact BrandCards
 * over the travel promo fixture, upgraded to the live catalog in backend mode.
 *
 * Extracted 2026-07-11 after founder feedback caught a THIRD hand-copied
 * version (Quest #203, then Referral): each clone drifted from the shared
 * BrandCard (single-letter monograms, hearts beside the name, truncating
 * cashback captions). Screens pass their content width; everything else —
 * responsive columns, fixed card sizing, live-catalog resolution — lives here
 * so the next screen renders this component instead of re-cloning the cards.
 */
export function ExploreOtherShopsSection({ contentWidth }: { contentWidth: number }) {
  const styles = useThemedStyles(createExploreOtherShopsStyles);
  const tc = useCopy();
  const region = useCatalogCountry();
  const { width: viewportWidth } = useWindowDimensions();
  const fallbackCards = exploreOtherShops?.cards ?? [];
  const brandCatalogResource = useCustomerAccountResource({
    fixtureData: fallbackCards,
    resourceId: "brandCatalog",
  });
  const cards = resolveLiveBrandCards(
    brandCatalogResource.source,
    brandCatalogResource.data,
    fallbackCards,
    region,
  );

  if (!exploreOtherShops) {
    return null;
  }

  // This rail renders BrandCard size "S", so it may pack tighter than the
  // directories' "L" grids before hitting its width floor.
  const gridMetrics = getShopDirectoryGridMetrics({
    cardSize: "S",
    contentWidth,
    viewportWidth,
  });
  const scaledCard = getScaledCompactBrandCardMetrics(gridMetrics.cardWidth);
  const cardsPerPage = getResponsiveHomeLayoutMetrics(viewportWidth).compactBrandCardsPerPage;
  const visibleCards = cards.slice(0, cardsPerPage);
  const shopRows = chunkDirectoryGridRows(visibleCards, gridMetrics.columns);

  return (
    <View style={styles.exploreSection}>
      <View style={styles.sectionHeader}>
        <Text style={styles.sectionTitle}>{tc("Explore other Shops")}</Text>
        <Link asChild href={exploreOtherShops.link as never}>
          <MotionPressable
            hitSlop={TAP_TARGET_HIT_SLOP}
            pressScale={0.98}
            style={minimumTapTargetStyle}
          >
            <Text style={styles.viewAll}>{`${tc("View all")} →`}</Text>
          </MotionPressable>
        </Link>
      </View>
      <View style={[styles.shopGrid, { gap: gridMetrics.gap }]}>
        {shopRows.map((row, rowIndex) => (
          <View
            key={`explore-shop-row-${rowIndex}`}
            style={[styles.shopGridRow, { gap: gridMetrics.gap }]}
          >
            {row.map((card) => (
              <BrandCard
                brandDetailSourceSection="explore"
                cardHeight={scaledCard.cardHeight}
                cardWidth={gridMetrics.cardWidth}
                key={card.brand}
                {...card}
                size="S"
              />
            ))}
          </View>
        ))}
      </View>
    </View>
  );
}

function createExploreOtherShopsStyles(colors: ThemeColors) {
  return StyleSheet.create({
    exploreSection: {
      borderTopColor: colors.border,
      borderTopWidth: 1,
      gap: spacing.md,
      paddingTop: spacing.lg,
    },
    sectionHeader: {
      alignItems: "center",
      flexDirection: "row",
      justifyContent: "space-between",
    },
    sectionTitle: sectionHeaderStyle(colors),
    viewAll: {
      color: colors.primaryDark,
      fontFamily: typography.family,
      fontSize: typography.body,
    },
    shopGrid: {
      flexDirection: "column",
    },
    shopGridRow: {
      flexDirection: "row",
    },
  });
}
