import { StyleSheet } from "react-native";

import { mobileShellLayout } from "@mobile/design/webDesignParity";
import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import { radii, shadows, spacing, typography } from "@mobile/theme/tokens";

import { createMoneyActionWithdrawStyles } from "./moneyActionWithdrawStyles";

/**
 * CustomerMoneyActionScreen's style sheet: page frame, payout-method list and
 * add/edit form, the MyCashback overview and the notice banners, plus the
 * withdraw form styles from moneyActionWithdrawStyles.
 */
export function createMoneyActionScreenStyles(colors: ThemeColors) {
  return StyleSheet.create({
    // Desktop "Add/Edit Withdrawal Method" sub-page form column (web parity max-w-[720px]).
    methodCreateDesktopWrap: {
      gap: spacing.md,
      maxWidth: 720,
      width: "100%",
    },
    viewport: {
      alignItems: "center",
      backgroundColor: colors.background,
      flex: 1,
    },
    phoneFrame: {
      backgroundColor: colors.background,
      flex: 1,
      maxWidth: mobileShellLayout.contentMaxWidth,
      width: "100%",
    },
    page: {
      gap: spacing.homeStackGap,
      paddingBottom: mobileShellLayout.bottomNavClearance,
      paddingHorizontal: mobileShellLayout.contentHorizontalPadding,
    },
    desktopFooter: {
      marginTop: 64,
    },
    hero: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: radii.lg,
      borderWidth: 1,
      gap: spacing.md,
      padding: spacing.lg,
    },
    kicker: {
      color: colors.primaryDark,
      fontSize: typography.caption,
      fontWeight: "700",
      textTransform: "uppercase",
    },
    title: {
      color: colors.ink,
      fontSize: typography.headline,
      fontWeight: "700",
    },
    body: {
      color: colors.muted,
      fontSize: typography.body,
      lineHeight: 22,
    },
    primaryAction: {
      alignItems: "center",
      backgroundColor: colors.primary,
      borderRadius: radii.chip,
      flexDirection: "row",
      gap: 8,
      minHeight: 48,
      justifyContent: "center",
    },
    primaryActionDisabled: {
      opacity: 0.5,
    },
    primaryActionText: {
      color: colors.onPrimary,
      fontSize: typography.body,
      fontWeight: "700",
    },
    secondaryAction: {
      alignItems: "center",
      borderColor: colors.borderStrong,
      borderRadius: radii.chip,
      borderWidth: 1,
      minHeight: 44,
      justifyContent: "center",
    },
    secondaryActionText: {
      color: colors.accent,
      fontSize: typography.body,
      fontWeight: "700",
    },
    sectionWrap: {
      gap: spacing.md,
    },
    infoTitle: {
      color: colors.accent,
      fontSize: 28,
      fontWeight: "700",
    },
    methodListCard: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: radii.lg,
      borderWidth: 1,
      boxShadow: shadows.cardCss,
    },
    methodItemRow: {
      alignItems: "center",
      borderBottomColor: colors.border,
      borderBottomWidth: 1,
      flexDirection: "row",
      minHeight: 72,
      paddingHorizontal: 16,
    },
    methodIconBox: {
      alignItems: "center",
      backgroundColor: colors.primarySoft,
      borderRadius: radii.sm,
      height: 40,
      justifyContent: "center",
      width: 40,
    },
    methodDetails: {
      flex: 1,
      paddingHorizontal: 16,
    },
    methodRowTitle: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "700",
    },
    methodRowSub: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 13,
    },
    defaultPill: {
      backgroundColor: colors.primarySoft,
      borderRadius: radii.chip,
      paddingHorizontal: 8,
      paddingVertical: 2,
    },
    defaultPillText: {
      color: colors.primaryDark,
      fontSize: 13,
      fontWeight: "800",
    },
    /**
     * Commit row mirroring ProfileInfoPanel's `editActionsRow` / `cancelBtn` /
     * `saveBtnActive` (32pt pills, chip radius, right-aligned, 0.45 when disabled).
     * Duplicated rather than imported because those live module-private inside
     * ProfileInfoPanel; they belong in a shared component the moment a third page
     * needs them.
     */
    payoutActionsRow: {
      alignItems: "center",
      flexDirection: "row",
      gap: spacing.sm,
      justifyContent: "flex-end",
    },
    payoutCancelBtn: {
      alignItems: "center",
      backgroundColor: "transparent",
      borderColor: colors.border,
      borderRadius: radii.chip,
      borderWidth: 1,
      height: 32,
      justifyContent: "center",
      paddingHorizontal: 16,
    },
    payoutCancelBtnText: {
      color: pickThemed(colors, colors.muted, "#C9D1CE"),
      fontFamily: typography.family,
      fontSize: 13,
      fontWeight: "600",
    },
    payoutSaveBtn: {
      alignItems: "center",
      backgroundColor: colors.primary,
      borderRadius: radii.chip,
      flexDirection: "row",
      gap: 6,
      height: 32,
      justifyContent: "center",
      paddingHorizontal: 16,
    },
    payoutSaveBtnDisabled: {
      opacity: 0.45,
    },
    payoutSaveBtnText: {
      color: colors.onPrimary,
      fontFamily: typography.family,
      fontSize: 13,
      fontWeight: "600",
    },
    formCard: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: radii.lg,
      borderWidth: 1,
      gap: spacing.md,
      padding: spacing.md,
      boxShadow: shadows.cardCss,
    },
    formSection: {
      gap: spacing.md,
    },
    inputGroup: {
      gap: 6,
    },
    inputLabel: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "700",
    },
    inputBox: {
      alignItems: "center",
      borderColor: colors.controlLine,
      borderRadius: radii.md,
      borderWidth: 1,
      flexDirection: "row",
      gap: 12,
      minHeight: 52,
      // Clip to the radius so the rounded corners don't rasterize "horns" under the focus layer.
      overflow: "hidden",
      paddingHorizontal: 16,
    },
    // Brand-green focus ring on the input wrapper (where the resting border lives).
    inputFocused: {
      borderColor: colors.primary,
    },
    textInput: {
      color: colors.ink,
      flex: 1,
      fontFamily: typography.family,
      fontSize: 15,
      minHeight: 48,
      // Web: suppress the orange OS-accent UA focus outline; focus is conveyed by the green border.
      outlineColor: "transparent",
      outlineWidth: 0,
    },
    defaultRow: {
      alignItems: "center",
      flexDirection: "row",
      justifyContent: "space-between",
      marginVertical: 4,
    },
    switchOuter: {
      backgroundColor: colors.border,
      borderRadius: radii.chip,
      height: 24,
      padding: 2,
      width: 44,
    },
    switchOuterOn: {
      backgroundColor: colors.primary,
    },
    switchInner: {
      backgroundColor: colors.card,
      borderRadius: radii.chip,
      height: 20,
      width: 20,
    },
    switchInnerOn: {
      transform: [{ translateX: 20 }],
    },
    idTypeRow: {
      flexDirection: "row",
      gap: 24,
      marginVertical: 4,
    },
    idTypeBtn: {
      alignItems: "center",
      flexDirection: "row",
      gap: 8,
      minHeight: 28,
    },
    idTypeBtnActive: {},
    radioOuter: {
      alignItems: "center",
      borderColor: colors.controlLine,
      borderRadius: radii.chip,
      borderWidth: 1,
      height: 20,
      justifyContent: "center",
      width: 20,
    },
    radioOuterActive: {
      borderColor: colors.primaryDark,
    },
    radioInner: {
      backgroundColor: colors.primaryDark,
      borderRadius: radii.chip,
      height: 12,
      width: 12,
    },
    idTypeBtnText: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
    },
    idTypeBtnTextActive: {
      color: colors.ink,
      fontWeight: "600",
    },
    card: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: radii.md,
      borderWidth: 1,
      overflow: "hidden",
    },
    row: {
      alignItems: "center",
      borderBottomColor: colors.border,
      borderBottomWidth: 1,
      flexDirection: "row",
      justifyContent: "space-between",
      minHeight: 52,
      paddingHorizontal: spacing.md,
    },
    rowText: {
      color: colors.ink,
      fontSize: typography.body,
      fontWeight: "600",
    },
    rowValue: {
      color: colors.primaryDark,
      fontSize: typography.body,
      fontWeight: "800",
    },
    errorBanner: {
      backgroundColor: "rgba(205,13,13,0.06)",
      borderColor: "rgba(205,13,13,0.2)",
      borderRadius: radii.md,
      borderWidth: 1,
      flexDirection: "row",
      gap: 12,
      padding: spacing.md,
    },
    errorContent: {
      flex: 1,
      gap: 4,
    },
    errorText: {
      color: colors.danger,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "500",
    },
    successBanner: {
      alignItems: "center",
      backgroundColor: "rgba(0,170,128,0.06)",
      borderColor: "rgba(0,170,128,0.2)",
      borderRadius: radii.md,
      borderWidth: 1,
      flexDirection: "row",
      gap: 12,
      padding: spacing.md,
    },
    successText: {
      color: colors.primaryDark,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "600",
    },
    ...createMoneyActionWithdrawStyles(colors),
  });
}
