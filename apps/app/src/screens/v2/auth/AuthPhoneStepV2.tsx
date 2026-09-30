import { useRef, type ComponentRef, type RefObject } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { SpringPressable } from "@mobile/components/SpringPressable";
import { webAuthPage } from "@mobile/design/webDesignParity";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text, TextInput } from "@mobile/theme/AppText";
import { ChevronDown, X } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Shape, v2Space, v2StatusTone, v2Surfaces } from "@mobile/theme/v2Tokens";

import { AuthConsentRowsV2, type AuthConsentRowsV2Props } from "./AuthConsentRowsV2";
import { AuthLegalNoticeV2 } from "./AuthLegalNoticeV2";
import { AuthCountrySheetV2, type AuthV2Country } from "./AuthCountrySheetV2";
import { AuthPrimaryButtonV2 } from "./AuthPrimaryButtonV2";
import {
  AUTH_V2_FIELD,
  AUTH_V2_TARGET,
  AuthDecorative,
  AuthMessageLine,
  AuthTextButtonV2,
} from "./authV2Parts";

/*
 * v2 phone step (Gojek P4, SEEN gojek-onboarding-06 / gojek-login-02): a
 * 13pt field label, a grey country chip (flag + dial code) inside one
 * underline field that darkens on focus, a clear (x) button, then the full
 * width pill right under it.
 *
 * mobile-input-box-parity: this file mounts a text box and is listed in
 * NOT_YET_ADOPTED (an underline field has no box to match).
 *
 * Pure presentation. The text box props are copied verbatim from the legacy
 * CustomerAuthScreen field (autofill, keyboard, label, editable); the value,
 * handlers, messages and every enabled flag arrive through props. The clear
 * button reuses the screen's own change handler with an empty value, which is
 * exactly what deleting the digits does, then puts focus back in the box so
 * the member can type the new number straight away.
 */

const CHIP_HEIGHT = 36;
const CHIP_HIT_SLOP = (AUTH_V2_TARGET - CHIP_HEIGHT) / 2;

export type AuthPhoneStepV2Props = {
  label: string;
  country: AuthV2Country;
  countries: readonly AuthV2Country[];
  countryMenuOpen: boolean;
  onCountryPress(): void;
  onCountrySelect(c: AuthV2Country): void;
  onCountryClose(): void;
  countryPanelRef?: RefObject<View | null>;
  value: string;
  onChangeText(v: string): void;
  focused: boolean;
  onFocus(): void;
  onBlur(): void;
  onSubmit(): void;
  disabled: boolean;
  errorText: string | null;
  cooldownLabel: string | null;
  invalidText: string | null;
  consent: AuthConsentRowsV2Props;
  /**
   * `merged` is the Welcome v2 layout (Gojek flow): the keypad opens at once,
   * a passive legal notice under Continue replaces the consent rows, and the
   * email route becomes "Continue with Email" among the providers (rendered by the view).
   * `classic` (the default) is today's step.
   */
  layout?: "classic" | "merged";
  submitLabel: string;
  canSubmit: boolean;
  busy: boolean;
  emailLinkLabel: string;
  onEmailPress(): void;
};

