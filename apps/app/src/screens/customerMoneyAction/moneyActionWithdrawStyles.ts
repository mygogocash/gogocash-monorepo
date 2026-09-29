import { StyleSheet } from "react-native";

import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import { sectionHeaderStyle } from "@mobile/theme/sectionHeader";
import { radii, spacing, typography } from "@mobile/theme/tokens";

/**
 * Withdraw form styles (web Withdraw page parity): the card, amount block,
 * MyCashback toggle, method selects, coupon card, totals and submit row.
 * Merged into createMoneyActionScreenStyles, so callers keep one sheet.
 */
export function createMoneyActionWithdrawStyles(colors: ThemeColors) {
  return StyleSheet.create({
    // --- Withdraw (web Withdraw page parity) ---
    withdrawScreenTitle: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 28,
      fontWeight: "600",
    },
    withdrawCard: {
      backgroundColor: colors.card,
      borderRadius: radii.lg,
      gap: spacing.lg,
      // Founder call 2026-08-13: no inset of its own. The frame's sheet already supplies
      // the 16pt page padding, so the card's own 24pt was a second margin — the form read
      // as a narrow column on a 375pt phone. `gap` stays: that is the rhythm between the
      // card's rows, not one of its four sides.
      padding: 0,
    },
    withdrawHeaderRow: {
      alignItems: "flex-start",
      flexDirection: "row",
      gap: 8,
    },
    withdrawHeading: sectionHeaderStyle(colors, {
      flex: 1,
    }),
    helpButton: {
      alignItems: "center",
      justifyContent: "center",
      padding: 2,
    },
    helpPanel: {
      backgroundColor: colors.background,
      borderColor: colors.border,
      borderRadius: radii.md,
      borderWidth: 1,
      gap: 6,
      padding: spacing.md,
    },
    helpLine: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
      lineHeight: 19,
    },
    innerSection: {
      borderColor: colors.border,
      borderRadius: radii.lg,
      borderWidth: 1,
      gap: spacing.lg,
      paddingHorizontal: spacing.lg,
      paddingVertical: 28,
    },
    amountBlock: {
      alignItems: "center",
      gap: 8,
    },
    amountLabel: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 20,
      textAlign: "center",
    },
    amountInputWrap: {
      alignSelf: "center",
      borderBottomColor: colors.primary,
      borderBottomWidth: 2,
      maxWidth: 400,
      width: "100%",
    },
    amountInput: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.display.size,
      fontWeight: "600",
      /*
       * The THAI leading, unconditionally — the same call spendStyles makes on
       * `introSumBig`, for the same reason. This field set 44px by hand with no
       * line box at all, which is #2630 one scale step larger: Anuphan carries
       * marks above and below the line that a Latin-measured box clips, and the
       * placeholder nought renders as a bare "u". happy-dom lays text out with
       * no font metrics, so no render test can see it.
       *
       * Not read per-locale: these styles memoize per THEME, so a
       * locale-sensitive leading would go stale on a language switch.
       */
      lineHeight: typography.display.lineTh,
      // Web: suppress the orange OS-accent UA focus outline; the green underline conveys focus.
      outlineColor: "transparent",
      outlineWidth: 0,
      paddingVertical: 4,
      textAlign: "center",
      width: "100%",
    },
    availableCaption: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 17,
      marginTop: 8,
      textAlign: "center",
    },
    // Sits under the balance caption, in the danger colour: it is the reason
    // the payout line is blank, so it belongs beside the amount that caused it.
    amountProblem: {
      color: colors.danger,
      fontFamily: typography.family,
      fontSize: 15,
      marginTop: 6,
      textAlign: "center",
    },
    fieldBlock: {
      gap: 12,
    },
    couponCard: {
      backgroundColor: colors.fieldMuted,
      borderColor: colors.border,
      borderRadius: radii.lg,
      borderWidth: 1,
      gap: spacing.md,
      padding: spacing.md,
    },
    couponHeader: {
      alignItems: "flex-start",
      flexDirection: "row",
      gap: spacing.sm,
    },
    couponIcon: {
      alignItems: "center",
      backgroundColor: colors.primarySoft,
      borderRadius: radii.sm,
      flexShrink: 0,
      height: 40,
      justifyContent: "center",
      width: 40,
    },
    couponHeadingCopy: {
      flex: 1,
      gap: 4,
      minWidth: 0,
    },
    couponTitleRow: {
      alignItems: "center",
      flexDirection: "row",
      flexWrap: "wrap",
      gap: spacing.sm,
    },
    couponHelper: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
      lineHeight: 19,
    },
    optionalPill: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: radii.chip,
      borderWidth: 1,
      paddingHorizontal: spacing.sm,
      paddingVertical: 3,
    },
    optionalPillText: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 13,
      fontWeight: "600",
    },
    couponInputRow: {
      alignItems: "stretch",
      flexDirection: "row",
      gap: spacing.sm,
    },
    couponInputRowStacked: {
      flexDirection: "column",
    },
    couponInputShell: {
      alignItems: "center",
      backgroundColor: colors.field,
      borderColor: colors.controlLine,
      borderRadius: radii.md,
      borderWidth: 1.5,
      flexDirection: "row",
      gap: spacing.sm,
      // Same reference box as the selects above it — they stack in one column.
      minHeight: 44,
      paddingHorizontal: spacing.md,
    },
    couponInputShellInline: {
      flex: 1,
    },
    couponInputShellStacked: {
      width: "100%",
    },
    couponInputShellFocused: {
      borderColor: colors.primary,
      boxShadow: "0 0 0 3px rgba(0, 204, 153, 0.12)",
    },
    couponInputShellError: {
      borderColor: colors.danger,
    },
    couponInputShellApplied: {
      backgroundColor: pickThemed(colors, "#F3FCF9", colors.primarySoft),
      borderColor: colors.primaryDark,
    },
    couponInput: {
      color: colors.ink,
      flex: 1,
      fontFamily: typography.family,
      fontSize: typography.label,
      fontWeight: "600",
      letterSpacing: 0.7,
      /* Stays BELOW couponInputShell's 44 so the shell decides the height. At 48 this
         child won and the box rendered 51 despite its own minHeight — same relationship
         the reference keeps between its `textInput` (40) and `inputBox` (44). */
      minHeight: 40,
      outlineColor: "transparent",
      outlineWidth: 0,
      paddingVertical: 0,
    },
    couponActionButton: {
      alignItems: "center",
      backgroundColor: colors.primary,
      borderColor: colors.primary,
      borderRadius: radii.chip,
      borderWidth: 1,
      justifyContent: "center",
      // Founder call 2026-08-13: matches `manageButton`, the other secondary action on
      // this page. Height only — Apply stays a filled rectangle, not an outlined pill.
      minHeight: 36,
      minWidth: 112,
      paddingHorizontal: spacing.lg,
    },
    couponActionButtonStacked: {
      width: "100%",
    },
    couponActionButtonDisabled: {
      opacity: 0.42,
    },
    couponActionText: {
      color: colors.onPrimary,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "700",
    },
    couponRemoveButton: {
      backgroundColor: colors.card,
      borderColor: colors.primaryDark,
    },
    couponRemoveText: {
      color: colors.primaryDark,
    },
    couponStatus: {
      alignItems: "center",
      borderRadius: radii.sm,
      flexDirection: "row",
      gap: spacing.xs,
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.sm,
    },
    couponStatusError: {
      backgroundColor: pickThemed(colors, "#FFF4F4", colors.field),
    },
    couponStatusApplied: {
      backgroundColor: pickThemed(colors, "#EAFBF5", colors.primarySoft),
    },
    couponErrorText: {
      color: colors.danger,
      flex: 1,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "500",
    },
    couponAppliedText: {
      color: colors.primaryDark,
      flex: 1,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "600",
    },
    myCashbackToggleRow: {
      alignItems: "center",
      flexDirection: "row",
      gap: 12,
      justifyContent: "space-between",
      minWidth: 0,
    },
    myCashbackToggleRowStacked: {
      alignItems: "stretch",
      flexDirection: "column",
    },
    myCashbackToggleCopy: {
      flex: 1,
      minWidth: 0,
    },
    myCashbackToggleSwitchStacked: {
      alignSelf: "flex-end",
      flexShrink: 0,
    },
    fieldLabel: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 20,
      fontWeight: "600",
    },
    selectWrap: {
      gap: 6,
    },
    selectBar: {
      alignItems: "center",
      borderColor: colors.controlLine,
      borderRadius: radii.md,
      borderWidth: 1.5,
      flexDirection: "row",
      justifyContent: "space-between",
      /* Founder call 2026-08-13: Personal Information's `inputBox` is the reference box
         for the whole app, and this was 56 against its 44. Same drift ProfileInfoPanel
         already corrected on its side — see its "read as different apps" note. */
      minHeight: 44,
      // Clip to the radius so the rounded corners don't rasterize "horns" under the focus layer.
      overflow: "hidden",
      paddingHorizontal: 16,
    },
    selectBarSelected: {
      borderColor: colors.primary,
    },
    selectBarError: {
      borderColor: colors.danger,
    },
    selectBarStatic: {
      backgroundColor: colors.fieldMuted,
    },
    selectValue: {
      color: colors.ink,
      flex: 1,
      fontFamily: typography.family,
      fontSize: 17,
    },
    selectPlaceholder: {
      color: colors.muted,
    },
    selectMenu: {
      borderColor: colors.border,
      borderRadius: radii.md,
      borderWidth: 1,
      overflow: "hidden",
    },
    selectOption: {
      borderBottomColor: colors.border,
      borderBottomWidth: 1,
      gap: 2,
      justifyContent: "center",
      // Matches the reference's own `dropdownOption`: a dropdown row and the field that
      // opens it sit in one column, so a difference between them reads as a misaligned form.
      minHeight: 44,
      paddingHorizontal: 16,
      paddingVertical: 10,
    },
    selectOptionLabel: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "600",
    },
    selectOptionSub: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 13,
    },
    minRow: {
      alignItems: "center",
      flexDirection: "row",
      gap: 12,
      justifyContent: "space-between",
    },
    minText: {
      color: colors.muted,
      flex: 1,
      fontFamily: typography.family,
      fontSize: 15,
    },
    manageButton: {
      alignItems: "center",
      borderColor: colors.primary,
      borderRadius: radii.chip,
      borderWidth: 1,
      justifyContent: "center",
      minHeight: 36,
      paddingHorizontal: 16,
    },
    manageButtonText: {
      color: colors.primary,
      fontFamily: typography.family,
      fontSize: 13,
      fontWeight: "600",
    },
    totalsBlock: {
      gap: 12,
    },
    totalRow: {
      alignItems: "center",
      flexDirection: "row",
      justifyContent: "space-between",
    },
    totalRowLabel: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 17,
    },
    totalRowValue: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 20,
      fontWeight: "600",
    },
    totalDivider: {
      backgroundColor: colors.border,
      height: 1,
      marginVertical: 4,
    },
    receiveLabel: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 17,
    },
    receiveValue: {
      /*
       * Monochrome, like every other figure. The emphasis this row needs is
       * already carried by the size and weight against `receiveLabel`; paying
       * for it in colour would break the founder lock twice over — colour on a
       * figure, and the brand mint outside Cashback — and #00CC99 on white is
       * 2.08:1, below even AA Large.
       */
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 28,
      fontWeight: "700",
    },
    withdrawActions: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: 12,
      justifyContent: "center",
    },
    withdrawPrimary: {
      alignItems: "center",
      backgroundColor: colors.primary,
      borderRadius: radii.chip,
      flexGrow: 1,
      justifyContent: "center",
      minHeight: 52,
      minWidth: 160,
      paddingHorizontal: 24,
    },
    withdrawPrimaryText: {
      color: colors.onPrimary,
      fontFamily: typography.family,
      fontSize: 17,
      fontWeight: "600",
    },
  });
}
