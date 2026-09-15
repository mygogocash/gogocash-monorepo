import { View } from "react-native";

import type { LiveCompactBrandCard } from "@mobile/account/brandCatalogResource";
import { resolveSearchSuggestionItem } from "@mobile/account/searchSuggestionResource";
import { BrandCard } from "@mobile/components/BrandCard";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { useCopy } from "@mobile/i18n/useCopy";
import { getScaledCompactBrandCardMetrics } from "@mobile/design/webDesignParity";
import { pickThemed } from "@mobile/theme/colorPalettes";
import { Text } from "@mobile/theme/AppText";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { spacing } from "@mobile/theme/tokens";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { motion } from "@mobile/theme/motion";

import { createSearchScreenStyles } from "./createSearchScreenStyles";

type SearchSuggestionsGridProps = {
  readonly columnCount: number;
  readonly contentWidth: number;
  readonly liveCards?: readonly LiveCompactBrandCard[];
  readonly onShowAll?: () => void;
  readonly showSeeAll?: boolean;
  readonly terms: readonly string[];
  readonly title?: string;
};

/**
 * Popular brands grid on mobile search.
 *
 * #1126 — cards Link straight to `/shop/[id]` (via `href`). Do not pass
 * `onPress` that commits a search term — that forced an intermediate
 * horizontal Shop Now row before navigation.
 */
export function SearchSuggestionsGrid({
  columnCount,
  contentWidth,
  liveCards = [],
  onShowAll,
  showSeeAll = false,
  terms,
  title,
}: SearchSuggestionsGridProps) {
  const styles = useThemedStyles(createSearchScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const gap = spacing.sm;
  const cardWidth = (contentWidth - gap * (columnCount - 1)) / columnCount;
  // #1091 — no local logo cap. This screen used to shrink its logo stage to
  // 132pt, which is exactly why "Popular brands" read smaller than home's
  // "Top Brands" at the same card width. Geometry comes from the card width.
  const cardHeight = getScaledCompactBrandCardMetrics(cardWidth).cardHeight;
  const fallbackTint = pickThemed(colors, colors.fieldMuted, colors.field);
  const sectionTitle = title ?? tc("Popular brands");

  if (terms.length === 0) {
    return null;
  }

  return (
    <View style={styles.sectionBlock}>
      <Text style={styles.sectionTitle}>{sectionTitle}</Text>
      <Text style={styles.sectionSubtitle}>{tc("Explore standout cashback offers.")}</Text>
      <View style={[styles.suggestionsGrid, { gap }]}>
        {terms.map((term, index) => {
          const item = resolveSearchSuggestionItem(term, liveCards, fallbackTint);
          const logoFallbackText =
            item.logoText.trim().length > 0 ? item.logoText : item.brand.slice(0, 2).toUpperCase();

          return (
            <BrandCard
              accessibilityLabel={item.brand}
              brand={item.brand}
              brandDetailSourceSection="search"
              cardHeight={cardHeight}
              cardWidth={cardWidth}
              cashback={item.cashback}
              cashbackCaption="Cashback up to"
              href={item.href}
              key={`${term}-${index}`}
              logoFallbackText={item.logoUri ? undefined : logoFallbackText}
              logoUri={item.logoUri}
              size="S"
              tint={item.logoBackground}
            />
          );
        })}
      </View>
      {showSeeAll && onShowAll ? (
        <MotionPressable
          accessibilityLabel={tc("See all suggestions")}
          accessibilityRole="button"
          onPress={onShowAll}
          pressScale={motion.scale.subtlePress}
          style={styles.seeAllButton}
        >
          <Text style={styles.seeAllLabel}>{tc("See all")}</Text>
        </MotionPressable>
      ) : null}
    </View>
  );
}
