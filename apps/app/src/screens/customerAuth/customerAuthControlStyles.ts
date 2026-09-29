import { StyleSheet } from "react-native";

import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import { radii, typography } from "@mobile/theme/tokens";

/**
 * Height of every primary mobile control — country dropdown, dial-code box,
 * phone input and the primary CTA.
 *
 * 44 is the minimum tap target in Apple's HIG and WCAG 2.5.8. The owner briefly
 * set this to 40 on 2026-08-05 and reversed it the same day once the trade-off
 * was clear, so 44 is now the floor for every interactive control — never lower
 * this to gain visual compactness.
 */
export const CONTROL_HEIGHT = 44;

/** Consent rows, primary action, OTP, password reset, social and mode-link styles. */
export function createAuthControlStyles(colors: ThemeColors) {
  return StyleSheet.create({
    privacyWrap: {
      // flex-start on BOTH axes. `center` made the left text origin depend on content
      // width, so the 1-line privacy row and the 3-line age row started at different x
      // positions, and the checkbox floated against the middle of the wrapped block
      // instead of its first line.
      alignItems: "flex-start",
      borderColor: colors.border,
      borderRadius: 14,
      borderWidth: 1.5,
      columnGap: 10,
      flexDirection: "row",
      justifyContent: "flex-start",
      minHeight: 48,
      // Web: kill the browser's default focus ring (the OS-accent-tinted UA outline
      // that renders orange). An amber ring on a legal-consent row reads as a
      // validation error — same reset every other pressable in this screen uses.
      outlineColor: "transparent",
      outlineWidth: 0,
      paddingHorizontal: 16,
      paddingVertical: 12,
      width: "100%",
    },
    // #1477 — applied to the ROW, never the checkbox box: auth-consent-rows.render
    // asserts the two rows keep identical box metrics, and a border-width change on
    // the 22px box would break that as well as shifting the copy.
    privacyWrapError: {
      borderColor: colors.danger,
    },
    consentErrorText: {
      color: colors.danger,
      fontFamily: typography.family,
      fontSize: 13,
      fontWeight: "600",
      lineHeight: 18,
    },
    privacyWrapMobile: {
      alignItems: "flex-start",
      backgroundColor: colors.field,
      borderColor: colors.border,
      minHeight: 64,
      paddingHorizontal: 12,
      paddingVertical: 12,
    },
    checkboxHitArea: {
      // Sized to the box itself so the checkbox tops out level with the first line of
      // copy. The whole row is the MotionPressable, so the tap target is the row —
      // this wrapper is purely for alignment and never needed to be 32px.
      alignItems: "center",
      height: 22,
      justifyContent: "center",
      width: 22,
    },
    legalConsentCheckboxControl: {
      alignItems: "center",
      height: 44,
      justifyContent: "center",
      marginHorizontal: -11,
      marginVertical: -11,
      outlineColor: "transparent",
      outlineWidth: 0,
      width: 44,
    },
    checkbox: {
      alignItems: "center",
      backgroundColor: colors.card,
      // Themed: the old hardcoded #D0D5DD is a light blue-grey that stayed light in
      // dark mode, where it read as a bright outline. `controlLine` is the 3:1
      // ring WCAG 1.4.11 asks of an empty checkbox (#2524).
      borderColor: colors.controlLine,
      borderRadius: 7,
      borderWidth: 2,
      height: 22,
      justifyContent: "center",
      width: 22,
    },
    checkboxChecked: {
      backgroundColor: colors.primary,
      borderColor: colors.primary,
    },
    checkboxFocused: {
      borderColor: colors.primary,
    },
    privacyCopy: {
      alignItems: "center",
      flexDirection: "row",
      // RNW's View defaults to flexShrink: 0, so without this the copy refused to wrap
      // inside the row on the tablet/desktop branch (only privacyCopyMobile set flex).
      flex: 1,
      flexWrap: "wrap",
    },
    privacyCopyMobile: {
      flex: 1,
      flexWrap: "wrap",
      minHeight: 32,
    },
    privacyText: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "400",
      lineHeight: 18,
    },
    privacyLink: {
      color: pickThemed(colors, "#3E3E3E", colors.link),
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "600",
      lineHeight: 18,
    },
    primaryAction: {
      alignItems: "center",
      alignSelf: "stretch",
      backgroundColor: colors.primary,
      borderRadius: radii.chip,
      height: 48,
      justifyContent: "center",
      marginTop: 6,
      width: "100%",
    },
    primaryActionMobile: {
      borderRadius: radii.chip,
      height: CONTROL_HEIGHT,
      width: "100%",
    },
    primaryActionDisabled: {
      backgroundColor: pickThemed(colors, "#ECECEC", colors.fieldMuted),
    },
    primaryActionText: {
      color: colors.onPrimary,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "400",
      lineHeight: 20,
    },
    primaryActionTextMobile: {
      // Teal CTA — white label (founder Seeker, 2026-07-27). Ink #053B30 failed contrast.
      color: colors.white,
      fontWeight: "600",
    },
    primaryActionTextDisabled: {
      color: pickThemed(colors, "#9A9A9A", colors.muted),
    },
    otpStack: {
      alignItems: "center",
      gap: 14,
      width: "100%",
    },
    otpIntro: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "400",
      lineHeight: 21,
      textAlign: "center",
    },
    otpPhoneRow: {
      alignItems: "center",
      gap: 4,
    },
    otpSentTo: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "600",
    },
    otpPhone: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 17,
      fontWeight: "800",
    },
    changePhoneButton: {
      // Centered like the rest of the auth card — pinned by mobile-nav-coverage.
      alignSelf: "center",
      justifyContent: "center",
      minHeight: 44,
    },
    phoneOtpTransitionDisabled: {
      opacity: 0.45,
    },
    changePhoneText: {
      color: colors.primary,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "400",
      textDecorationLine: "underline",
    },
    // Right-aligned under the password field, like a standard reset affordance.
    forgotPasswordButton: {
      alignSelf: "flex-end",
      justifyContent: "center",
      minHeight: 32,
    },
    forgotPasswordText: {
      color: colors.primary,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "500",
    },
    // #1865 — reset-sent confirmation. Styled as a quiet inset panel rather than an
    // alert surface: nothing has gone wrong, and a danger-toned block next to a
    // sign-in form reads as a failure.
    resetSentCooldownRow: {
      alignItems: "center",
      alignSelf: "flex-end",
      flexDirection: "row",
      gap: 4,
    },
    resetSentCooldownLabel: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 13,
      fontWeight: "400",
      lineHeight: 18,
    },
    resetSentCooldownValue: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 13,
      fontWeight: "700",
      lineHeight: 18,
    },
    resetSentPanel: {
      backgroundColor: colors.fieldMuted,
      borderColor: colors.border,
      borderRadius: 12,
      borderWidth: 1,
      gap: 6,
      padding: 12,
      width: "100%",
    },
    resetSentTitle: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "700",
      lineHeight: 19,
    },
    resetSentDestinationRow: {
      alignItems: "center",
      flexDirection: "row",
      flexWrap: "wrap",
      gap: 4,
    },
    resetSentLabel: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 13,
      fontWeight: "600",
      lineHeight: 18,
    },
    resetSentDestination: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "800",
      lineHeight: 18,
    },
    resetSentHint: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 13,
      fontWeight: "400",
      lineHeight: 18,
    },
    otpInputWrap: {
      height: 48,
      position: "relative",
      width: "100%",
    },
    otpHiddenInput: {
      bottom: 0,
      color: "transparent",
      left: 0,
      opacity: 0.02,
      position: "absolute",
      right: 0,
      top: 0,
      zIndex: 2,
    },
    otpBoxRow: {
      flexDirection: "row",
      gap: 8,
      height: 48,
      pointerEvents: "none",
      width: "100%",
    },
    otpBox: {
      alignItems: "center",
      backgroundColor: colors.card,
      borderColor: colors.controlLine,
      borderRadius: 14,
      borderWidth: 1.5,
      flex: 1,
      justifyContent: "center",
    },
    otpBoxFilled: {
      borderColor: colors.primary,
    },
    otpBoxActive: {
      borderColor: "#56D4AA",
      borderWidth: 2,
    },
    otpBoxError: {
      borderColor: colors.danger,
    },
    otpBoxText: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 22,
      fontWeight: "800",
    },
    otpError: {
      color: colors.danger,
      fontFamily: typography.family,
      fontSize: 13,
      fontWeight: "600",
      lineHeight: 18,
      textAlign: "center",
    },
    resendRow: {
      alignItems: "center",
      flexDirection: "row",
      gap: 8,
      justifyContent: "center",
    },
    resendText: {
      color: colors.primary,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "400",
    },
    resendTextDisabled: {
      opacity: 0.45,
    },
    resendCountdown: {
      color: colors.textSoft,
      fontFamily: typography.family,
      fontSize: 15,
      fontVariant: ["tabular-nums"],
      fontWeight: "400",
    },
    socialBlock: {
      gap: 14,
      marginTop: 20,
      width: "100%",
    },
    socialBlockMobile: {
      marginTop: 20,
    },
    dividerRow: {
      alignItems: "center",
      flexDirection: "row",
      gap: 10,
      width: "100%",
    },
    dividerLine: {
      backgroundColor: colors.border,
      flex: 1,
      height: 1,
    },
    dividerText: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 13,
      fontWeight: "400",
      lineHeight: 16,
    },
    dividerTextMobile: {
      fontSize: 13,
      fontWeight: "600",
      letterSpacing: 0.2,
    },
    socialStackDesktop: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: 10,
      width: "100%",
    },
    socialGridMobile: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: 12,
      justifyContent: "space-between",
      width: "100%",
    },
    socialButton: {
      alignItems: "center",
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: radii.chip,
      borderWidth: 1.5,
      gap: 4,
      height: 60,
      justifyContent: "center",
      minWidth: 0,
      paddingHorizontal: 10,
      width: 112,
    },
    socialButtonRow: {
      alignItems: "center",
      // Two-per-row wrap (46% basis + grow): 4 providers lay out as 2 rows of 2
      // so the "Continue with X" label has room instead of truncating to "Conti…".
      flexGrow: 1,
      flexShrink: 1,
      flexBasis: "46%",
      flexDirection: "row",
      gap: 12,
      height: 52,
      justifyContent: "flex-start",
      paddingHorizontal: 18,
      width: undefined,
    },
    socialButtonHovered: {
      borderColor: "#56D4AA",
    },
    consentStandingHintText: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 13,
      lineHeight: 16,
      marginTop: 2,
    },
    socialButtonDisabled: {
      opacity: 0.55,
    },
    socialButtonMobile: {
      // Equal gap on all four sides: the base block supplies paddingHorizontal 10
      // and the matching vertical pad is added here. The base `height: 60` must be
      // cleared too — a fixed height props the box open and centres the content
      // inside it, which measured ~6pt above the icon against ~13pt below the
      // label. With the height released the box is content + 10 all round.
      height: undefined,
      paddingVertical: 10,
      // Elastic, not a fixed `width: "48%"`. The basis keeps the two-column intent
      // and `flexGrow` closes whatever is left over, so the row follows the
      // provider count with no threshold constant to keep in step with the
      // registry: 2 providers split the row, 3 wrap as two plus one stretched, 4
      // form a clean 2x2. A fixed 48% left a lone provider in half a row with dead
      // space beside it, which is what shipped once native was filtered to Google
      // only (2026-08-13). One provider takes the row variant instead — see
      // `socialButtonRowMobile`.
      flexBasis: "48%",
      flexGrow: 1,
    },
    socialButtonRowMobile: {
      // The solo case mirrors the Sign in button directly above it: full width,
      // CONTROL_HEIGHT, pill radius. Applied AFTER `socialButtonMobile` because
      // that block clears the height and pins the two-column basis, both of which
      // have to be undone here. Card background and border stay — this is the
      // secondary action, so it must not read as a second primary button.
      borderRadius: radii.chip,
      flexBasis: "100%",
      height: CONTROL_HEIGHT,
      paddingVertical: 0,
    },
    socialLabel: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 13,
      fontWeight: "500",
      lineHeight: 16,
      textAlign: "center",
      width: "100%",
    },
    socialLabelRow: {
      color: colors.ink,
      flex: 1,
      fontSize: 17,
      fontWeight: "400",
      lineHeight: 20,
      textAlign: "left",
      width: undefined,
    },
    modeLink: {
      alignItems: "center",
      minHeight: 44,
      justifyContent: "center",
      marginTop: 16,
    },
    modeLinkText: {
      color: colors.primaryDark,
      fontFamily: typography.family,
      fontSize: typography.body,
      fontWeight: typography.bodyWeight,
    },
  });
}
