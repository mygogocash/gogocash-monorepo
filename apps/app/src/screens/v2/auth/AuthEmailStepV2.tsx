import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { useCopy } from "@mobile/i18n/useCopy";
import { authEmailNoticeMessages } from "@mobile/i18n/toastMessages";
import { Text, TextInput } from "@mobile/theme/AppText";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Shape, v2Space, v2StatusTone, v2Surfaces } from "@mobile/theme/v2Tokens";

import { AuthConsentRowsV2, type AuthConsentRowsV2Props } from "./AuthConsentRowsV2";
import { AuthLegalNoticeV2 } from "./AuthLegalNoticeV2";
import { AuthPrimaryButtonV2 } from "./AuthPrimaryButtonV2";
import { AUTH_V2_FIELD, AuthMessageLine, AuthTextButtonV2 } from "./authV2Parts";

/*
 * v2 email step: the same underline fields as the phone step (no chip), for
 * sign in, account creation and password reset.
 *
 * mobile-input-box-parity: this file mounts text boxes and is listed in
 * NOT_YET_ADOPTED.
 *
 * Pure presentation. Every string is the exact legacy copy (so the catalog
 * lookups and the e2e selectors are unchanged), the text box props are copied
 * verbatim from the legacy email form, and the submit handler, enabled flags,
 * reset cooldown and the masked "sent to" address all arrive through props.
 * Consent is not asked on reset (the account already accepted it), which is
 * why `consent` is null there.
 */

export type AuthEmailStepV2Props = {
  emailMode: "signin" | "signup" | "reset";
  email: string;
  onEmailChange(v: string): void;
  password: string;
  onPasswordChange(v: string): void;
  disabled: boolean;
  errorText: string | null;
  onForgotPassword(): void;
  resetCooldownLabel: string | null;
  resetSentMask: string | null;
  consent: AuthConsentRowsV2Props | null;
  /**
   * Welcome v2 (Gojek flow): show the passive legal notice instead of the
   * consent rows wherever consent is asked. Set by the view.
   */
  legalNotice?: boolean;
  canSubmit: boolean;
  busy: boolean;
  onSubmit(): void;
  onToggleMode(): void;
  onUsePhone(): void;
};

