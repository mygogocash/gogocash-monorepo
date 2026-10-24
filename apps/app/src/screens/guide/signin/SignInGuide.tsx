import { useState, type ReactNode, type RefObject } from "react";
import {
  ActivityIndicator,
  Image,
  Platform,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { InviteCodeField } from "@mobile/components/InviteCodeField";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { bottomNavScrollProps } from "@mobile/components/bottomNavScrollCollapse";
import { CustomerCookieConsentBanner } from "@mobile/components/CustomerCookieConsentBanner";
import { KeyboardAwareScreen } from "@mobile/components/KeyboardAwareScreen";
import { GuideSegmented } from "@mobile/design/guide/GuideBlocks";
import { GuideButton } from "@mobile/design/guide/GuideControls";
import { GuideSheetPresence } from "@mobile/design/guide/GuideSheet";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE_EDGE, GUIDE_ROUND, type GuidePalette } from "@mobile/design/guide/guideTokens";
import { webAuthPage } from "@mobile/design/webDesignParity";
import { useCopy } from "@mobile/i18n/useCopy";
import { AuthBannersV2 } from "@mobile/screens/v2/auth/AuthBannersV2";
import type { AuthV2Country } from "@mobile/screens/v2/auth/AuthCountrySheetV2";
import type {
  AuthV2Provider,
  CustomerAuthV2ViewModel,
} from "@mobile/screens/v2/auth/authV2ViewModel";
import { Text, TextInput } from "@mobile/theme/AppText";
import { ChevronDown } from "@mobile/theme/icons";
import { useGuide, useGuideStyles } from "@mobile/design/guide/useGuide";

import logoMarkImage from "../../../../assets/nav/logo.png";
import { GUIDE_NAV_CLEARANCE } from "../wallet/WalletGuide";
import { SignInCountrySheet } from "./SignInCountrySheet";
import { SignInAgreeSheet } from "./SignInAgreeSheet";
import { useHeldSignIn } from "./useHeldSignIn";
import { SignInCodeStep, type SignInCodeProps } from "./SignInCodeStep";
import { SignInEmailFields, type SignInEmailProps } from "./SignInEmailFields";
import { SignInResetStep, type SignInResetProps } from "./SignInResetStep";
import { isSignInAgreed } from "./signInGuideModel";
import { ShoppingCountryChip } from "./ShoppingCountryChip";
import { SignInWelcomeBack, type SignInReturning } from "./SignInWelcomeBack";

/** Switch B (owner 2026-10-09): members sign in, new members sign up. */
export type SignInTab = "member" | "new";

const TAB_MODE = { member: "login", new: "register" } as const;

export type SignInGuideProps = {
  /** /login opens on "member", /register on "new". */
  startTab: SignInTab;
  /** Mounted inside (tabs) (the Profile tab, signed out): keep the last row clear of the dock. */
  underDock?: boolean;
  /** Phone, or email + password in its place (canvas email A). */
  method: "phone" | "email";
  email: SignInEmailProps;
  /** "Forgot password?" swaps the page for its own step (canvas reset A); null otherwise. */
  reset: SignInResetProps | null;
  /** The phone page, or the code step after it. */
  phase: "phone" | "otp";
  code: SignInCodeProps;
  banners: CustomerAuthV2ViewModel["banners"];
  phone: {
    country: AuthV2Country;
    countries: readonly AuthV2Country[];
    countryMenuOpen: boolean;
    onCountryPress(): void;
    onCountrySelect(country: AuthV2Country): void;
    onCountryClose(): void;
    value: string;
    onChangeText(value: string): void;
    focused: boolean;
    onFocus(): void;
    onBlur(): void;
    onSubmit(): void;
    disabled: boolean;
    /** A valid number is enough: the ticks are asked for on the sheet. */
    canSubmit: boolean;
    busy: boolean;
    /** Already translated: send error, cooldown or "invalid number", whichever applies. */
    notice: string | null;
    /** True on the Sign up tab: email opens its sign-up form. */
    onEmailPress(signUp: boolean): void;
  };
  consent: {
    privacyAccepted: boolean;
    ageAttested: boolean;
    onTogglePrivacy(): void;
    onToggleAge(): void;
  };
  providers: {
    list: readonly AuthV2Provider[];
    onPress(provider: AuthV2Provider): void;
    disabled: boolean;
    busyProviderId: string | null;
    renderIcon(provider: AuthV2Provider): ReactNode;
  } | null;
  pageScrollRef: RefObject<ScrollView | null>;
  /** Must render: native phone sign-in presents its reCAPTCHA through it. */
  recaptchaModal: ReactNode;
  /**
   * B1 (flag `signin-b1-v1`): the member this phone remembers. The Sign in tab
   * opens on Welcome back; null or absent keeps today's form.
   */
  returning?: SignInReturning | null;
};

