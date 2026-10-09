import { useState, type ReactNode, type RefObject } from "react";
import {
  ActivityIndicator,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { bottomNavScrollProps } from "@mobile/components/bottomNavScrollCollapse";
import { CustomerCookieConsentBanner } from "@mobile/components/CustomerCookieConsentBanner";
import { KeyboardAwareScreen } from "@mobile/components/KeyboardAwareScreen";
import { GuideButton } from "@mobile/design/guide/GuideControls";
import { GText } from "@mobile/design/guide/GuideText";
import {
  GUIDE,
  GUIDE_EDGE,
  GUIDE_ROUND,
} from "@mobile/design/guide/guideTokens";
import { useCopy } from "@mobile/i18n/useCopy";
import { AuthBannersV2 } from "@mobile/screens/v2/auth/AuthBannersV2";
import type { AuthV2Country } from "@mobile/screens/v2/auth/AuthCountrySheetV2";
import type {
  AuthV2Provider,
  CustomerAuthV2ViewModel,
} from "@mobile/screens/v2/auth/authV2ViewModel";
import { Text, TextInput } from "@mobile/theme/AppText";
import { ChevronDown } from "@mobile/theme/icons";

import logoMarkImage from "../../../../assets/nav/logo.png";
import { SignInCountrySheet } from "./SignInCountrySheet";
import { SignInAgreeSheet } from "./SignInAgreeSheet";
import { SignInCodeStep, type SignInCodeProps } from "./SignInCodeStep";
import { isSignInAgreed } from "./signInGuideModel";

export type SignInGuideProps = {
  /** Translated "Sign in". */
  title: string;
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
    onEmailPress(): void;
  };
  consent: {
    privacyAccepted: boolean;
    ageAttested: boolean;
    onTogglePrivacy(): void;
    onToggleAge(): void;
  };
  providers: {
    list: readonly AuthV2Provider[];
    /** Translated "Other ways to sign in". */
    dividerText: string;
    onPress(provider: AuthV2Provider): void;
    disabled: boolean;
    busyProviderId: string | null;
    renderIcon(provider: AuthV2Provider): ReactNode;
  } | null;
  pageScrollRef: RefObject<ScrollView | null>;
  /** Must render: native phone sign-in presents its reCAPTCHA through it. */
  recaptchaModal: ReactNode;
};

type Held = { kind: "phone" } | { kind: "provider"; provider: AuthV2Provider };

/**
 * Sign in, design B (owner picked 2026-10-09; canvas "หน้าเข้าสู่ระบบ" B1–B3).
 * A clean page; the 2 required ticks sit on a sheet that opens when the member
 * signs in, by phone or any other way, and the held sign-in goes ahead after
 * "Accept and sign in". Presentation only: every rule stays in
 * CustomerAuthScreen, and the ticks are the screen's own consent state.
 */
export function SignInGuide({
  banners,
  code,
  consent,
  pageScrollRef,
  phase,
  phone,
  providers,
  recaptchaModal,
  title,
}: SignInGuideProps) {
  const tc = useCopy();
  const insets = useSafeAreaInsets();
  const [held, setHeld] = useState<Held | null>(null);
  const agreed = isSignInAgreed(consent);

  const run = (action: Held) => {
    if (action.kind === "phone") phone.onSubmit();
    else providers?.onPress(action.provider);
  };
  const ask = (action: Held) => {
    if (agreed) run(action);
    else setHeld(action);
  };

  return (
    <View
      style={styles.root}
      testID={
        phase === "otp" ? "guide-signin-code-root" : "guide-signin-screen"
      }
    >
      <KeyboardAwareScreen
        {...bottomNavScrollProps}
        contentContainerStyle={[
          styles.page,
          {
            paddingBottom: insets.bottom + 40,
            paddingTop: insets.top + (phase === "otp" ? 16 : 32),
          },
        ]}
        scrollRef={pageScrollRef}
        showsVerticalScrollIndicator={false}
      >
        {phase === "otp" ? (
          <SignInCodeStep code={code} title={title} />
        ) : (
          <>
            <View style={styles.header}>
              <Image
                accessibilityIgnoresInvertColors
                alt="GoGoCash"
                source={logoMarkImage}
                style={styles.logo}
              />
              <GText
                accessibilityRole="header"
                bold
                size={22}
                style={styles.titleGap}
              >
                {title}
              </GText>
              <GText color={GUIDE.ink2} size={14}>
                {tc("Get started earning cashback")}
              </GText>
            </View>
            <AuthBannersV2 {...banners} />
            <PhoneField phone={phone} />
            <GuideButton
              disabled={!phone.canSubmit}
              label={title}
              loading={phone.busy}
              onPress={() => ask({ kind: "phone" })}
              style={styles.submit}
              testID="guide-signin-submit"
            />
            {agreed ? null : (
              <GText color={GUIDE.ink3} size={12} style={styles.note}>
                {tc("Next, we'll ask you to tick 2 terms to accept")}
              </GText>
            )}
            <Pressable
              accessibilityRole="link"
              disabled={phone.disabled}
              onPress={phone.onEmailPress}
              style={styles.emailLink}
            >
              <GText
                bold
                color={GUIDE.greenText}
                size={14}
                style={styles.underline}
              >
                {tc("Use email instead")}
              </GText>
            </Pressable>
            {providers ? (
              <OtherWays
                onPress={(provider) => ask({ kind: "provider", provider })}
                providers={providers}
              />
            ) : null}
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
      {/* Mounted only while a sign-in is held, so closing it leaves nothing behind. */}
      {held ? (
        <SignInAgreeSheet
          consent={consent}
          onAccept={() => {
            setHeld(null);
            run(held);
          }}
          onClose={() => setHeld(null)}
        />
      ) : null}
      {recaptchaModal}
    </View>
  );
}

/** One 52 field: flag, dial code and caret open the country sheet; the number after a line. */
function PhoneField({ phone }: { phone: SignInGuideProps["phone"] }) {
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
          { borderColor: lit ? GUIDE.greenText : GUIDE.line },
        ]}
      >
        <Pressable
          accessibilityLabel={`${tc("Change country")} · ${tc(phone.country.label)} ${phone.country.dialCode}`}
          accessibilityRole="button"
          disabled={phone.disabled}
          onPress={phone.onCountryPress}
          style={styles.country}
        >
          <Text style={styles.flag}>{phone.country.flag}</Text>
          <GText size={16}>{phone.country.dialCode}</GText>
          <ChevronDown color={GUIDE.ink2} size={16} />
        </Pressable>
        <View style={styles.fieldRule} />
        <TextInput
          accessibilityLabel={tc("Phone Number")}
          editable={!phone.disabled}
          inputMode="tel"
          keyboardType="phone-pad"
          onBlur={phone.onBlur}
          onChangeText={phone.onChangeText}
          onFocus={phone.onFocus}
          placeholder={tc("Phone Number")}
          placeholderTextColor={GUIDE.ink3}
          // The box's own edge turns green; the browser's focus ring stays off (as GuideSearch).
          style={[styles.input, { outlineStyle: "none" } as never]}
          testID="guide-signin-phone"
          value={phone.value}
        />
      </View>
      {phone.notice ? (
        <GText accessibilityRole="alert" color={GUIDE.red} size={12}>
          {phone.notice}
        </GText>
      ) : null}
    </View>
  );
}

