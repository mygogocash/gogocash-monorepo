import { Link } from "expo-router";
import { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { bottomNavScrollProps } from "@mobile/components/bottomNavScrollCollapse";
import { CustomerCookieConsentBanner } from "@mobile/components/CustomerCookieConsentBanner";
import { CustomerMobileBottomNav } from "@mobile/components/CustomerMobileBottomNav";
import { KeyboardAwareScreen } from "@mobile/components/KeyboardAwareScreen";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Shape, v2Space, v2Surfaces } from "@mobile/theme/v2Tokens";

import { AuthBannersV2 } from "./AuthBannersV2";
import { AuthEmailStepV2 } from "./AuthEmailStepV2";
import { AuthHeroV2 } from "./AuthHeroV2";
import { AuthOtpStepV2 } from "./AuthOtpStepV2";
import { AuthPhoneStepV2 } from "./AuthPhoneStepV2";
import { AuthProviderListV2 } from "./AuthProviderListV2";
import { AuthStepTransition } from "./AuthStepTransition";
import { AuthWelcomeHeaderV2, AuthWelcomeSheetTitleV2 } from "./AuthWelcomeHeaderV2";
import { AUTH_V2_TARGET, AuthTextButtonV2 } from "./authV2Parts";
import type { CustomerAuthV2ViewModel } from "./authV2ViewModel";

/** The form column cap on tablets (phones use the full width). */
const FORM_MAX_WIDTH = 480;
/** Space under the last control, above the home indicator (dp). */
const CONTENT_BOTTOM_GAP = 32;

/*
 * v2 sign-in / sign-up (Gojek pattern): the welcome screen and the phone step
 * merged into one page. Illustrated hero, one underline phone field, a pill
 * button, then full-width sign-in-provider pills. The code and email steps
 * replace the hero with a plain top gap.
 *
 * Pure presentation. CustomerAuthScreen owns every rule, handler and side
 * effect and hands this view a CustomerAuthV2ViewModel; nothing here talks to
 * an auth provider, navigates, or decides whether a control is enabled.
 *
 * Preserved hooks for tests, e2e and Maestro: the root test ID
 * (login-screen / register-screen), the "Sign in form" landmark on auth-card,
 * and the step components' own labels and test IDs. The reCAPTCHA modal must
 * stay mounted: native phone sign-in presents its check through it.
 *
 * Welcome v2 (`vm.welcome`, the market's feature.welcome_v2): one merged
 * "Log in or sign up" page. A full-bleed brand band (Close, language chip,
 * value headline and checks, or the inviter chip) replaces the hero, and a
 * white sheet with the intent title and the form rises over its bottom
 * edge; one Continue; consent stays above Continue and above every provider; LINE, Google and Apple up front with the rest and email
 * under More options; "Try another method" on the code step; and no tab bar.
 * No invite-code field: a friend without an invite link names their inviter
 * after sign-up (owner 2026-09-29). Local state here is presentation only (is
 * More options open, is the language sheet open).
 */