type Held =
  | { kind: "phone" }
  | { kind: "email" }
  | { kind: "provider"; provider: AuthV2Provider };

/**
 * Sign in, design B (owner picked 2026-10-09; canvas "หน้าเข้าสู่ระบบ" B1–B3),
 * with switch B on top (canvas "เข้าสู่ระบบ / สมัครสมาชิก" B1–B2): one form
 * for members and new members, the words follow the tab. The 2 required ticks
 * sit on a sheet that opens on sign-in, by phone or any other way, and the held
 * sign-in goes ahead after "Accept and …". Presentation only: every rule stays
 * in CustomerAuthScreen, and the ticks are the screen's own consent state.
 */
export function SignInGuide({
  banners,
  code,
  consent,
  email,
  method,
  pageScrollRef,
  phase,
  phone,
  providers,
  recaptchaModal,
  reset,
  returning = null,
  startTab,
  underDock = false,
}: SignInGuideProps) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const insets = useSafeAreaInsets();
  const [chosenTab, setChosenTab] = useState<SignInTab>(startTab);
  const byEmail = method === "email";
  // On email the screen's own email mode is the tab, so the two never disagree.
  const tab: SignInTab = byEmail
    ? email.signUp
      ? "new"
      : "member"
    : chosenTab;
  const agreed = isSignInAgreed(consent);
  const signUp = tab === "new";
  const verb = tc(webAuthPage.titleByMode[TAB_MODE[tab]]);
  const changeTab = (next: SignInTab) => {
    setChosenTab(next);
    email.onModeChange(next === "new");
  };

  const step = reset ? "reset" : phase;

  // B1 Welcome back: the Sign in tab only, before the member has typed or
  // chosen another way, and only with a way in this device still offers.
  const [welcomeDismissed, setWelcomeDismissed] = useState(false);
  const returningProvider =
    returning && returning.method !== "phone" && returning.method !== "email"
      ? (providers?.list.find((provider) => provider.id === returning.method) ??
        null)
      : null;
  const welcome =
    returning &&
    !welcomeDismissed &&
    tab === "member" &&
    !byEmail &&
    phone.value.length === 0 &&
    (returningProvider !== null ||
      returning.method === "phone" ||
      returning.method === "email")
      ? returning
      : null;

  const run = (action: Held) => {
    if (action.kind === "phone") phone.onSubmit();
    else if (action.kind === "email") email.onSubmit();
    else providers?.onPress(action.provider);
  };
  const agreeSheet = useHeldSignIn<Held>({ run, waitForDismiss: Platform.OS === "ios" });
  const ask = (action: Held) => {
    if (agreed) run(action);
    else agreeSheet.hold(action);
  };

  return (
    <View
      style={styles.root}
      testID={
        step === "reset"
          ? "guide-signin-reset-root"
          : step === "otp"
            ? "guide-signin-code-root"
            : "guide-signin-screen"
      }
    >
      <KeyboardAwareScreen
        {...bottomNavScrollProps}
        contentContainerStyle={[
          styles.page,
          {
            paddingBottom: underDock ? Math.max(GUIDE_NAV_CLEARANCE, insets.bottom + 40) : insets.bottom + 40,
            paddingTop: insets.top + (step === "phone" ? 32 : 16),
          },
        ]}
        scrollRef={pageScrollRef}
        showsVerticalScrollIndicator={false}
      >
        {reset ? (
          <SignInResetStep reset={reset} title={verb} />
        ) : phase === "otp" ? (
          <SignInCodeStep code={code} title={verb} />
        ) : (
          <>
            <View style={styles.header}>
              {/* "Shopping in": both tabs, never the code or reset step (owner pick A1); flag-gated inside. */}
              <ShoppingCountryChip style={styles.shoppingCountry} />
              <Image
                accessibilityIgnoresInvertColors
                alt="GoGoCash"
                source={logoMarkImage}
                style={styles.logo}
              />
              <View style={styles.switch}>
                <GuideSegmented
                  onChange={changeTab}
                  options={[
                    {
                      label: tc(webAuthPage.titleByMode.login),
                      value: "member",
                    },
                    {
                      label: tc(webAuthPage.titleByMode.register),
                      value: "new",
                    },
                  ]}
                  value={tab}
                />
              </View>
              {/* B1: Welcome back says it in its own heading, so this line steps aside. */}
              {welcome ? null : (
                <GText color={g.ink2} size={14}>
                  {tc(signUp ? "Get started earning cashback" : "Welcome back")}
                </GText>
              )}
            </View>
            <AuthBannersV2 {...banners} />
            {welcome ? (
              <SignInWelcomeBack
                agreed={agreed}
                busy={
                  returningProvider !== null &&
                  providers?.busyProviderId === returningProvider.id
                }
                disabled={
                  returningProvider
                    ? Boolean(providers?.disabled)
                    : phone.disabled
                }
                onAnotherWay={() => setWelcomeDismissed(true)}
                onContinue={() => {
                  if (returningProvider) {
                    ask({ kind: "provider", provider: returningProvider });
                    return;
                  }
                  setWelcomeDismissed(true);
                  if (welcome.method === "email") phone.onEmailPress(false);
                }}
                onNotYou={() => {
                  welcome.onForget();
                  setWelcomeDismissed(true);
                }}
                provider={returningProvider}
                returning={welcome}
              />
            ) : (
              <>
                {byEmail ? (
                  <SignInEmailFields email={email} />
                ) : (
                  <PhoneField phone={phone} />
                )}
                {/*
                  "Did a friend invite you?" (owner, 2026-09-17/18): under the phone
                  number, with the fields, on the Sign up tab only; never on the
                  code step, which replaces this whole page. Its box takes this
                  page's own 52 shape through `appearance`, as its rule asks.
                */}
                {signUp && !byEmail ? (
                  <View style={styles.invite}>
                    <InviteCodeField
                      appearance={{
                        input: styles.inviteInput,
                        placeholderTextColor: g.ink3,
                        toggleMark: styles.inviteMark,
                        toggleText: styles.inviteQuestion,
                      }}
                    />
                  </View>
                ) : null}
                <GuideButton
                  disabled={!(byEmail ? email.canSubmit : phone.canSubmit)}
                  label={verb}
                  loading={byEmail ? email.busy : phone.busy}
                  onPress={() => ask({ kind: byEmail ? "email" : "phone" })}
                  // As drawn: "Forgot password?" already spaces the sign-in button.
                  style={
                    byEmail && !signUp ? styles.submitAfterLink : styles.submit
                  }
                  testID="guide-signin-submit"
                />
                {agreed ? null : (
                  <GText color={g.ink3} size={12} style={styles.note}>
                    {tc("Next, we'll ask you to tick 2 terms to accept")}
                  </GText>
                )}
                <MotionPressable
                  hoverLift={false}
                  accessibilityRole="link"
                  disabled={byEmail ? email.disabled : phone.disabled}
                  onPress={() =>
                    byEmail ? email.onUsePhone() : phone.onEmailPress(signUp)
                  }
                  style={styles.emailLink}
                >
                  <GText
                    bold
                    color={g.greenText}
                    size={14}
                    style={styles.underline}
                  >
                    {tc(byEmail ? "Use phone number instead" : "Use email instead")}
                  </GText>
                </MotionPressable>
                {providers ? (
                  <OtherWays
                    gap={byEmail ? 16 : 24}
                    dividerText={tc(
                      webAuthPage.mobileSocialDividerByMode[TAB_MODE[tab]],
                    )}
                    onPress={(provider) => ask({ kind: "provider", provider })}
                    providers={providers}
                  />
                ) : null}
              </>
            )}
          </>
        )}
      </KeyboardAwareScreen>
      <CustomerCookieConsentBanner isDesktop={false} />
      <SignInCountrySheet
        countries={phone.countries}
        onClose={phone.onCountryClose}
        onSelect={phone.onCountrySelect}
        selectedCode={phone.country.code}
        visible={phone.countryMenuOpen}
      />
      {/* Mounted only while a sign-in is held, so closing it leaves nothing behind;
          the presence lets it slide out when Close drops the held sign-in at once. */}
      <GuideSheetPresence>
        {agreeSheet.held ? (
          <SignInAgreeSheet
            consent={consent}
            onAccept={agreeSheet.accept}
            onClose={agreeSheet.close}
            onDismissed={agreeSheet.onDismissed}
            signUp={signUp}
            visible={agreeSheet.open}
          />
        ) : null}
      </GuideSheetPresence>
      {recaptchaModal}
    </View>
  );
}

