import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { PHONE_CHANGE_ERROR_COPY } from "@mobile/auth/phoneLink";
import { maskPhoneE164 } from "@mobile/auth/profilePhoneAttempt";
import { useDeadlineCountdown } from "@mobile/auth/useDeadlineCountdown";
import { useFirebasePhoneRecaptcha } from "@mobile/auth/useFirebasePhoneRecaptcha";
import { GuideButton } from "@mobile/design/guide/GuideControls";
import { GuideSheet } from "@mobile/design/guide/GuideSheet";
import { GText } from "@mobile/design/guide/GuideText";
import { useGuide } from "@mobile/design/guide/useGuide";
import { useCopy } from "@mobile/i18n/useCopy";
import { playHaptic } from "@mobile/lib/hapticMoment";

import type {
  PhoneChangeFlow,
  PhoneChangeOutcome,
  PhoneChangeStep,
  SendSms,
} from "./phoneChangeFlow";
import { PROFILE_INFO_GUIDE_COPY as COPY } from "./profileInfoGuideCopy";
import {
  Field,
  FieldAlert,
  TextAction,
  TypeBox,
} from "./ProfileInfoGuideParts";

export type ProfileInfoPhoneChangeActions = {
  /** The account's number on this device; the sheet shows it masked. */
  currentPhone: string;
  /** A new flow for each opening; it sends codes through this sheet's sender and holds the proof in memory only. */
  start(sendSms: SendSms): PhoneChangeFlow;
  /** The change landed: tell the member (the sheet then closes). */
  onChanged(): void;
  /** The device's number was out of date and is now the account's: say so (the sheet then closes). */
  onRefreshed(): void;
};

/** Firebase limits code sends; the sheet waits this long before offering another code. */
const RESEND_SECONDS = 60;
const CODE_LENGTH = 6;
const STEP_LINE: Readonly<Record<PhoneChangeStep, string>> = {
  current: COPY.phoneChangeStep1,
  newCode: COPY.phoneChangeStep3,
  newNumber: COPY.phoneChangeStep2,
};

type Pending = "sendCurrent" | "confirmCurrent" | "sendNew" | "save";

const codeDigits = (value: string) =>
  value.replace(/\D/g, "").slice(0, CODE_LENGTH);

/**
 * A step-1 refusal that another tap cannot fix (#3665): the support line or the
 * Verify Phone link is the way on, so Confirm waits for an edit of the code or a
 * new code.
 */
function isTerminalCurrentRefusal(outcome: PhoneChangeOutcome): boolean {
  return (
    !outcome.ok &&
    (outcome.verifyInstead === true ||
      outcome.message === PHONE_CHANGE_ERROR_COPY.CURRENT_PHONE_MISMATCH)
  );
}

/**
 * Change phone number (#3665), the owner-approved three steps in one pop-up,
 * laid out like change password option 1 and the change-email pop-up beside
 * it: 1 a code to the current number, 2 the new number, 3 a code to the new
 * number, which then replaces the old one on the same account. A refusal says
 * why and goes back to the step that can fix it; a failure the server did not
 * decide keeps the step and the code, so Confirm or Change tries again without
 * a new code. An account with no verified phone is sent to today's Verify
 * Phone page.
 */