export function AuthEmailStepV2({
  emailMode,
  email,
  onEmailChange,
  password,
  onPasswordChange,
  disabled,
  errorText,
  onForgotPassword,
  resetCooldownLabel,
  resetSentMask,
  consent,
  legalNotice = false,
  canSubmit,
  busy,
  onSubmit,
  onToggleMode,
  onUsePhone,
}: AuthEmailStepV2Props) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const danger = v2StatusTone(colors, "danger");
  const success = v2StatusTone(colors, "success");
  const tc = useCopy();
  // Presentation only: which underline shows the focus colour.
  const [focusedField, setFocusedField] = useState<"email" | "password" | null>(null);
  const isReset = emailMode === "reset";

  const lineStyle = (field: "email" | "password") => {
    const focused = focusedField === field;
    const active = Boolean(errorText) || focused;
    return {
      borderBottomColor: errorText ? danger.fg : focused ? colors.accentSoft : colors.controlLine,
      borderBottomWidth: active ? AUTH_V2_FIELD.lineActive : AUTH_V2_FIELD.lineIdle,
    };
  };
  const inputStyle = [
    styles.input,
    { color: surfaces.inkStrong },
    disabled ? styles.dimmed : null,
  ];
  const labelStyle = [styles.fieldLabel, { color: colors.muted }];

  return (
    <View style={styles.stack}>
      <View style={styles.heading}>
        <Text accessibilityRole="header" style={[styles.title, { color: surfaces.inkStrong }]}>
          {tc(
            emailMode === "signup"
              ? "Create account"
              : isReset
                ? "Reset your password"
                : "Sign in with email"
          )}
        </Text>
        {isReset ? (
          <Text style={[styles.hint, { color: colors.muted }]}>
            {tc(
              "Enter the email address for your account and we will send you a link to set a new password."
            )}
          </Text>
        ) : null}
      </View>

      <View style={styles.fields}>
        <View>
          {/* The box carries the same name, so the visible label is not read twice. */}
          <Text
            accessibilityElementsHidden
            aria-hidden
            importantForAccessibility="no-hide-descendants"
            style={labelStyle}
          >
            {tc("Email address")}
          </Text>
          <View style={[styles.fieldRow, lineStyle("email")]}>
            <TextInput
              accessibilityLabel={tc("Email address")}
              accessibilityState={{ disabled }}
              autoCapitalize="none"
              autoComplete="email"
              editable={!disabled}
              inputMode="email"
              textContentType="emailAddress"
              keyboardType="email-address"
              onBlur={() => setFocusedField(null)}
              onChangeText={onEmailChange}
              onFocus={() => setFocusedField("email")}
              placeholder={tc("Email address")}
              placeholderTextColor={colors.placeholder}
              style={inputStyle}
              value={email}
            />
          </View>
        </View>

        {isReset ? null : (
          <View>
            <Text
              accessibilityElementsHidden
              aria-hidden
              importantForAccessibility="no-hide-descendants"
              style={labelStyle}
            >
              {tc("Password")}
            </Text>
            <View style={[styles.fieldRow, lineStyle("password")]}>
              <TextInput
                accessibilityLabel={tc("Password")}
                accessibilityState={{ disabled }}
                autoCapitalize="none"
                autoComplete={emailMode === "signup" ? "new-password" : "current-password"}
                editable={!disabled}
                textContentType={emailMode === "signup" ? "newPassword" : "password"}
                onBlur={() => setFocusedField(null)}
                onChangeText={onPasswordChange}
                onFocus={() => setFocusedField("password")}
                placeholder={tc("Password")}
                placeholderTextColor={colors.placeholder}
                secureTextEntry
                style={inputStyle}
                value={password}
              />
            </View>
          </View>
        )}

        {errorText ? <AuthMessageLine kind="alert" text={errorText} /> : null}

        {emailMode === "signin" ? (
          <AuthTextButtonV2
            align="flex-start"
            disabled={disabled}
            label={tc("Forgot password?")}
            onPress={onForgotPassword}
          />
        ) : null}

        {resetCooldownLabel ? (
          <View style={styles.cooldownRow}>
            <Text style={[styles.cooldownLabel, { color: colors.muted }]}>
              {tc(authEmailNoticeMessages.resetEmailCooldownLabel)}
            </Text>
            <Text
              accessibilityRole="timer"
              style={[styles.cooldownValue, { color: v2StatusTone(colors, "pending").fg }]}
              testID="reset-email-cooldown-timer"
            >
              {resetCooldownLabel}
            </Text>
          </View>
        ) : null}
      </View>

      {resetSentMask ? (
        <View
          accessibilityRole="alert"
          style={[styles.sentPanel, { backgroundColor: success.tint }]}
          testID="reset-email-sent-panel"
        >
          <Text style={[styles.sentTitle, { color: colors.ink }]}>
            {tc(authEmailNoticeMessages.resetEmailSent)}
          </Text>
          <View style={styles.sentDestination}>
            <Text style={[styles.sentLabel, { color: colors.ink }]}>
              {tc(authEmailNoticeMessages.resetEmailSentToLabel)}
            </Text>
            <Text style={[styles.sentValue, { color: surfaces.inkStrong }]}>{resetSentMask}</Text>
          </View>
          <Text style={[styles.sentHint, { color: colors.ink }]}>
            {tc(authEmailNoticeMessages.resetEmailInboxHint)}
          </Text>
        </View>
      ) : null}

      {consent ? legalNotice ? <AuthLegalNoticeV2 /> : <AuthConsentRowsV2 {...consent} /> : null}

      <AuthPrimaryButtonV2
        busy={busy}
        disabled={!canSubmit}
        label={tc(isReset ? "Send reset link" : emailMode === "signup" ? "Create account" : "Sign in")}
        onPress={onSubmit}
      />

      <View style={styles.links}>
        <AuthTextButtonV2
          disabled={disabled}
          label={tc(
            isReset
              ? "Back to sign in"
              : emailMode === "signin"
                ? "New to GoGoCash? Create an account"
                : "Already have an account? Sign in"
          )}
          onPress={onToggleMode}
        />
        {/* One question per screen: no other method on the reset surface. */}
        {isReset ? null : (
          <AuthTextButtonV2
            disabled={disabled}
            label={tc("Use phone number instead")}
            onPress={onUsePhone}
          />
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  stack: {
    gap: v2Space.md,
  },
  heading: {
    gap: v2Space.xs,
  },
  title: {
    fontSize: 20,
    lineHeight: 26,
    fontWeight: "700",
  },
  hint: {
    fontSize: 13,
    lineHeight: 18,
  },
  fields: {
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
    marginTop: v2Space.xxs,
    // Minimums, not heights: large text grows the field instead of clipping.
    minHeight: AUTH_V2_FIELD.rowHeight,
  },
  input: {
    flex: 1,
    fontSize: 17,
    lineHeight: 24,
    minHeight: AUTH_V2_FIELD.inputHeight,
    minWidth: 0,
    paddingHorizontal: 0,
    paddingVertical: 0,
  },
  cooldownRow: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
  },
  cooldownLabel: {
    fontSize: 13,
    lineHeight: 18,
  },
  cooldownValue: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "700",
  },
  sentPanel: {
    borderRadius: v2Shape.card,
    gap: v2Space.xs,
    paddingHorizontal: v2Space.md,
    paddingVertical: v2Space.sm,
  },
  sentTitle: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "700",
  },
  sentDestination: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
  },
  sentLabel: {
    fontSize: 13,
    lineHeight: 18,
  },
  sentValue: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "700",
  },
  sentHint: {
    fontSize: 13,
    lineHeight: 18,
  },
  links: {
    alignItems: "center",
    gap: v2Space.xxs,
  },
  dimmed: {
    opacity: 0.5,
  },
});
