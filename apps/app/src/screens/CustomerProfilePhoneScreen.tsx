import { Link, usePathname, useRouter } from "expo-router";
import {
  ChevronLeft as ChevronLeftIcon,
  Smartphone as PhoneIcon,
} from "@mobile/theme/icons";
import { Text, TextInput } from "@mobile/theme/AppText";
import type { ReactNode } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Platform,
  Pressable,
  StyleSheet,
  View,
} from "react-native";

import { resolveProfilePhone } from "@mobile/account/profileIdentity";
import { isRestrictedInAppBrowser } from "@mobile/account/socialLinkInAppBrowser";
import {
  fetchStepUpMethods,
  STEP_UP_BODY_COPY,
  StepUpError,
} from "@mobile/auth/addSignInProof";
import {
  isOtpCodeError,
  sendErrorCopy,
  toSendErrorKind,
} from "@mobile/auth/authSendErrorKind";
import { isLineProofConfigured } from "@mobile/auth/lineLogin";
import { isLineInAppBrowser } from "@mobile/auth/lineMiniApp";
import { isWebLineProofOrigin } from "@mobile/auth/lineProofFlow";
import {
  clearPhoneAddLineGate,
  dropHeldLineProof,
  getHeldLineProof,
  holdLineProof,
  isHeldLineProofFreshForSms,
  peekPhoneAddLineGate,
  requestPhoneAddLineGate,
  type LineHeldProofKey,
} from "@mobile/auth/lineWebProof";
import {
  isProfilePhoneLinkSupported,
  PhoneLinkError,
  linkVerifiedPhone,
} from "@mobile/auth/phoneLink";
import { toValidPhoneE164 } from "@mobile/auth/phoneE164";
import {
  clearProfilePhoneAttempt,
  getProfilePhoneAttempt,
  maskPhoneE164,
  setProfilePhoneAttempt,
} from "@mobile/auth/profilePhoneAttempt";
import { getSharedSessionStore } from "@mobile/auth/sharedSessionStore";
import {
  mobileSessionMatchesIdentity,
  resolveMobileSessionAccountScope,
  resolveMobileSessionIdentity,
} from "@mobile/auth/session";
import { hasUsableMobileSessionToken } from "@mobile/auth/sessionValidity";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { useFirebasePhoneRecaptcha } from "@mobile/auth/useFirebasePhoneRecaptcha";
import { AccountPageShell } from "@mobile/components/AccountPageShell";
import { KeyboardAwareScreen } from "@mobile/components/KeyboardAwareScreen";
import { getMobileEnv } from "@mobile/config/env";
import { useCopy } from "@mobile/i18n/useCopy";
import { playHaptic } from "@mobile/lib/hapticMoment";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { pickThemed } from "@mobile/theme/colorPalettes";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, shadows, spacing, typography } from "@mobile/theme/tokens";
import { sectionHeaderStyle } from "@mobile/theme/sectionHeader";
import { toAccountPhoneE164 } from "@mobile/screens/guide/profileInfo/phoneChangeFlow";
import { useAddSignInStepUp } from "@mobile/screens/guide/profileInfo/useAddSignInStepUp";
import { useSecureWindow } from "../../modules/secure-window/useSecureWindow";

// Tap-target expansion for icon/text-only buttons shorter than the 44px minimum
// (chevron back-link + the text-only "Back" buttons). 12px on each side lifts the
// effective hit area past the threshold without changing the visual layout.
const TAP_TARGET_HIT_SLOP = {
  bottom: 12,
  left: 12,
  right: 12,
  top: 12,
} as const;

type PhoneMode = "otp" | "phone";

type OtpFlowErrorKind =
  | "conflict"
  | "currentPhone"
  | "link"
  | "otp"
  | "session"
  | "stepUp"
  | "system";

const OTP_FLOW_ERROR_COPY: Record<OtpFlowErrorKind, string> = {
  conflict:
    "This phone number is already linked to another account. Keep using your original sign-in method or contact support.",
  // #3665: the server refuses a different number until the current one is
  // proven with a code. This page cannot send that code; the change-phone flow
  // on Personal Information will.
  currentPhone:
    "This account already has a phone number. To change it, we must first send a code to your current number. Contact support if you no longer have that number.",
  link: "We couldn't link this phone to your account. Keep using your original sign-in method and try again, or contact support.",
  otp: "That code is invalid or expired. Check the code or request a new one.",
  session:
    "Your sign-in session expired. Sign in again with your original method, then return to Profile > Verify Phone.",
  // #3670: "confirm it's you" could not finish after two proofs.
  stepUp: "For your security, confirm it's you first, then try again.",
  system:
    "We couldn't finish linking your phone. Please try again. Your original sign-in still works.",
};

const EXPIRED_ATTEMPT_COPY =
  "This verification attempt expired. Start phone verification again.";

const NATIVE_PHONE_LINK_UNAVAILABLE_COPY =
  "Phone verification isn't available in this app build yet. Open GoGoCash in your web browser to link your number.";

const OTP_DESTINATION_COPY = "We sent a verification code to {phone}.";

// #3670 s3c-1b Part 3: web "confirm with LINE" for adding a first phone runs
// before the SMS so the LINE redirect never destroys a texted code.
const PHONE_ADD_WEB_LINE = {
  addId: "phone_add",
  returnPath: "/profile/verify-phone",
} as const;

const PHONE_FLOW_PATHS = new Set([
  "/profile/verify-phone",
  "/profile/cf-phone",
]);

const LINE_GATE_CONFIRMED_COPY = "Confirmed with LINE. Add your number now.";
const LINE_GATE_EXPIRED_COPY = "This confirmation expired. Start again.";

let activePhoneFlowScreens = 0;

