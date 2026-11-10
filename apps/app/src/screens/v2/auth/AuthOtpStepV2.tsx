import { useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from "react-native-reanimated";

import { SpringPressable } from "@mobile/components/SpringPressable";
import { webAuthPage } from "@mobile/design/webDesignParity";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text, TextInput } from "@mobile/theme/AppText";
import { motion } from "@mobile/theme/motion";
import { springConfig } from "@mobile/theme/reanimatedMotion";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Shape, v2Space, v2StatusTone, v2Surfaces } from "@mobile/theme/v2Tokens";

import { AuthPrimaryButtonV2 } from "./AuthPrimaryButtonV2";
import { AuthMessageLine, AuthTextButtonV2, AUTH_V2_TARGET } from "./authV2Parts";
import { OtpCountdownRing } from "./OtpCountdownRing";

/*
 * v2 OTP step (Gojek P7 + P11, SEEN gojek-otp-countdown-ring and
 * gojek-login-07..09): six grey slots with a placeholder dot, large digits,
 * a green ring on the slot being typed, and a small ring that empties beside
 * "Resend code in 00:43".
 *
 * mobile-input-box-parity: this file mounts a text box (the one hidden code
 * field) and is listed in NOT_YET_ADOPTED.
 *
 * Pure presentation. One real code field covers the row at near-zero opacity
 * (the legacy otpHiddenInput geometry), so paste, SMS autofill and the
 * keyboard all behave as before; its props are copied verbatim from the
 * legacy PhoneOtpBoxes. Auto-submit on the sixth digit stays in the screen's
 * existing change handler. The phone number is shown exactly as handed in
 * (already masked by the screen); this file never formats or unmasks it.
 */

const CODE_LENGTH = 6;
const CELL_WIDTH = 48;
const CELL_HEIGHT = 56;
const CELL_GAP = 8;
const DOT = 8;

export type AuthOtpStepV2Props = {
  maskedPhone: string;
  onChangePhone(): void;
  value: string;
  onChangeText(v: string): void;
  disabled: boolean;
  failureText: string | null;
  sendErrorText: string | null;
  sendCooldownLabel: string | null;
  canResend: boolean;
  onResend(): void;
  resendSecondsRemaining: number;
  resendTotalSeconds: number;
  resendCountdownLabel: string;
  submitLabel: string;
  canSubmit: boolean;
  busy: boolean;
  onSubmit(): void;
  autoFocus: boolean;
  /**
   * Welcome v2: "Try another method" back to the phone step, where the
   * providers are. Absent keeps today's step.
   */
  onTryAnotherMethod?: () => void;
};

export function AuthOtpStepV2({
  maskedPhone,
  onChangePhone,
  value,
  onChangeText,
  disabled,
  failureText,
  sendErrorText,
  sendCooldownLabel,
  canResend,
  onResend,
  resendSecondsRemaining,
  resendTotalSeconds,
  resendCountdownLabel,
  submitLabel,
  canSubmit,
  busy,
  onSubmit,
  autoFocus,
  onTryAnotherMethod,
}: AuthOtpStepV2Props) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const tc = useCopy();
  // Presentation only: which slot shows the typing ring.
  const [isFocused, setIsFocused] = useState(false);
  const hasError = failureText !== null;
  const digits = Array.from({ length: CODE_LENGTH }, (_, index) => value[index] ?? "");
  const activeIndex = isFocused && value.length < CODE_LENGTH ? value.length : -1;

  return (
    <View style={styles.stack}>
      <View style={styles.heading}>
        <Text accessibilityRole="header" style={[styles.title, { color: surfaces.inkStrong }]}>
          {tc("Enter the 6-digit code")}
        </Text>
        <Text style={[styles.subtitle, { color: colors.muted }]}>
          {tc("Sent by SMS to {phone}", { phone: maskedPhone })}
        </Text>
        <AuthTextButtonV2
          align="flex-start"
          disabled={disabled}
          label={tc(webAuthPage.otp.changeNumber)}
          onPress={onChangePhone}
        />
      </View>

      <View>
        <View style={styles.slots}>
          <TextInput
            accessibilityHint={hasError ? tc(webAuthPage.otp.errorAria) : undefined}
            accessibilityLabel={tc(webAuthPage.otp.label)}
            accessibilityState={{ disabled }}
            autoComplete="one-time-code"
            autoFocus={autoFocus}
            editable={!disabled}
            keyboardType="number-pad"
            maxLength={6}
            onBlur={() => setIsFocused(false)}
            onChangeText={onChangeText}
            onFocus={() => setIsFocused(true)}
            returnKeyType="done"
            style={styles.hiddenInput}
            textContentType="oneTimeCode"
            value={value}
          />
          {/* The code field above carries the value for assistive tech; the
              drawn slots would only read the same digits twice. */}
          <View
            accessibilityElementsHidden
            aria-hidden
            importantForAccessibility="no-hide-descendants"
            style={styles.cellRow}
          >
            {digits.map((digit, index) => (
              <OtpCell
                active={index === activeIndex}
                digit={digit}
                error={hasError}
                // Slots never reorder: the index is the identity.
                key={index}
              />
            ))}
          </View>
        </View>
        {failureText ? <AuthMessageLine kind="alert" text={failureText} /> : null}
        {sendErrorText ? <AuthMessageLine kind="alert" text={sendErrorText} /> : null}
        {sendCooldownLabel ? <AuthMessageLine kind="timer" text={sendCooldownLabel} /> : null}
      </View>

      {resendSecondsRemaining > 0 ? (
        <View accessibilityRole="timer" style={styles.resendRow}>
          <OtpCountdownRing remaining={resendSecondsRemaining} total={resendTotalSeconds} />
          <Text style={[styles.resendCountdown, { color: colors.muted }]}>
            {tc("Resend code in {time}", { time: resendCountdownLabel })}
          </Text>
        </View>
      ) : (
        <SpringPressable
          accessibilityLabel={tc("Resend code")}
          accessibilityRole="button"
          accessibilityState={{ disabled: !canResend }}
          contentStyle={[
            styles.resendChip,
            { borderColor: colors.controlLine },
            !canResend ? styles.dimmed : null,
          ]}
          disabled={!canResend}
          onPress={() => onResend()}
          pressScale={motion.scale.subtlePress}
          style={styles.resendChipOuter}
          testID="auth-v2-otp-resend"
        >
          <Text style={[styles.resendChipLabel, { color: colors.ink }]}>{tc("Resend code")}</Text>
        </SpringPressable>
      )}

      <AuthPrimaryButtonV2
        busy={busy}
        disabled={!canSubmit}
        // The code step is answer-only (haptic language, 2026-10-24): the sign-in plays success
        // or failure itself, as it does when the last digit is typed, so no press on top.
        haptic={undefined}
        label={submitLabel}
        onPress={onSubmit}
      />

      {onTryAnotherMethod ? (
        <AuthTextButtonV2
          disabled={disabled}
          label={tc("Try another method")}
          onPress={onTryAnotherMethod}
          testID="auth-v2-otp-try-another"
        />
      ) : null}
    </View>
  );
}