/** One 52 field: flag, dial code and caret open the country sheet; the number after a line. */
function PhoneField({ phone }: { phone: SignInGuideProps["phone"] }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const lit = phone.focused || phone.value.length > 0;
  return (
    <View style={styles.field}>
      <GText bold size={14}>
        {tc("Phone number")}
      </GText>
      <View
        style={[
          styles.fieldBox,
          { borderColor: lit ? g.greenText : g.line },
        ]}
      >
        <MotionPressable
          hoverLift={false}
          accessibilityLabel={`${tc("Change country")} · ${tc(phone.country.label)} ${phone.country.dialCode}`}
          accessibilityRole="button"
          disabled={phone.disabled}
          onPress={phone.onCountryPress}
          style={styles.country}
        >
          <Text style={styles.flag}>{phone.country.flag}</Text>
          <GText size={16}>{phone.country.dialCode}</GText>
          <ChevronDown color={g.ink2} size={16} />
        </MotionPressable>
        <View style={styles.fieldRule} />
        <TextInput
          accessibilityLabel={tc("Phone number")}
          editable={!phone.disabled}
          inputMode="tel"
          keyboardType="phone-pad"
          onBlur={phone.onBlur}
          onChangeText={phone.onChangeText}
          onFocus={phone.onFocus}
          placeholder={tc("Phone number")}
          placeholderTextColor={g.ink3}
          // The box's own edge turns green; the browser's focus ring stays off (as GuideSearch).
          style={[styles.input, { outlineStyle: "none" } as never]}
          testID="guide-signin-phone"
          value={phone.value}
        />
      </View>
      {phone.notice ? (
        <GText accessibilityRole="alert" color={g.red} size={12}>
          {phone.notice}
        </GText>
      ) : null}
    </View>
  );
}

