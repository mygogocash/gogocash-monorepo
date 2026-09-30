import { Link } from "expo-router";
import { useEffect, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { SpringPressable } from "@mobile/components/SpringPressable";
import { ChevronDown, ChevronUp } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { bottomNavScrollProps } from "@mobile/components/bottomNavScrollCollapse";
import { CustomerCookieConsentBanner } from "@mobile/components/CustomerCookieConsentBanner";
import { CustomerMobileBottomNav } from "@mobile/components/CustomerMobileBottomNav";
import { KeyboardAwareScreen } from "@mobile/components/KeyboardAwareScreen";
import { useCopy } from "@mobile/i18n/useCopy";
import { WelcomeCarouselV2 } from "@mobile/onboarding/v2/WelcomeCarouselV2";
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
import { AuthWelcomeTitleV2, AuthWelcomeTopBarV2 } from "./AuthWelcomeHeaderV2";
import { AuthAgreeSheetV2 } from "./AuthAgreeSheetV2";
import { AUTH_V2_COLUMN_MAX_WIDTH, AUTH_V2_TARGET, AuthTextButtonV2 } from "./authV2Parts";
import type { AuthV2Provider, CustomerAuthV2ViewModel } from "./authV2ViewModel";

/** An action held while the agree sheet is open, replayed after "I agree". */
type PendingAction =
  | { kind: "phone" }
  | { kind: "email" }
  | { kind: "provider"; provider: AuthV2Provider };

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
 * Welcome v2 (`vm.welcome`, the market's feature.welcome_v2) follows the
 * Gojek sign-in flow (owner call 2026-09-30, option C):
 *   1. Intro: illustration, value line, "Log in" / "I'm new, sign me up" and
 *      the passive legal notice (skipped for a shop intent).
 *   2. Phone: plain top bar (back, language), "Welcome to GoGoCash!", the
 *      phone field with the keypad up, Continue, the legal notice (no
 *      checkboxes), and "Issue with number?" opening every other way in
 *      (the rest of the providers, email). LINE, Google and Apple (where the
 *      device offers it) sit under "or" by default (owner call 2026-09-30).
 *   3. Code: "Try another method" returns to the phone screen with those
 *      other ways open.
 * No tab bar and no invite-code field (asked after sign-up, owner
 * 2026-09-29). Local state here is presentation only (intro left, other ways
 * open, language sheet open).
 */
export function CustomerAuthV2View({ vm }: { vm: CustomerAuthV2ViewModel }) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const insets = useSafeAreaInsets();
  const tc = useCopy();
  const [languageOpen, setLanguageOpen] = useState(false);
  // Welcome v2 follows the Gojek sign-in flow (owner call 2026-09-30, option
  // C). Presentation state only: has the member left the intro, and is the
  // "Issue with number?" list of other ways to sign in open.
  const welcome = vm.welcome;
  // A member who just came through the onboarding welcome opens on the phone.
  const [introDone, setIntroDone] = useState(() => Boolean(welcome?.skipIntro));
  const [otherOpen, setOtherOpen] = useState(false);
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [agreeOpen, setAgreeOpen] = useState(false);
  const agreed = welcome ? welcome.agreed : true;

  // Replays the held action once "I agree" has landed, with this render's
  // handlers (the screen's rules read the accepted consent from here on).
  useEffect(() => {
    if (!agreed || !pending) return;
    setPending(null);
    if (pending.kind === "phone") vm.phone.onSubmit();
    else if (pending.kind === "email") vm.email.onSubmit();
    else vm.providers?.onPress(pending.provider);
  }, [agreed, pending, vm.email, vm.phone, vm.providers]);

  /** Gojek flow: the first action asks for consent on the sheet first. */
  const guard = (action: PendingAction, run: () => void) => {
    if (agreed) {
      run();
      return;
    }
    setPending(action);
    setAgreeOpen(true);
  };
  const phoneProps = welcome
    ? { ...vm.phone, onSubmit: () => guard({ kind: "phone" }, vm.phone.onSubmit) }
    : vm.phone;
  const emailProps = welcome
    ? { ...vm.email, onSubmit: () => guard({ kind: "email" }, vm.email.onSubmit) }
    : vm.email;
  const providerProps =
    welcome && vm.providers
      ? {
          ...vm.providers,
          onPress: (provider: AuthV2Provider) =>
            guard({ kind: "provider", provider }, () => vm.providers?.onPress(provider)),
        }
      : vm.providers;
  // A shop intent already asked "sign in for cashback", so it opens straight
  // on the phone screen; so does any step past the phone.
  const introOffered = Boolean(welcome) && welcome?.header.kind === "generic";
  const showIntro = introOffered && vm.phase === "phone" && !introDone;
  const showProviders = vm.phase !== "otp";
  const languageLabel = welcome?.language.label ?? "";
  const topBar = (kind: "back" | "close") =>
    welcome ? (
      <AuthWelcomeTopBarV2
        kind={kind}
        languageLabel={languageLabel}
        onLanguagePress={() => setLanguageOpen(true)}
        onPress={kind === "back" ? () => setIntroDone(false) : welcome.onClose}
      />
    ) : null;

  return (
    <View
      style={[styles.root, { backgroundColor: surfaces.page }]}
      testID={vm.mode === "login" ? "login-screen" : "register-screen"}
    >
      <KeyboardAwareScreen
        {...bottomNavScrollProps}
        contentContainerStyle={
          showIntro
            ? styles.introContent
            : { paddingBottom: insets.bottom + CONTENT_BOTTOM_GAP }
        }
        scrollRef={vm.pageScrollRef}
        showsVerticalScrollIndicator={false}
      >
        {welcome && showIntro ? (
          <WelcomeCarouselV2
            cards={welcome.introCards}
            inviterName={welcome.inviterName}
            onClose={welcome.onClose}
            onLogIn={() => setIntroDone(true)}
            onOpenLanguage={() => setLanguageOpen(true)}
            onSignUp={() => setIntroDone(true)}
            testIDPrefix="auth-v2-intro"
          />
        ) : welcome ? (
          vm.phase === "otp" ? (
            <View style={{ height: insets.top + v2Space.md }} />
          ) : (
            <>
              {/* Back to the welcome only when this visit showed it; a member
                  who came through the onboarding welcome gets Close. */}
              {topBar(vm.phase === "phone" && introOffered && !welcome.skipIntro ? "back" : "close")}
              <AuthWelcomeTitleV2 header={welcome.header} inviterName={welcome.inviterName} />
            </>
          )
        ) : vm.phase === "phone" ? (
          <AuthHeroV2 mode={vm.mode} />
        ) : (
          <View style={{ height: insets.top + v2Space.md }} />
        )}
        {showIntro ? null : (
          <View
            accessibilityLabel={`${vm.title} form`}
            style={styles.form}
            testID="auth-card"
          >
            <AuthBannersV2 {...vm.banners} />
            <AuthStepTransition phase={vm.phase}>
              {vm.phase === "phone" ? (
                <AuthPhoneStepV2 {...phoneProps} />
              ) : vm.phase === "otp" ? (
                <AuthOtpStepV2
                  {...vm.otp}
                  autoFocus
                  onTryAnotherMethod={
                    welcome
                      ? () => {
                          // Back to the phone screen with the other ways open.
                          setIntroDone(true);
                          setOtherOpen(true);
                          welcome.onTryAnotherMethod();
                        }
                      : undefined
                  }
                />
              ) : (
                <AuthEmailStepV2 {...emailProps} legalNotice={Boolean(welcome)} />
              )}
            </AuthStepTransition>
            {welcome ? (
              vm.phase === "phone" ? (
                <>
                  {/* Owner call 2026-09-30: LINE, Google and Apple (where the
                      device offers it) stay one tap away under "or"; the rest
                      and email wait behind "Issue with number?" (Gojek). */}
                  {providerProps && welcome.primaryProviders.length > 0 ? (
                    <AuthProviderListV2 {...providerProps} list={welcome.primaryProviders} />
                  ) : null}
                  <SpringPressable
                    accessibilityLabel={tc("Issue with number?")}
                    accessibilityRole="button"
                    accessibilityState={{ expanded: otherOpen }}
                    aria-expanded={otherOpen}
                    contentStyle={[
                      styles.issueChip,
                      { backgroundColor: colors.card, borderColor: surfaces.borderSubtle },
                    ]}
                    onPress={() => setOtherOpen((open) => !open)}
                    pressScale={motion.scale.subtlePress}
                    style={styles.issueChipOuter}
                    testID="auth-v2-issue-with-number"
                  >
                    <Text style={[styles.issueChipLabel, { color: colors.ink }]}>
                      {tc("Issue with number?")}
                    </Text>
                    {otherOpen ? (
                      <ChevronUp color={colors.muted} size={16} />
                    ) : (
                      <ChevronDown color={colors.muted} size={16} />
                    )}
                  </SpringPressable>
                  {otherOpen ? (
                    <View testID="auth-v2-other-methods">
                      {providerProps && welcome.moreProviders.length > 0 ? (
                        <AuthProviderListV2
                          {...providerProps}
                          // The chip above already says what this list is.
                          dividerText={null}
                          list={welcome.moreProviders}
                          testID="auth-v2-provider-list-more"
                        />
                      ) : null}
                      <AuthTextButtonV2
                        disabled={vm.phone.disabled}
                        label={vm.phone.emailLinkLabel}
                        onPress={vm.phone.onEmailPress}
                      />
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
        )}
      </KeyboardAwareScreen>
      {/* Welcome v2 is a full-screen step with its own Close: no tab bar. */}
      {vm.shell.showLegacyBottomNav && !welcome ? (
        <CustomerMobileBottomNav bottomInset={vm.shell.bottomInset} />
      ) : null}
      <CustomerCookieConsentBanner isDesktop={false} />
      {welcome && agreeOpen ? (
        <AuthAgreeSheetV2
          onAgree={() => {
            setAgreeOpen(false);
            welcome.onAgree();
          }}
          onClose={() => {
            setAgreeOpen(false);
            setPending(null);
          }}
        />
      ) : null}
      {welcome && languageOpen ? welcome.language.renderSheet(() => setLanguageOpen(false)) : null}
      {vm.shell.recaptchaModal}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  introContent: {
    flexGrow: 1,
  },
  issueChipOuter: {
    alignSelf: "flex-start",
    marginTop: v2Space.md,
  },
  issueChip: {
    alignItems: "center",
    borderRadius: 999,
    borderWidth: 1,
    flexDirection: "row",
    gap: v2Space.xxs,
    minHeight: AUTH_V2_TARGET,
    paddingHorizontal: v2Space.md,
  },
  issueChipLabel: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "600",
  },
  form: {
    alignSelf: "center",
    maxWidth: AUTH_V2_COLUMN_MAX_WIDTH,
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