/**
 * T15: drops the held web-LINE phone proof whenever the member leaves the
 * two-route add-phone flow (browser Back, router.back(), header/bottom nav,
 * footer) without dropping it on `/profile/verify-phone` <-> `/profile/cf-phone`
 * transitions or React StrictMode double-effects. Uses Expo Router's
 * synchronous `usePathname()` plus an active-screen counter checked in a
 * microtask so SPA entry (when `window.location.pathname` still trails behind
 * `browserHistoryAdapter`) and `history.go(-1)` both behave deterministically.
 */
function useDropHeldProofOnFlowExit(): void {
  const pathname = usePathname();
  const prevPathnameRef = useRef(pathname);
  const enteredFlowRef = useRef(false);

  useEffect(() => {
    const normalized = pathname.replace(/\/+$/, "") || "/";
    if (PHONE_FLOW_PATHS.has(normalized)) {
      enteredFlowRef.current = true;
    } else if (prevPathnameRef.current !== pathname) {
      exitPhoneFlow();
    }
    prevPathnameRef.current = pathname;
  }, [pathname]);

  useEffect(() => {
    activePhoneFlowScreens += 1;
    return () => {
      activePhoneFlowScreens = Math.max(0, activePhoneFlowScreens - 1);
      if (enteredFlowRef.current && activePhoneFlowScreens === 0) {
        queueMicrotask(() => {
          if (activePhoneFlowScreens === 0) {
            exitPhoneFlow();
          }
        });
      }
    };
  }, []);
}

type LineGateStatus = "checking" | "not-required" | "required";

function phoneAddProofKey(ownerScope: string | null): LineHeldProofKey | null {
  return ownerScope
    ? {
        addId: PHONE_ADD_WEB_LINE.addId,
        ownerScope,
        purpose: "phone_add",
      }
    : null;
}

function isWebLinePhoneGateEnvironment(): boolean {
  if (Platform.OS !== "web" || !isLineProofConfigured()) {
    return false;
  }
  const currentHref =
    typeof window !== "undefined" ? window.location.href : "";
  if (!isWebLineProofOrigin(currentHref)) {
    return false;
  }
  const userAgent =
    typeof navigator !== "undefined" ? navigator.userAgent : "";
  return !isRestrictedInAppBrowser(userAgent) || isLineInAppBrowser(userAgent);
}

function exitPhoneFlow(): void {
  clearProfilePhoneAttempt();
  dropHeldLineProof();
}

export function CustomerProfilePhoneScreen({ mode }: { mode: PhoneMode }) {
  return mode === "otp" ? <PhoneOtpScreen /> : <PhoneNumberScreen />;
}