/**
 * "Other ways to sign in": one full-width row per provider, 52 high and
 * pill-shaped like the Sign in button above (owner, 2026-10-18), the brand
 * icon on the left and "Continue with <provider>" in the middle.
 */
function OtherWays({
  dividerText,
  gap,
  onPress,
  providers,
}: {
  dividerText: string;
  gap: number;
  onPress(provider: AuthV2Provider): void;
  providers: NonNullable<SignInGuideProps["providers"]>;
}) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  return (
    <View style={[styles.otherWays, { marginTop: gap }]}>
      <View style={styles.divider}>
        <View style={styles.dividerRule} />
        <GText color={g.ink3} size={12}>
          {dividerText}
        </GText>
        <View style={styles.dividerRule} />
      </View>
      <View style={styles.ways}>
        {providers.list.map((provider) => {
          const busy = providers.busyProviderId === provider.id;
          return (
            <MotionPressable
              hoverLift={false}
              accessibilityLabel={tc("Continue with {provider}", {
                provider: provider.label,
              })}
              accessibilityRole="button"
              accessibilityState={{ busy, disabled: providers.disabled }}
              disabled={providers.disabled}
              key={provider.id}
              onPress={() => onPress(provider)}
              pressedTint={g.surface}
              style={[styles.way, providers.disabled ? styles.dimmed : null]}
              testID={`guide-signin-way-${provider.id}`}
            >
              <View style={styles.wayIcon}>
                {busy ? (
                  <ActivityIndicator color={g.greenText} size="small" />
                ) : (
                  providers.renderIcon(provider)
                )}
              </View>
              {/* Brand names stay as they are, as on today's page and the drawing. */}
              <GText bold numberOfLines={1} size={16} style={styles.wayWords}>
                {tc("Continue with {provider}", { provider: provider.label })}
              </GText>
              <View style={styles.wayIcon} />
            </MotionPressable>
          );
        })}
      </View>
    </View>
  );
}

