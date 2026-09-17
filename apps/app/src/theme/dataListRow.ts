import type { TextStyle, ViewStyle } from "react-native";

import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import { spacing, typography } from "@mobile/theme/tokens";

/**
 * The shape a list of records takes on a customer screen.
 *
 * One card with the rows inside it, each separated from the last by a hairline
 * — the rhythm the Wallet transaction table set and the referral invitations
 * table already follows. Extracted on the owner's call (2026-09-17): "I want
 * everything to be reused, so we can keep the same pattern and theme."
 *
 * Before this, the invitations table held the only copy, privately, inside
 * CustomerReferralScreen. The missing-friend list was built beside it by eye
 * and came out wrong in three ways at once — a 15pt name where the reference
 * is 17, its own bordered card per row instead of one card, and a hand-rolled
 * status tag instead of the shared `StatusPill`. None of that is visible while
 * the values live in two places, which is the argument for one.
 */

/** The card the rows sit inside. Clips them, so the first row's rule is hidden. */
export function dataListCardStyle(colors: ThemeColors): ViewStyle {
  return {
    backgroundColor: pickThemed(colors, "rgba(255,255,255,0.36)", colors.card),
    borderColor: pickThemed(colors, "#B8D4EF", colors.border),
    borderRadius: 24,
    borderWidth: 1,
    overflow: "hidden",
  };
}

/** One record. The hairline is on top, so rows separate without a trailing rule. */
export function dataListRowStyle(colors: ThemeColors): ViewStyle {
  return {
    alignItems: "center",
    borderTopColor: colors.border,
    borderTopWidth: 1,
    flexDirection: "row",
    gap: spacing.md,
    paddingHorizontal: spacing.md,
    paddingVertical: 14,
  };
}

/** The left-hand block: whatever names the record, then its detail beneath. */
export function dataListRowCopyStyle(): ViewStyle {
  return { flex: 1, gap: 2, minWidth: 0 };
}

/** What the row is called. */
export function dataListRowTitleStyle(colors: ThemeColors): TextStyle {
  return {
    color: colors.ink,
    fontFamily: typography.family,
    fontSize: 17,
    fontWeight: "600",
  };
}

/** The quieter line under it — a date, a reference, a count. */
export function dataListRowMetaStyle(colors: ThemeColors): TextStyle {
  return {
    color: colors.muted,
    fontFamily: typography.family,
    fontSize: typography.caption,
  };
}
