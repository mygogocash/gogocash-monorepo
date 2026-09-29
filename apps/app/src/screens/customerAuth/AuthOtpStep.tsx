import { useState, type ReactNode } from "react";
import { View } from "react-native";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { webAuthPage } from "@mobile/design/webDesignParity";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text, TextInput } from "@mobile/theme/AppText";
import { motion } from "@mobile/theme/motion";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

import { getOtpFailureCopy, type OtpFailureKind } from "./customerAuthModel";
import {
  createAuthScreenStyles,
  webOtpBoxActiveGlowStyle,
  webOtpBoxMotionStyle,
} from "./customerAuthStyles";

/**
 * Legacy one-time-code step: where the code went, the six boxes, errors,
 * resend and submit. Presentation only; submit, resend and change-number are
 * CustomerAuthScreen's handlers (and its locks), passed through unchanged.
 */
export function AuthOtpStep({
  authOperationBusy,
  canResendOtp,
  canSubmitOtp,
  handleChangePhone,
  handleOtpChange,
  handleOtpResend,
  handleOtpSubmit,
  maskedPhone,
  otpFailure,
  otpInput,
  resendCountdownLabel,
  sendErrorNotice,
  usesFullWidthPrimaryAction,
  usesMobileFormLayout,
}: {
  authOperationBusy: boolean;
  canResendOtp: boolean;
  canSubmitOtp: boolean;
  handleChangePhone: () => void;
  handleOtpChange: (nextValue: string) => void;
  handleOtpResend: () => void;
  handleOtpSubmit: () => void;
  maskedPhone: string;
  otpFailure: OtpFailureKind | null;
  otpInput: string;
  resendCountdownLabel: string;
  sendErrorNotice: ReactNode;
  usesFullWidthPrimaryAction: boolean;
  usesMobileFormLayout: boolean;
}) {
  const styles = useThemedStyles(createAuthScreenStyles);
  const tc = useCopy();

  return (
    <View style={styles.otpStack}>
      <Text style={styles.otpIntro}>{tc(webAuthPage.otp.intro)}</Text>
      <View style={styles.otpPhoneRow}>
        <Text style={styles.otpSentTo}>{tc(webAuthPage.otp.sentTo)}</Text>
        <Text style={styles.otpPhone}>{maskedPhone}</Text>
      </View>
      <MotionPressable
        accessibilityRole="button"
        accessibilityState={{ disabled: authOperationBusy }}
        disabled={authOperationBusy}
        hitSlop={8}
        hoverLift={false}
        onPress={handleChangePhone}
        pressScale={motion.scale.subtlePress}
        style={[
          styles.changePhoneButton,
          authOperationBusy ? styles.phoneOtpTransitionDisabled : null,
        ]}
      >
        <Text style={styles.changePhoneText}>
          {tc(webAuthPage.otp.changeNumber)}
        </Text>
      </MotionPressable>
      <PhoneOtpBoxes
        disabled={authOperationBusy}
        hasError={otpFailure !== null}
        onChangeText={handleOtpChange}
        value={otpInput}
      />
      {otpFailure ? (
        <Text accessibilityRole="alert" style={styles.otpError}>
          {tc(getOtpFailureCopy(otpFailure))}
        </Text>
      ) : null}
      {sendErrorNotice}
      <View style={styles.resendRow}>
        <MotionPressable
          accessibilityRole="button"
          accessibilityState={{ disabled: !canResendOtp }}
          disabled={!canResendOtp}
          hitSlop={8}
          hoverLift={false}
          onPress={handleOtpResend}
          pressScale={motion.scale.subtlePress}
        >
          <Text
            style={[
              styles.resendText,
              !canResendOtp ? styles.resendTextDisabled : null,
            ]}
          >
            {tc(webAuthPage.otp.resend)}
          </Text>
        </MotionPressable>
        <Text style={styles.resendCountdown}>{resendCountdownLabel}</Text>
      </View>
      <MotionPressable
        accessibilityRole="button"
        accessibilityState={{ disabled: !canSubmitOtp }}
        disabled={!canSubmitOtp}
        hoverLift={false}
        onPress={handleOtpSubmit}
        pressScale={motion.scale.subtlePress}
        style={[
          styles.primaryAction,
          usesFullWidthPrimaryAction ? styles.primaryActionMobile : null,
          !canSubmitOtp ? styles.primaryActionDisabled : null,
        ]}
      >
        <Text
          style={[
            styles.primaryActionText,
            usesMobileFormLayout ? styles.primaryActionTextMobile : null,
            !canSubmitOtp ? styles.primaryActionTextDisabled : null,
          ]}
        >
          {tc(webAuthPage.otp.next)}
        </Text>
      </MotionPressable>
    </View>
  );
}

function PhoneOtpBoxes({
  disabled,
  hasError,
  onChangeText,
  value,
}: {
  disabled: boolean;
  hasError: boolean;
  onChangeText: (value: string) => void;
  value: string;
}) {
  const styles = useThemedStyles(createAuthScreenStyles);
  const tc = useCopy();
  const [isFocused, setIsFocused] = useState(false);
  const otpDigits = Array.from({ length: 6 }, (_, index) => value[index] ?? "");
  const activeIndex =
    isFocused && value.length < otpDigits.length ? value.length : -1;

  return (
    <View style={styles.otpInputWrap}>
      <TextInput
        accessibilityHint={hasError ? tc(webAuthPage.otp.errorAria) : undefined}
        accessibilityLabel={tc(webAuthPage.otp.label)}
        accessibilityState={{ disabled }}
        autoComplete="one-time-code"
        editable={!disabled}
        keyboardType="number-pad"
        maxLength={6}
        onBlur={() => setIsFocused(false)}
        onChangeText={onChangeText}
        onFocus={() => setIsFocused(true)}
        returnKeyType="done"
        style={styles.otpHiddenInput}
        textContentType="oneTimeCode"
        value={value}
      />
      <View style={styles.otpBoxRow}>
        {otpDigits.map((digit, index) => {
          const isFilled = index < value.length;
          const isActive = index === activeIndex;
          return (
            <View
              key={index}
              style={[
                styles.otpBox,
                webOtpBoxMotionStyle,
                isFilled ? styles.otpBoxFilled : null,
                isActive && !hasError ? styles.otpBoxActive : null,
                isActive && !hasError ? webOtpBoxActiveGlowStyle : null,
                hasError ? styles.otpBoxError : null,
              ]}
            >
              <Text style={styles.otpBoxText}>{digit}</Text>
            </View>
          );
        })}
      </View>
    </View>
  );
}