/** "Other ways to sign in": a 4-across grid of 52 round icons with the name under each. */
function OtherWays({
  onPress,
  providers,
}: {
  onPress(provider: AuthV2Provider): void;
  providers: NonNullable<SignInGuideProps["providers"]>;
}) {
  const tc = useCopy();
  return (
    <View style={styles.otherWays}>
      <View style={styles.divider}>
        <View style={styles.dividerRule} />
        <GText color={GUIDE.ink3} size={12}>
          {providers.dividerText}
        </GText>
        <View style={styles.dividerRule} />
      </View>
      <View style={styles.grid}>
        {providers.list.map((provider) => {
          const busy = providers.busyProviderId === provider.id;
          return (
            <Pressable
              accessibilityLabel={tc("Continue with {provider}", {
                provider: provider.label,
              })}
              accessibilityRole="button"
              accessibilityState={{ busy, disabled: providers.disabled }}
              disabled={providers.disabled}
              key={provider.id}
              onPress={() => onPress(provider)}
              style={[styles.way, providers.disabled ? styles.dimmed : null]}
              testID={`guide-signin-way-${provider.id}`}
            >
              <View style={styles.wayCircle}>
                {busy ? (
                  <ActivityIndicator color={GUIDE.greenText} size="small" />
                ) : (
                  providers.renderIcon(provider)
                )}
              </View>
              {/* Brand names stay as they are, as on today's page and the drawing. */}
              <GText color={GUIDE.ink2} numberOfLines={1} size={12}>
                {provider.label}
              </GText>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  country: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
    height: 50,
    paddingLeft: 16,
    paddingRight: 12,
  },
  divider: { alignItems: "center", flexDirection: "row", gap: 12 },
  dividerRule: { backgroundColor: GUIDE.line, flex: 1, height: 1 },
  dimmed: { opacity: 0.4 },
  emailLink: {
    alignItems: "center",
    alignSelf: "center",
    justifyContent: "center",
    marginTop: 8,
    minHeight: 44,
  },
  field: { gap: 8, marginTop: 32 },
  fieldBox: {
    alignItems: "center",
    backgroundColor: GUIDE.white,
    borderRadius: 12,
    borderWidth: 1,
    flexDirection: "row",
    height: 52,
  },
  fieldRule: { backgroundColor: GUIDE.line, height: 24, width: 1 },
  flag: { fontSize: 20, lineHeight: 24 },
  grid: { flexDirection: "row", flexWrap: "wrap", rowGap: 16 },
  header: { alignItems: "center" },
  input: {
    color: GUIDE.ink,
    flex: 1,
    fontSize: 16,
    height: 50,
    minWidth: 0,
    paddingLeft: 12,
    paddingRight: 16,
  },
  logo: { borderRadius: 16, height: 64, marginBottom: 16, width: 64 },
  note: { alignSelf: "center", marginTop: 12, textAlign: "center" },
  otherWays: { gap: 16, marginTop: 24 },
  page: { paddingHorizontal: GUIDE_EDGE },
  root: { backgroundColor: GUIDE.white, flex: 1 },
  submit: { marginTop: 24 },
  titleGap: { marginBottom: 4 },
  underline: { textDecorationLine: "underline" },
  way: { alignItems: "center", gap: 8, width: "25%" },
  wayCircle: {
    alignItems: "center",
    backgroundColor: GUIDE.white,
    borderColor: GUIDE.line,
    borderRadius: GUIDE_ROUND,
    borderWidth: 1,
    height: 52,
    justifyContent: "center",
    width: 52,
  },
});
