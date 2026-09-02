import { Link } from "expo-router";
import { Pressable, StyleSheet, Text, View } from "react-native";

import {
  formatCompareAsOf,
  formatMinorBaht,
  type CompareCompetitorCaveat,
} from "@mobile/api/compareRank";
import { compareCopy } from "@mobile/screens/compareCopy";
import { useCopy } from "@mobile/i18n/useCopy";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, spacing, typography } from "@mobile/theme/tokens";

export function caveatCopy(
  caveat: CompareCompetitorCaveat,
  tc: (value: string) => string,
): string | null {
  if (caveat === "in_app_only") return tc(compareCopy.caveatInApp);
  if (caveat === "web_excluded") return tc(compareCopy.caveatWebExcluded);
  return null;
}

export function CompareVsCard({
  gogoCashRate,
  shopback,
  rankHref,
  expectedCbMinor,
  youPayMinor,
  shopbackExpectedCbMinor,
  beatsShopback,
  estimatesVisible,
  showHeading = true,
}: {
  gogoCashRate: string;
  shopback: {
    rate: string;
    asOf: string;
    caveat: CompareCompetitorCaveat;
  } | null;
  rankHref?: string;
  expectedCbMinor?: number | null;
  youPayMinor?: number | null;
  shopbackExpectedCbMinor?: number | null;
  beatsShopback?: boolean | null;
  estimatesVisible?: boolean;
  showHeading?: boolean;
}) {
  const styles = useThemedStyles(createVsCardStyles);
  const tc = useCopy();
  const shopbackNote = shopback
    ? [
        `${tc(compareCopy.asOf)} ${formatCompareAsOf(shopback.asOf)}`,
        caveatCopy(shopback.caveat, tc),
      ]
        .filter(Boolean)
        .join(" · ")
    : null;

  return (
    <View style={styles.card}>
      {showHeading ? (
        <Text style={styles.heading}>{tc(compareCopy.chip)}</Text>
      ) : null}
      <View style={styles.row}>
        <Text style={styles.platform}>{tc(compareCopy.gogoCashLabel)}</Text>
        <Text style={styles.ourRate}>{gogoCashRate}</Text>
      </View>
      {estimatesVisible && expectedCbMinor != null ? (
        <Text style={styles.metric}>
          {tc(compareCopy.estCashback)} {formatMinorBaht(expectedCbMinor)}
          {" · "}
          {tc(compareCopy.estimateNote)}
        </Text>
      ) : null}
      {estimatesVisible && youPayMinor != null ? (
        <Text style={styles.metric}>
          {tc(compareCopy.youPay)} {formatMinorBaht(youPayMinor)}
        </Text>
      ) : null}
      {shopback ? (
        <>
          <View style={styles.row}>
            <Text style={styles.platform}>{tc(compareCopy.shopbackLabel)}</Text>
            <Text style={styles.theirRate}>{shopback.rate}</Text>
          </View>
          {shopbackNote ? (
            <Text style={styles.note}>{shopbackNote}</Text>
          ) : null}
          {estimatesVisible && shopbackExpectedCbMinor != null ? (
            <Text style={styles.note}>
              {tc(compareCopy.shopbackEst)}{" "}
              {formatMinorBaht(shopbackExpectedCbMinor)}
            </Text>
          ) : null}
          {beatsShopback === true ? (
            <Text style={styles.win}>{tc(compareCopy.beatsShopback)}</Text>
          ) : null}
          {beatsShopback === false ? (
            <Text style={styles.note}>{tc(compareCopy.shopbackHigher)}</Text>
          ) : null}
        </>
      ) : null}
      {rankHref ? (
        <Link asChild href={rankHref as never}>
          <Pressable accessibilityRole="link" style={styles.rankButton}>
            <Text style={styles.rankButtonText}>
              {tc(compareCopy.rankThisShop)}
            </Text>
          </Pressable>
        </Link>
      ) : null}
    </View>
  );
}

function createVsCardStyles(colors: ThemeColors) {
  return StyleSheet.create({
    card: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: radii.md,
      borderWidth: 1,
      gap: spacing.sm,
      padding: spacing.md,
    },
    heading: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "700",
    },
    row: {
      alignItems: "baseline",
      flexDirection: "row",
      justifyContent: "space-between",
      gap: spacing.md,
    },
    platform: {
      color: colors.ink,
      flexShrink: 1,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "600",
    },
    ourRate: {
      color: colors.primary,
      fontFamily: typography.family,
      fontSize: 20,
      fontWeight: "700",
    },
    theirRate: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 18,
      fontWeight: "600",
    },
    note: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 13,
      lineHeight: 18,
    },
    metric: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 14,
    },
    win: {
      color: colors.primary,
      fontFamily: typography.family,
      fontSize: 13,
      fontWeight: "600",
    },
    rankButton: {
      alignItems: "center",
      alignSelf: "flex-start",
      borderColor: colors.primary,
      borderRadius: radii.chip,
      borderWidth: 1,
      justifyContent: "center",
      minHeight: 44,
      marginTop: spacing.xs,
      paddingHorizontal: spacing.lg,
    },
    rankButtonText: {
      color: colors.primary,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "600",
    },
  });
}
