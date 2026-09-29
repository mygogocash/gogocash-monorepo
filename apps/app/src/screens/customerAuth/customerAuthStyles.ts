import { StyleSheet, type ViewStyle } from "react-native";

import { mobileShellLayout, webAuthPage } from "@mobile/design/webDesignParity";
import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import { motion } from "@mobile/theme/motion";
import { typography } from "@mobile/theme/tokens";

import {
  CONTROL_HEIGHT,
  createAuthControlStyles,
} from "./customerAuthControlStyles";

// Premium polish for the consent checkbox checked state (web-only transform smoothing).
export const webConsentCheckboxMotionStyle = {
  transitionDuration: motion.cssTransition.duration,
  transitionProperty: "transform, opacity",
  transitionTimingFunction: motion.cssTransition.timingFunction,
} as unknown as ViewStyle;

// Static elevation when checked — not CSS-transitioned (compositor-safe).
export const webConsentCheckboxGlowStyle = {
  boxShadow: "0 4px 12px rgba(0, 204, 153, 0.45)",
} as unknown as ViewStyle;

export const webConsentCheckboxFocusStyle = {
  boxShadow: "0 0 0 4px rgba(0, 204, 153, 0.28)",
} as unknown as ViewStyle;

// Premium OTP cell motion (web-only transform smoothing; native shows states instantly).
export const webOtpBoxMotionStyle = {
  transitionDuration: motion.cssTransition.duration,
  transitionProperty: "transform, opacity",
  transitionTimingFunction: motion.cssTransition.timingFunction,
} as unknown as ViewStyle;

// Static focus ring when active — not CSS-transitioned (compositor-safe).
export const webOtpBoxActiveGlowStyle = {
  boxShadow:
    "0 0 0 4px rgba(86, 212, 170, 0.18), 0 6px 16px rgba(0, 204, 153, 0.18)",
} as unknown as ViewStyle;

// Faint resting elevation so the social provider cards feel like they float.
export const webSocialButtonRestStyle = {
  boxShadow: "0 1px 2px rgba(16, 24, 40, 0.05)",
} as unknown as ViewStyle;

export const authDesktopPageHorizontalPadding = 56;

// Floating country dropdown — soft elevation so the menu reads as an overlay above the form.
export const webCountryMenuShadowStyle = {
  boxShadow: "0 16px 40px rgba(16, 24, 40, 0.18)",
} as unknown as ViewStyle;