export function CustomerAuthV2View({ vm }: { vm: CustomerAuthV2ViewModel }) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const insets = useSafeAreaInsets();
  const tc = useCopy();
  const [moreOpen, setMoreOpen] = useState(false);
  const [languageOpen, setLanguageOpen] = useState(false);
  const welcome = vm.welcome;
  const showProviders = vm.phase !== "otp";
  const hasMoreProviders = Boolean(vm.providers && welcome && welcome.moreProviders.length > 0);
  // The email route lives under More options on the phone step only.
  const hasMoreOptions = hasMoreProviders || vm.phase === "phone";
  // The band and its rising sheet frame the phone and email steps; the code
  // step keeps a plain top gap (one question per screen).
  const showBand = Boolean(welcome) && vm.phase !== "otp";

  return (
    <View
      style={[styles.root, { backgroundColor: surfaces.page }]}
      testID={vm.mode === "login" ? "login-screen" : "register-screen"}
    >
      <KeyboardAwareScreen
        {...bottomNavScrollProps}
        contentContainerStyle={{
          paddingBottom: insets.bottom + CONTENT_BOTTOM_GAP,
        }}
        scrollRef={vm.pageScrollRef}
        showsVerticalScrollIndicator={false}
      >
        {welcome ? (
          vm.phase === "otp" ? (
            <View style={{ height: insets.top + v2Space.md }} />
          ) : (
            <AuthWelcomeHeaderV2
              inviterName={welcome.inviterName}
              languageLabel={welcome.language.label}
              onClose={welcome.onClose}
              onLanguagePress={() => setLanguageOpen(true)}
            />
          )
        ) : vm.phase === "phone" ? (
          <AuthHeroV2 mode={vm.mode} />
        ) : (
          <View style={{ height: insets.top + v2Space.md }} />
        )}
        <View
          style={showBand ? [styles.sheet, { backgroundColor: surfaces.page }] : null}
          testID={showBand ? "auth-v2-sheet" : undefined}
        >
          {welcome && showBand ? (
            <View style={styles.sheetTitle}>
              <AuthWelcomeSheetTitleV2 header={welcome.header} />
            </View>
          ) : null}
          <View
            accessibilityLabel={`${vm.title} form`}
            style={[styles.form, showBand ? styles.formInSheet : null]}
            testID="auth-card"
          >
            <AuthBannersV2 {...vm.banners} />
            <AuthStepTransition phase={vm.phase}>
              {vm.phase === "phone" ? (
                <AuthPhoneStepV2 {...vm.phone} />
              ) : vm.phase === "otp" ? (
                <AuthOtpStepV2
                  {...vm.otp}
                  autoFocus
                  onTryAnotherMethod={welcome ? welcome.onTryAnotherMethod : undefined}
                />
              ) : (
                <AuthEmailStepV2 {...vm.email} />
              )}
            </AuthStepTransition>
            {/* One question per screen: the code step offers no other method. */}
            {welcome ? (
              showProviders ? (
                <>
                  {vm.providers && welcome.primaryProviders.length > 0 ? (
                    <AuthProviderListV2 {...vm.providers} list={welcome.primaryProviders} />
                  ) : null}
                  {hasMoreOptions ? (
                    <AuthTextButtonV2
                      disabled={false}
                      expanded={moreOpen}
                      label={tc(moreOpen ? "Fewer options" : "More options")}
                      onPress={() => setMoreOpen((open) => !open)}
                      testID="auth-v2-more-options"
                    />
                  ) : null}
                  {moreOpen && hasMoreOptions ? (
                    <View testID="auth-v2-more-options-panel">
                      {vm.providers && hasMoreProviders ? (
                        <AuthProviderListV2
                          {...vm.providers}
                          dividerText={null}
                          list={welcome.moreProviders}
                          testID="auth-v2-provider-list-more"
                        />
                      ) : null}
                      {vm.phase === "phone" ? (
                        <AuthTextButtonV2
                          disabled={vm.phone.disabled}
                          label={vm.phone.emailLinkLabel}
                          onPress={vm.phone.onEmailPress}
                        />
                      ) : null}
                    </View>
                  ) : null}
                </>
              ) : null
            ) : vm.providers && showProviders ? (
              <AuthProviderListV2 {...vm.providers} />
            ) : null}
            {vm.mode === "register" ? (
              <Link asChild href="/login">
                <Pressable accessibilityRole="link" style={styles.modeLink}>
                  <Text style={[styles.modeLinkText, { color: colors.accentSoft }]}>
                    {tc("Already have an account")}
                  </Text>
                </Pressable>
              </Link>
            ) : null}
            <Text style={[styles.footer, { color: colors.accentSoft }]}>{tc("By GoGo")}</Text>
          </View>
        </View>
      </KeyboardAwareScreen>
      {/* Welcome v2 is a full-screen step with its own Close: no tab bar. */}
      {vm.shell.showLegacyBottomNav && !welcome ? (
        <CustomerMobileBottomNav bottomInset={vm.shell.bottomInset} />
      ) : null}
      <CustomerCookieConsentBanner isDesktop={false} />
      {welcome && languageOpen ? welcome.language.renderSheet(() => setLanguageOpen(false)) : null}
      {vm.shell.recaptchaModal}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  sheet: {
    borderTopLeftRadius: v2Shape.sheet,
    borderTopRightRadius: v2Shape.sheet,
    // Rises over the band's bottom edge (the band pads for it).
    marginTop: -v2Shape.sheet,
    paddingTop: v2Space.module,
    width: "100%",
  },
  sheetTitle: {
    alignSelf: "center",
    maxWidth: FORM_MAX_WIDTH,
    paddingHorizontal: v2Space.gutter,
    width: "100%",
  },
  formInSheet: {
    paddingTop: v2Space.lg,
  },
  form: {
    alignSelf: "center",
    maxWidth: FORM_MAX_WIDTH,
    paddingHorizontal: v2Space.gutter,
    paddingTop: v2Space.module,
    width: "100%",
  },
  modeLink: {
    alignItems: "center",
    alignSelf: "center",
    justifyContent: "center",
    marginTop: v2Space.md,
    minHeight: AUTH_V2_TARGET,
    paddingHorizontal: v2Space.xs,
  },
  modeLinkText: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "600",
    textAlign: "center",
  },
  footer: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
    marginTop: v2Space.module,
    textAlign: "center",
  },
});