function PhoneNumberScreen() {
  useDropHeldProofOnFlowExit();
  const styles = useThemedStyles(createProfilePhoneScreenStyles);
  const { colors } = useTheme();
  const router = useRouter();
  const tc = useCopy();
  const [phone, setPhone] = useState("");
  const [sendError, setSendError] = useState<string | null>(null);
  const [isSubmitting, setSubmitting] = useState(false);
  const sessionSnapshot = useMobileSessionSnapshot();
  const snapshotIdentity = resolveMobileSessionIdentity(sessionSnapshot);
  const [latchedOwner, setLatchedOwner] = useState(snapshotIdentity);
  const formOwner = latchedOwner ?? snapshotIdentity;
  if (!latchedOwner && snapshotIdentity) {
    setLatchedOwner(snapshotIdentity);
  }
  const formOwnerRef = useRef(formOwner);
  useEffect(() => {
    formOwnerRef.current = formOwner;
  }, [formOwner]);
  const env = getMobileEnv();
  const requiresFormOwner = env.accountDataSource === "backend";
  const formReady = !requiresFormOwner || Boolean(formOwner);
  const ownerScope = resolveMobileSessionAccountScope(formOwner);
  const accountHasPhone =
    toAccountPhoneE164(resolveProfilePhone(sessionSnapshot)) !== "";
  const webLineGateEligible =
    requiresFormOwner && isWebLinePhoneGateEnvironment();
  const proofKey = phoneAddProofKey(ownerScope);
  const stepUp = useAddSignInStepUp();
  const stepUpRequestProofRef = useRef(stepUp.requestProof);
  const mountedRef = useRef(true);
  const sheetOpenRef = useRef(false);
  const sendingRef = useRef(false);
  // Preserves an aged-proof or forced-gate requirement across React StrictMode
  // double-effects and late session-hydration updates after module state is cleared.
  const consumedGateRef = useRef<{
    expired: boolean;
    ownerScope: string;
  } | null>(null);
  const [, setGateTick] = useState(0);
  const [gateStatus, setGateStatus] = useState<LineGateStatus>(() => {
    if (!webLineGateEligible) return "not-required";
    if (!ownerScope) return formReady ? "not-required" : "checking";
    const key = phoneAddProofKey(ownerScope);
    if (key && getHeldLineProof(key)) return "required";
    if (accountHasPhone && !peekPhoneAddLineGate(ownerScope)) {
      return "not-required";
    }
    return "checking";
  });
  const [gateExpired, setGateExpired] = useState<boolean>(() => {
    if (!webLineGateEligible || !ownerScope) return false;
    const key = phoneAddProofKey(ownerScope);
    if (key && getHeldLineProof(key) && !isHeldLineProofFreshForSms(key)) {
      return true;
    }
    return peekPhoneAddLineGate(ownerScope)?.expired === true;
  });
  const [confirmedInline, setConfirmedInline] = useState(false);
  const hasFreshSmsProof = Boolean(
    proofKey && isHeldLineProofFreshForSms(proofKey),
  );
  const [hadFreshProof, setHadFreshProof] = useState(hasFreshSmsProof);
  const isGateExpired =
    gateExpired ||
    (gateStatus === "required" && !hasFreshSmsProof && hadFreshProof);
  const gateBlocksSend =
    gateStatus === "checking" ||
    (gateStatus === "required" && !hasFreshSmsProof);

  useEffect(() => {
    stepUpRequestProofRef.current = stepUp.requestProof;
  }, [stepUp.requestProof]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const openEntryGateSheet = useCallback(
    async (again: boolean) => {
      if (sheetOpenRef.current) return;
      sheetOpenRef.current = true;
      try {
        const proof = await stepUpRequestProofRef.current({
          again,
          purpose: "phone_add",
          support: false,
          webLine: PHONE_ADD_WEB_LINE,
        });
        if (!mountedRef.current || !proof) return;
        const store = await getSharedSessionStore();
        const liveSession = await store?.getSession();
        if (!mountedRef.current) return;
        const ownerIdentity = formOwnerRef.current;
        if (
          !ownerIdentity ||
          !liveSession ||
          !mobileSessionMatchesIdentity(liveSession, ownerIdentity) ||
          !hasUsableMobileSessionToken(liveSession, env.accountDataSource)
        ) {
          dropHeldLineProof();
          return;
        }
        const liveScope = resolveMobileSessionAccountScope(
          resolveMobileSessionIdentity(liveSession),
        );
        const liveProofKey = phoneAddProofKey(liveScope);
        if (!liveProofKey || !liveScope) return;
        if (getHeldLineProof(liveProofKey) === proof) {
          if (!isHeldLineProofFreshForSms(liveProofKey)) {
            dropHeldLineProof();
            consumedGateRef.current = { expired: true, ownerScope: liveScope };
            setGateExpired(true);
            setGateTick((tick) => tick + 1);
            return;
          }
          setConfirmedInline(false);
        } else {
          holdLineProof(liveProofKey, proof);
          setConfirmedInline(true);
        }
        consumedGateRef.current = null;
        clearPhoneAddLineGate();
        setHadFreshProof(true);
        setGateExpired(false);
        setGateTick((tick) => tick + 1);
      } catch {
        // Fail closed if session lookup rejects while settling the sheet.
      } finally {
        sheetOpenRef.current = false;
      }
    },
    [env.accountDataSource],
  );

  useEffect(() => {
    let cancelled = false;
    const syncGate = async () => {
      if (!webLineGateEligible) {
        setGateStatus("not-required");
        return;
      }
      if (!ownerScope) {
        setGateStatus(formReady ? "not-required" : "checking");
        return;
      }
      const key = phoneAddProofKey(ownerScope);
      if (key && isHeldLineProofFreshForSms(key)) {
        consumedGateRef.current = null;
        clearPhoneAddLineGate();
        setHadFreshProof(true);
        setGateExpired(false);
        setGateStatus("required");
        return;
      }
      if (key && getHeldLineProof(key)) {
        // Proof aged past the 3-minute SMS send window: latch expired state before
        // clearing module memory so StrictMode double-effects keep the gate locked.
        consumedGateRef.current = { expired: true, ownerScope };
        dropHeldLineProof();
        setGateExpired(true);
        setGateStatus("required");
        return;
      }
      if (consumedGateRef.current?.ownerScope === ownerScope) {
        setGateExpired(consumedGateRef.current.expired);
        setGateStatus("required");
        return;
      }
      const forcedGate = peekPhoneAddLineGate(ownerScope);
      if (accountHasPhone && !forcedGate) {
        setGateStatus("not-required");
        return;
      }
      setGateStatus("checking");
      try {
        const store = await getSharedSessionStore();
        const liveSession = await store?.getSession();
        const ownerIdentity = formOwnerRef.current;
        if (
          cancelled ||
          !store ||
          !ownerIdentity ||
          !liveSession ||
          !mobileSessionMatchesIdentity(liveSession, ownerIdentity) ||
          !hasUsableMobileSessionToken(liveSession, env.accountDataSource)
        ) {
          if (!cancelled) {
            if (forcedGate) {
              consumedGateRef.current = {
                expired: forcedGate.expired,
                ownerScope,
              };
              setGateExpired(forcedGate.expired);
              setGateStatus("required");
            } else {
              setGateStatus("not-required");
            }
          }
          return;
        }
        const methods = await fetchStepUpMethods({
          apiUrl: env.apiUrl,
          backendAccessToken: String(liveSession.access_token),
        });
        if (cancelled) return;
        const stillSession = await store.getSession();
        if (
          cancelled ||
          !mobileSessionMatchesIdentity(stillSession, ownerIdentity)
        ) {
          if (!cancelled) setGateStatus("not-required");
          return;
        }
        if (methods.includes("line")) {
          const wasExpired = forcedGate?.expired === true;
          consumedGateRef.current = { expired: wasExpired, ownerScope };
          clearPhoneAddLineGate();
          setGateExpired(wasExpired);
          setGateStatus("required");
          void openEntryGateSheet(wasExpired);
          return;
        }
        consumedGateRef.current = null;
        clearPhoneAddLineGate();
        setGateStatus("not-required");
      } catch {
        // #3670 s3c-1b: if GET /auth/social-links fails on first arrival, behave
        // as today (a LINE-only member reaches ADD_PHONE_PROOF_REQUIRED and
        // returns here). If the server already routed us back via forcedGate,
        // keep the gate required so we never waste another SMS.
        if (!cancelled) {
          if (forcedGate) {
            consumedGateRef.current = {
              expired: forcedGate.expired,
              ownerScope,
            };
            setGateExpired(forcedGate.expired);
            setGateStatus("required");
          } else {
            setGateStatus("not-required");
          }
        }
      }
    };
    void syncGate();
    return () => {
      cancelled = true;
    };
  }, [
    accountHasPhone,
    env.accountDataSource,
    env.apiUrl,
    formReady,
    openEntryGateSheet,
    ownerScope,
    webLineGateEligible,
  ]);

  const { recaptchaModal, sendPhoneOtpWithRecaptcha } =
    useFirebasePhoneRecaptcha();
  // Swap the resting border for a brand-green focus ring (and suppress the orange OS-accent UA
  // outline) while the phone field is focused on web.
  const [isInputFocused, setInputFocused] = useState(false);
  const normalizedPhone = phone.replace(/\D/g, "");
  const phoneE164 = toValidPhoneE164("TH", normalizedPhone);
  const isValid = Boolean(phoneE164);
  const isPhoneLinkSupported = isProfilePhoneLinkSupported(Platform.OS);

  const helperText = useMemo(() => {
    if (!isPhoneLinkSupported) {
      return tc(NATIVE_PHONE_LINK_UNAVAILABLE_COPY);
    }

    if (!phone) {
      return tc("Enter a Thai mobile number that you own.");
    }

    if (!isValid) {
      return tc("Invalid phone number");
    }

    return tc("We will send a verification code to confirm your number.");
  }, [isPhoneLinkSupported, isValid, phone, tc]);

  const handleSendCode = async () => {
    if (!isPhoneLinkSupported) {
      setSendError(tc(NATIVE_PHONE_LINK_UNAVAILABLE_COPY));
      playHaptic("saveFailed");
      return;
    }

    // An invalid number is checked here, before any request: the helper text
    // already says so, and the haptic language keeps on-device validation silent.
    if (
      !isValid ||
      isSubmitting ||
      sendingRef.current ||
      !formReady ||
      gateBlocksSend
    ) {
      return;
    }

    sendingRef.current = true;
    setSendError(null);
    setSubmitting(true);
    clearProfilePhoneAttempt();

    try {
      if (!phoneE164) {
        return;
      }
      const sessionStore = await getSharedSessionStore();
      const ownerIdentity = formOwnerRef.current;
      const liveSession = sessionStore ? await sessionStore.getSession() : null;
      if (!mountedRef.current) {
        return;
      }
      if (
        !sessionStore ||
        !ownerIdentity ||
        !mobileSessionMatchesIdentity(liveSession, ownerIdentity)
      ) {
        throw new Error("No authenticated session is available.");
      }
      if (gateStatus === "required") {
        const liveScope = resolveMobileSessionAccountScope(
          resolveMobileSessionIdentity(liveSession),
        );
        const liveProofKey = phoneAddProofKey(liveScope);
        if (
          !liveProofKey ||
          !liveScope ||
          !isHeldLineProofFreshForSms(liveProofKey)
        ) {
          // 3-minute SMS window elapsed before Send code: drop the aged proof
          // and ask the member to confirm again with zero SMS sent.
          if (liveScope) {
            consumedGateRef.current = { expired: true, ownerScope: liveScope };
          }
          dropHeldLineProof();
          setGateExpired(true);
          setGateTick((tick) => tick + 1);
          playHaptic("saveFailed");
          return;
        }
      }
      const confirmation = await sendPhoneOtpWithRecaptcha(phoneE164);
      if (!mountedRef.current) {
        return;
      }
      if (
        !mobileSessionMatchesIdentity(
          await sessionStore.getSession(),
          ownerIdentity,
        )
      ) {
        throw new Error("The signed-in account changed during verification.");
      }
      if (!mountedRef.current) {
        return;
      }
      setProfilePhoneAttempt({
        confirmation,
        maskedDestination: maskPhoneE164(phoneE164),
        ownerIdentity,
        phoneE164,
      });
      playHaptic("saveLanded");
      router.push("/profile/cf-phone");
    } catch (error) {
      if (mountedRef.current) {
        setSendError(tc(sendErrorCopy[toSendErrorKind(error)]));
        playHaptic("saveFailed");
      }
    } finally {
      sendingRef.current = false;
      if (mountedRef.current) {
        setSubmitting(false);
      }
    }
  };

  return (
    <PhoneSubPage onExit={exitPhoneFlow} title={tc("Verify Phone")}>
      <Text style={styles.title}>{tc("Link Your Phone Number")}</Text>
      <Text style={styles.body}>
        {tc(
          "Add a verified phone number to this account. Your current sign-in method will stay connected.",
        )}
      </Text>
      {gateStatus === "required" && !hasFreshSmsProof ? (
        <View style={styles.gateCard} testID="phone-add-line-gate">
          {isGateExpired ? (
            <Text
              accessibilityRole="alert"
              style={[styles.body, styles.statusMessageError]}
              testID="phone-add-line-gate-expired"
            >
              {tc(LINE_GATE_EXPIRED_COPY)}
            </Text>
          ) : null}
          <Text style={styles.body}>{tc(STEP_UP_BODY_COPY.phone_add)}</Text>
          <Pressable
            onPress={() => void openEntryGateSheet(isGateExpired)}
            style={styles.gateAction}
            testID="phone-add-line-gate-confirm"
          >
            <Text style={styles.primaryActionText}>
              {tc("Confirm it's you")}
            </Text>
          </Pressable>
        </View>
      ) : null}
      {gateStatus === "required" && hasFreshSmsProof && !confirmedInline ? (
        <View style={styles.gateConfirmedCard} testID="phone-add-line-gate-confirmed">
          <Text style={styles.gateConfirmedText}>
            {tc(LINE_GATE_CONFIRMED_COPY)}
          </Text>
        </View>
      ) : null}
      <View style={styles.stepLine} />
      <View style={styles.inputGroup}>
        <Text style={styles.inputLabel}>{tc("Mobile Number")}</Text>
        <View style={styles.phoneInputRow}>
          <View style={styles.countrySelect}>
            <Text style={styles.countrySelectText}>{tc("Thailand (TH)")}</Text>
          </View>
          <TextInput
            accessibilityLabel={tc("Mobile Number")}
            editable={formReady && !isSubmitting}
            keyboardType="phone-pad"
            onBlur={() => setInputFocused(false)}
            onChangeText={(value) => {
              setPhone(value);
              setSendError(null);
            }}
            onFocus={() => setInputFocused(true)}
            placeholder="08x xxx xxxx"
            placeholderTextColor={colors.placeholder}
            style={[styles.input, isInputFocused ? styles.inputFocused : null]}
            value={phone}
          />
        </View>
        <Text
          style={[styles.helper, !isValid && phone ? styles.helperError : null]}
        >
          {helperText}
        </Text>
        {sendError ? (
          <Text
            accessibilityRole="alert"
            style={[styles.helper, styles.helperError]}
          >
            {sendError}
          </Text>
        ) : null}
      </View>
      <View style={styles.actionRow}>
        <Link asChild href="/profile/info">
          <Pressable
            hitSlop={TAP_TARGET_HIT_SLOP}
            onPress={exitPhoneFlow}
            style={styles.secondaryAction}
          >
            <Text style={styles.secondaryActionText}>{tc("Back")}</Text>
          </Pressable>
        </Link>
        <Pressable
          accessibilityState={{
            disabled:
              !isPhoneLinkSupported ||
              !isValid ||
              isSubmitting ||
              !formReady ||
              gateBlocksSend,
          }}
          disabled={
            !isPhoneLinkSupported || isSubmitting || !formReady || gateBlocksSend
          }
          onPress={() => void handleSendCode()}
          style={[
            styles.primaryAction,
            !isPhoneLinkSupported ||
            !isValid ||
            isSubmitting ||
            !formReady ||
            gateBlocksSend
              ? styles.primaryActionDisabled
              : null,
          ]}
        >
          <Text
            style={[
              styles.primaryActionText,
              !isPhoneLinkSupported ||
              !isValid ||
              isSubmitting ||
              !formReady ||
              gateBlocksSend
                ? styles.primaryActionTextDisabled
                : null,
            ]}
          >
            {tc(isSubmitting ? "Sending..." : "Continue")}
          </Text>
        </Pressable>
      </View>
      {recaptchaModal}
      {stepUp.sheet}
    </PhoneSubPage>
  );
}

function PhoneOtpScreen() {
  // One-time code entry: Android window protection (obscured touches,
  // overlays) while this route is focused.
  useSecureWindow();
  useDropHeldProofOnFlowExit();
  const styles = useThemedStyles(createProfilePhoneScreenStyles);
  const { colors } = useTheme();
  const router = useRouter();
  const tc = useCopy();
  const [attempt] = useState(() => getProfilePhoneAttempt());
  const activeSession = useMobileSessionSnapshot();
  const ownedAttempt =
    attempt &&
    mobileSessionMatchesIdentity(activeSession, attempt.ownerIdentity)
      ? attempt
      : null;
  useEffect(() => {
    if (
      attempt &&
      resolveMobileSessionIdentity(activeSession) &&
      !mobileSessionMatchesIdentity(activeSession, attempt.ownerIdentity)
    ) {
      exitPhoneFlow();
    }
  }, [activeSession?._id, activeSession?.access_token, attempt]);
  const [code, setCode] = useState("");
  const [errorKind, setErrorKind] = useState<OtpFlowErrorKind | null>(null);
  // #3670: the page's "Confirm it's you" sheet; the hook owns the per-opening resolver.
  const stepUp = useAddSignInStepUp();
  const [isSubmitting, setSubmitting] = useState(false);
  const confirmingRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const hadHeldProofOnMountRef = useRef<boolean>(
    Boolean(
      Platform.OS === "web" &&
        ownedAttempt &&
        (() => {
          const key = phoneAddProofKey(
            resolveMobileSessionAccountScope(ownedAttempt.ownerIdentity),
          );
          return key ? getHeldLineProof(key) !== null : false;
        })(),
    ),
  );
  // Swap the resting border for a brand-green focus ring (and suppress the orange OS-accent UA
  // outline) while the code field is focused on web.
  const [isInputFocused, setInputFocused] = useState(false);
  const normalizedCode = code.replace(/\D/g, "");
  const canSubmit = normalizedCode.length === 6 && !isSubmitting;

  const handleBackToPhone = () => {
    clearProfilePhoneAttempt();
    router.push("/profile/verify-phone");
  };

  const handleConfirmCode = async () => {
    // A code that is not 6 digits never leaves the device; no haptic for it.
    if (!ownedAttempt || !canSubmit || confirmingRef.current) {
      return;
    }

    confirmingRef.current = true;
    setErrorKind(null);
    setSubmitting(true);

    try {
      const env = getMobileEnv();
      const store = await getSharedSessionStore();
      const initiatingSession = await store?.getSession();
      if (!mountedRef.current) {
        return;
      }

      if (
        !store ||
        !initiatingSession ||
        !mobileSessionMatchesIdentity(
          initiatingSession,
          ownedAttempt.ownerIdentity,
        ) ||
        !hasUsableMobileSessionToken(
          initiatingSession,
          env.accountDataSource,
        )
      ) {
        dropHeldLineProof();
        throw new PhoneLinkError("SESSION_REAUTH_REQUIRED");
      }

      const initiatingIdentity = ownedAttempt.ownerIdentity;
      const { confirmPhoneOtp } =
        await import("@mobile/auth/firebasePhoneAuth");
      const { idToken } = await confirmPhoneOtp(
        ownedAttempt.confirmation,
        normalizedCode,
      );
      if (!mountedRef.current) {
        return;
      }
      const currentSession = await store.getSession();
      if (!mountedRef.current) {
        return;
      }

      if (
        !currentSession ||
        !mobileSessionMatchesIdentity(currentSession, initiatingIdentity)
      ) {
        dropHeldLineProof();
        throw new PhoneLinkError("SESSION_REAUTH_REQUIRED");
      }
      const currentAccessToken = String(currentSession.access_token);

      // #3670 / #4417: while a server switch is on, a first phone may ask
      // "confirm it's you" first. On web, if the entry gate already holds a
      // LINE proof for this account, send it on the first attempt (one SMS).
      // Otherwise Step 1 runs in the hook's sheet (never offering web LINE on
      // demand after the SMS), then the same phone sign-in goes again with the
      // proof. Twice at most; the proof lives only in this call.
      const initiatingScope =
        resolveMobileSessionAccountScope(initiatingIdentity);
      const currentScope = resolveMobileSessionAccountScope(
        resolveMobileSessionIdentity(currentSession),
      );
      const proofKey =
        Platform.OS === "web" &&
        initiatingScope &&
        currentScope === initiatingScope
          ? phoneAddProofKey(initiatingScope)
          : null;
      const initialHeldProof = proofKey ? getHeldLineProof(proofKey) : null;
      let linked: { mobile?: string } | null = null;
      let reauthProof: string | undefined = initialHeldProof ?? undefined;
      let sentHeldProof = initialHeldProof !== null;
      for (let round = 0; linked === null; round += 1) {
        let accessToken = currentAccessToken;
        if (round > 0) {
          const again = await store.getSession();
          if (!mountedRef.current) return;
          if (
            !again ||
            !mobileSessionMatchesIdentity(again, initiatingIdentity)
          ) {
            dropHeldLineProof();
            throw new PhoneLinkError("SESSION_REAUTH_REQUIRED");
          }
          accessToken = String(again.access_token);
        }
        try {
          linked = await linkVerifiedPhone({
            apiUrl: env.apiUrl,
            backendAccessToken: accessToken,
            firebaseIdToken: idToken,
            ...(reauthProof ? { reauthProof } : {}),
          });
        } catch (linkError) {
          if (!mountedRef.current) return;
          if (
            sentHeldProof &&
            linkError instanceof PhoneLinkError &&
            (linkError.code === "CURRENT_PHONE_PROOF_REQUIRED" ||
              linkError.code === "SESSION_REAUTH_REQUIRED")
          ) {
            dropHeldLineProof();
            throw linkError;
          }
          // #3670 s3c-1b Part 3: a post-spend 500 after sending a held web
          // proof spent that proof on the server — return to the entry gate,
          // never to support. Pre-spend failures (409, network, 503) leave the
          // held proof intact for retry within its 9.5-minute life.
          if (
            sentHeldProof &&
            linkError instanceof PhoneLinkError &&
            linkError.status === 500
          ) {
            dropHeldLineProof();
            if (initiatingScope) {
              requestPhoneAddLineGate(initiatingScope, { expired: true });
            }
            clearProfilePhoneAttempt();
            playHaptic("saveFailed");
            router.replace("/profile/verify-phone");
            return;
          }
          if (
            !(linkError instanceof PhoneLinkError) ||
            (linkError.code !== "ADD_PHONE_PROOF_REQUIRED" &&
              linkError.code !== "SUPPORT_REQUIRED") ||
            round >= 2
          ) {
            throw linkError;
          }
          // #3670 s3c-1b Part 3: web LINE is confirm-first only, never on
          // demand after the SMS. Return to the entry gate if a held proof was
          // sent or aged out since mount, or if the server requires proof for a
          // web LINE member whose gate was bypassed (stale phone or failed entry
          // fetch). Never fall through to a webLine-less sheet when the methods
          // check fails, which would wrongly show Support to a LINE-only member.
          if (linkError.code === "ADD_PHONE_PROOF_REQUIRED") {
            let routeToLineGate =
              sentHeldProof || hadHeldProofOnMountRef.current;
            if (
              !routeToLineGate &&
              round === 0 &&
              Platform.OS === "web" &&
              initiatingScope &&
              isWebLinePhoneGateEnvironment()
            ) {
              try {
                const methods = await fetchStepUpMethods({
                  apiUrl: env.apiUrl,
                  backendAccessToken: accessToken,
                });
                if (!mountedRef.current) return;
                const liveAfterMethods = await store.getSession();
                if (!mountedRef.current) return;
                if (
                  !liveAfterMethods ||
                  !mobileSessionMatchesIdentity(
                    liveAfterMethods,
                    initiatingIdentity,
                  )
                ) {
                  dropHeldLineProof();
                  throw new PhoneLinkError("SESSION_REAUTH_REQUIRED");
                }
                routeToLineGate = methods.includes("line");
              } catch (methodsError) {
                if (
                  methodsError instanceof PhoneLinkError &&
                  methodsError.code === "SESSION_REAUTH_REQUIRED"
                ) {
                  throw methodsError;
                }
                if (
                  methodsError instanceof StepUpError &&
                  methodsError.code === "SESSION_REAUTH_REQUIRED"
                ) {
                  dropHeldLineProof();
                  throw new PhoneLinkError(
                    "SESSION_REAUTH_REQUIRED",
                    methodsError.status,
                  );
                }
                throw new PhoneLinkError(
                  "AUTH_SERVICE_UNAVAILABLE",
                  methodsError instanceof StepUpError
                    ? methodsError.status
                    : undefined,
                );
              }
            }
            if (routeToLineGate) {
              dropHeldLineProof();
              if (initiatingScope) {
                requestPhoneAddLineGate(initiatingScope, {
                  expired: sentHeldProof || hadHeldProofOnMountRef.current,
                });
              }
              clearProfilePhoneAttempt();
              playHaptic("saveFailed");
              router.replace("/profile/verify-phone");
              return;
            }
          }
          if (sentHeldProof) {
            dropHeldLineProof();
          }
          const proof = await stepUp.requestProof({
            again: reauthProof !== undefined,
            purpose: "phone_add",
            support: linkError.code === "SUPPORT_REQUIRED",
          });
          // Closed, or the page went (the hook answers null): nothing was linked.
          if (!proof || !mountedRef.current) return;
          reauthProof = proof;
          sentHeldProof = false;
        }
      }
      if (!linked) throw new PhoneLinkError("PHONE_LINK_FAILED");
      dropHeldLineProof();
      if (!mountedRef.current) return;
      const sessionAfterLink = await store.getSession();
      if (!mountedRef.current) return;
      if (
        !sessionAfterLink ||
        !mobileSessionMatchesIdentity(sessionAfterLink, initiatingIdentity)
      ) {
        throw new PhoneLinkError("SESSION_REAUTH_REQUIRED");
      }
      const accessTokenAfterLink = resolveMobileSessionIdentity(
        sessionAfterLink,
      )?.accessToken;
      if (!accessTokenAfterLink) {
        throw new PhoneLinkError("SESSION_REAUTH_REQUIRED");
      }
      const updateIfMatching = store.updateSessionIfAccessTokenMatches;
      const updated = updateIfMatching
        ? await updateIfMatching(accessTokenAfterLink, {
            mobile: linked.mobile?.trim() || ownedAttempt.phoneE164,
          })
        : false;
      if (!mountedRef.current) return;
      if (!updated) {
        throw new PhoneLinkError("SESSION_REAUTH_REQUIRED");
      }
      clearProfilePhoneAttempt();
      playHaptic("saveLanded");
      router.replace("/profile/info");
    } catch (error) {
      if (!mountedRef.current) {
        return;
      }
      if (isOtpCodeError(error)) {
        setErrorKind("otp");
      } else if (error instanceof PhoneLinkError) {
        if (error.code === "PHONE_VERIFICATION_REQUIRED") {
          setErrorKind("otp");
        } else if (error.code === "SESSION_REAUTH_REQUIRED") {
          setErrorKind("session");
        } else if (error.code === "PHONE_ALREADY_LINKED") {
          setErrorKind("conflict");
        } else if (error.code === "CURRENT_PHONE_PROOF_REQUIRED") {
          setErrorKind("currentPhone");
        } else if (error.code === "PHONE_LINK_FAILED") {
          setErrorKind("link");
        } else if (
          error.code === "ADD_PHONE_PROOF_REQUIRED" ||
          error.code === "SUPPORT_REQUIRED"
        ) {
          setErrorKind("stepUp");
        } else {
          setErrorKind("system");
        }
      } else {
        setErrorKind("system");
      }
      playHaptic("saveFailed");
    } finally {
      confirmingRef.current = false;
      if (mountedRef.current) {
        setSubmitting(false);
      }
    }
  };

  if (!ownedAttempt) {
    return (
      <PhoneSubPage onExit={exitPhoneFlow} title={tc("Verify Phone")}>
        <Text style={styles.title}>{tc("Verification Code")}</Text>
        <View style={styles.copyBlock}>
          <Text
            accessibilityRole="alert"
            style={[styles.body, styles.statusMessageError]}
          >
            {tc(EXPIRED_ATTEMPT_COPY)}
          </Text>
        </View>
        <View style={[styles.actionRow, styles.singleActionRow]}>
          <Pressable onPress={handleBackToPhone} style={styles.primaryAction}>
            <Text style={styles.primaryActionText}>{tc("Start again")}</Text>
          </Pressable>
        </View>
      </PhoneSubPage>
    );
  }

  return (
    <PhoneSubPage onExit={exitPhoneFlow} title={tc("Verify Phone")}>
      <Text style={styles.title}>{tc("Verification Code")}</Text>
      <View style={styles.copyBlock}>
        <Text style={styles.sectionTitle}>{tc("Enter the code we sent")}</Text>
        <Text style={styles.body}>
          {tc(OTP_DESTINATION_COPY).replace(
            "{phone}",
            ownedAttempt.maskedDestination,
          )}
        </Text>
      </View>
      <View style={styles.otpPanel}>
        <PhoneIcon
          color={colors.primaryDark}
          size={28}
          strokeWidth={typography.iconStrokeWidth}
        />
        <TextInput
          accessibilityLabel={tc("Verification Code")}
          autoComplete="one-time-code"
          keyboardType="number-pad"
          maxLength={6}
          onBlur={() => setInputFocused(false)}
          onChangeText={(value) => {
            setCode(value.replace(/\D/g, "").slice(0, 6));
            setErrorKind(null);
          }}
          onFocus={() => setInputFocused(true)}
          placeholder="000000"
          placeholderTextColor={colors.placeholder}
          style={[styles.otpInput, isInputFocused ? styles.inputFocused : null]}
          textContentType="oneTimeCode"
          value={code}
        />
      </View>
      {errorKind ? (
        <Text
          accessibilityRole="alert"
          style={[styles.body, styles.statusMessageError]}
        >
          {tc(OTP_FLOW_ERROR_COPY[errorKind])}
        </Text>
      ) : null}
      <View style={styles.actionRow}>
        <Pressable
          hitSlop={TAP_TARGET_HIT_SLOP}
          onPress={handleBackToPhone}
          style={styles.secondaryAction}
        >
          <Text style={styles.secondaryActionText}>{tc("Back")}</Text>
        </Pressable>
        <Pressable
          accessibilityState={{ disabled: !canSubmit }}
          disabled={isSubmitting}
          onPress={() => void handleConfirmCode()}
          style={[
            styles.primaryAction,
            !canSubmit ? styles.primaryActionDisabled : null,
          ]}
        >
          <Text
            style={[
              styles.primaryActionText,
              !canSubmit ? styles.primaryActionTextDisabled : null,
            ]}
          >
            {tc(isSubmitting ? "Linking..." : "Continue")}
          </Text>
        </Pressable>
      </View>
      <Text style={styles.resendText}>
        {tc("Didn't receive a code? Go back and request a new one.")}
      </Text>
      {stepUp.sheet}
    </PhoneSubPage>
  );
}

function PhoneSubPage({
  children,
  onExit,
  title,
}: {
  children: ReactNode;
  onExit?: () => void;
  title: string;
}) {
  const styles = useThemedStyles(createProfilePhoneScreenStyles);
  const { colors } = useTheme();
  const router = useRouter();
  return (
    <AccountPageShell activeRouteId="profile" showTitle={false} title={title}>
      <View style={styles.surface}>
        <Pressable
          accessibilityRole="link"
          hitSlop={TAP_TARGET_HIT_SLOP}
          onPress={() => {
            onExit?.();
            router.push("/profile/info");
          }}
          style={styles.topBar}
        >
          <ChevronLeftIcon
            color={colors.accent}
            size={26}
            strokeWidth={typography.iconStrokeWidth}
          />
          <Text style={styles.topBarTitle}>{title}</Text>
        </Pressable>
        <KeyboardAwareScreen contentContainerStyle={styles.content}>
          {children}
        </KeyboardAwareScreen>
      </View>
    </AccountPageShell>
  );
}

function createProfilePhoneScreenStyles(colors: ThemeColors) {
  return StyleSheet.create({
    surface: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: radii.lg,
      borderWidth: 1,
      boxShadow: shadows.cardCss,
      marginTop: 18,
      overflow: "hidden",
    },
    topBar: {
      alignItems: "center",
      borderBottomColor: colors.border,
      borderBottomWidth: 1,
      flexDirection: "row",
      gap: spacing.md,
      minHeight: 66,
      paddingHorizontal: spacing.md,
    },
    topBarTitle: {
      color: colors.accent,
      fontFamily: typography.family,
      fontSize: 28,
      fontWeight: "700",
    },
    content: {
      gap: spacing.md,
      padding: spacing.lg,
    },
    title: {
      color: pickThemed(colors, "#00B14F", colors.primary),
      fontFamily: typography.family,
      fontSize: 28,
      fontWeight: "800",
    },
    sectionTitle: sectionHeaderStyle(colors),
    body: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.body,
      lineHeight: 23,
    },
    copyBlock: {
      gap: spacing.xs,
    },
    stepLine: {
      backgroundColor: colors.border,
      height: 1,
    },
    gateCard: {
      backgroundColor: colors.primarySoft,
      borderColor: colors.border,
      borderRadius: radii.md,
      borderWidth: 1,
      gap: spacing.sm,
      padding: spacing.md,
    },
    gateAction: {
      alignItems: "center",
      alignSelf: "flex-start",
      backgroundColor: colors.primary,
      borderRadius: radii.chip,
      justifyContent: "center",
      minHeight: 44,
      paddingHorizontal: spacing.lg,
    },
    gateConfirmedCard: {
      backgroundColor: colors.primarySoft,
      borderColor: colors.primary,
      borderRadius: radii.md,
      borderWidth: 1,
      padding: spacing.md,
    },
    gateConfirmedText: {
      color: colors.primaryDark,
      fontFamily: typography.family,
      fontSize: typography.body,
      fontWeight: "700",
    },
    inputGroup: {
      gap: spacing.xs,
    },
    inputLabel: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.caption,
      fontWeight: "800",
      textTransform: "uppercase",
    },
    phoneInputRow: {
      gap: spacing.sm,
    },
    countrySelect: {
      backgroundColor: colors.card,
      borderColor: colors.controlLine,
      borderRadius: radii.md,
      borderWidth: 1,
      justifyContent: "center",
      minHeight: 52,
      paddingHorizontal: spacing.md,
    },
    countrySelectText: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.body,
      fontWeight: "700",
    },
    input: {
      backgroundColor: colors.card,
      borderColor: colors.controlLine,
      borderRadius: radii.md,
      borderWidth: 1,
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.label,
      minHeight: 52,
      // Web: kill the browser's default focus ring (the OS-accent-tinted UA outline that renders
      // orange); focus is conveyed by the brand-green border (inputFocused) instead.
      outlineColor: "transparent",
      outlineWidth: 0,
      paddingHorizontal: spacing.md,
    },
    inputFocused: {
      borderColor: colors.primary,
    },
    helper: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.caption,
    },
    helperError: {
      color: colors.danger,
      fontWeight: "800",
    },
    otpPanel: {
      alignItems: "center",
      backgroundColor: pickThemed(colors, "#F3FBF8", colors.primarySoft),
      borderColor: colors.border,
      borderRadius: radii.lg,
      borderWidth: 1,
      gap: spacing.md,
      padding: spacing.lg,
    },
    otpInput: {
      backgroundColor: colors.card,
      borderColor: colors.primary,
      borderRadius: radii.md,
      borderWidth: 1,
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 28,
      fontWeight: "700",
      letterSpacing: 4,
      minHeight: 58,
      // Web: kill the browser's default focus ring (the OS-accent-tinted UA outline that renders
      // orange); focus is conveyed by the brand-green border (inputFocused) instead.
      outlineColor: "transparent",
      outlineWidth: 0,
      paddingHorizontal: spacing.md,
      textAlign: "center",
      width: "100%",
    },
    actionRow: {
      alignItems: "center",
      borderTopColor: colors.border,
      borderTopWidth: 1,
      flexDirection: "row",
      justifyContent: "space-between",
      paddingTop: spacing.md,
    },
    singleActionRow: {
      justifyContent: "flex-end",
    },
    secondaryAction: {
      alignItems: "center",
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: radii.chip,
      borderWidth: 1,
      justifyContent: "center",
      minHeight: 44,
      paddingHorizontal: spacing.lg,
    },
    secondaryActionText: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.body,
      fontWeight: "800",
    },
    primaryAction: {
      alignItems: "center",
      backgroundColor: colors.primary,
      borderRadius: radii.chip,
      justifyContent: "center",
      minHeight: 44,
      paddingHorizontal: spacing.lg,
    },
    primaryActionDisabled: {
      backgroundColor: colors.disabledAction,
    },
    primaryActionText: {
      color: colors.onPrimary,
      fontFamily: typography.family,
      fontSize: typography.body,
      fontWeight: "700",
    },
    primaryActionTextDisabled: {
      color: colors.onDisabledAction,
    },
    resendText: {
      color: colors.danger,
      fontFamily: typography.family,
      fontSize: typography.caption,
      textAlign: "right",
    },
    statusMessageError: {
      color: colors.danger,
      fontWeight: "700",
    },
  });
}