export function AuthPhoneStepV2({
  label,
  country,
  countries,
  countryMenuOpen,
  onCountryPress,
  onCountrySelect,
  onCountryClose,
  countryPanelRef,
  value,
  onChangeText,
  focused,
  onFocus,
  onBlur,
  onSubmit,
  disabled,
  errorText,
  cooldownLabel,
  invalidText,
  consent,
  layout = "classic",
  submitLabel,
  canSubmit,
  busy,
  emailLinkLabel,
  onEmailPress,
}: AuthPhoneStepV2Props) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const danger = v2StatusTone(colors, "danger");
  const tc = useCopy();
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  // The local "invalid number" hint yields to a send error and to the
  // cooldown line; the underline follows the message actually on screen.
  const shownInvalidText = !errorText && !cooldownLabel ? invalidText : null;
  const hasError = Boolean(errorText || shownInvalidText);
  const lineColor = hasError ? danger.fg : focused ? colors.accentSoft : colors.controlLine;
  const lineWidth = hasError || focused ? AUTH_V2_FIELD.lineActive : AUTH_V2_FIELD.lineIdle;
  const showClear = value.length > 0 && !disabled;
  const phonePlaceholder = tc(webAuthPage.phonePlaceholder);

  return (
    <View style={styles.stack}>
      <View>
        <Text style={[styles.fieldLabel, { color: colors.muted }]}>{label}</Text>
        <View
          style={[
            styles.fieldRow,
            // The minimum height leaves room for the thicker focus line, so
            // at the default text size focusing never moves the content below.
            // It is a minimum, not a height: large text grows the row instead
            // of clipping the digits.
            { borderBottomColor: lineColor, borderBottomWidth: lineWidth },
          ]}
          testID="auth-v2-phone-field"
        >
          <SpringPressable
            accessibilityLabel={`${tc(webAuthPage.selectCountryLabel)}: ${country.label} ${country.dialCode}`}
            accessibilityRole="button"
            accessibilityState={{ disabled, expanded: countryMenuOpen }}
            // react-native-web reads the expanded state from aria-expanded.
            aria-expanded={countryMenuOpen}
            contentStyle={[
              styles.chip,
              { backgroundColor: surfaces.skeletonBase },
              disabled ? styles.dimmed : null,
            ]}
            disabled={disabled}
            hitSlop={CHIP_HIT_SLOP}
            onPress={() => onCountryPress()}
            pressScale={motion.scale.subtlePress}
            testID="auth-v2-country-chip"
          >
            <AuthDecorative>
              <Text style={styles.chipFlag}>{country.flag}</Text>
            </AuthDecorative>
            <Text style={[styles.chipDial, { color: colors.ink }]}>{country.dialCode}</Text>
            <AuthDecorative>
              <ChevronDown color={colors.muted} size={16} />
            </AuthDecorative>
          </SpringPressable>
          <TextInput
            accessibilityLabel={phonePlaceholder}
            accessibilityState={{ disabled }}
            autoComplete="tel"
            // Gojek flow: the keypad is up the moment the phone screen opens.
            autoFocus={layout === "merged"}
            textContentType="telephoneNumber"
            editable={!disabled}
            keyboardType="phone-pad"
            onBlur={() => onBlur()}
            onChangeText={onChangeText}
            onFocus={() => onFocus()}
            onSubmitEditing={() => onSubmit()}
            placeholder={phonePlaceholder}
            placeholderTextColor={colors.placeholder}
            ref={input}
            returnKeyType="done"
            style={[
              styles.input,
              { color: surfaces.inkStrong },
              disabled ? styles.dimmed : null,
            ]}
            value={value}
          />
          {showClear ? (
            <Pressable
              accessibilityLabel={tc("Clear phone number")}
              accessibilityRole="button"
              onPress={() => {
                onChangeText("");
                input.current?.focus();
              }}
              style={styles.clear}
              testID="auth-v2-phone-clear"
            >
              <AuthDecorative>
                <X color={colors.muted} size={18} />
              </AuthDecorative>
            </Pressable>
          ) : null}
        </View>
        {errorText ? <AuthMessageLine kind="alert" text={errorText} /> : null}
        {cooldownLabel ? <AuthMessageLine kind="timer" text={cooldownLabel} /> : null}
        {shownInvalidText ? <AuthMessageLine kind="alert" text={shownInvalidText} /> : null}
      </View>

      {/* Welcome v2 (Gojek flow): no checkboxes; the passive notice under
          Continue is the agreement (CustomerAuthScreen consentByNotice). */}
      {layout === "merged" ? null : <AuthConsentRowsV2 {...consent} />}

      <AuthPrimaryButtonV2
        busy={busy}
        disabled={!canSubmit}
        label={submitLabel}
        onPress={onSubmit}
      />

      {layout === "merged" ? <AuthLegalNoticeV2 /> : null}

      {layout === "merged" ? null : (
        <AuthTextButtonV2 disabled={disabled} label={emailLinkLabel} onPress={onEmailPress} />
      )}

      <AuthCountrySheetV2
        countries={countries}
        disabled={disabled}
        onClose={onCountryClose}
        onSelect={onCountrySelect}
        panelRef={countryPanelRef}
        selectedCode={country.code}
        visible={countryMenuOpen}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  stack: {
    gap: v2Space.md,
  },
  fieldLabel: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
  },
  fieldRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: v2Space.sm,
    marginTop: v2Space.xs,
    minHeight: AUTH_V2_FIELD.rowHeight,
  },
  chip: {
    alignItems: "center",
    borderRadius: v2Shape.pill,
    flexDirection: "row",
    gap: 6,
    height: CHIP_HEIGHT,
    paddingHorizontal: 10,
  },
  chipFlag: {
    fontSize: 17,
    lineHeight: 22,
  },
  chipDial: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "600",
  },
  input: {
    flex: 1,
    fontSize: 20,
    lineHeight: 26,
    fontWeight: "600",
    minHeight: AUTH_V2_FIELD.inputHeight,
    minWidth: 0,
    paddingHorizontal: 0,
    paddingVertical: 0,
  },
  clear: {
    alignItems: "center",
    height: AUTH_V2_TARGET,
    justifyContent: "center",
    marginRight: -v2Space.sm,
    width: AUTH_V2_TARGET,
  },
  dimmed: {
    opacity: 0.5,
  },
});
