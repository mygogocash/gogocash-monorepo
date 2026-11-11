import { StyleSheet, View } from "react-native";

import { MotionPressable } from "@mobile/components/MotionPressable";
import {
  GuideButton,
  GuideRoundButton,
} from "@mobile/design/guide/GuideControls";
import { GText } from "@mobile/design/guide/GuideText";
import { type GuidePalette } from "@mobile/design/guide/guideTokens";
import { authEmailNoticeMessages } from "@mobile/i18n/toastMessages";
import { useCopy } from "@mobile/i18n/useCopy";
import { ArrowLeft, Lock, Mail } from "@mobile/theme/icons";
import { useGuide, useGuideStyles } from "@mobile/design/guide/useGuide";

import { SignInEmailBox } from "./SignInEmailFields";

export type SignInResetProps = {
  value: string;
  onChangeText(value: string): void;
  disabled: boolean;
  /** Already translated. */
  errorText: string | null;
  canSubmit: boolean;
  busy: boolean;
  onSubmit(): void;
  /** The masked address once a link has gone out; null while asking. */
  sentTo: string | null;
  /** "04:59" while the next link has to wait, else null. */
  waitLabel: string | null;
  onBack(): void;
};

/**
 * Forgot password, design A (owner picked 2026-10-09; canvas "ลืมรหัสผ่าน"
 * ResetA1–A2): its own step, laid out like the code step. It asks for the
 * address only, then says a link went out in the same neutral words whether or
 * not the address has an account. Every rule (cooldown, masking, errors) stays
 * in CustomerAuthScreen.
 */
export function SignInResetStep({
  reset,
  title,
}: {
  reset: SignInResetProps;
  title: string;
}) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const sent = reset.sentTo !== null;

  return (
    <View testID="guide-signin-reset-screen">
      <View style={styles.topBar}>
        <GuideRoundButton
          accessibilityLabel={tc("Back")}
          icon={ArrowLeft}
          onPress={reset.onBack}
        />
        <GText bold size={16}>
          {title}
        </GText>
        <View style={styles.spacer} />
      </View>
      <View style={styles.disc}>
        {sent ? (
          <Mail color={g.green} size={28} />
        ) : (
          <Lock color={g.green} size={28} />
        )}
      </View>
      {sent ? (
        <>
          <GText
            accessibilityRole="header"
            bold
            size={20}
            style={styles.centre}
          >
            {tc(authEmailNoticeMessages.resetEmailSent)}
          </GText>
          <GText
            color={g.ink2}
            size={14}
            style={[styles.centre, styles.sentTo]}
            testID="guide-signin-reset-sent"
          >
            {`${tc(authEmailNoticeMessages.resetEmailSentToLabel)} `}
            <GText bold size={14}>
              {reset.sentTo}
            </GText>
          </GText>
          <GText
            color={g.ink2}
            size={14}
            style={[styles.centre, styles.hint]}
          >
            {tc(authEmailNoticeMessages.resetEmailInboxHint)}
          </GText>
          <GuideButton
            haptic="navigate"
            label={tc("Back to sign in")}
            onPress={reset.onBack}
            style={styles.button}
            testID="guide-signin-reset-back"
          />
        </>
      ) : (
        <>
          <GText
            accessibilityRole="header"
            bold
            size={22}
            style={styles.centre}
          >
            {tc("Reset your password")}
          </GText>
          <GText
            color={g.ink2}
            size={14}
            style={[styles.centre, styles.hint]}
          >
            {tc(
              "Enter the email address for your account and we will send you a link to set a new password.",
            )}
          </GText>
          <View style={styles.field}>
            <SignInEmailBox
              disabled={reset.disabled}
              onChangeText={reset.onChangeText}
              value={reset.value}
            />
            {reset.errorText ? (
              <GText accessibilityRole="alert" color={g.red} size={12}>
                {reset.errorText}
              </GText>
            ) : null}
          </View>
          <GuideButton
            disabled={!reset.canSubmit}
            label={tc("Send reset link")}
            loading={reset.busy}
            onPress={reset.onSubmit}
            style={styles.button}
            testID="guide-signin-reset-send"
          />
        </>
      )}
      {reset.waitLabel ? (
        <GText
          color={g.ink3}
          size={14}
          style={[styles.centre, styles.wait]}
          testID="guide-signin-reset-wait"
        >
          {`${tc(authEmailNoticeMessages.resetEmailCooldownLabel)} `}
          <GText bold size={14}>
            {reset.waitLabel}
          </GText>
        </GText>
      ) : sent ? (
        <MotionPressable
          hoverLift={false}
          accessibilityRole="link"
          disabled={reset.disabled}
          onPress={reset.onSubmit}
          style={styles.link}
        >
          <GText
            bold
            color={g.greenText}
            size={14}
            style={styles.underline}
          >
            {tc("Send reset link")}
          </GText>
        </MotionPressable>
      ) : null}
    </View>
  );
}

const createStyles = (g: GuidePalette) =>
  StyleSheet.create({
    button: { marginTop: 24 },
    centre: { alignSelf: "center", textAlign: "center" },
    disc: {
      alignItems: "center",
      alignSelf: "center",
      backgroundColor: g.tint,
      borderRadius: 999,
      height: 56,
      justifyContent: "center",
      marginBottom: 16,
      marginTop: 24,
      width: 56,
    },
    field: { gap: 8, marginTop: 24 },
    hint: { marginTop: 8 },
    link: {
      alignItems: "center",
      alignSelf: "center",
      justifyContent: "center",
      marginTop: 4,
      minHeight: 44,
    },
    sentTo: { marginTop: 12 },
    spacer: { width: 44 },
    topBar: {
      alignItems: "center",
      flexDirection: "row",
      justifyContent: "space-between",
    },
    underline: { textDecorationLine: "underline" },
    wait: { marginTop: 12 },
  });