const createStyles = (g: GuidePalette) =>
  StyleSheet.create({
    country: {
      alignItems: "center",
      flexDirection: "row",
      gap: 8,
      height: 50,
      paddingLeft: 16,
      paddingRight: 12,
    },
    divider: { alignItems: "center", flexDirection: "row", gap: 12 },
    dividerRule: { backgroundColor: g.line, flex: 1, height: 1 },
    dimmed: { opacity: 0.4 },
    emailLink: {
      alignItems: "center",
      alignSelf: "center",
      justifyContent: "center",
      marginTop: 8,
      minHeight: 44,
    },
    field: { gap: 8, marginTop: 24 },
    fieldBox: {
      alignItems: "center",
      backgroundColor: g.card,
      borderRadius: 12,
      borderWidth: 1,
      flexDirection: "row",
      height: 52,
    },
    fieldRule: { backgroundColor: g.line, height: 24, width: 1 },
    flag: { fontSize: 20, lineHeight: 24 },
    header: { alignItems: "center" },
    input: {
      color: g.ink,
      flex: 1,
      fontSize: 16,
      height: 50,
      minWidth: 0,
      paddingLeft: 12,
      paddingRight: 16,
    },
    invite: { marginTop: 12 },
    /** The invite box in this page's own field shape: 52, radius 12 at 1px, as the phone box. */
    inviteInput: {
      backgroundColor: g.card,
      borderColor: g.line,
      borderRadius: 12,
      borderWidth: 1,
      color: g.ink,
      fontSize: 16,
      height: 52,
      lineHeight: 22,
      paddingHorizontal: 16,
    },
    inviteMark: { color: g.ink2 },
    inviteQuestion: { color: g.ink, fontSize: 14, lineHeight: 20 },
    logo: { borderRadius: 16, height: 64, marginBottom: 24, width: 64 },
    note: { alignSelf: "center", marginTop: 12, textAlign: "center" },
    otherWays: { gap: 16, marginTop: 24 },
    page: { paddingHorizontal: GUIDE_EDGE },
    root: { backgroundColor: g.page, flex: 1 },
    shoppingCountry: { alignSelf: "flex-end", marginBottom: 16 },
    submit: { marginTop: 24 },
    submitAfterLink: { marginTop: 16 },
    switch: { alignSelf: "stretch", marginBottom: 24 },
    underline: { textDecorationLine: "underline" },
    way: {
      alignItems: "center",
      backgroundColor: g.card,
      borderColor: g.line,
      borderRadius: GUIDE_ROUND,
      borderWidth: 1,
      flexDirection: "row",
      height: 52,
      paddingHorizontal: 16,
    },
    /** A fixed box on both sides keeps the words centred whatever the icon's width. */
    wayIcon: { alignItems: "center", height: 24, justifyContent: "center", width: 24 },
    wayWords: { flex: 1, textAlign: "center" },
    ways: { gap: 12 },
  });
