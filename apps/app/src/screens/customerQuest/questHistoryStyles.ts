import { StyleSheet } from "react-native";

import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import { sectionHeaderStyle } from "@mobile/theme/sectionHeader";
import { radii, spacing, typography } from "@mobile/theme/tokens";

/**
 * Quest History page styles (period picker, monthly bars) and the player
 * summary dialog. Merged into `createQuestScreenStyles`, so every quest
 * component still reads one `styles` object.
 */
export function createQuestHistoryStyles(colors: ThemeColors) {
  return StyleSheet.create({
    historySection: {
      gap: spacing.sm,
    },
    historySectionTitle: sectionHeaderStyle(colors),
    historySectionHint: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.caption,
      lineHeight: 18,
    },
    // #1417 — title and the round's days-left badge share a row now that this is
    // the leading section.
    historyLeaderboardHeading: {
      alignItems: "center",
      flexDirection: "row",
      gap: spacing.sm,
      justifyContent: "space-between",
    },
    historyDaysLeftBadge: {
      alignSelf: "flex-start",
      backgroundColor: pickThemed(colors, "#E6FAF5", colors.primarySoft),
      borderRadius: radii.chip,
      paddingHorizontal: spacing.sm,
      paddingVertical: 4,
    },
    historyDaysLeftText: {
      color: colors.primaryDark,
      fontFamily: typography.family,
      fontSize: 13,
      fontWeight: "600",
    },
    historyMonthlyCard: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: radii.lg,
      borderWidth: 1,
      gap: spacing.md,
      marginTop: spacing.xs,
      padding: spacing.lg,
    },
    historyMonthlyRow: {
      alignItems: "center",
      flexDirection: "row",
      gap: spacing.sm,
    },
    historyMonthlyLabel: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 15,
      width: 96,
    },
    historyMonthlyBarTrack: {
      backgroundColor: colors.background,
      borderRadius: radii.chip,
      flex: 1,
      height: 10,
      overflow: "hidden",
    },
    historyMonthlyBarFill: {
      backgroundColor: colors.primary,
      borderRadius: radii.chip,
      height: "100%",
    },
    historyMonthlyPoints: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "600",
      textAlign: "right",
      width: 64,
    },
    historyPickerCard: {
      backgroundColor: colors.background,
      borderColor: colors.border,
      borderRadius: radii.lg,
      borderWidth: 1,
      gap: spacing.sm,
      marginTop: spacing.xs,
      padding: spacing.md,
    },
    historyPickerLabel: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "500",
    },
    historyPickerChips: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: spacing.sm,
    },
    historyChip: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: radii.chip,
      borderWidth: 1,
      paddingHorizontal: spacing.md,
      paddingVertical: 8,
    },
    /**
     * Selected chip. Founder call 2026-08-14: a WHITE label.
     *
     * Superseded 2026-09-12: ONE brand green for every button. The chip briefly used a
     * per-theme split — `accent` on light where white reads 7.91:1, near-black on dark
     * where no green carries white — and the owner replaced it with the brand token in
     * both themes, so the chip matches every other button rather than being more readable
     * than them.
     *
     * THE COST: white on #00CC99 is 2.08:1, under the 4.5:1 bar for this 13pt semibold
     * label. Recorded as a measured fact in `quest-period-chip-contrast`.
     */
    historyChipActive: {
      backgroundColor: colors.primary,
      borderColor: colors.primary,
    },
    historyChipText: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "600",
    },
    historyChipTextActive: {
      color: colors.onPrimary,
    },
    historyPickerSelected: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
    },
    dialogOverlay: {
      alignItems: "center",
      backgroundColor: "rgba(0, 0, 0, 0.45)",
      flex: 1,
      justifyContent: "center",
      padding: spacing.lg,
    },
    dialogCard: {
      backgroundColor: colors.card,
      borderRadius: radii.lg,
      gap: spacing.md,
      maxWidth: 420,
      padding: spacing.lg,
      width: "100%",
    },
    dialogHeader: {
      alignItems: "center",
      flexDirection: "row",
      justifyContent: "space-between",
    },
    dialogTitle: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 17,
      fontWeight: "700",
    },
    dialogClose: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "600",
    },
    dialogPlayerName: {
      color: colors.accent,
      fontFamily: typography.family,
      fontSize: 20,
      fontWeight: "700",
    },
    dialogStatsRow: {
      flexDirection: "row",
      gap: spacing.md,
    },
    dialogStat: {
      backgroundColor: colors.background,
      borderRadius: radii.md,
      flex: 1,
      gap: spacing.xs,
      padding: spacing.md,
    },
    dialogStatLabel: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 13,
    },
    dialogStatValue: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 22,
      fontWeight: "700",
    },
    dialogRewardsTitle: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "600",
    },
    dialogNoRewards: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
      lineHeight: 18,
    },
  });
}
