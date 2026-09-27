import { Link } from "expo-router";
import { Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { bottomNavScrollProps } from "@mobile/components/bottomNavScrollCollapse";
import { CustomerCookieConsentBanner } from "@mobile/components/CustomerCookieConsentBanner";
import { CustomerMobileBottomNav } from "@mobile/components/CustomerMobileBottomNav";
import { KeyboardAwareScreen } from "@mobile/components/KeyboardAwareScreen";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Space, v2Surfaces } from "@mobile/theme/v2Tokens";

import { AuthBannersV2 } from "./AuthBannersV2";
import { AuthEmailStepV2 } from "./AuthEmailStepV2";
import { AuthHeroV2 } from "./AuthHeroV2";
import { AuthOtpStepV2 } from "./AuthOtpStepV2";
import { AuthPhoneStepV2 } from "./AuthPhoneStepV2";
import { AuthProviderListV2 } from "./AuthProviderListV2";
import { AuthStepTransition } from "./AuthStepTransition";
import { AUTH_V2_TARGET } from "./authV2Parts";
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
 */
export function CustomerAuthV2View({ vm }: { vm: CustomerAuthV2ViewModel }) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const insets = useSafeAreaInsets();
  const tc = useCopy();

  return (
    <View
      style={[styles.root, { backgroundColor: surfaces.page }]}
      testID={vm.mode === "login" ? "login-screen" : "register-screen"}
    >
      <KeyboardAwareScreen
        {...bottomNavScrollProps}
        contentContainerStyle={{ paddingBottom: insets.bottom + CONTENT_BOTTOM_GAP }}
        scrollRef={vm.pageScrollRef}
        showsVerticalScrollIndicator={false}
      >
        {vm.phase === "phone" ? (
          <AuthHeroV2 mode={vm.mode} />
        ) : (
          <View style={{ height: insets.top + v2Space.md }} />
        )}
        <View
          accessibilityLabel={`${vm.title} form`}
          style={styles.form}
          testID="auth-card"
        >
          <AuthBannersV2 {...vm.banners} />
          <AuthStepTransition phase={vm.phase}>
            {vm.phase === "phone" ? (
              <AuthPhoneStepV2 {...vm.phone} />
            ) : vm.phase === "otp" ? (
              <AuthOtpStepV2 {...vm.otp} autoFocus />
            ) : (
              <AuthEmailStepV2 {...vm.email} />
            )}
          </AuthStepTransition>
          {/* One question per screen: the code step offers no other method. */}
          {vm.providers && vm.phase !== "otp" ? <AuthProviderListV2 {...vm.providers} /> : null}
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
      </KeyboardAwareScreen>
      {vm.shell.showLegacyBottomNav ? (
        <CustomerMobileBottomNav bottomInset={vm.shell.bottomInset} />
      ) : null}
      <CustomerCookieConsentBanner isDesktop={false} />
      {vm.shell.recaptchaModal}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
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
