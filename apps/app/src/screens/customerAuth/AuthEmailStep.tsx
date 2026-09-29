import type { ReactNode } from "react";
import { View } from "react-native";

import {
  emailAuthErrorCopy,
  type EmailAuthErrorKind,
} from "@mobile/auth/emailAuthErrorKind";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { authEmailNoticeMessages } from "@mobile/i18n/toastMessages";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text, TextInput } from "@mobile/theme/AppText";
import { motion } from "@mobile/theme/motion";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

import { createAuthScreenStyles } from "./customerAuthStyles";

/**
 * Legacy email step: sign in, create account and password reset share one form.
 * Presentation only; submit, reset and mode switches are CustomerAuthScreen's
 * handlers, passed through unchanged.
 */
export function AuthEmailStep({
  ageAttestationRow,
  authOperationBusy,
  canSubmitEmailSurface,
  consentErrorNotice,
  consentStandingHint,
  emailError,
  emailInput,
  emailMode,
  handleEmailChange,
  handleEmailModeToggle,
  handleEmailSubmit,
  handleForgotPassword,
  handleOpenPasswordReset,
  handleOpenPhoneAuth,
  handlePasswordChange,
  isPasswordResetSurface,
  passwordInput,
  privacyConsentRow,
  resetCooldownLabel,
  resetCooldownSeconds,
  resetSentMask,
  usesFullWidthPrimaryAction,
  usesMobileFormLayout,
}: {
  ageAttestationRow: ReactNode;
  authOperationBusy: boolean;
  canSubmitEmailSurface: boolean;
  consentErrorNotice: ReactNode;
  consentStandingHint: ReactNode;
  emailError: EmailAuthErrorKind | null;
  emailInput: string;
  emailMode: "signin" | "signup" | "reset";
  handleEmailChange: (value: string) => void;
  handleEmailModeToggle: () => void;
  handleEmailSubmit: () => void;
  handleForgotPassword: () => void;
  handleOpenPasswordReset: () => void;
  handleOpenPhoneAuth: () => void;
  handlePasswordChange: (value: string) => void;
  isPasswordResetSurface: boolean;
  passwordInput: string;
  privacyConsentRow: ReactNode;
  resetCooldownLabel: string;
  resetCooldownSeconds: number;
  resetSentMask: string | null;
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
      <View style={styles.emailStack}>
        <Text style={styles.fieldLabel}>
          {tc(
            emailMode === "signup"
              ? "Create account"
              : isPasswordResetSurface
                ? "Reset your password"
                : "Sign in with email",
          )}
        </Text>
        {isPasswordResetSurface ? (
          <Text style={styles.resetSentHint}>
            {tc(
              "Enter the email address for your account and we will send you a link to set a new password.",
            )}
          </Text>
        ) : null}
        <TextInput
          accessibilityLabel={tc("Email address")}
          accessibilityState={{ disabled: authOperationBusy }}
          autoCapitalize="none"
          autoComplete="email"
          editable={!authOperationBusy}
          inputMode="email"
          textContentType="emailAddress"
          keyboardType="email-address"
          onChangeText={handleEmailChange}
          placeholder={tc("Email address")}
          placeholderTextColor={colors.placeholder}
          style={[
            styles.emailField,
            usesMobileFormLayout ? styles.emailFieldMobile : null,
          ]}
          value={emailInput}
        />
        {isPasswordResetSurface ? null : (
          <TextInput
            accessibilityLabel={tc("Password")}
            accessibilityState={{ disabled: authOperationBusy }}
            autoCapitalize="none"
            autoComplete={
              emailMode === "signup" ? "new-password" : "current-password"
            }
            editable={!authOperationBusy}
            textContentType={
              emailMode === "signup" ? "newPassword" : "password"
            }
            onChangeText={handlePasswordChange}
            placeholder={tc("Password")}
            placeholderTextColor={colors.placeholder}
            secureTextEntry
            style={[
              styles.emailField,
              usesMobileFormLayout ? styles.emailFieldMobile : null,
            ]}
            value={passwordInput}
          />
        )}
        {emailError ? (
          <Text accessibilityRole="alert" style={styles.otpError}>
            {tc(emailAuthErrorCopy[emailError])}
          </Text>
        ) : null}
        {emailMode === "signin" ? (
          <MotionPressable
            accessibilityRole="button"
            accessibilityState={{ disabled: authOperationBusy }}
            disabled={authOperationBusy}
            hitSlop={8}
            hoverLift={false}
            onPress={handleOpenPasswordReset}
            pressScale={motion.scale.subtlePress}
            style={[
              styles.forgotPasswordButton,
              authOperationBusy ? styles.phoneOtpTransitionDisabled : null,
            ]}
          >
            <Text style={styles.forgotPasswordText}>
              {tc("Forgot password?")}
            </Text>
          </MotionPressable>
        ) : null}
        {isPasswordResetSurface && resetCooldownSeconds > 0 ? (
          // Countdown sits with the control it gates, mirroring the
          // phone path's send-cooldown notice — a link that is dim
          // for no stated reason reads as a broken button.
          <View style={styles.resetSentCooldownRow}>
            <Text style={styles.resetSentCooldownLabel}>
              {tc(authEmailNoticeMessages.resetEmailCooldownLabel)}
            </Text>
            <Text
              accessibilityRole="timer"
              style={styles.resetSentCooldownValue}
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
          style={styles.resetSentPanel}
          testID="reset-email-sent-panel"
        >
          <Text style={styles.resetSentTitle}>
            {tc(authEmailNoticeMessages.resetEmailSent)}
          </Text>
          <View style={styles.resetSentDestinationRow}>
            <Text style={styles.resetSentLabel}>
              {tc(authEmailNoticeMessages.resetEmailSentToLabel)}
            </Text>
            <Text style={styles.resetSentDestination}>{resetSentMask}</Text>
          </View>
          <Text style={styles.resetSentHint}>
            {tc(authEmailNoticeMessages.resetEmailInboxHint)}
          </Text>
        </View>
      ) : null}

      {/* Consent belongs to account creation and sign-in, not to
          recovering an account that already accepted it. */}
      {isPasswordResetSurface ? null : (
        <>
          {privacyConsentRow}
          {ageAttestationRow}
          {consentStandingHint}
          {consentErrorNotice}
        </>
      )}

      <MotionPressable
        accessibilityRole="button"
        accessibilityState={{ disabled: !canSubmitEmailSurface }}
        disabled={!canSubmitEmailSurface}
        hoverLift={false}
        onPress={
          isPasswordResetSurface ? handleForgotPassword : handleEmailSubmit
        }
        pressScale={motion.scale.subtlePress}
        style={[
          styles.primaryAction,
          usesFullWidthPrimaryAction ? styles.primaryActionMobile : null,
          !canSubmitEmailSurface ? styles.primaryActionDisabled : null,
        ]}
      >
        <Text
          style={[
            styles.primaryActionText,
            usesMobileFormLayout ? styles.primaryActionTextMobile : null,
            !canSubmitEmailSurface ? styles.primaryActionTextDisabled : null,
          ]}
        >
          {tc(
            isPasswordResetSurface
              ? "Send reset link"
              : emailMode === "signup"
                ? "Create account"
                : "Sign in",
          )}
        </Text>
      </MotionPressable>

      <MotionPressable
        accessibilityRole="button"
        accessibilityState={{ disabled: authOperationBusy }}
        disabled={authOperationBusy}
        hitSlop={8}
        hoverLift={false}
        onPress={handleEmailModeToggle}
        pressScale={motion.scale.subtlePress}
        style={[
          styles.changePhoneButton,
          authOperationBusy ? styles.phoneOtpTransitionDisabled : null,
        ]}
      >
        <Text style={styles.changePhoneText}>
          {tc(
            isPasswordResetSurface
              ? "Back to sign in"
              : emailMode === "signin"
                ? "New to GoGoCash? Create an account"
                : "Already have an account? Sign in",
          )}
        </Text>
      </MotionPressable>

      {/* One question per screen: offering a different sign-in
          method here would answer something the member did not
          ask, and loses the address they just typed. */}
      {isPasswordResetSurface ? null : (
        <MotionPressable
          accessibilityRole="button"
          accessibilityState={{ disabled: authOperationBusy }}
          disabled={authOperationBusy}
          hitSlop={8}
          hoverLift={false}
          onPress={handleOpenPhoneAuth}
          pressScale={motion.scale.subtlePress}
          style={[
            styles.changePhoneButton,
            authOperationBusy ? styles.phoneOtpTransitionDisabled : null,
          ]}
        >
          <Text style={styles.changePhoneText}>
            {tc("Use phone number instead")}
          </Text>
        </MotionPressable>
      )}
    </View>
  );
}
