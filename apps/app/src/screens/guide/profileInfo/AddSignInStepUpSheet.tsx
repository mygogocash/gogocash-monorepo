import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";

import { socialLinkFailureCopy } from "@mobile/account/socialLinkOutcome";
import {
  STEP_UP_BODY_COPY,
  STEP_UP_ELSEWHERE_COPY,
  STEP_UP_SUPPORT_COPY,
  type StepUpElsewhereMethod,
  type StepUpMethod,
  type StepUpProofRequest,
} from "@mobile/auth/addSignInProof";
import { maskEmailForDisplay } from "@mobile/auth/maskEmail";
import { maskPhoneE164 } from "@mobile/auth/profilePhoneAttempt";
import { useDeadlineCountdown } from "@mobile/auth/useDeadlineCountdown";
import { useFirebasePhoneRecaptcha } from "@mobile/auth/useFirebasePhoneRecaptcha";
import { openExternalUrl } from "@mobile/components/openExternalUrl";
import { GuideButton } from "@mobile/design/guide/GuideControls";
import { GuideSheet } from "@mobile/design/guide/GuideSheet";
import { GText } from "@mobile/design/guide/GuideText";
import { useGuide } from "@mobile/design/guide/useGuide";
import {
  webContactSupport,
  webLineOfficialFab,
} from "@mobile/design/webDesignParity";
import { useCopy } from "@mobile/i18n/useCopy";
import { playHaptic } from "@mobile/lib/hapticMoment";

import type { AddSignInStepUpFlow, StepUpOutcome } from "./addSignInStepUpFlow";
import { type SendSms, toAccountPhoneE164 } from "./phoneChangeFlow";
import { PROFILE_INFO_GUIDE_COPY as COPY } from "./profileInfoGuideCopy";
import {
  Field,
  FieldAlert,
  TextAction,
  TypeBox,
} from "./ProfileInfoGuideParts";

export type AddSignInStepUpActions = {
  /** The account's email on this device (lowercased), shown masked; "" when none. */
  email: string;
  /** The account's phone on this device, shown masked; "" when none. */
  phone: string;
  /** #3670 s3c-1b: opens this add's return page in Safari/Chrome from LINE's browser. */
  openLineInExternalBrowser?: () => Promise<boolean>;
  /** A new flow for each opening; it holds the code token and the phone sign-in in memory only. */
  start(sendSms: SendSms): AddSignInStepUpFlow;
};

type Stage =
  | "loading"
  | "methods"
  | "openingLine"
  | "password"
  | "emailCode"
  | "phoneCode"
  | "support"
  | "notHere"
  | "failed";
type Pending =
  | "password"
  | "facebook"
  | "sendEmail"
  | "confirmEmail"
  | "sendPhone"
  | "confirmPhone"
  | "telegram"
  | "minipay"
  | "line";

/** Mirrors the server's send cooldown, as the change-email sheet does. */
const RESEND_SECONDS = 60;
const CODE_LENGTH = 6;

const codeDigits = (value: string) =>
  value.replace(/\D/g, "").slice(0, CODE_LENGTH);

/**
 * #4417 and #3670 step 1, "Confirm it's you", laid out like the change-email
 * step 1 (#3664): the ways the server counts for this member that run here,
 * then the proof goes back to the add that asked for it, once. With no way
 * that counts, the support words and the LINE support path (D19 fallback).
 */
