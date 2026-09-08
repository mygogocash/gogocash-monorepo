import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { mobileShellLayout, webAuthPage } from "@mobile/design/webDesignParity";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

function readMobileFile(relativePath: string) {
  return fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

function readStyleBlock(file: string, styleName: string): string {
  const start = file.indexOf(`${styleName}: {`);
  expect(start, `${styleName} style block`).toBeGreaterThanOrEqual(0);

  let depth = 0;
  for (let index = start; index < file.length; index += 1) {
    if (file[index] === "{") {
      depth += 1;
    } else if (file[index] === "}") {
      depth -= 1;
      if (depth === 0) {
        return file.slice(start, index + 1);
      }
    }
  }

  throw new Error(`${styleName} style block is not balanced`);
}

function normalizeSourceWhitespace(source: string): string {
  return source.replace(/\s+/g, " ").trim();
}

function expectStyleBlock(file: string, styleName: string, expected: string[]) {
  const block = readStyleBlock(file, styleName);
  const normalizedBlock = normalizeSourceWhitespace(block);

  for (const snippet of expected) {
    expect(normalizedBlock).toContain(normalizeSourceWhitespace(snippet));
  }
}

describe("Expo auth design parity", () => {
  it("auth desktop parity > given Next auth reference > then Expo keeps hero form social and OTP contract", () => {
    const authFile = readMobileFile("src/screens/CustomerAuthScreen.tsx");

    expect(webAuthPage).toMatchObject({
      heroAsset: "auth-login-hero",
      titleByMode: { login: "Sign in", register: "Sign up" },
      subtitle: "Get started earning cashback",
      legalConsentJoiner: "and",
      privacyNoticeLabel: "Privacy Notice",
      termsOfServiceLabel: "Terms of Service",
      defaultCountry: {
        code: "TH",
        dialCode: "+66",
        flag: "🇹🇭",
        label: "Thailand",
      },
      desktop: {
        cardHeight: 690,
        contentGap: 126,
        formCardWidth: 600,
        heroWidth: 588,
        maxWidth: 1440,
      },
    });
    expect(
      webAuthPage.socialProviders.map((provider) => provider.label),
    ).toEqual([
      "Facebook",
      "Google",
      "LINE",
      "Telegram",
      "Apple",
      "X",
      "Microsoft",
      "Connect Wallet",
    ]);
    expect(authFile).toContain("CustomerDesktopHeader");
    expect(authFile).toContain("CustomerCookieConsentBanner");
    expect(authFile).toContain("const authDesktopPageHorizontalPadding = 56;");
    expect(authFile).toContain(
      "horizontalPadding={authDesktopPageHorizontalPadding}",
    );
    expect(authFile).not.toContain("getDesktopFooterHorizontalPadding(");
    expect(authFile).toContain("authHeroImage");
    expect(authFile).toContain("resolveAuthSocialProviders");
    expect(authFile).toContain("styles.socialStackDesktop");
    expect(authFile).toContain('variant="row"');
    expect(authFile).toContain("PhoneOtpBoxes");
    expect(authFile).toContain("LineBrandIcon");
    expect(authFile).toContain("requestLineLogin");
    expect(authFile).toContain("exchangeLineAuth");
    expect(authFile).toContain('from "@mobile/auth/telegramLogin"');
    expect(authFile).not.toContain(
      'await import("@mobile/auth/telegramLogin")',
    );
    expect(authFile).toContain("canAttemptPhoneOtpSend");
    expect(authFile).not.toContain('placeholder="Email"');
    expect(authFile).not.toContain('placeholder="Password"');
  });

  it("auth behavior contract > given phone privacy and OTP flow > then state labels and CTA rules are present", () => {
    const authFile = readMobileFile("src/screens/CustomerAuthScreen.tsx");

    expect(authFile).toContain("canAttemptPhoneOtpSend");
    expect(authFile).toContain("privacyAccepted");
    expect(authFile).toContain("ageAttested");
    expect(authFile).toContain("webAuthPage.ageAttestationLabel");
    expect(authFile).toContain("phoneDigits.length");
    expect(authFile).toContain('setAuthPhase("otp")');
    expect(authFile).toContain('setAuthPhase("phone")');
    expect(authFile).toContain('setOtpInput("")');
    expect(authFile).toContain("webAuthPage.privacyNoticeLabel");
    expect(authFile).toContain("webAuthPage.termsOfServiceLabel");
    expect(authFile).toContain('href="/terms-of-service"');
    expect(authFile).toContain("webAuthPage.otp.changeNumber");
    expect(authFile).toContain("webAuthPage.otp.resend");
    expect(authFile).toContain("accessibilityLabel={label}");
  });

  it("auth social icons > given Next CI brand assets > then Expo uses SVG marks instead of placeholder letters", () => {
    const authFile = readMobileFile("src/screens/CustomerAuthScreen.tsx");

    expect(authFile).toContain('from "react-native-svg"');
    expect(authFile).toContain("FacebookBrandIcon");
    expect(authFile).toContain("GoogleBrandIcon");
    expect(authFile).toContain("LineBrandIcon");
    expect(authFile).toContain("TelegramBrandIcon");
    expect(authFile).toContain("AppleBrandIcon");
    expect(authFile).toContain("XBrandIcon");
    expect(authFile).toContain("monochromeBrandFill");
    expect(authFile).toContain("MicrosoftBrandIcon");
    expect(authFile).toContain("WalletConnectBrandIcon");
    expect(authFile).toContain('fill="#1877F2"');
    expect(authFile).toContain('fill="#FBBB00"');
    expect(authFile).toContain('fill="#00C500"');
    expect(authFile).toContain('stopColor="#2AABEE"');
    expect(authFile).toContain('fill="#3B99FC"');
    expect(authFile).not.toContain('facebook: "f"');
    expect(authFile).not.toContain('google: "G"');
    expect(authFile).not.toContain('telegram: ">"');
    expect(authFile).not.toContain('apple: "A"');
    expect(authFile).not.toContain("providerIconText");
  });

  it("auth typography parity > given Next desktop login metrics > then Expo matches text scale weight and tracking", () => {
    const authFile = readMobileFile("src/screens/CustomerAuthScreen.tsx");
    const desktopBrandLinkFile = readMobileFile(
      "src/components/CustomerDesktopBrandLink.tsx",
    );

    expectStyleBlock(desktopBrandLinkFile, "logoText", [
      "fontSize: 20",
      'fontWeight: "700"',
      "letterSpacing: 0",
      "lineHeight: 28",
    ]);
    expectStyleBlock(authFile, "formTitle", [
      'color: "#00CC99"',
      "fontSize: 26",
      'fontWeight: "600"',
      "lineHeight: 32.5",
    ]);
    // Theme tokens (light value == the web hex): muted #7F7F7F, ink #3B3B3B.
    expectStyleBlock(authFile, "formSubtitle", [
      "color: colors.muted",
      "fontSize: 13",
      'fontWeight: "400"',
      "lineHeight: 17.875",
    ]);
    expectStyleBlock(authFile, "fieldLabel", [
      "color: colors.ink",
      'fontWeight: "500"',
      "lineHeight: 19.25",
    ]);
    expectStyleBlock(authFile, "countryText", [
      'fontWeight: "400"',
      "lineHeight: 23",
    ]);
    // Owner 2026-08-12: the Sign in button label is normal weight.
    expectStyleBlock(authFile, "primaryActionText", [
      "fontSize: 14",
      'fontWeight: "400"',
      "lineHeight: 20",
    ]);
    expectStyleBlock(authFile, "dividerText", [
      "color: colors.muted",
      "fontSize: 12",
      'fontWeight: "400"',
      "lineHeight: 16",
    ]);
    expectStyleBlock(authFile, "otpIntro", [
      "color: colors.ink",
      "fontSize: 14",
      'fontWeight: "400"',
      "lineHeight: 21",
    ]);
    expectStyleBlock(authFile, "changePhoneText", [
      "fontSize: 13",
      'fontWeight: "400"',
    ]);
    expectStyleBlock(authFile, "resendText", [
      "fontSize: 13",
      'fontWeight: "400"',
    ]);
    expectStyleBlock(authFile, "resendCountdown", [
      "fontSize: 13",
      'fontWeight: "400"',
    ]);
    expectStyleBlock(authFile, "socialLabel", [
      "color: colors.muted",
      "fontSize: 12",
      'fontWeight: "500"',
      "lineHeight: 16",
    ]);
    expectStyleBlock(authFile, "socialLabelRow", [
      "fontSize: 15",
      'fontWeight: "400"',
      "lineHeight: 20",
    ]);
    expectStyleBlock(authFile, "socialLabelRow", [
      "fontSize: 15",
      'fontWeight: "400"',
      "lineHeight: 20",
    ]);
    expectStyleBlock(authFile, "privacyLink", [
      'pickThemed(colors, "#3E3E3E", colors.link)',
      "fontSize: 13",
      'fontWeight: "600"',
    ]);
    expectStyleBlock(authFile, "modeLinkText", [
      "color: colors.primaryDark",
      "fontSize: typography.body",
      "fontWeight: typography.bodyWeight",
    ]);
  });

  it("auth mobile cosmetic parity > given the Next mobile form > then Expo uses vertical fields and a two-column social grid", () => {
    const authFile = readMobileFile("src/screens/CustomerAuthScreen.tsx");

    expect(webAuthPage.mobileSocialDividerByMode).toEqual({
      login: "Other ways to sign in",
      register: "Other ways to sign up",
    });
    expect(authFile).toContain("styles.pageAuthMobile");
    expect(authFile).toContain("styles.brandBlockMobile");
    expect(authFile).toContain("styles.cardMobile");
    expect(authFile).toContain("styles.cardInnerMobile");
    expect(authFile).toContain("styles.countryRowMobile");
    expect(authFile).toContain("styles.countrySelectMobile");
    expect(authFile).toContain("styles.formStackMobile");
    expect(authFile).toContain("styles.privacyWrapMobile");
    expect(authFile).toContain("styles.primaryActionMobile");
    expect(authFile).toContain("styles.socialBlockMobile");
    expect(authFile).toContain("styles.socialGridMobile");
    expect(authFile).toContain("styles.socialButtonMobile");
    expect(authFile).toContain("authSocialProviders.map");
    expect(authFile).toContain("{tc(dividerText)}");
    expect(authFile).toContain("webAuthPage.mobileSocialDividerByMode[mode]");
    expect(authFile).toContain(
      "showsVerticalScrollIndicator={!usesMobileFormLayout}",
    );
    expect(normalizeSourceWhitespace(authFile)).toContain(
      'usesMobileFormLayout ? "Use email instead" : "Sign in with email"',
    );
    expect(authFile).toContain(
      "<CustomerCookieConsentBanner isDesktop={isDesktopShell} />",
    );
    // Founder 2026-07-27 (Seeker): clearance + 24 still left Facebook/LINE under
    // the Wallet FAB. Auth needs clearance + FAB overhang so the social grid
    // stays fully tappable above the floating nav.
    expectStyleBlock(authFile, "pageAuthMobile", [
      "paddingBottom: mobileShellLayout.bottomNavClearance + mobileShellLayout.authSocialFabClearance",
      "paddingHorizontal: 20",
    ]);
    expect(mobileShellLayout.authSocialFabClearance).toBeGreaterThanOrEqual(96);
    expectStyleBlock(authFile, "cardMobile", [
      "backgroundColor: colors.background",
      "borderRadius: 0",
      "borderWidth: 0",
      'overflow: "visible"',
    ]);
    expectStyleBlock(authFile, "cardInnerMobile", [
      "paddingBottom: 24",
      "paddingHorizontal: 0",
      "paddingTop: 0",
    ]);
    expectStyleBlock(authFile, "brandBlockMobile", [
      "gap: 4",
      "paddingBottom: 24",
    ]);
    expectStyleBlock(authFile, "countryRowMobile", [
      'alignItems: "stretch"',
      'flexDirection: "column"',
    ]);
    // Every primary mobile control — dropdown, dial-code box, text input and
    // the primary CTA — is 44pt tall: the minimum tap target in Apple's HIG and
    // WCAG 2.5.8. The owner tried 40 on 2026-08-05 and reversed it the same day,
    // so this assertion is the guard against that regression returning.
    // The four controls share one constant so they can never drift apart, and
    // the constant is pinned here so the value itself cannot move either.
    expect(authFile).toContain("const CONTROL_HEIGHT = 44;");
    expectStyleBlock(authFile, "countrySelectMobile", [
      "backgroundColor: colors.field",
      "borderColor: colors.controlLine",
      "height: CONTROL_HEIGHT",
      'width: "100%"',
    ]);
    expectStyleBlock(authFile, "formStackMobile", ["gap: 16"]);
    expectStyleBlock(authFile, "dialCodeBoxMobile", [
      "backgroundColor: colors.field",
      "height: CONTROL_HEIGHT",
      "width: 80",
    ]);
    expectStyleBlock(authFile, "phoneInputMobile", [
      "backgroundColor: colors.field",
      "height: CONTROL_HEIGHT",
    ]);
    // Primary button: same 40pt height, and a fully rounded pill rather than
    // the chip radius the desktop CTA uses.
    expectStyleBlock(authFile, "primaryActionMobile", [
      "height: CONTROL_HEIGHT",
      "borderRadius: radii.chip",
    ]);
    // Text buttons are underlined so they read as links, not disabled buttons.
    expectStyleBlock(authFile, "changePhoneText", [
      'textDecorationLine: "underline"',
    ]);
    expectStyleBlock(authFile, "privacyWrapMobile", [
      "minHeight: 64",
      "paddingHorizontal: 12",
      "paddingVertical: 12",
    ]);
    // Founder 2026-07-27 (Seeker): teal CTA needs white label, not ink #053B30.
    expectStyleBlock(authFile, "primaryActionTextMobile", [
      "color: colors.white",
      'fontWeight: "600"',
    ]);
    expectStyleBlock(authFile, "socialBlockMobile", ["marginTop: 20"]);
    expectStyleBlock(authFile, "socialGridMobile", [
      'flexWrap: "wrap"',
      'justifyContent: "space-between"',
    ]);
    // Owner 2026-08-06: the grid social button carries the SAME gap on all four
    // sides. That means no fixed height — the box is sized by its content plus
    // an equal pad, so the space above the icon matches the space beside the
    // label. `paddingHorizontal: 10` comes from the base socialButton block;
    // the mobile variant adds the matching vertical pad and clears the base
    // height that was previously pinning the box open.
    expectStyleBlock(authFile, "socialButtonMobile", [
      "height: undefined",
      "paddingVertical: 10",
      // Was a fixed `width: "48%"`. Elastic now so the row follows the resolved
      // provider count instead of assuming two columns: a lone provider used to
      // sit in half a row with dead space beside it once native was filtered to
      // Google only (2026-08-13).
      'flexBasis: "48%"',
      "flexGrow: 1",
    ]);
    // The solo provider borrows the row variant and matches the Sign in button
    // directly above it — full width, CONTROL_HEIGHT, pill radius.
    expectStyleBlock(authFile, "socialButtonRowMobile", [
      "borderRadius: radii.chip",
      'flexBasis: "100%"',
      "height: CONTROL_HEIGHT",
    ]);
    expect(authFile).toContain('variant={usesSoloSocialRow ? "row" : "tile"}');
    expect(authFile).toContain("authSocialProviders.length === 1");
    expectStyleBlock(authFile, "socialButton", ["paddingHorizontal: 10"]);
  });

  it("auth tablet parity > given the 768-1023 band > then Expo uses the centered tablet frame and desktop social stack", () => {
    const authFile = readMobileFile("src/screens/CustomerAuthScreen.tsx");

    expect(authFile).toContain("getDeviceClass");
    expect(authFile).toContain("getTabletContentFrame");
    expect(authFile).toContain("styles.tabletFrame");
    expect(authFile).toContain("styles.pageAuthTablet");
    expect(authFile).toContain("styles.cardInnerTablet");
    expect(authFile).toContain("styles.cardStackedTablet");
    expect(authFile).toContain("usesDesktopSocialLayout");
    expect(authFile).toContain("usesFullWidthPrimaryAction");
    expect(authFile).toContain("styles.socialStackDesktop");
    expect(authFile).toContain("styles.socialButtonRow");
    expect(authFile).toContain("Continue with ${provider.label}");
    // Row buttons expose the same Continue-with copy to assistive tech.
    expect(authFile).toContain("accessibilityLabel={label}");
    expectStyleBlock(authFile, "tabletFrame", [
      "maxWidth: mobileShellLayout.tabletContentMaxWidth",
      'alignSelf: "center"',
    ]);
    expectStyleBlock(authFile, "pageAuthTablet", [
      "paddingHorizontal: mobileShellLayout.tabletContentHorizontalPadding",
    ]);
    /*
     * Owner call 2026-08-06 — equal gaps on all four sides. `paddingBottom` was
     * absent so it resolved to 0: the social grid sat flush against the card's
     * bottom edge (2px measured) while the sides held 32 and the top 28.
     *
     * These are app-local numbers, not a web contract — webAuthPage carries no
     * padding values, unlike the neighbouring assertions which do read shared
     * mobileShellLayout constants. So pinning the bottom too, to keep the four
     * sides from drifting apart again.
     */
    expectStyleBlock(authFile, "cardInnerTablet", [
      "paddingBottom: 32",
      "paddingHorizontal: 32",
      "paddingTop: 32",
    ]);
    expectStyleBlock(authFile, "socialStackDesktop", [
      'flexDirection: "row"',
      'flexWrap: "wrap"',
      "gap: 10",
      'width: "100%"',
    ]);
    // Two-per-row wrap: providers lay out in 2 columns (so 4 providers = 2 rows)
    // instead of a single cramped row that truncates the "Continue with X" copy.
    expectStyleBlock(authFile, "socialButtonRow", [
      "flexGrow: 1",
      'flexBasis: "46%"',
      'flexDirection: "row"',
      "height: 52",
    ]);
  });

  // #1228 — the desktop card was `height: cardHeight` (690, the hero frame's
  // size) while `card` sets overflow:hidden, so once the form outgrew 690 the
  // social buttons were cropped AND unreachable: the page ScrollView scrolls the
  // page, not the card interior. The token stays 690 for `heroFrame`; only the
  // card's own constraint changes, which is why the parity assertion above is
  // untouched.
  it("auth desktop card > given a form taller than the hero > then the card grows instead of cropping", () => {
    const authFile = readMobileFile("src/screens/CustomerAuthScreen.tsx");

    expectStyleBlock(authFile, "cardDesktop", [
      "minHeight: webAuthPage.desktop.cardHeight",
      "width: webAuthPage.desktop.formCardWidth",
    ]);
    // A fixed height would re-introduce the crop.
    const cardDesktopBlock = readStyleBlock(authFile, "cardDesktop");
    expect(cardDesktopBlock).not.toMatch(/^\s*height\s*:/m);
    // The hero keeps the fixed frame — it is an image, and stretching it would
    // distort the art.
    expectStyleBlock(authFile, "heroFrame", [
      "height: webAuthPage.desktop.cardHeight",
    ]);
    // Mobile was never affected and must stay that way.
    expectStyleBlock(authFile, "cardMobile", ['overflow: "visible"']);
    // Register renders the same component (app/register.tsx -> CustomerAuthScreen),
    // so it inherits this fix; webRegisterPage.desktop.cardHeight has no style
    // consumer of its own.
    expect(authFile).not.toContain("webRegisterPage");
  });
});
