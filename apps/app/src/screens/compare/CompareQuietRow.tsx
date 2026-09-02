import { Link } from "expo-router";
import { Pressable, StyleSheet, Text, View } from "react-native";

import {
  formatCompareAsOf,
  type CompareCompetitorCaveat,
} from "@mobile/api/compareRank";
import { caveatCopy } from "@mobile/screens/compare/CompareVsCard";
import { compareCopy } from "@mobile/screens/compareCopy";
import { useCopy } from "@mobile/i18n/useCopy";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { typography } from "@mobile/theme/tokens";

/**
 * The demoted comparison for a shop where Shopback lists a higher rate. One
 * muted line under the tracking steps keeps both rates visible without
 * competing with the headline rate; shops where we win keep the card.
 */
export function CompareQuietRow({
  gogoCashRate,
  shopback,
  rankHref,
}: {
  gogoCashRate: string;
  shopback: { rate: string; asOf: string; caveat: CompareCompetitorCaveat };
  rankHref: string;
}) {
  const styles = useThemedStyles(createQuietRowStyles);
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
    <View style={styles.wrap} testID="shop-compare-quiet-row">
      <Text style={styles.line}>{line}</Text>
      <Link asChild href={rankHref as never}>
        {/* Standalone text link: the 44pt floor applies, so the box carries it. */}
        <Pressable accessibilityRole="link" style={styles.link}>
          <Text style={styles.linkText}>{tc(compareCopy.compareRates)} ›</Text>
        </Pressable>
      </Link>
    </View>
  );
}

function createQuietRowStyles(colors: ThemeColors) {
  return StyleSheet.create({
    wrap: {
      gap: 2,
    },
    line: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 14,
      fontWeight: typography.bodyWeight,
      lineHeight: 20,
    },
    link: {
      alignSelf: "flex-start",
      justifyContent: "center",
      minHeight: 44,
    },
    linkText: {
      color: colors.primaryDark,
      fontFamily: typography.family,
      fontSize: 14,
      fontWeight: "600",
      lineHeight: 20,
      // Text buttons read as links only when underlined (docs/UI_DESIGN_SYSTEM.md 3).
      textDecorationLine: "underline",
    },
  });
}
