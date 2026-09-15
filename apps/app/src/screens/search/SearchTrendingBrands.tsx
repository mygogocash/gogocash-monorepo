import { View } from "react-native";
import { Image } from "expo-image";

import type { ResolvedSearchSuggestionItem } from "@mobile/account/searchSuggestionResource";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { useCopy } from "@mobile/i18n/useCopy";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { Text } from "@mobile/theme/AppText";
import { motion } from "@mobile/theme/motion";

import { createSearchScreenStyles } from "./createSearchScreenStyles";

type SearchTrendingBrandsProps = {
  readonly items: readonly ResolvedSearchSuggestionItem[];
  readonly onSelect: (term: string) => void;
};

/**
 * Trending as brand ROWS rather than text chips (owner-approved 2026-08-06).
 *
 * The ranking already had the logo, category and rate — `rankPopularLiveBrandTerms`
 * mapped all of it away to bare strings so it could render chips. A row shows the
 * cashback rate, which on a cashback app's search page is the number people are
 * actually scanning for, and fits roughly five entries above the keyboard where the
 * old banner-plus-chips arrangement fitted about one card row.
 *
 * The heading stays "Trending searches" even though the ranking is by rate today:
 * the owner intends it to become genuinely most-searched once search events are
 * tracked, so the label is deliberately ahead of the data. Tracked separately.
 */
export function SearchTrendingBrands({
  items,
  onSelect,
}: SearchTrendingBrandsProps) {
  const styles = useThemedStyles(createSearchScreenStyles);
  const tc = useCopy();

  if (items.length === 0) {
    return null;
  }

  return (
    <View style={styles.sectionBlock}>
      <Text style={styles.sectionTitle}>{tc("Trending searches")}</Text>
      <View style={styles.trendingBrandList}>
        {items.map((item, index) => (
          <MotionPressable
            accessibilityLabel={item.brand}
            accessibilityRole="button"
            key={`${item.brand}-${index}`}
            onPress={() => onSelect(item.brand)}
            pressScale={motion.scale.subtlePress}
            style={[
              styles.trendingBrandRow,
              index === 0 ? styles.trendingBrandRowFirst : null,
            ]}
          >
            <View
              style={[
                styles.trendingBrandLogo,
                { backgroundColor: item.logoBackground },
              ]}
            >
              {item.logoUri ? (
                <Image
                  accessibilityLabel={`${item.brand} logo`}
                  cachePolicy="memory-disk"
                  contentFit="contain"
                  source={{ uri: item.logoUri }}
                  style={styles.trendingBrandLogoImage}
                />
              ) : (
                <Text
                  numberOfLines={1}
                  style={[
                    styles.trendingBrandLogoText,
                    { color: item.logoTextColor },
                  ]}
                >
                  {item.logoText}
                </Text>
              )}
            </View>
            <View style={styles.trendingBrandCopy}>
              <Text numberOfLines={1} style={styles.trendingBrandName}>
                {item.brand}
              </Text>
              {/* Always rendered, so every row is the same height (owner call). */}
              <Text numberOfLines={1} style={styles.trendingBrandCategory}>
                {tc(item.category)}
              </Text>
            </View>
            {item.cashback ? (
              <Text style={styles.trendingBrandRate}>{item.cashback}</Text>
            ) : null}
          </MotionPressable>
        ))}
      </View>
    </View>
  );
}
