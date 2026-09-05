import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import {
  formatCompareAsOf,
  type CompareCompetitorCaveat,
} from "@mobile/api/compareRank";
import { caveatCopy } from "@mobile/screens/compare/CompareVsCard";
import { compareCopy } from "@mobile/screens/compareCopy";
import { useCopy } from "@mobile/i18n/useCopy";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { Eye as EyeIcon, EyeSlash as EyeSlashIcon } from "@mobile/theme/icons";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { sectionHeaderStyle } from "@mobile/theme/sectionHeader";
import { TAP_TARGET_HIT_SLOP } from "@mobile/theme/tapTarget";
import { typography } from "@mobile/theme/tokens";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

/**
 * GoGoCompare on a shop where the other platform lists the higher rate: a
 * named section with both rates side by side and no call to action — the
 * paste-and-rank form is a dead end from a shop page. Shops we match or beat
 * keep the hero card and its "Rank this shop" button instead.
 *
 * The competitor is "Other" until the member asks who it is. The rate is the
 * comparison, so it is never withheld; only the brand is. The eye toggles it
 * both ways — revealing is not a one-way door, so a member who uncovered the
 * name can put it back.
 */
export function CompareShopSection({
  gogoCashRate,
  shopback,
}: {
  gogoCashRate: string;
  shopback: { rate: string; asOf: string; caveat: CompareCompetitorCaveat };
}) {
  const styles = useThemedStyles(createCompareSectionStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const [platformRevealed, setPlatformRevealed] = useState(false);
  const meta = [
    `${tc(compareCopy.asOf)} ${formatCompareAsOf(shopback.asOf)}`,
    caveatCopy(shopback.caveat, tc),
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <View style={styles.section} testID="shop-compare-section">
      {/* The product name reads "GoGoCompare" in every locale (compareCopy.title). */}
      <Text style={styles.title}>{tc(compareCopy.title)}</Text>
      <View style={styles.table}>
        <View style={styles.row}>
          <Text style={styles.name}>{tc(compareCopy.gogoCashLabel)}</Text>
          <Text style={styles.ourRate} testID="shop-compare-our-rate">
            {gogoCashRate}
          </Text>
        </View>
        <View style={styles.row}>
          <Pressable
            /*
             * The hint rides the accessible NAME rather than
             * accessibilityHint: react-native-web does not forward
             * accessibilityHint at all, and this app IS the web build, so a
             * hint-only affordance would reach nobody on the site.
             * CustomerAuthScreen documents the same native-only gap.
             */
            accessibilityLabel={[
              platformRevealed
                ? tc(compareCopy.shopbackLabel)
                : tc(compareCopy.otherPlatform),
              platformRevealed
                ? tc(compareCopy.otherPlatformHideHint)
                : tc(compareCopy.otherPlatformHint),
            ].join(" · ")}
            accessibilityRole="button"
            accessibilityState={{ expanded: platformRevealed }}
            /*
             * `accessibilityState` alone leaves aria-expanded UNSET on web —
             * the same gap CustomerFaqAccordion documents. Native reads the
             * state; the web build needs the attribute spelled out.
             */
            aria-expanded={platformRevealed}
            hitSlop={TAP_TARGET_HIT_SLOP}
            onPress={() => setPlatformRevealed((revealed) => !revealed)}
            style={styles.otherControl}
            testID="shop-compare-other-toggle"
          >
            <Text
              style={styles.name}
              testID={
                platformRevealed ? "shop-compare-other-revealed" : undefined
              }
            >
              {platformRevealed
                ? tc(compareCopy.shopbackLabel)
                : tc(compareCopy.otherPlatform)}
            </Text>
            {/*
             * Open eye = "tap to see"; struck-through eye = "tap to hide".
             * The icon states what the tap will do, matching the password
             * reveal pattern members already know.
             */}
            {platformRevealed ? (
              <EyeSlashIcon
                color={colors.muted}
                size={16}
                strokeWidth={typography.iconStrokeWidth}
              />
            ) : (
              <EyeIcon
                color={colors.muted}
                size={16}
                strokeWidth={typography.iconStrokeWidth}
              />
            )}
          </Pressable>
          <Text style={styles.theirRate} testID="shop-compare-their-rate">
            {shopback.rate}
          </Text>
        </View>
      </View>
      {meta ? (
        <Text style={styles.meta} testID="shop-compare-as-of">
          {meta}
        </Text>
      ) : null}
    </View>
  );
}

function createCompareSectionStyles(colors: ThemeColors) {
  const tableText = {
    fontFamily: typography.family,
    fontSize: 15,
    fontWeight: "600" as const,
    lineHeight: 20,
  };
  return StyleSheet.create({
    // Matches the tracking section's rhythm — this reads as its sibling.
    section: {
      gap: 24,
    },
    title: sectionHeaderStyle(colors),
    table: {
      borderTopColor: colors.border,
      borderTopWidth: 1,
    },
    row: {
      alignItems: "center",
      borderBottomColor: colors.border,
      borderBottomWidth: 1,
      flexDirection: "row",
      gap: 12,
      justifyContent: "space-between",
      // 20px line-height + 12 either side clears the 44pt floor on web, where
      // hitSlop does nothing and the painted box IS the tap target.
      paddingVertical: 12,
    },
    otherControl: {
      alignItems: "center",
      flexDirection: "row",
      flexShrink: 1,
      gap: 6,
    },
    name: {
      ...tableText,
      color: colors.ink,
    },
    ourRate: {
      ...tableText,
      color: colors.primary,
    },
    theirRate: {
      ...tableText,
      color: colors.muted,
    },
    meta: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 14,
      fontWeight: typography.bodyWeight,
      lineHeight: 20,
    },
  });
}
