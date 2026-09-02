import { StyleSheet, Text, View } from "react-native";

import {
  formatCompareAsOf,
  type CompareCompetitorCaveat,
} from "@mobile/api/compareRank";
import { caveatCopy } from "@mobile/screens/compare/CompareVsCard";
import { compareCopy } from "@mobile/screens/compareCopy";
import { useCopy } from "@mobile/i18n/useCopy";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { sectionHeaderStyle } from "@mobile/theme/sectionHeader";
import { typography } from "@mobile/theme/tokens";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

/**
 * GoGoCompare on a shop where Shopback lists the higher rate: a named section
 * carrying both rates and nothing else. It deliberately offers no call to
 * action — the link used to land on the paste-and-rank form, which is a dead
 * end from a shop page. Shops we match or beat keep the hero card and its
 * "Rank this shop" button instead.
 */
export function CompareShopSection({
  gogoCashRate,
  shopback,
}: {
  gogoCashRate: string;
  shopback: { rate: string; asOf: string; caveat: CompareCompetitorCaveat };
}) {
  const styles = useThemedStyles(createCompareSectionStyles);
  const tc = useCopy();
  const line = [
    `${tc(compareCopy.gogoCashLabel)} ${gogoCashRate}`,
    `${tc(compareCopy.shopbackLabel)} ${shopback.rate}`,
    `${tc(compareCopy.asOf)} ${formatCompareAsOf(shopback.asOf)}`,
    caveatCopy(shopback.caveat, tc),
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <View style={styles.section} testID="shop-compare-section">
      {/* The product name reads "GoGoCompare" in every locale (compareCopy.title). */}
      <Text style={styles.title}>{tc(compareCopy.title)}</Text>
      <Text style={styles.line}>{line}</Text>
    </View>
  );
}

function createCompareSectionStyles(colors: ThemeColors) {
  return StyleSheet.create({
    // Matches the tracking section's rhythm — this reads as its sibling.
    section: {
      gap: 24,
    },
    title: sectionHeaderStyle(colors),
    line: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 14,
      fontWeight: typography.bodyWeight,
      lineHeight: 20,
    },
  });
}
