import { StyleSheet } from "react-native";

import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import { radii, spacing, typography } from "@mobile/theme/tokens";

export function createSearchScreenStyles(colors: ThemeColors) {
  return StyleSheet.create({
    screen: {
      backgroundColor: colors.background,
      flex: 1,
    },
    header: {
      alignItems: "center",
      backgroundColor: colors.card,
      borderBottomColor: colors.border,
      borderBottomWidth: 1,
      flexDirection: "row",
      gap: spacing.sm,
      paddingBottom: spacing.sm,
      paddingHorizontal: spacing.md,
    },
    backButton: {
      alignItems: "center",
      borderRadius: radii.chip,
      height: 44,
      justifyContent: "center",
      width: 44,
    },
    searchFieldShell: {
      alignItems: "center",
      backgroundColor: colors.field,
      borderColor: colors.border,
      borderRadius: radii.chip,
      borderWidth: 1,
      flex: 1,
      flexDirection: "row",
      gap: spacing.sm,
      minHeight: 48,
      paddingHorizontal: spacing.md,
    },
    searchFieldShellFocused: {
      borderColor: colors.primaryDark,
    },
    searchInput: {
      color: colors.ink,
      flex: 1,
      fontFamily: typography.family,
      fontSize: typography.label,
      fontWeight: typography.bodyWeight,
      minWidth: 0,
      padding: 0,
    },
    submitButton: {
      alignItems: "center",
      backgroundColor: colors.primary,
      borderRadius: 24,
      height: 48,
      justifyContent: "center",
      width: 48,
    },
    scrollContent: {
      alignSelf: "center",
      gap: spacing.md,
      paddingBottom: spacing.xl,
      paddingTop: spacing.md,
      width: "100%",
    },
    sectionBlock: {
      gap: spacing.sm,
    },
    sectionHeaderRow: {
      alignItems: "center",
      flexDirection: "row",
      justifyContent: "space-between",
      marginBottom: spacing.xs,
    },
    sectionTitle: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 16,
      fontWeight: "700",
    },
    sectionSubtitle: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 13,
      fontWeight: "500",
      lineHeight: 18,
      marginBottom: spacing.sm,
    },
    clearHistoryButton: {
      alignItems: "center",
      borderRadius: radii.chip,
      flexDirection: "row",
      gap: spacing.xs,
      minHeight: 44,
      paddingHorizontal: spacing.xs,
    },
    clearHistoryLabel: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 13,
      fontWeight: "600",
    },
    recentScrollContent: {
      gap: spacing.sm,
      paddingRight: spacing.sm,
    },
    recentRow: {
      flexDirection: "row",
      gap: spacing.sm,
    },
    recentChip: {
      alignItems: "center",
      backgroundColor: pickThemed(colors, colors.fieldMuted, colors.field),
      borderColor: colors.border,
      borderRadius: 999,
      borderWidth: 1,
      flexDirection: "row",
      gap: spacing.xs,
      maxWidth: 220,
      minHeight: 44,
      paddingLeft: 12,
      paddingRight: 8,
      paddingVertical: 0,
    },
    recentChipSelect: {
      alignItems: "center",
      flex: 1,
      flexDirection: "row",
      // Keep the label on the chip's vertical center with clock + remove (#1125).
      // Do NOT put `flex: 1` on recentChipText — RN paints glyphs at the top of a
      // stretched Text box, which floated brand names above the icons.
      justifyContent: "center",
      minHeight: 44,
      minWidth: 0,
    },
    recentChipLeading: {
      alignItems: "center",
      height: 32,
      justifyContent: "center",
      width: 20,
    },
    recentChipText: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 14,
      fontWeight: "600",
      lineHeight: 18,
      minWidth: 0,
      textAlignVertical: "center",
    },
    recentChipRemove: {
      alignItems: "center",
      borderRadius: radii.chip,
      height: 32,
      justifyContent: "center",
      width: 32,
    },
    // Trending brand rows (replaced the chip rail + the non-tappable popular
    // banner). A 44pt row keeps the tap target at the HIG minimum without the
    // chips' extra vertical padding, so five rows clear the keyboard.
    /*
     * The rows live in their OWN container with no gap. sectionBlock carries
     * `gap: spacing.sm` (10), which sat BETWEEN the rows while each row's divider
     * is on its top edge — so the line had 10pt above it and only the row's 6pt
     * padding below, visibly off-centre. Gapless here means the divider falls
     * between two equal 6pt paddings. The heading still gets sectionBlock's gap.
     */
    trendingBrandList: {
      gap: 0,
    },
    trendingBrandRow: {
      alignItems: "center",
      borderTopColor: colors.border,
      borderTopWidth: 1,
      flexDirection: "row",
      gap: spacing.sm,
      minHeight: 44,
      paddingVertical: 6,
    },
    trendingBrandRowFirst: {
      borderTopWidth: 0,
    },
    trendingBrandLogo: {
      alignItems: "center",
      borderRadius: radii.sm,
      height: 36,
      justifyContent: "center",
      overflow: "hidden",
      width: 36,
    },
    trendingBrandLogoImage: {
      height: "100%",
      width: "100%",
    },
    trendingBrandLogoText: {
      fontFamily: typography.family,
      fontSize: 11,
      fontWeight: "700",
    },
    trendingBrandCopy: {
      flex: 1,
      minWidth: 0,
    },
    trendingBrandName: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 14,
      fontWeight: "600",
      lineHeight: 18,
    },
    trendingBrandCategory: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 11,
      fontWeight: typography.bodyWeight,
      lineHeight: 15,
    },
    trendingBrandRate: {
      color: colors.primaryDark,
      flexShrink: 0,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "700",
    },
    sectionDivider: {
      backgroundColor: "rgba(0, 170, 128, 0.12)",
      height: 1,
    },
    suggestionsGrid: {
      flexDirection: "row",
      flexWrap: "wrap",
    },
    seeAllButton: {
      alignSelf: "flex-start",
      borderRadius: radii.chip,
      justifyContent: "center",
      marginTop: spacing.xs,
      minHeight: 44,
      paddingHorizontal: spacing.xs,
      paddingVertical: spacing.xs,
    },
    // Normal weight — it is a link, not a heading (design feedback 2026-07-10).
    seeAllLabel: {
      color: colors.primaryDark,
      fontFamily: typography.family,
      fontSize: 14,
      fontWeight: "400",
    },
    resultsSection: {
      gap: spacing.sm,
    },
    resultsHeading: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 16,
      fontWeight: "700",
    },
    resultsSubheading: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 13,
      fontWeight: "500",
    },
    noMatchCard: {
      backgroundColor: pickThemed(colors, colors.fieldMuted, colors.field),
      borderRadius: radii.md,
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 14,
      fontWeight: "500",
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.md,
    },
    resultList: {
      gap: spacing.sm,
    },
  });
}
