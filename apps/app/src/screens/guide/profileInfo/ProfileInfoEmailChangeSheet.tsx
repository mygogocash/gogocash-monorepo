import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { maskEmailForDisplay } from "@mobile/auth/maskEmail";
import { useDeadlineCountdown } from "@mobile/auth/useDeadlineCountdown";
import { GuideButton } from "@mobile/design/guide/GuideControls";
import { GuideSheet } from "@mobile/design/guide/GuideSheet";
import { GText } from "@mobile/design/guide/GuideText";
import { useGuide } from "@mobile/design/guide/useGuide";
import { useCopy } from "@mobile/i18n/useCopy";
import { playHaptic } from "@mobile/lib/hapticMoment";

import type {
  EmailChangeFlow,
  EmailChangeOutcome,
  EmailChangeStep,
} from "./emailChangeFlow";
import { PROFILE_INFO_GUIDE_COPY as COPY } from "./profileInfoGuideCopy";
import {
  Field,
  FieldAlert,
  TextAction,
  TypeBox,
} from "./ProfileInfoGuideParts";

export type ProfileInfoEmailChangeActions = {
  /** The verified email on this device (lowercased); the sheet shows it masked. */
  currentEmail: string;
  /** Step 1 offers the password: the account signs in with email and password. */
  canUsePassword: boolean;
  /** A new flow for each opening; it holds the proof and the password in memory only. */
  start(): EmailChangeFlow;
  /** The change landed: tell the member (the sheet then closes). */
  onChanged(): void;
  /** The device's email was out of date and is now the account's: say so (the sheet then closes). */
  onRefreshed(): void;
};

/** Mirrors the server's send cooldown, as the link-email page does. */
const RESEND_SECONDS = 60;
const CODE_LENGTH = 6;
const STEP_LINE: Readonly<Record<EmailChangeStep, string>> = {
  confirm: COPY.emailChangeStep1,
  newCode: COPY.emailChangeStep3,
  newEmail: COPY.emailChangeStep2,
};

type Pending = "password" | "sendCurrent" | "confirmCode" | "sendNew" | "save";

const codeDigits = (value: string) =>
  value.replace(/\D/g, "").slice(0, CODE_LENGTH);

/**
 * Change email (#3664), the owner-approved three steps in one pop-up, laid
 * out like change password option 1: the step under the title, 52 boxes, one
 * main button. 1 confirm it's you (the password, or a code to the current
 * email), 2 the new email, 3 the code to the new email. A refusal says why and
 * goes back to the step that can fix it.
 */
