import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { MotionPressable } from "@mobile/components/MotionPressable";
import {
  GuideButton,
  GuideRoundButton,
} from "@mobile/design/guide/GuideControls";
import { GText } from "@mobile/design/guide/GuideText";
import { type GuidePalette } from "@mobile/design/guide/guideTokens";
import { webAuthPage } from "@mobile/design/webDesignParity";
import { useCopy } from "@mobile/i18n/useCopy";
import { TextInput } from "@mobile/theme/AppText";
import { ArrowLeft, ChatCircleDots } from "@mobile/theme/icons";
import { useGuide, useGuideStyles } from "@mobile/design/guide/useGuide";

const CODE_LENGTH = 6;

export type SignInCodeProps = {
  /** Already masked by the screen; shown exactly as handed in. */
  maskedPhone: string;
  onChangePhone(): void;
  value: string;
  onChangeText(value: string): void;
  disabled: boolean;
  /** Already translated: a wrong or expired code (the boxes turn red). */
  errorText: string | null;
  /** Already translated: a resend that failed, or its cooldown (the boxes stay as they are). */
  notice: string | null;
  canResend: boolean;
  onResend(): void;
  resendSecondsRemaining: number;
  /** "00:42". */
  resendCountdownLabel: string;
  canSubmit: boolean;
  busy: boolean;
  onSubmit(): void;
};

/**
 * The code step (owner's pick 2026-10-09: "B page layout with A OTP box";
 * canvas "หน้ากรอกรหัส" OtpPick1–2). B's centred page with A's six 56-tall
 * boxes. One real code field covers the boxes at near-zero opacity (as the
 * v2 and legacy steps do), so paste, SMS autofill and the keypad behave as
 * before; auto-submit on the sixth digit stays in the screen's handler.
 */