/**
 * One code slot. Empty: a grey placeholder dot. Filled: the digit, which pops
 * in (0.85 to 1, spring.snappy) as it is typed; no pop under Reduce Motion or
 * when a digit was already there. Typing slot: 2dp accent ring. Error: 2dp
 * danger edge on the danger tint (the alert text below says why).
 */
function OtpCell({ active, digit, error }: { active: boolean; digit: string; error: boolean }) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const danger = v2StatusTone(colors, "danger");
  const reducedMotion = useReducedMotion();
  const scale = useSharedValue(1);
  const hadDigit = useRef(digit !== "");

  useEffect(() => {
    const typed = digit !== "" && !hadDigit.current;
    hadDigit.current = digit !== "";
    if (!typed || reducedMotion) {
      scale.value = 1;
      return;
    }
    scale.value = 0.85;
    scale.value = withSpring(1, springConfig("snappy"));
  }, [digit, reducedMotion, scale]);

  const digitStyle = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }],
  }));

  const edge = error ? danger.fg : active ? colors.accentSoft : "transparent";
  const fill = error ? danger.tint : surfaces.skeletonBase;

  return (
    <View style={[styles.cell, { backgroundColor: fill, borderColor: edge }]}>
      {digit ? (
        <Animated.View style={digitStyle}>
          <Text style={[styles.digit, { color: surfaces.inkStrong }]}>{digit}</Text>
        </Animated.View>
      ) : (
        <View style={[styles.dot, { backgroundColor: colors.controlLine }]} />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  stack: {
    gap: v2Space.md,
  },
  heading: {
    gap: v2Space.xs,
    // 24dp from the change-number action down to the slots; 16dp elsewhere.
    marginBottom: v2Space.module - v2Space.md,
  },
  title: {
    fontSize: 22,
    lineHeight: 28,
    fontWeight: "800",
  },
  subtitle: {
    fontSize: 15,
    lineHeight: 22,
  },
  slots: {
    height: CELL_HEIGHT,
    position: "relative",
    width: "100%",
  },
  hiddenInput: {
    bottom: 0,
    color: "transparent",
    left: 0,
    opacity: 0.02,
    position: "absolute",
    right: 0,
    top: 0,
    zIndex: 2,
  },
  cellRow: {
    flexDirection: "row",
    gap: CELL_GAP,
    height: CELL_HEIGHT,
    justifyContent: "center",
    pointerEvents: "none",
    width: "100%",
  },
  cell: {
    alignItems: "center",
    borderRadius: v2Shape.tile,
    borderWidth: 2,
    flex: 1,
    height: CELL_HEIGHT,
    justifyContent: "center",
    maxWidth: CELL_WIDTH,
  },
  digit: {
    fontSize: 28,
    lineHeight: 34,
    fontWeight: "800",
  },
  dot: {
    borderRadius: DOT / 2,
    height: DOT,
    width: DOT,
  },
  resendRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: v2Space.xs,
    minHeight: AUTH_V2_TARGET,
  },
  resendCountdown: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "700",
  },
  resendChipOuter: {
    alignSelf: "flex-start",
  },
  resendChip: {
    alignItems: "center",
    borderRadius: v2Shape.pill,
    borderWidth: 1.5,
    justifyContent: "center",
    minHeight: AUTH_V2_TARGET,
    paddingHorizontal: v2Space.md,
  },
  resendChipLabel: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "600",
  },
  dimmed: {
    opacity: 0.5,
  },
});
