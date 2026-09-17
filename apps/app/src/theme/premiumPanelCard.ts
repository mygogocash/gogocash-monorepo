import type { TextStyle, ViewStyle } from "react-native";

import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import { radii, shadows, spacing, typography } from "@mobile/theme/tokens";

/** White elevated card shell — matches GoGoTrack GRANT ACCESS / consent hero panels. */
export function premiumPanelCardStyle(
  colors: ThemeColors,
  overrides: ViewStyle = {},
): ViewStyle {
  return {
    backgroundColor: colors.card,
    borderColor: colors.border,
    borderRadius: radii.lg,
    borderWidth: 1,
    boxShadow: shadows.cardCss,
    ...overrides,
  };
}

/**
 * The locked PRIMARY button: a filled mint pill, 44 tall (founder, UI system).
 *
 * An outline button is the secondary shape — it reads as a panel when it is the
 * only control on a card, which is exactly what the missing-friend form looked
 * like before this existed. Use this one when the card has a single action the
 * member came to take.
 *
 * The shape was already locked but had no home: `CustomerProfileMenu`'s own
 * `heroWithdraw` (the wallet's ถอนเงิน pill) carried the only copy. This is that
 * copy, moved somewhere callable. The profile menu is deliberately NOT migrated
 * here — that is a separate change to a screen this one does not touch.
 */
export function premiumPrimaryButtonStyle(
  colors: ThemeColors,
  overrides: ViewStyle = {},
): ViewStyle {
  return {
    alignItems: "center",
    alignSelf: "stretch",
    backgroundColor: colors.primary,
    borderRadius: 999,
    flexDirection: "row",
    gap: spacing.xs,
    justifyContent: "center",
    minHeight: 44,
    paddingHorizontal: spacing.lg,
    ...overrides,
  };
}

/** Still a pill, still 44 tall — only the fill says it cannot be pressed yet. */
export function premiumPrimaryButtonDisabledStyle(colors: ThemeColors): ViewStyle {
  return {
    backgroundColor: pickThemed(colors, colors.primarySoft, colors.fieldMuted),
  };
}

export function premiumPrimaryButtonTextStyle(colors: ThemeColors): TextStyle {
  return {
    color: colors.onPrimary,
    fontFamily: typography.family,
    fontSize: typography.action,
    fontWeight: "600",
    textAlign: "center",
  };
}

export function premiumPrimaryButtonTextDisabledStyle(colors: ThemeColors): TextStyle {
  return {
    color: colors.muted,
  };
}

export function premiumOutlineButtonStyle(
  colors: ThemeColors,
  overrides: ViewStyle = {},
): ViewStyle {
  return {
    alignItems: "center",
    alignSelf: "stretch",
    backgroundColor: pickThemed(colors, colors.white, colors.field),
    borderColor: pickThemed(colors, "rgba(0, 204, 153, 0.35)", colors.borderStrong),
    borderRadius: radii.md,
    borderWidth: 1,
    boxShadow: pickThemed(colors, "0 2px 8px rgba(16, 53, 34, 0.06)", "none"),
    justifyContent: "center",
    minHeight: 48,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    ...overrides,
  };
}

export function premiumOutlineButtonDisabledStyle(colors: ThemeColors): ViewStyle {
  return {
    backgroundColor: pickThemed(colors, colors.primarySoft, colors.fieldMuted),
    borderColor: pickThemed(colors, "#D1FAE5", colors.border),
    boxShadow: "none",
  };
}

export function premiumOutlineButtonTextStyle(colors: ThemeColors): TextStyle {
  return {
    color: colors.primaryDark,
    fontFamily: typography.family,
    fontSize: typography.action,
    fontWeight: "600",
    letterSpacing: 0.2,
    lineHeight: typography.actionLineHeight,
    textAlign: "center",
  };
}

export function premiumOutlineButtonTextDisabledStyle(colors: ThemeColors): TextStyle {
  return {
    color: colors.muted,
  };
}

/** Compact outline pill for inline grant actions inside permission rows. */
export function premiumCompactOutlineButtonStyle(
  colors: ThemeColors,
  overrides: ViewStyle = {},
): ViewStyle {
  return premiumOutlineButtonStyle(colors, {
    alignSelf: "flex-start",
    // 44 is the tap-target floor — see docs/UI_DESIGN_SYSTEM.md §1.
    minHeight: 44,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    ...overrides,
  });
}
