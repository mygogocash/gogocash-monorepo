import { StyleSheet } from "react-native";

import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import { radii, spacing, typography } from "@mobile/theme/tokens";

import { createQuestHistoryStyles } from "./questHistoryStyles";
import {
  QUEST_DESKTOP_COLUMN_GAP,
  QUEST_DESKTOP_PRIMARY_FLEX,
  QUEST_DESKTOP_RAIL_FLEX,
  questActiveTabTint,
} from "./questScreenModel";

// Scroll viewport shows ~10 rank rows; the list itself targets ~20 participants.
const QUEST_LEADERBOARD_SCROLL_VISIBLE_ROWS = 10;
const QUEST_LEADERBOARD_ROW_MIN_HEIGHT = 72;

/**
 * Concentric corners: the track's radius is the segment's radius plus the track
 * padding, so both curves stay parallel instead of one reading tighter.
 */
const QUEST_TAB_TRACK_PADDING = 4;

export function createQuestScreenStyles(colors: ThemeColors) {
  return {
    ...createQuestHistoryStyles(colors),
    ...StyleSheet.create({
      // #1864 — the empty/loading/error lines moved to the shared CustomerRouteState.
      heroBanner: {
        // Explicit height is required: RN Image otherwise takes the bitmap's
        // intrinsic height (the bundled banner is 675px tall). contain so an
        // admin upload that misses 1200x675 is not cover-cropped.
        backgroundColor: colors.card,
        borderRadius: radii.lg,
        overflow: "hidden",
        width: "100%",
      },
      // The segmented track (owner-approved 2026-08-06). The active fill is
      // 1.04:1 against the track in both themes, so the fill alone is invisible
      // and the mint label would be carrying the state by colour alone. No two
      // surfaces in the dark palette reach 3:1 against each other, so a
      // perceivable boundary has to come from a border.
      tabStrip: {
        backgroundColor: colors.fieldMuted,
        borderColor: colors.border,
        borderRadius: radii.sm + QUEST_TAB_TRACK_PADDING,
        borderWidth: 1,
        flexDirection: "row",
        gap: QUEST_TAB_TRACK_PADDING,
        padding: QUEST_TAB_TRACK_PADDING,
      },
      tabButton: {
        alignItems: "center",
        borderRadius: radii.sm,
        // Every segment carries the border so only its COLOUR changes on selection.
        // Adding the border on activation instead would move the label by 1px.
        borderColor: "transparent",
        borderWidth: 1,
        flexDirection: "row",
        gap: spacing.xs,
        justifyContent: "center",
        // The pressable IS the segment, so 44 has to live here rather than on the
        // track — the track's own padding is not tappable.
        minHeight: 44,
        // RN Web inherits the browser/OS accent for its default outline. Keep
        // focus inside the product palette through tabButtonFocused below.
        outlineColor: "transparent",
        outlineWidth: 0,
        paddingHorizontal: spacing.sm,
      },
      tabButtonActive: {
        backgroundColor: colors.card,
        /**
         * The fill is 1.04:1 against the track in BOTH themes (#1A1F1D on #161B19,
         * #FFFFFF on #FAFAFA), so this border is what actually makes the selection
         * perceptible. Per-theme because one green cannot serve both: mint reaches
         * 8.4:1 on the dark track but only 2.0:1 on the near-white one, under the 3:1
         * a UI boundary needs. accentSoft gets light mode to 4.9:1.
         */
        borderColor: pickThemed(colors, colors.accentSoft, colors.primary),
      },
      // Keyboard focus ring, kept from the shared-tabs a11y fix.
      tabButtonFocused: {
        borderColor: colors.primary,
      },
      /**
       * The selected tab and Task.
       *
       * flexShrink 0 is the guarantee: it makes clipping these two impossible rather
       * than merely unlikely. flexGrow 1 is the balance — surplus space is split
       * evenly across all three segments instead of piling onto the one that can
       * absorb it, which otherwise left a 235pt tab holding an 87pt label.
       *
       * Growing does not reintroduce the equal-thirds bug it replaced: flexBasis
       * stays auto, so each segment starts at its own content width and only the
       * LEFTOVER is shared. Labels are the same weight in both states, so the content
       * widths — and therefore every segment's final width — do not change when the
       * selection moves. Task measures the same whichever tab is open.
       */
      tabSegmentKeepsLabel: {
        flexGrow: 1,
        flexShrink: 0,
      },
      /**
       * The remaining tab: grows on equal terms when there is room, and is the only
       * one that gives width back when there is not. minWidth 0 is required —
       * without it a flex child refuses to shrink below its own content, so the row
       * would grow wider than the track instead of the label truncating.
       */
      tabSegmentAbsorbs: {
        flexGrow: 1,
        flexShrink: 1,
        minWidth: 0,
      },
      // Normal weight — the fill + colour already mark the active tab
      // (design feedback 2026-07-10).
      tabText: {
        color: colors.muted,
        flexShrink: 1,
        fontFamily: typography.family,
        fontSize: typography.caption,
        fontWeight: "400",
        textAlign: "center",
      },
      tabTextActive: {
        color: questActiveTabTint(colors),
      },
      questGrid: {
        gap: spacing.lg,
      },
      questGridDesktop: {
        flexDirection: "row",
        gap: QUEST_DESKTOP_COLUMN_GAP,
      },
      questColumn: {
        gap: spacing.md,
        minWidth: 0,
      },
      questColumnPrimary: {
        flexGrow: QUEST_DESKTOP_PRIMARY_FLEX,
        flexShrink: 1,
        flexBasis: 0,
      },
      questColumnRail: {
        flexGrow: QUEST_DESKTOP_RAIL_FLEX,
        flexShrink: 1,
        flexBasis: 0,
      },
      howToEarnImage: {
        borderRadius: radii.md,
        width: "100%",
      },
      promoImage: {
        borderRadius: radii.md,
        width: "100%",
      },
      leaderboardPanel: {
        gap: spacing.lg,
        width: "100%",
      },
      questScoringNotice: {
        backgroundColor: pickThemed(colors, "#F1FFFC", colors.primarySoft),
        borderColor: colors.primary,
        borderRadius: radii.md,
        borderWidth: 1,
        gap: spacing.xs,
        padding: spacing.md,
      },
      questScoringTitle: {
        color: colors.primaryDark,
        fontFamily: typography.family,
        fontSize: typography.body,
        fontWeight: "700",
      },
      questScoringBody: {
        color: colors.muted,
        fontFamily: typography.family,
        fontSize: typography.caption,
        lineHeight: typography.captionLineHeight,
      },
      questResourceState: {
        alignItems: "center",
        gap: spacing.sm,
        paddingVertical: spacing.md,
      },
      questResourceMessage: {
        color: colors.muted,
        fontFamily: typography.family,
        fontSize: typography.caption,
        lineHeight: typography.captionLineHeight,
        textAlign: "center",
      },
      questRetryButton: {
        alignItems: "center",
        backgroundColor: colors.primary,
        borderRadius: radii.chip,
        justifyContent: "center",
        minHeight: 44,
        paddingHorizontal: spacing.md,
        paddingVertical: spacing.sm,
      },
      questRetryText: {
        color: colors.onPrimary,
        fontFamily: typography.family,
        fontSize: typography.label,
        fontWeight: "600",
      },
      questLeaderboardLoading: {
        gap: spacing.sm,
        paddingVertical: spacing.sm,
      },
      questLeaderboardLoadingRow: {
        alignItems: "center",
        flexDirection: "row",
        gap: spacing.md,
        minHeight: QUEST_LEADERBOARD_ROW_MIN_HEIGHT,
      },
      // Task rows share the leaderboard rank-row size pattern (avatar/name/points).
      taskPanel: {
        gap: 0,
        paddingTop: spacing.md,
      },
      // Quest task list typography ladder (#1336). Header > task title > points
      // pill, enforced by a strict-ordering test — all three were flat 18pt, so
      // the repeated dark task rows out-shouted the single accent-coloured
      // header and the list read as having no hierarchy at all.
      taskTitle: {
        color: colors.accent,
        fontFamily: typography.family,
        fontSize: 22,
        fontWeight: "600",
        lineHeight: 28,
        marginBottom: spacing.sm,
      },
      // Sits under the task header at label size so the #1336 ladder
      // (header > task title > points pill) is untouched.
      taskResetNote: {
        color: colors.muted,
        fontFamily: typography.family,
        fontSize: typography.label,
        lineHeight: typography.labelLineHeight,
        marginBottom: spacing.sm,
      },
      taskResourceState: {
        alignItems: "flex-start",
        gap: spacing.sm,
        paddingVertical: spacing.sm,
      },
      taskResourceMessage: {
        color: colors.muted,
        fontFamily: typography.family,
        fontSize: typography.label,
        lineHeight: typography.labelLineHeight,
        paddingVertical: spacing.sm,
      },
      taskRetryButton: {
        backgroundColor: colors.primary,
        borderRadius: radii.chip,
        minHeight: 44,
        paddingHorizontal: spacing.md,
        paddingVertical: spacing.sm,
      },
      taskRetryText: {
        color: colors.onPrimary,
        fontFamily: typography.family,
        fontSize: typography.label,
        fontWeight: "600",
      },
      taskRow: {
        alignItems: "center",
        borderBottomColor: colors.border,
        borderBottomWidth: StyleSheet.hairlineWidth,
        flexDirection: "row",
        gap: spacing.md,
        minHeight: 72,
        paddingVertical: spacing.md,
      },
      taskLogo: {
        alignItems: "center",
        borderRadius: radii.chip,
        height: 46,
        justifyContent: "center",
        overflow: "hidden",
        width: 46,
      },
      taskCopy: {
        flex: 1,
        gap: 2,
        minWidth: 0,
      },
      // Rung 2 of the #1336 ladder: below taskTitle, above taskPointsText.
      taskName: {
        color: colors.ink,
        fontFamily: typography.family,
        fontSize: 17,
        fontWeight: typography.labelWeight,
        lineHeight: 22,
      },
      taskProgress: {
        color: colors.muted,
        fontFamily: typography.family,
        fontSize: typography.caption,
        lineHeight: typography.captionLineHeight,
      },
      taskState: {
        color: colors.muted,
        fontFamily: typography.family,
        fontSize: typography.caption,
        fontWeight: "500",
        lineHeight: typography.captionLineHeight,
      },
      taskStateCompleted: {
        color: colors.primaryDark,
      },
      taskStateCompensated: {
        color: colors.danger,
      },
      taskCapState: {
        color: colors.accentSoft,
        fontFamily: typography.family,
        fontSize: typography.caption,
        fontWeight: "600",
        lineHeight: typography.captionLineHeight,
      },
      // Reward chip — secondary badge sized with the rank-row points scale.
      taskPointsPill: {
        alignItems: "center",
        backgroundColor: pickThemed(colors, "#E8FBF5", colors.primarySoft),
        borderColor: pickThemed(
          colors,
          "rgba(16, 185, 129, 0.35)",
          colors.border,
        ),
        borderRadius: radii.chip,
        borderWidth: 1,
        flexDirection: "row",
        flexShrink: 0,
        gap: spacing.xs,
        justifyContent: "center",
        minHeight: 32,
        paddingHorizontal: spacing.md,
        paddingVertical: 6,
      },
      // Rung 3 of the #1336 ladder: the reward is an action label, not content —
      // it must never compete with the task title it belongs to.
      taskPointsText: {
        color: colors.primaryDark,
        fontFamily: typography.family,
        fontSize: typography.caption,
        fontWeight: "500",
        letterSpacing: 0.1,
        lineHeight: typography.captionLineHeight,
      },
      leaderboardCard: {
        gap: spacing.sm,
      },
      // Desktop/mobile leaderboard: ~10 rows visible, scroll through ~20+.
      rankListScroll: {
        maxHeight:
          QUEST_LEADERBOARD_SCROLL_VISIBLE_ROWS *
          QUEST_LEADERBOARD_ROW_MIN_HEIGHT,
      },
      /**
       * The fill is an svg wash painted behind the content (founder call 2026-08-14, option
       * B), so this carries NO backgroundColor — a flat colour here would cover the gradient.
       * `overflow: hidden` is what clips the wash to the rounded corners.
       */
      myRankCard: {
        borderColor: colors.primary,
        borderRadius: radii.xl,
        borderWidth: 1,
        overflow: "hidden",
      },
      myRankBody: {
        backgroundColor: "transparent",
        gap: spacing.sm,
        padding: spacing.md,
      },
      myRankTopRow: {
        alignItems: "flex-end",
        flexDirection: "row",
        justifyContent: "space-between",
      },
      myRankHeadlineBlock: {
        flexShrink: 1,
        minWidth: 0,
      },
      /** The position leads the card — the one number the eye should land on. */
      myRankHeadline: {
        color: colors.primaryDark,
        fontFamily: typography.family,
        fontSize: 40,
        fontWeight: "700",
        lineHeight: 46,
      },
      myRankPointsBlock: {
        alignItems: "flex-end",
        flexShrink: 1,
        minWidth: 0,
      },
      myRankPointsRow: {
        alignItems: "center",
        flexDirection: "row",
        gap: 4,
      },
      myRankPointsValue: {
        color: colors.ink,
        fontFamily: typography.family,
        fontSize: 22,
        fontWeight: "700",
      },
      myRankTargetText: {
        color: colors.muted,
        fontFamily: typography.family,
        fontSize: 15,
      },
      myRankDivider: {
        backgroundColor: pickThemed(colors, "#DCF3EC", colors.border),
        height: 1,
        marginTop: spacing.xs,
      },
      myRankLegendRow: {
        flexDirection: "row",
        gap: spacing.md,
      },
      myRankLegend: {
        alignItems: "center",
        flexDirection: "row",
        flexShrink: 1,
        gap: 6,
        minWidth: 0,
      },
      myRankLegendDot: {
        borderRadius: 4,
        height: 8,
        width: 8,
      },
      myRankLegendDotSpending: {
        backgroundColor: colors.primary,
      },
      myRankLegendDotTasks: {
        backgroundColor: pickThemed(colors, "#CDEAE0", colors.fieldMuted),
      },
      myRankLegendText: {
        color: colors.muted,
        flexShrink: 1,
        fontFamily: typography.family,
        fontSize: 13,
      },
      myRankLabel: {
        color: colors.muted,
        fontFamily: typography.family,
        fontSize: typography.caption,
        textAlign: "center",
      },
      leaderboardHeader: {
        alignItems: "center",
        flexDirection: "row",
        justifyContent: "space-between",
        gap: spacing.sm,
        marginBottom: spacing.sm,
      },
      leaderboardTitleRow: {
        alignItems: "center",
        flexDirection: "row",
        flex: 1,
        gap: spacing.sm,
        minWidth: 0,
      },
      leaderboardEmoji: {
        fontSize: 28,
        lineHeight: 32,
      },
      leaderboardTitle: {
        color: colors.accent,
        fontFamily: typography.family,
        fontSize: 28,
        fontWeight: "600",
      },
      historyButton: {
        alignItems: "center",
        flexDirection: "row",
        gap: spacing.xs,
        justifyContent: "flex-end",
      },
      historyLink: {
        color: colors.primaryDark,
        fontFamily: typography.family,
        fontSize: typography.body,
        fontWeight: typography.bodyWeight,
        textDecorationLine: "underline",
      },
      rankRow: {
        alignItems: "center",
        borderBottomColor: colors.border,
        borderBottomWidth: 1,
        flexDirection: "row",
        gap: spacing.sm,
        minHeight: 52,
        paddingVertical: spacing.xs,
      },
      /**
       * Design D (Quest History): two lines, so the name owns the full width and cannot be
       * truncated the way five-across could. Taller than the compact row on purpose — the
       * height buys a name that always reads.
       */
      rankRowStacked: {
        alignItems: "center",
        borderBottomColor: colors.border,
        borderBottomWidth: 1,
        flexDirection: "row",
        gap: spacing.sm,
        minHeight: 64,
        outlineColor: "transparent",
        outlineWidth: 0,
        paddingVertical: spacing.sm,
      },
      rankStackedBody: {
        flex: 1,
        gap: 4,
        minWidth: 0,
      },
      rankStackedMeta: {
        alignItems: "center",
        flexDirection: "row",
        gap: 6,
      },
      rankNameStacked: {
        color: colors.ink,
        fontFamily: typography.family,
        fontSize: 17,
        fontWeight: "600",
      },
      /** The member's place, on EVERY row — see RankBadge. */
      rankBadge: {
        alignItems: "center",
        backgroundColor: colors.fieldMuted,
        borderRadius: radii.chip,
        height: 22,
        justifyContent: "center",
        minWidth: 22,
        paddingHorizontal: 4,
      },
      rankBadgePodium: {
        backgroundColor: colors.primarySoft,
      },
      rankBadgeText: {
        color: colors.muted,
        fontFamily: typography.family,
        fontSize: 13,
        fontWeight: "700",
      },
      rankBadgeTextPodium: {
        color: colors.primaryDark,
      },
      rankAvatarImage: {
        borderRadius: radii.chip,
        height: 34,
        width: 34,
      },
      rankName: {
        color: colors.ink,
        flex: 1,
        fontFamily: typography.family,
        fontSize: 17,
        minWidth: 0,
      },
      rankPointRow: {
        alignItems: "center",
        flexDirection: "row",
        gap: 4,
      },
      rankPoint: {
        color: colors.primary,
        fontFamily: typography.family,
        fontSize: 17,
        fontWeight: "600",
      },
    }),
  };
}