export function SignInCodeStep({
  code,
  title,
}: {
  code: SignInCodeProps;
  title: string;
}) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const [focused, setFocused] = useState(false);
  const hasError = code.errorText !== null;
  const digits = Array.from(
    { length: CODE_LENGTH },
    (_, index) => code.value[index] ?? "",
  );
  const activeIndex =
    focused && !hasError && code.value.length < CODE_LENGTH
      ? code.value.length
      : -1;
  const [waitBefore, waitAfter = ""] = tc("Resend code in {time}").split(
    "{time}",
  );

  return (
    <View testID="guide-signin-code-screen">
      <View style={styles.topBar}>
        <GuideRoundButton
          accessibilityLabel={tc("Back")}
          icon={ArrowLeft}
          onPress={code.onChangePhone}
        />
        <GText bold size={16}>
          {title}
        </GText>
        <View style={styles.spacer} />
      </View>
      <View style={styles.disc}>
        <ChatCircleDots color={g.green} size={28} />
      </View>
      <GText accessibilityRole="header" bold size={22} style={styles.centre}>
        {tc("Enter the verification code")}
      </GText>
      <GText
        color={g.ink2}
        size={14}
        style={[styles.centre, styles.sentGap]}
      >
        {`${tc("We sent a 6-digit code by SMS to")} `}
        <GText bold size={14} testID="guide-signin-code-phone">
          {code.maskedPhone}
        </GText>
      </GText>
      <MotionPressable
        hoverLift={false}
        accessibilityRole="link"
        disabled={code.disabled}
        onPress={code.onChangePhone}
        style={styles.link}
      >
        <GText bold color={g.greenText} size={14} style={styles.underline}>
          {tc(webAuthPage.otp.changeNumber)}
        </GText>
      </MotionPressable>
      <View
        // @ts-expect-error RN Web dataSet → data-error (red boxes on a wrong code)
        dataSet={{ error: hasError ? "true" : "false" }}
        style={styles.boxes}
        testID="guide-signin-code-boxes"
      >
        <TextInput
          accessibilityHint={
            hasError ? tc(webAuthPage.otp.errorAria) : undefined
          }
          accessibilityLabel={tc(webAuthPage.otp.label)}
          accessibilityState={{ disabled: code.disabled }}
          autoComplete="one-time-code"
          autoFocus
          editable={!code.disabled}
          keyboardType="number-pad"
          maxLength={CODE_LENGTH}
          onBlur={() => setFocused(false)}
          onChangeText={code.onChangeText}
          onFocus={() => setFocused(true)}
          returnKeyType="done"
          // No browser focus ring or field fill over the drawn boxes (as GuideSearch).
          style={[styles.hiddenInput, { outlineStyle: "none" } as never]}
          textContentType="oneTimeCode"
          value={code.value}
        />
        {/* The code field above carries the value for assistive tech. */}
        <View
          accessibilityElementsHidden
          aria-hidden
          importantForAccessibility="no-hide-descendants"
          style={styles.boxRow}
        >
          {digits.map((digit, index) => {
            const active = index === activeIndex;
            return (
              <View
                // Fixed slots: the index is the slot's identity.
                key={index}
                style={[
                  styles.box,
                  hasError ? styles.boxError : active ? styles.boxActive : null,
                ]}
              >
                {digit ? (
                  <GText bold size={28}>
                    {digit}
                  </GText>
                ) : active ? (
                  <View style={styles.caret} />
                ) : null}
              </View>
            );
          })}
        </View>
      </View>
      {(code.errorText ?? code.notice) ? (
        <GText
          accessibilityRole="alert"
          color={g.red}
          size={12}
          style={[styles.centre, styles.errorGap]}
        >
          {code.errorText ?? code.notice}
        </GText>
      ) : null}
      <GuideButton
        disabled={!code.canSubmit}
        // The code step is answer-only (haptic language, 2026-10-24): the sign-in plays success
        // or failure itself, as it does when the last digit is typed, so no press on top.
        haptic={undefined}
        label={tc(webAuthPage.otp.next)}
        loading={code.busy}
        onPress={code.onSubmit}
        style={styles.next}
        testID="guide-signin-code-next"
      />
      {code.resendSecondsRemaining > 0 ? (
        <GText
          color={g.ink2}
          size={14}
          style={[styles.centre, styles.wait]}
          testID="guide-signin-resend-wait"
        >
          {waitBefore}
          <GText bold color={g.greenText} size={14}>
            {code.resendCountdownLabel}
          </GText>
          {waitAfter}
        </GText>
      ) : (
        <MotionPressable
          hoverLift={false}
          accessibilityRole="link"
          disabled={!code.canResend}
          onPress={code.onResend}
          style={[styles.link, styles.resendGap]}
        >
          <GText
            bold
            color={g.greenText}
            size={14}
            style={styles.underline}
          >
            {tc("Resend code")}
          </GText>
        </MotionPressable>
      )}
    </View>
  );
}

const createStyles = (g: GuidePalette) =>
  StyleSheet.create({
    box: {
      alignItems: "center",
      backgroundColor: g.card,
      borderColor: g.line,
      borderRadius: 12,
      borderWidth: 1,
      flex: 1,
      height: 56,
      justifyContent: "center",
    },
    boxActive: { borderColor: g.greenText, borderWidth: 2 },
    boxError: { borderColor: g.red, borderWidth: 2 },
    boxRow: { flexDirection: "row", gap: 8 },
    boxes: { marginTop: 8 },
    caret: { backgroundColor: g.green, height: 28, width: 2 },
    centre: { alignSelf: "center", textAlign: "center" },
    disc: {
      alignItems: "center",
      alignSelf: "center",
      backgroundColor: g.tint,
      borderRadius: 999,
      height: 56,
      justifyContent: "center",
      marginBottom: 16,
      marginTop: 16,
      width: 56,
    },
    errorGap: { marginTop: 8 },
    hiddenInput: {
      backgroundColor: "transparent",
      bottom: 0,
      color: "transparent",
      left: 0,
      opacity: 0.02,
      position: "absolute",
      right: 0,
      top: 0,
      zIndex: 2,
    },
    link: {
      alignItems: "center",
      alignSelf: "center",
      justifyContent: "center",
      minHeight: 44,
    },
    next: { marginTop: 24 },
    resendGap: { marginTop: 4 },
    sentGap: { marginTop: 8 },
    spacer: { height: 44, width: 44 },
    topBar: {
      alignItems: "center",
      flexDirection: "row",
      justifyContent: "space-between",
    },
    underline: { textDecorationLine: "underline" },
    wait: { marginTop: 4, minHeight: 44, paddingTop: 12 },
  });