/** Shell, layout, card, banner, country, phone and email field styles. */
function createAuthLayoutStyles(colors: ThemeColors) {
  return StyleSheet.create({
    viewport: {
      alignItems: "center",
      backgroundColor: colors.background,
      flex: 1,
    },
    shell: {
      backgroundColor: colors.background,
      flex: 1,
      width: "100%",
    },
    desktopShell: {
      maxWidth: "100%",
    },
    phoneFrame: {
      maxWidth: mobileShellLayout.bottomNavMaxWidth,
    },
    tabletFrame: {
      alignSelf: "center",
      maxWidth: mobileShellLayout.tabletContentMaxWidth,
      width: "100%",
    },
    page: {
      flexGrow: 1,
    },
    pageDesktop: {
      alignItems: "center",
      paddingHorizontal: authDesktopPageHorizontalPadding,
    },
    pageMobile: {
      paddingBottom: mobileShellLayout.bottomNavClearance,
      paddingHorizontal: mobileShellLayout.contentHorizontalPadding,
    },
    pageAuthMobile: {
      // Floating nav + Wallet FAB (#992) covered Facebook/LINE on Seeker Chrome.
      // Clearance + FAB overhang keeps the full social grid tappable.
      paddingBottom:
        mobileShellLayout.bottomNavClearance +
        mobileShellLayout.authSocialFabClearance,
      paddingHorizontal: 20,
    },
    pageAuthTablet: {
      paddingHorizontal: mobileShellLayout.tabletContentHorizontalPadding,
    },
    authLayout: {
      alignItems: "center",
      alignSelf: "center",
      gap: 28,
      maxWidth: webAuthPage.desktop.maxWidth,
      width: "100%",
    },
    authLayoutDesktop: {
      alignItems: "stretch",
      flexDirection: "row",
      gap: webAuthPage.desktop.contentGap,
      justifyContent: "center",
    },
    desktopFooter: {
      // Push the footer to the bottom of the (flex-grow) scroll content so there's no grey shell gap
      // below it when the auth content is shorter than the viewport — absorbs free space above instead.
      marginTop: "auto",
      width: "100%",
    },
    heroFrame: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: 24,
      borderWidth: 2,
      height: webAuthPage.desktop.cardHeight,
      maxWidth: webAuthPage.desktop.heroWidth,
      overflow: "hidden",
      width: webAuthPage.desktop.heroWidth,
    },
    heroImage: {
      height: "100%",
      width: "100%",
    },
    card: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: 24,
      borderWidth: 2,
      overflow: "hidden",
    },
    cardDesktop: {
      // #1228 — minHeight, not height. A fixed 690 (the hero frame's size) plus
      // `card`'s overflow:hidden cropped the bottom of the form once it grew past
      // the design's original length: country + phone + BOTH consents (privacy +
      // the Thai age attestation, which wraps) + Sign in + email link + divider +
      // two social buttons. The page ScrollView scrolls the page, not the card
      // interior, so the clipped social buttons were unreachable — a sign-in
      // blocker. The card now grows; `heroFrame` keeps the fixed 690 and the row's
      // align-items:stretch leaves it alone because its height is not auto.
      minHeight: webAuthPage.desktop.cardHeight,
      maxWidth: webAuthPage.desktop.formCardWidth,
      width: webAuthPage.desktop.formCardWidth,
    },
    cardStacked: {
      maxWidth: webAuthPage.desktop.formCardWidth,
      width: "100%",
    },
    cardMobile: {
      backgroundColor: colors.background,
      borderRadius: 0,
      borderWidth: 0,
      overflow: "visible",
    },
    cardStackedTablet: {
      maxWidth: "100%",
      width: "100%",
    },
    // Deliberately warning-coloured and unmistakably "not product UI" — this card
    // only ever renders on a local developer build (see mockSignIn.ts).
    mockSignInCard: {
      alignItems: "center",
      borderColor: "#B45309",
      borderRadius: 12,
      borderWidth: 1,
      gap: 8,
      marginBottom: 20,
      paddingHorizontal: 16,
      paddingVertical: 14,
      width: "100%",
    },
    mockSignInKicker: {
      color: "#D97706",
      fontSize: 13,
      fontWeight: "700",
      letterSpacing: 0.6,
    },
    mockSignInButton: {
      alignItems: "center",
      borderColor: "#B45309",
      borderRadius: 999,
      borderWidth: 1,
      justifyContent: "center",
      minHeight: 40,
      paddingHorizontal: 20,
      width: "100%",
    },
    mockSignInButtonText: {
      color: "#D97706",
      fontSize: 17,
      fontWeight: "600",
    },
    mockSignInHint: {
      color: colors.muted,
      fontSize: 13,
      textAlign: "center",
    },
    cardInner: {
      alignItems: "center",
      flex: 1,
      justifyContent: "flex-start",
      // Equal on all four sides. paddingBottom was absent, so it resolved to 0 and
      // the social grid sat flush against the card's bottom edge while the sides
      // held 40 — measured 2px of clearance at the bottom against 32 at the top.
      paddingBottom: 40,
      paddingHorizontal: 40,
      paddingTop: 40,
    },
    cardInnerMobile: {
      // The mobile card is continuous with the page, so the page owns the only
      // horizontal gutter instead of compounding 20px + 16px insets.
      paddingBottom: 24,
      paddingHorizontal: 0,
      paddingTop: 0,
    },
    cardInnerTablet: {
      // Same fix at the tablet scale: bottom was missing entirely.
      paddingBottom: 32,
      paddingHorizontal: 32,
      paddingTop: 32,
    },
    brandBlock: {
      alignItems: "center",
      gap: 8,
      paddingBottom: 32,
      width: "100%",
    },
    brandBlockMobile: {
      gap: 4,
      paddingBottom: 24,
    },
    lineAppLoginNotice: {
      backgroundColor: colors.warningSoft,
      borderColor: pickThemed(colors, "#F0D9A8", "#6B5A2E"),
      borderRadius: 14,
      borderWidth: 1,
      gap: 4,
      marginBottom: 16,
      paddingHorizontal: 14,
      paddingVertical: 12,
      width: "100%",
    },
    lineAppLoginNoticeTitle: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "700",
      lineHeight: 20,
    },
    lineAppLoginNoticeBody: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "500",
      lineHeight: 18,
    },
    authProviderErrorBanner: {
      alignItems: "flex-start",
      backgroundColor: pickThemed(colors, "#FEF2F2", "#3F1D1D"),
      borderColor: colors.danger,
      borderRadius: 14,
      borderWidth: 1,
      flexDirection: "row",
      gap: 12,
      marginBottom: 16,
      paddingHorizontal: 14,
      paddingVertical: 12,
      width: "100%",
    },
    authProviderErrorBannerCopy: {
      flex: 1,
      gap: 4,
    },
    authProviderErrorBannerTitle: {
      color: colors.danger,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "700",
      lineHeight: 20,
    },
    authProviderErrorBannerBody: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "500",
      lineHeight: 18,
    },
    authProviderErrorBannerDismiss: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "600",
      lineHeight: 18,
      paddingTop: 2,
    },
    formLogo: {
      borderRadius: 14,
      height: 56,
      width: 56,
    },
    formLogoMobile: {
      marginBottom: 8,
    },
    formTitle: {
      color: "#00CC99",
      fontFamily: typography.family,
      fontSize: 28,
      fontWeight: "600",
      letterSpacing: 0,
      lineHeight: 32.5,
    },
    formSubtitle: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "400",
      lineHeight: 17.875,
    },
    formStack: {
      gap: 14,
      width: "100%",
      // Lift the whole phone-form container above its sibling sections (divider, social buttons)
      // so the country menu — trapped inside this stacking context — can overlay the items below it.
      zIndex: 20,
    },
    formStackMobile: {
      gap: 16,
    },
    countryRow: {
      alignItems: "center",
      flexDirection: "row",
      justifyContent: "space-between",
      minHeight: 56,
      width: "100%",
      // Lift the whole row (a flex item) above later fields so the floating country
      // menu wins hit-testing — not just paint order — over the phone field below it.
      zIndex: 30,
    },
    countryRowMobile: {
      alignItems: "stretch",
      flexDirection: "column",
      gap: 8,
      justifyContent: "flex-start",
      minHeight: 84,
    },
    fieldGroup: {
      gap: 8,
      width: "100%",
    },
    fieldLabel: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "500",
      lineHeight: 19.25,
    },
    countrySelect: {
      alignItems: "center",
      backgroundColor: colors.card,
      borderColor: "#56D4AA",
      borderRadius: 16,
      borderWidth: 2,
      flexDirection: "row",
      gap: 8,
      height: 56,
      justifyContent: "space-between",
      paddingHorizontal: 16,
      width: 208,
    },
    countrySelectMobile: {
      backgroundColor: colors.field,
      borderColor: colors.controlLine,
      height: CONTROL_HEIGHT,
      width: "100%",
    },
    countrySelectWrap: {
      position: "relative",
      zIndex: 50,
    },
    // Tap-catcher behind the country menu (sits above the form fields at z:0, below the
    // country row at z:30 so menu items stay tappable). Closes the menu on outside tap —
    // the native counterpart to the web document listeners.
    countryMenuBackdrop: {
      bottom: 0,
      left: 0,
      position: "absolute",
      right: 0,
      top: 0,
      zIndex: 25,
    },
    countrySelectWrapMobile: {
      width: "100%",
    },
    countrySelectOpen: {
      borderColor: "#00CC99",
    },
    countryMenu: {
      backgroundColor: colors.card,
      borderColor: "#E6E8EC",
      borderRadius: 16,
      borderWidth: 1.5,
      elevation: 12,
      left: 0,
      paddingVertical: 6,
      position: "absolute",
      right: 0,
      top: 64,
      zIndex: 50,
    },
    countryMenuItem: {
      alignItems: "center",
      borderRadius: 12,
      flexDirection: "row",
      gap: 10,
      marginHorizontal: 6,
      paddingHorizontal: 12,
      paddingVertical: 11,
    },
    countryMenuItemSelected: {
      backgroundColor: pickThemed(colors, "#ECFDF5", colors.primarySoft),
    },
    countryMenuFlag: {
      fontSize: 22,
      lineHeight: 22,
    },
    countryMenuLabel: {
      color: colors.ink,
      flex: 1,
      fontFamily: typography.family,
      fontSize: 17,
      fontWeight: "500",
      lineHeight: 20,
    },
    countryMenuDial: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "500",
      lineHeight: 18,
    },
    countryMenuCheckSpacer: {
      height: 16,
      width: 16,
    },
    countryFlag: {
      fontSize: 22,
      lineHeight: 22,
    },
    countryText: {
      color: colors.ink,
      flex: 1,
      fontFamily: typography.family,
      fontSize: 17,
      fontWeight: "400",
      lineHeight: 23,
    },
    phoneRow: {
      flexDirection: "row",
      gap: 8,
      width: "100%",
    },
    dialCodeBox: {
      alignItems: "center",
      backgroundColor: colors.card,
      borderColor: colors.controlLine,
      borderRadius: 16,
      borderWidth: 1.5,
      height: 48,
      justifyContent: "center",
      width: 100,
    },
    dialCodeBoxMobile: {
      backgroundColor: colors.field,
      borderColor: colors.controlLine,
      height: CONTROL_HEIGHT,
      width: 80,
    },
    dialCodeText: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 17,
      fontWeight: "400",
      lineHeight: 23,
    },
    emailStack: {
      gap: 12,
      width: "100%",
    },
    emailField: {
      backgroundColor: colors.card,
      borderColor: colors.controlLine,
      borderRadius: 16,
      borderWidth: 1.5,
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.label,
      fontWeight: "400",
      height: 48,
      paddingHorizontal: 16,
      width: "100%",
    },
    emailFieldMobile: {
      backgroundColor: colors.field,
      borderColor: colors.controlLine,
      height: 54,
    },
    phoneInput: {
      backgroundColor: colors.card,
      borderColor: colors.controlLine,
      borderRadius: 16,
      borderWidth: 1.5,
      color: colors.ink,
      flex: 1,
      fontFamily: typography.family,
      fontSize: typography.label,
      fontWeight: "400",
      height: 48,
      lineHeight: 23,
      minWidth: 0,
      // Web: kill the browser's default focus ring (the OS-accent-tinted UA outline that renders orange);
      // focus is conveyed by the brand-green border below instead.
      outlineColor: "transparent",
      outlineWidth: 0,
      paddingHorizontal: 16,
    },
    phoneInputMobile: {
      backgroundColor: colors.field,
      borderColor: colors.controlLine,
      height: CONTROL_HEIGHT,
    },
    phoneInputFocused: {
      borderColor: "#00CC99",
    },
  });
}

/**
 * Every style the auth screen and its sections use. Two factories keep each
 * file readable; keys are unique across them, so the merge is lossless.
 */
export function createAuthScreenStyles(colors: ThemeColors) {
  return {
    ...createAuthLayoutStyles(colors),
    ...createAuthControlStyles(colors),
  };
}
