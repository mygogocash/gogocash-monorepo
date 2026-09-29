import type {
  ComponentProps,
  Dispatch,
  ReactNode,
  RefObject,
  SetStateAction,
} from "react";
import { Animated, Platform, Pressable, View } from "react-native";

import { InviteCodeField } from "@mobile/components/InviteCodeField";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { webAuthPage } from "@mobile/design/webDesignParity";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text, TextInput } from "@mobile/theme/AppText";
import { Check, ChevronDown as ChevronDownIcon } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

import type { AuthCountry } from "./customerAuthModel";
import {
  createAuthScreenStyles,
  webCountryMenuShadowStyle,
} from "./customerAuthStyles";

type AnimatedViewStyle = ComponentProps<typeof Animated.View>["style"];

/**
 * Legacy phone step: country picker, phone field, invite code, the consent rows
 * the screen hands in, the primary action and the switch to email. Presentation
 * only; every handler is CustomerAuthScreen's own.
 */
export function AuthPhoneStep({
  ageAttestationRow,
  authOperationBusy,
  canSubmitPhone,
  consentErrorNotice,
  consentStandingHint,
  countryCaretRotate,
  countryMenuMotion,
  countryMenuOpen,
  countryWrapRef,
  handleCountryMenuToggle,
  handleCountrySelect,
  handleOpenEmailAuth,
  handlePhoneChange,
  handlePhoneSubmit,
  mode,
  phoneErrorNotice,
  phoneFocused,
  phoneLocal,
  privacyConsentRow,
  selectedCountry,
  setCountryMenuOpen,
  setPhoneFocused,
  title,
  usesFullWidthPrimaryAction,
  usesMobileFormLayout,
}: {
  ageAttestationRow: ReactNode;
  authOperationBusy: boolean;
  canSubmitPhone: boolean;
  consentErrorNotice: ReactNode;
  consentStandingHint: ReactNode;
  countryCaretRotate: Animated.AnimatedInterpolation<string>;
  countryMenuMotion: AnimatedViewStyle;
  countryMenuOpen: boolean;
  countryWrapRef: RefObject<View | null>;
  handleCountryMenuToggle: () => void;
  handleCountrySelect: (country: AuthCountry) => void;
  handleOpenEmailAuth: () => void;
  handlePhoneChange: (nextValue: string) => void;
  handlePhoneSubmit: () => void;
  mode: "login" | "register";
  phoneErrorNotice: ReactNode;
  phoneFocused: boolean;
  phoneLocal: string;
  privacyConsentRow: ReactNode;
  selectedCountry: AuthCountry;
  setCountryMenuOpen: Dispatch<SetStateAction<boolean>>;
  setPhoneFocused: Dispatch<SetStateAction<boolean>>;
  title: string;
  usesFullWidthPrimaryAction: boolean;
  usesMobileFormLayout: boolean;
}) {
  const styles = useThemedStyles(createAuthScreenStyles);
  const tc = useCopy();
  const { colors } = useTheme();

  return (
    <View
      style={[
        styles.formStack,
        usesMobileFormLayout ? styles.formStackMobile : null,
      ]}
    >
      {countryMenuOpen && Platform.OS !== "web" ? (
        <Pressable
          accessibilityLabel="Close country menu"
          accessibilityRole="button"
          onPress={() => setCountryMenuOpen(false)}
          style={styles.countryMenuBackdrop}
        />
      ) : null}
      <View
        style={[
          styles.countryRow,
          usesMobileFormLayout ? styles.countryRowMobile : null,
        ]}
      >
        <Text style={styles.fieldLabel}>
          {tc(webAuthPage.selectCountryLabel)}
        </Text>
        <View
          ref={countryWrapRef}
          style={[
            styles.countrySelectWrap,
            usesMobileFormLayout ? styles.countrySelectWrapMobile : null,
          ]}
        >
          <MotionPressable
            accessibilityLabel={webAuthPage.countryPlaceholder}
            accessibilityRole="button"
            accessibilityState={{
              disabled: authOperationBusy,
              expanded: countryMenuOpen,
            }}
            disabled={authOperationBusy}
            hoverLift={false}
            onPress={handleCountryMenuToggle}
            pressScale={motion.scale.subtlePress}
            style={[
              styles.countrySelect,
              usesMobileFormLayout ? styles.countrySelectMobile : null,
              countryMenuOpen ? styles.countrySelectOpen : null,
              authOperationBusy ? styles.phoneOtpTransitionDisabled : null,
            ]}
          >
            <Text style={styles.countryFlag}>{selectedCountry.flag}</Text>
            <Text style={styles.countryText}>{selectedCountry.label}</Text>
            <Animated.View
              style={{ transform: [{ rotate: countryCaretRotate }] }}
            >
              <ChevronDownIcon color="#2B6454" size={16} strokeWidth={2} />
            </Animated.View>
          </MotionPressable>
          {countryMenuOpen ? (
            <Animated.View
              accessibilityRole="menu"
              style={[
                styles.countryMenu,
                webCountryMenuShadowStyle,
                countryMenuMotion,
              ]}
            >
              {webAuthPage.countries.map((country) => {
                const isSelected = country.code === selectedCountry.code;
                return (
                  <MotionPressable
                    accessibilityLabel={`${country.label} ${country.dialCode}`}
                    accessibilityRole="menuitem"
                    accessibilityState={{
                      disabled: authOperationBusy,
                      selected: isSelected,
                    }}
                    disabled={authOperationBusy}
                    hoverLift={false}
                    key={country.code}
                    onPress={() => handleCountrySelect(country)}
                    pressScale={motion.scale.subtlePress}
                    style={[
                      styles.countryMenuItem,
                      isSelected ? styles.countryMenuItemSelected : null,
                      authOperationBusy
                        ? styles.phoneOtpTransitionDisabled
                        : null,
                    ]}
                  >
                    <Text style={styles.countryMenuFlag}>{country.flag}</Text>
                    <Text style={styles.countryMenuLabel}>{country.label}</Text>
                    <Text style={styles.countryMenuDial}>
                      {country.dialCode}
                    </Text>
                    {isSelected ? (
                      <Check color="#0E9F6E" size={16} weight="bold" />
                    ) : (
                      <View style={styles.countryMenuCheckSpacer} />
                    )}
                  </MotionPressable>
                );
              })}
            </Animated.View>
          ) : null}
        </View>
      </View>

      <View style={styles.fieldGroup}>
        <Text style={styles.fieldLabel}>
          {tc(webAuthPage.phoneLabelByMode[mode])}
        </Text>
        <View style={styles.phoneRow}>
          <View
            style={[
              styles.dialCodeBox,
              usesMobileFormLayout ? styles.dialCodeBoxMobile : null,
            ]}
          >
            <Text style={styles.dialCodeText}>{selectedCountry.dialCode}</Text>
          </View>
          <TextInput
            accessibilityLabel={tc(webAuthPage.phonePlaceholder)}
            accessibilityState={{ disabled: authOperationBusy }}
            autoComplete="tel"
            textContentType="telephoneNumber"
            editable={!authOperationBusy}
            keyboardType="phone-pad"
            onBlur={() => setPhoneFocused(false)}
            onChangeText={handlePhoneChange}
            onFocus={() => setPhoneFocused(true)}
            onSubmitEditing={handlePhoneSubmit}
            placeholder={tc(webAuthPage.phonePlaceholder)}
            placeholderTextColor={colors.placeholder}
            returnKeyType="done"
            style={[
              styles.phoneInput,
              usesMobileFormLayout ? styles.phoneInputMobile : null,
              phoneFocused ? styles.phoneInputFocused : null,
              authOperationBusy ? styles.phoneOtpTransitionDisabled : null,
            ]}
            value={phoneLocal}
          />
        </View>
        {phoneErrorNotice}
      </View>

      {/*
        "Did a friend invite you?" — with the FIELDS, directly
        under the number, because it is another thing you type.
        The first attempt put it below the button among the links,
        where three dividing rules already stack; it read as
        clutter because it was. Never on the OTP step: a second
        code field beside the six-digit one is confusing.
      */}
      <InviteCodeField />

      {privacyConsentRow}
      {ageAttestationRow}
      {consentStandingHint}
      {consentErrorNotice}

      <MotionPressable
        accessibilityRole="button"
        accessibilityState={{ disabled: !canSubmitPhone }}
        disabled={!canSubmitPhone}
        hoverLift={false}
        onPress={handlePhoneSubmit}
        pressScale={motion.scale.subtlePress}
        style={[
          styles.primaryAction,
          usesFullWidthPrimaryAction ? styles.primaryActionMobile : null,
          !canSubmitPhone ? styles.primaryActionDisabled : null,
        ]}
      >
        <Text
          style={[
            styles.primaryActionText,
            usesMobileFormLayout ? styles.primaryActionTextMobile : null,
            !canSubmitPhone ? styles.primaryActionTextDisabled : null,
          ]}
        >
          {title}
        </Text>
      </MotionPressable>

      <MotionPressable
        accessibilityRole="button"
        accessibilityState={{ disabled: authOperationBusy }}
        disabled={authOperationBusy}
        hitSlop={8}
        hoverLift={false}
        onPress={handleOpenEmailAuth}
        pressScale={motion.scale.subtlePress}
        style={[
          styles.changePhoneButton,
          authOperationBusy ? styles.phoneOtpTransitionDisabled : null,
        ]}
      >
        <Text style={styles.changePhoneText}>
          {tc(
            usesMobileFormLayout ? "Use email instead" : "Sign in with email",
          )}
        </Text>
      </MotionPressable>
    </View>
  );
}