export function ProfileInfoPhoneChangeSheet({
  actions,
  onClose,
  onVerifyPhone,
}: {
  actions: ProfileInfoPhoneChangeActions;
  onClose(): void;
  onVerifyPhone(): void;
}) {
  const g = useGuide();
  const tc = useCopy();
  // The sheet owns the code sender, so the web reCAPTCHA loads only while it is open.
  const { recaptchaModal, sendPhoneOtpWithRecaptcha } =
    useFirebasePhoneRecaptcha();
  // One flow per opening: its proof and kept sign-in go when the sheet goes.
  const [flow] = useState(() => actions.start(sendPhoneOtpWithRecaptcha));
  const [step, setStep] = useState<PhoneChangeStep>("current");
  const [pending, setPending] = useState<Pending | null>(null);
  const [alert, setAlert] = useState<string | null>(null);
  const [verifyInstead, setVerifyInstead] = useState(false);
  // A step-1 refusal that Confirm cannot retry (#3665); see isTerminalCurrentRefusal.
  const [terminal, setTerminal] = useState(false);
  const [currentCodeSent, setCurrentCodeSent] = useState(false);
  const [currentCode, setCurrentCode] = useState("");
  const [newNumber, setNewNumber] = useState("");
  const [newCode, setNewCode] = useState("");
  const [resendAt, setResendAt] = useState<number | null>(null);
  const resendIn = useDeadlineCountdown(resendAt);
  const busy = pending !== null;

  /** One call: busy while it runs; a refusal says why and goes back to the step that can fix it. */
  const attempt = async (
    name: Pending,
    action: () => Promise<PhoneChangeOutcome>,
  ): Promise<PhoneChangeOutcome> => {
    setPending(name);
    setAlert(null);
    setVerifyInstead(false);
    const outcome = await action();
    setPending(null);
    setTerminal(isTerminalCurrentRefusal(outcome));
    if (outcome.ok) return outcome;
    playHaptic("saveFailed");
    if (outcome.refreshed) {
      actions.onRefreshed();
      onClose();
      return outcome;
    }
    setAlert(outcome.message);
    setVerifyInstead(outcome.verifyInstead === true);
    if (outcome.backTo === "current") {
      setCurrentCode("");
      setCurrentCodeSent(false);
      setResendAt(null);
    }
    if (outcome.backTo === "newNumber") {
      setNewCode("");
      setResendAt(null);
    }
    if (outcome.backTo) setStep(outcome.backTo);
    return outcome;
  };

  const sendCurrent = async () => {
    if (!(await attempt("sendCurrent", () => flow.sendCurrentCode())).ok)
      return;
    setCurrentCode("");
    setCurrentCodeSent(true);
    setResendAt(Date.now() + RESEND_SECONDS * 1000);
  };

  const confirmCurrent = async () => {
    if (
      !(
        await attempt("confirmCurrent", () =>
          flow.confirmCurrentCode(currentCode),
        )
      ).ok
    )
      return;
    setCurrentCode("");
    setResendAt(null);
    playHaptic("saveLanded");
    setStep("newNumber");
  };

  const sendNew = async () => {
    if (!(await attempt("sendNew", () => flow.sendNewCode(newNumber))).ok)
      return;
    setNewCode("");
    setResendAt(Date.now() + RESEND_SECONDS * 1000);
    setStep("newCode");
  };

  const save = async () => {
    if (!(await attempt("save", () => flow.finish(newCode))).ok) return;
    actions.onChanged();
    onClose();
  };

  /** Step 3 back to step 2 for another number: the step-1 proof stays; the code and the alert go. */
  const backToNewNumber = () => {
    setNewCode("");
    setResendAt(null);
    setAlert(null);
    setStep("newNumber");
  };

  const codeField = (
    testID: string,
    value: string,
    onChange: (next: string) => void,
  ) => (
    <Field label={tc(COPY.phoneChangeCode)}>
      <TypeBox
        accessibilityLabel={tc(COPY.phoneChangeCode)}
        autoComplete="one-time-code"
        editable={!busy}
        keyboardType="number-pad"
        maxLength={CODE_LENGTH}
        onChangeText={(text) => {
          onChange(codeDigits(text));
          setAlert(null);
          setVerifyInstead(false);
          setTerminal(false);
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
        {tc(COPY.phoneChangeSendAgainIn, { seconds: resendIn })}
      </GText>
    ) : (
      <View style={styles.linkRow}>
        <TextAction label={tc(COPY.phoneChangeSendAgain)} onPress={onPress} />
      </View>
    );

  return (
    <GuideSheet
      onClose={onClose}
      testID="profile-info-phone-change-sheet"
      title={tc(COPY.phoneChangeTitle)}
      visible
    >
      <GText color={g.ink2} size={12}>
        {tc(STEP_LINE[step])}
      </GText>
      {step === "current" ? (
        <View style={styles.body}>
          {currentCodeSent ? (
            <>
              <GText color={g.ink2} size={14}>
                {tc(COPY.phoneChangeCodeSent, { phone: flow.sentTo() })}
              </GText>
              {codeField(
                "profile-info-phone-change-current-code",
                currentCode,
                setCurrentCode,
              )}
              <GuideButton
                disabled={
                  currentCode.length !== CODE_LENGTH || busy || terminal
                }
                label={tc(COPY.confirm)}
                loading={pending === "confirmCurrent"}
                onPress={() => void confirmCurrent()}
                testID="profile-info-phone-change-current-confirm"
              />
              {resend(() => void sendCurrent())}
            </>
          ) : (
            <>
              <GText color={g.ink2} size={14}>
                {tc(COPY.phoneChangeWillSend, {
                  phone: maskPhoneE164(actions.currentPhone),
                })}
              </GText>
              <GuideButton
                disabled={busy}
                label={tc(COPY.phoneChangeSendCode)}
                loading={pending === "sendCurrent"}
                onPress={() => void sendCurrent()}
                testID="profile-info-phone-change-send-current"
              />
            </>
          )}
        </View>
      ) : null}
      {step === "newNumber" ? (
        <View style={styles.body}>
          <Field label={tc(COPY.phoneChangeNewLabel)}>
            <TypeBox
              accessibilityLabel={tc(COPY.phoneChangeNewLabel)}
              autoComplete="tel"
              editable={!busy}
              keyboardType="phone-pad"
              onChangeText={(text) => {
                setNewNumber(text);
                setAlert(null);
              }}
              placeholder="08x xxx xxxx"
              testID="profile-info-phone-change-new-number"
              value={newNumber}
            />
          </Field>
          <GuideButton
            disabled={!newNumber.trim() || busy}
            label={tc(COPY.phoneChangeSendCode)}
            loading={pending === "sendNew"}
            onPress={() => void sendNew()}
            testID="profile-info-phone-change-send-new"
          />
        </View>
      ) : null}
      {step === "newCode" ? (
        <View style={styles.body}>
          <GText color={g.ink2} size={14}>
            {tc(COPY.phoneChangeCodeSent, { phone: flow.sentTo() })}
          </GText>
          {codeField("profile-info-phone-change-new-code", newCode, setNewCode)}
          <GuideButton
            disabled={newCode.length !== CODE_LENGTH || busy}
            label={tc(COPY.phoneChangeTitle)}
            loading={pending === "save"}
            onPress={() => void save()}
            testID="profile-info-phone-change-save"
          />
          {resend(() => void sendNew())}
          {busy ? null : (
            <View style={styles.linkRow}>
              <TextAction
                label={tc(COPY.phoneChangeDifferentNumber)}
                onPress={backToNewNumber}
              />
            </View>
          )}
        </View>
      ) : null}
      {alert ? <FieldAlert text={tc(alert)} /> : null}
      {verifyInstead ? (
        <View style={styles.linkRow}>
          <TextAction
            label={tc(COPY.phoneChangeVerifyInstead)}
            onPress={() => {
              onClose();
              onVerifyPhone();
            }}
          />
        </View>
      ) : null}
      {recaptchaModal}
    </GuideSheet>
  );
}

const styles = StyleSheet.create({
  body: { gap: 16 },
  linkRow: { alignItems: "flex-start" },
});