export function ProfileInfoEmailChangeSheet({
  actions,
  onClose,
}: {
  actions: ProfileInfoEmailChangeActions;
  onClose(): void;
}) {
  const g = useGuide();
  const tc = useCopy();
  // One flow per opening: its proof and password go when the sheet goes.
  const [flow] = useState(() => actions.start());
  const [step, setStep] = useState<EmailChangeStep>("confirm");
  const [pending, setPending] = useState<Pending | null>(null);
  const [alert, setAlert] = useState<{
    message: string;
    wrongPassword: boolean;
  } | null>(null);
  const [currentPassword, setCurrentPassword] = useState("");
  const [currentCodeSent, setCurrentCodeSent] = useState(false);
  const [currentCode, setCurrentCode] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [newCode, setNewCode] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [serverNeedsPassword, setServerNeedsPassword] = useState(false);
  const [resendAt, setResendAt] = useState<number | null>(null);
  const resendIn = useDeadlineCountdown(resendAt);
  const busy = pending !== null;
  const showNewPassword =
    serverNeedsPassword || (actions.canUsePassword && !flow.hasPassword());

  /** One call: busy while it runs; a refusal says why and goes back to the step that can fix it. */
  const attempt = async (
    name: Pending,
    action: () => Promise<EmailChangeOutcome>,
  ): Promise<EmailChangeOutcome> => {
    setPending(name);
    setAlert(null);
    const outcome = await action();
    setPending(null);
    if (outcome.ok) return outcome;
    // A code sent moments ago is not a failure: the box stays and the wait shows.
    if (outcome.retryAfterSeconds !== undefined) {
      setResendAt(Date.now() + outcome.retryAfterSeconds * 1000);
      return outcome;
    }
    playHaptic("saveFailed");
    if (outcome.refreshed) {
      actions.onRefreshed();
      onClose();
      return outcome;
    }
    setAlert({
      message: outcome.message,
      wrongPassword: outcome.wrongPassword === true,
    });
    if (outcome.needsPassword) setServerNeedsPassword(true);
    if (outcome.backTo === "confirm") {
      setCurrentPassword("");
      setCurrentCode("");
      setCurrentCodeSent(false);
      setResendAt(null);
    }
    if (outcome.backTo === "newEmail") {
      setNewCode("");
      setResendAt(null);
    }
    if (outcome.backTo) setStep(outcome.backTo);
    return outcome;
  };

  const confirmPassword = async () => {
    if (
      !(
        await attempt("password", () =>
          flow.confirmWithPassword(currentPassword),
        )
      ).ok
    )
      return;
    setCurrentPassword("");
    playHaptic("saveLanded");
    setStep("newEmail");
  };

  const sendCurrent = async () => {
    const outcome = await attempt("sendCurrent", () => flow.sendCurrentCode());
    if (outcome.ok) setResendAt(Date.now() + RESEND_SECONDS * 1000);
    if (outcome.ok || outcome.retryAfterSeconds !== undefined)
      setCurrentCodeSent(true);
  };

  const confirmCode = async () => {
    if (
      !(await attempt("confirmCode", () => flow.confirmWithCode(currentCode)))
        .ok
    )
      return;
    setCurrentCode("");
    setResendAt(null);
    playHaptic("saveLanded");
    setStep("newEmail");
  };

  const sendNew = async () => {
    const outcome = await attempt("sendNew", () => flow.sendNewCode(newEmail));
    if (outcome.ok) setResendAt(Date.now() + RESEND_SECONDS * 1000);
    if (outcome.ok || outcome.retryAfterSeconds !== undefined) {
      setNewCode("");
      setStep("newCode");
    }
  };

  const save = async () => {
    if (
      !(
        await attempt("save", () =>
          flow.finish(newCode, showNewPassword ? newPassword : ""),
        )
      ).ok
    )
      return;
    actions.onChanged();
    onClose();
  };

  /** Step 3 back to step 2 for another address: the step-1 proof stays; the code and the alert go. */
  const backToNewEmail = () => {
    setNewCode("");
    setResendAt(null);
    setAlert(null);
    setStep("newEmail");
  };

  const codeField = (
    testID: string,
    value: string,
    onChange: (next: string) => void,
  ) => (
    <Field label={tc(COPY.emailChangeCode)}>
      <TypeBox
        accessibilityLabel={tc(COPY.emailChangeCode)}
        autoComplete="one-time-code"
        editable={!busy}
        keyboardType="number-pad"
        maxLength={CODE_LENGTH}
        onChangeText={(text) => {
          onChange(codeDigits(text));
          setAlert(null);
        }}
        placeholder="000000"
        testID={testID}
        textContentType="oneTimeCode"
        value={value}
      />
    </Field>
  );

  const resend = (onPress: () => void) =>
    resendIn > 0 ? (
      <GText color={g.ink3} size={14}>
        {tc(COPY.emailChangeSendAgainIn, { seconds: resendIn })}
      </GText>
    ) : (
      <View style={styles.linkRow}>
        <TextAction label={tc(COPY.emailChangeSendAgain)} onPress={onPress} />
      </View>
    );

  return (
    <GuideSheet
      onClose={onClose}
      testID="profile-info-email-change-sheet"
      title={tc(COPY.emailChangeTitle)}
      visible
    >
      <GText color={g.ink2} size={12}>
        {tc(STEP_LINE[step])}
      </GText>
      {step === "confirm" ? (
        <View style={styles.body}>
          {actions.canUsePassword && !currentCodeSent ? (
            <>
              <Field label={tc(COPY.currentPassword)}>
                <TypeBox
                  accessibilityLabel={tc(COPY.currentPassword)}
                  autoCapitalize="none"
                  editable={!busy}
                  error={alert?.wrongPassword === true}
                  onChangeText={(text) => {
                    setCurrentPassword(text);
                    setAlert(null);
                  }}
                  placeholder={tc(COPY.currentPassword)}
                  secureTextEntry
                  testID="profile-info-email-change-password"
                  value={currentPassword}
                />
              </Field>
              <GuideButton
                disabled={!currentPassword || busy}
                label={tc(COPY.confirm)}
                loading={pending === "password"}
                onPress={() => void confirmPassword()}
                testID="profile-info-email-change-password-confirm"
              />
            </>
          ) : null}
          {currentCodeSent ? (
            <>
              <GText color={g.ink2} size={14}>
                {tc(COPY.emailChangeCodeSent, {
                  email: maskEmailForDisplay(actions.currentEmail),
                })}
              </GText>
              {codeField(
                "profile-info-email-change-current-code",
                currentCode,
                setCurrentCode,
              )}
              <GuideButton
                disabled={currentCode.length !== CODE_LENGTH || busy}
                label={tc(COPY.confirm)}
                loading={pending === "confirmCode"}
                onPress={() => void confirmCode()}
                testID="profile-info-email-change-current-confirm"
              />
              {resend(() => void sendCurrent())}
            </>
          ) : (
            <GuideButton
              disabled={busy}
              kind="outline"
              label={tc(COPY.emailChangeSendTo, {
                email: maskEmailForDisplay(actions.currentEmail),
              })}
              loading={pending === "sendCurrent"}
              onPress={() => void sendCurrent()}
              testID="profile-info-email-change-send-current"
            />
          )}
        </View>
      ) : null}
      {step === "newEmail" ? (
        <View style={styles.body}>
          <Field label={tc(COPY.emailChangeNewLabel)}>
            <TypeBox
              accessibilityLabel={tc(COPY.emailChangeNewLabel)}
              autoCapitalize="none"
              autoComplete="email"
              editable={!busy}
              keyboardType="email-address"
              onChangeText={(text) => {
                setNewEmail(text);
                setAlert(null);
              }}
              placeholder="name@example.com"
              testID="profile-info-email-change-new-email"
              value={newEmail}
            />
          </Field>
          <GuideButton
            disabled={!newEmail.trim() || busy}
            label={tc(COPY.emailChangeSendCode)}
            loading={pending === "sendNew"}
            onPress={() => void sendNew()}
            testID="profile-info-email-change-send-new"
          />
        </View>
      ) : null}
      {step === "newCode" ? (
        <View style={styles.body}>
          <GText color={g.ink2} size={14}>
            {tc(COPY.emailChangeCodeSent, {
              email: maskEmailForDisplay(newEmail),
            })}
          </GText>
          {codeField("profile-info-email-change-new-code", newCode, setNewCode)}
          {showNewPassword ? (
            <Field label={tc(COPY.emailChangePasswordLabel)}>
              <TypeBox
                accessibilityLabel={tc(COPY.emailChangePasswordLabel)}
                autoCapitalize="none"
                editable={!busy}
                error={alert?.wrongPassword === true}
                onChangeText={(text) => {
                  setNewPassword(text);
                  setAlert(null);
                }}
                placeholder={tc(COPY.emailChangePasswordLabel)}
                secureTextEntry
                testID="profile-info-email-change-new-password"
                value={newPassword}
              />
              <GText color={g.ink2} size={12}>
                {tc(COPY.emailChangePasswordHint)}
              </GText>
            </Field>
          ) : actions.canUsePassword ? (
            <GText color={g.ink2} size={12}>
              {tc(COPY.emailChangePasswordHint)}
            </GText>
          ) : null}
          <GuideButton
            disabled={
              newCode.length !== CODE_LENGTH ||
              (showNewPassword && !newPassword) ||
              busy
            }
            label={tc(COPY.emailChangeTitle)}
            loading={pending === "save"}
            onPress={() => void save()}
            testID="profile-info-email-change-save"
          />
          {resend(() => void sendNew())}
          {busy ? null : (
            <View style={styles.linkRow}>
              <TextAction
                label={tc(COPY.emailChangeDifferentEmail)}
                onPress={backToNewEmail}
              />
            </View>
          )}
        </View>
      ) : null}
      {alert ? <FieldAlert text={tc(alert.message)} /> : null}
    </GuideSheet>
  );
}

const styles = StyleSheet.create({
  body: { gap: 16 },
  linkRow: { alignItems: "flex-start" },
});