export function AddSignInStepUpSheet({
  actions,
  onClose,
  onProven,
  request,
}: {
  actions: AddSignInStepUpActions;
  onClose(): void;
  onProven(proof: string): void;
  request: StepUpProofRequest;
}) {
  const g = useGuide();
  const tc = useCopy();
  const { recaptchaModal, sendPhoneOtpWithRecaptcha } =
    useFirebasePhoneRecaptcha();
  // One flow per opening: its code token and phone sign-in go when the sheet goes.
  const [flow] = useState(() => actions.start(sendPhoneOtpWithRecaptcha));
  const [stage, setStage] = useState<Stage>(
    request.support ? "support" : "loading",
  );
  const [loads, setLoads] = useState(0);
  const [methods, setMethods] = useState<StepUpMethod[]>([]);
  const [loadMessage, setLoadMessage] = useState("");
  // #3670 s3a: the member's way that runs on another surface, when none runs here.
  const [elsewhere, setElsewhere] = useState<StepUpElsewhereMethod | null>(
    null,
  );
  const [pending, setPending] = useState<Pending | null>(null);
  const [alert, setAlert] = useState<{
    message: string;
    wrongPassword: boolean;
  } | null>(null);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [resendAt, setResendAt] = useState<number | null>(null);
  const resendIn = useDeadlineCountdown(resendAt);
  const busy = pending !== null;
  // Set once the member closes the sheet: a call still running answers nothing.
  const closedRef = useRef(false);
  // Set while a call runs: a second tap in the same frame starts nothing.
  const inFlightRef = useRef(false);
  // Set once web LINE begins leaving the page: never unlocks so a rapid second
  // tap before React commits `stage = "openingLine"` cannot restart the flow.
  const redirectingRef = useRef(false);

  useEffect(() => {
    if (request.support) return;
    let live = true;
    void flow.loadMethods().then((result) => {
      if (!live) return;
      if (result.kind === "methods") {
        setMethods(result.methods);
        setStage("methods");
        return;
      }
      if (result.kind === "failed") setLoadMessage(result.message);
      setElsewhere(
        result.kind === "notHere" ? (result.elsewhere ?? null) : null,
      );
      setStage(result.kind);
    });
    return () => {
      live = false;
    };
  }, [flow, loads, request.support]);

  const readAgain = () => {
    setStage("loading");
    setLoads((count) => count + 1);
  };

  const close = () => {
    closedRef.current = true;
    onClose();
  };

  /** One call: busy while it runs; a refusal says why, and support or another way change the stage. */
  const attempt = async (
    name: Pending,
    action: () => Promise<StepUpOutcome>,
  ): Promise<StepUpOutcome> => {
    if (inFlightRef.current || redirectingRef.current) {
      // Starts nothing; the cancelled outcome leaves every caller's state as it is.
      return { cancelled: true, message: "", ok: false };
    }
    inFlightRef.current = true;
    setPending(name);
    setAlert(null);
    let outcome: StepUpOutcome;
    let redirecting = false;
    try {
      outcome = await action();
      redirecting = outcome.ok && outcome.redirecting === true;
      if (redirecting) {
        redirectingRef.current = true;
      }
    } finally {
      if (!redirecting) {
        inFlightRef.current = false;
      }
    }
    if (!redirecting) {
      setPending(null);
    }
    // The member closed the sheet while this ran: the outcome goes nowhere.
    if (closedRef.current) return outcome;
    if (outcome.ok) {
      if (redirecting) {
        setStage("openingLine");
        return outcome;
      }
      if (outcome.proof) {
        playHaptic("saveLanded");
        onProven(outcome.proof);
      }
      return outcome;
    }
    if (outcome.cancelled) return outcome;
    // A code sent moments ago is not a failure: the box stays and the wait shows.
    if (outcome.retryAfterSeconds !== undefined) {
      setResendAt(Date.now() + outcome.retryAfterSeconds * 1000);
      return outcome;
    }
    playHaptic("saveFailed");
    if (outcome.support) {
      setStage("support");
      return outcome;
    }
    setAlert({
      message: outcome.message,
      wrongPassword: outcome.wrongPassword === true,
    });
    if (outcome.otherWay) {
      setPassword("");
      setCode("");
      setResendAt(null);
      readAgain();
    }
    return outcome;
  };

  const choose = async (method: StepUpMethod) => {
    setAlert(null);
    if (method === "password") {
      setStage("password");
      return;
    }
    if (method === "facebook") {
      await attempt("facebook", () => flow.confirmWithFacebook());
      return;
    }
    if (method === "telegram") {
      await attempt("telegram", () => flow.confirmWithTelegram());
      return;
    }
    if (method === "minipay") {
      await attempt("minipay", () => flow.confirmWithMiniPay());
      return;
    }
    if (method === "line") {
      await attempt("line", () => flow.confirmWithLine());
      return;
    }
    const isEmail = method === "email_code";
    const outcome = await attempt(isEmail ? "sendEmail" : "sendPhone", () =>
      isEmail ? flow.sendEmailCode() : flow.sendPhoneCode(),
    );
    if (outcome.ok) setResendAt(Date.now() + RESEND_SECONDS * 1000);
    if (outcome.ok || outcome.retryAfterSeconds !== undefined) {
      setCode("");
      setStage(isEmail ? "emailCode" : "phoneCode");
    }
  };

  const resend = async (isEmail: boolean) => {
    const outcome = await attempt(isEmail ? "sendEmail" : "sendPhone", () =>
      isEmail ? flow.sendEmailCode() : flow.sendPhoneCode(),
    );
    if (outcome.ok) setResendAt(Date.now() + RESEND_SECONDS * 1000);
  };

  const backToMethods = () => {
    setAlert(null);
    setPassword("");
    setCode("");
    setResendAt(null);
    setStage("methods");
  };

  const maskedEmail = actions.email ? maskEmailForDisplay(actions.email) : "";
  const phoneE164 = toAccountPhoneE164(actions.phone);
  const maskedPhone = phoneE164 ? maskPhoneE164(phoneE164) : "";
  // "Send a code to {email}" reads right for a number too, in all three languages.
  const methodLabel: Readonly<Record<StepUpMethod, string>> = {
    email_code: tc(COPY.emailChangeSendTo, { email: maskedEmail }),
    facebook: tc(COPY.stepUpFacebook),
    line: tc(COPY.stepUpLine),
    minipay: tc(COPY.stepUpMiniPay),
    password: tc(COPY.stepUpUsePassword),
    phone_code: tc(COPY.emailChangeSendTo, { email: maskedPhone }),
    telegram: tc(COPY.stepUpTelegram),
  };
  const methodPending: Readonly<Record<StepUpMethod, Pending | null>> = {
    email_code: "sendEmail",
    facebook: "facebook",
    line: "line",
    minipay: "minipay",
    password: null,
    phone_code: "sendPhone",
    telegram: "telegram",
  };
  const otherWay =
    methods.length > 1 ? (
      <TextAction label={tc(COPY.stepUpOtherWay)} onPress={backToMethods} />
    ) : null;

  const codeStage = (isEmail: boolean) => {
    const kind = isEmail ? "email" : "phone";
    const label = tc(isEmail ? COPY.emailChangeCode : COPY.phoneChangeCode);
    return (
      <View style={styles.body}>
        <GText color={g.ink2} size={14}>
          {isEmail
            ? tc(COPY.emailChangeCodeSent, { email: maskedEmail })
            : tc(COPY.phoneChangeCodeSent, { phone: maskedPhone })}
        </GText>
        <Field label={label}>
          <TypeBox
            accessibilityLabel={label}
            autoComplete="one-time-code"
            editable={!busy}
            keyboardType="number-pad"
            maxLength={CODE_LENGTH}
            onChangeText={(text) => {
              setCode(codeDigits(text));
              setAlert(null);
            }}
            placeholder="000000"
            testID={`step-up-${kind}-code`}
            textContentType="oneTimeCode"
            value={code}
          />
        </Field>
        <GuideButton
          disabled={code.length !== CODE_LENGTH || busy}
          label={tc(COPY.confirm)}
          loading={pending === (isEmail ? "confirmEmail" : "confirmPhone")}
          onPress={() =>
            void attempt(isEmail ? "confirmEmail" : "confirmPhone", () =>
              isEmail
                ? flow.confirmWithEmailCode(code)
                : flow.confirmWithPhoneCode(code),
            )
          }
          testID={`step-up-${kind}-confirm`}
        />
        {resendIn > 0 ? (
          <GText color={g.ink3} size={14}>
            {tc(COPY.emailChangeSendAgainIn, { seconds: resendIn })}
          </GText>
        ) : (
          <View style={styles.linkRow}>
            <TextAction
              label={tc(COPY.emailChangeSendAgain)}
              onPress={() => void resend(isEmail)}
            />
          </View>
        )}
        {otherWay}
      </View>
    );
  };

  return (
    <GuideSheet
      onClose={close}
      testID="step-up-sheet"
      title={tc(COPY.stepUpTitle)}
      visible
    >
      {stage !== "support" ? (
        <GText color={g.ink2} size={14}>
          {tc(STEP_UP_BODY_COPY[request.purpose])}
        </GText>
      ) : null}
      {request.again && stage !== "support" && stage !== "openingLine" ? (
        <FieldAlert text={tc(COPY.stepUpAgain)} />
      ) : null}
      {stage === "loading" ? (
        <View style={styles.body}>
          <ActivityIndicator
            accessibilityLabel={tc(COPY.stepUpLoading)}
            color={g.ink3}
            testID="step-up-loading"
          />
        </View>
      ) : null}
      {stage === "methods" ? (
        <View style={styles.body}>
          {methods.map((method) => (
            <GuideButton
              disabled={busy}
              key={method}
              kind="outline"
              label={methodLabel[method]}
              loading={pending !== null && pending === methodPending[method]}
              onPress={() => void choose(method)}
              testID={`step-up-method-${method}`}
            />
          ))}
        </View>
      ) : null}
      {stage === "openingLine" ? (
        <View style={styles.body} testID="step-up-opening-line">
          <ActivityIndicator
            accessibilityLabel={tc(COPY.stepUpOpeningLine)}
            color={g.ink3}
          />
          <GText color={g.ink2} size={14}>
            {tc(COPY.stepUpOpeningLine)}
          </GText>
        </View>
      ) : null}
      {stage === "password" ? (
        <View style={styles.body}>
          <Field label={tc(COPY.currentPassword)}>
            <TypeBox
              accessibilityLabel={tc(COPY.currentPassword)}
              autoCapitalize="none"
              editable={!busy}
              error={alert?.wrongPassword === true}
              onChangeText={(text) => {
                setPassword(text);
                setAlert(null);
              }}
              placeholder={tc(COPY.currentPassword)}
              secureTextEntry
              testID="step-up-password"
              value={password}
            />
          </Field>
          <GuideButton
            disabled={!password || busy}
            label={tc(COPY.confirm)}
            loading={pending === "password"}
            onPress={() =>
              void attempt("password", () => flow.confirmWithPassword(password))
            }
            testID="step-up-password-confirm"
          />
          {otherWay}
        </View>
      ) : null}
      {stage === "emailCode" ? codeStage(true) : null}
      {stage === "phoneCode" ? codeStage(false) : null}
      {stage === "support" ? (
        <View style={styles.body} testID="step-up-support">
          <GText color={g.ink2} size={14}>
            {tc(STEP_UP_SUPPORT_COPY[request.purpose])}
          </GText>
          <GuideButton
            label={tc(webContactSupport.title)}
            onPress={() => void openExternalUrl(webLineOfficialFab.href)}
            testID="step-up-contact-support"
          />
          <GText color={g.ink3} size={12}>
            {tc(webContactSupport.subtitle)}
          </GText>
        </View>
      ) : null}
      {stage === "notHere" ? (
        <View style={styles.body} testID="step-up-not-here">
          <GText color={g.ink2} size={14}>
            {tc(
              elsewhere
                ? STEP_UP_ELSEWHERE_COPY[elsewhere]
                : socialLinkFailureCopy.UNSUPPORTED_PLATFORM,
            )}
          </GText>
          {elsewhere === "line" && actions.openLineInExternalBrowser ? (
            <GuideButton
              label={tc(COPY.stepUpOpenInBrowser)}
              onPress={() => void actions.openLineInExternalBrowser?.()}
              testID="step-up-open-in-browser"
            />
          ) : null}
          {/* #3670 s3a (D19): a member who cannot confirm here can still reach support. */}
          <GuideButton
            kind="outline"
            label={tc(webContactSupport.title)}
            onPress={() => void openExternalUrl(webLineOfficialFab.href)}
            testID="step-up-not-here-support"
          />
          <GText color={g.ink3} size={12}>
            {tc(webContactSupport.subtitle)}
          </GText>
        </View>
      ) : null}
      {stage === "failed" ? (
        <View style={styles.body} testID="step-up-load-failed">
          <GText color={g.ink2} size={14}>
            {tc(loadMessage)}
          </GText>
          <View style={styles.linkRow}>
            <TextAction label={tc(COPY.stepUpTryAgain)} onPress={readAgain} />
          </View>
        </View>
      ) : null}
      {alert && alert.message ? <FieldAlert text={tc(alert.message)} /> : null}
      {recaptchaModal}
    </GuideSheet>
  );
}

/**
 * #4417 s3d: after step 1, a Telegram link whose first Telegram confirmation
 * has grown too old asks the member to sign in to Telegram once more. The
 * button opens Telegram's pop-up in the same tap (useAddSignInStepUp); closing
 * the sheet links nothing.
 */
export function TelegramAgainSheet({
  onClose,
  onContinue,
}: {
  onClose(): void;
  onContinue(): void;
}) {
  const g = useGuide();
  const tc = useCopy();
  return (
    <GuideSheet
      onClose={onClose}
      testID="step-up-telegram-again-sheet"
      title={tc(COPY.stepUpTitle)}
      visible
    >
      <GText color={g.ink2} size={14}>
        {tc(COPY.stepUpTelegramAgain)}
      </GText>
      <View style={styles.body}>
        <GuideButton
          label={tc(COPY.stepUpLinkWithTelegram)}
          onPress={onContinue}
          testID="step-up-telegram-again-continue"
        />
      </View>
    </GuideSheet>
  );
}

const styles = StyleSheet.create({
  body: { gap: 12, marginTop: 12 },
  linkRow: { alignItems: "flex-start" },
});
