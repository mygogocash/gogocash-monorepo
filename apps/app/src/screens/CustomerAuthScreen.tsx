import { Link, useLocalSearchParams, useRouter } from "expo-router";
import {
  FIREBASE_NOT_CONFIGURED_CODE,
  isOtpCodeExpiredError,
  isOtpInvalidCodeError,
  nativeFirebaseAuthUnavailableContext,
  phoneAuthExceptionFingerprint,
  sendErrorCopy,
  toExpectedPhoneAuthOutcome,
  toSendErrorKind,
  type PhoneAuthOperationStep,
  type SendErrorKind,
} from "@mobile/auth/authSendErrorKind";
import { emailAuthErrorCopy, type EmailAuthErrorKind } from "@mobile/auth/emailAuthErrorKind";
import { isDesignMixOn } from "@mobile/design/designMix";
import {
  peekSignInHandoff,
  spendSignInHandoff,
} from "@mobile/screens/guide/resetLink/signInHandoff";
import { SignInGuide } from "@mobile/screens/guide/signin/SignInGuide";
import { completeFirebaseSocialRedirect } from "@mobile/auth/firebaseSocialAuth";
import {
  AGE_ATTESTATION_ROW_TEST_ID,
  LEGAL_CONSENT_ROW_TEST_ID,
  scrollBlockingConsentRowIntoView,
} from "@mobile/auth/consentFocus";
import {
  clearNativeReturnAutoStarted,
  markNativeReturnAutoStarted,
  readNativeReturnAutoStarted,
} from "@mobile/auth/nativeReturnOAuthGuard";
import {
  clearPendingFirebaseSocialRedirect,
  findPendingFirebaseSocialRedirect,
  readPendingFirebaseSocialRedirect,
} from "@mobile/auth/pendingFirebaseSocialRedirect";
import {
  trackCompleteRegistration,
  trackLoginFailed,
  trackSignupStarted,
} from "@mobile/analytics/events";
import { useRegion } from "@mobile/i18n/LocaleProvider";
import { useCopy } from "@mobile/i18n/useCopy";
import { Check, ChevronDown as ChevronDownIcon } from "@mobile/theme/icons";
import { Text, TextInput } from "@mobile/theme/AppText";
import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AccessibilityInfo,
  Animated,
  findNodeHandle,
  Image,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
  type ViewStyle,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Defs, LinearGradient, Path, Rect, Stop } from "react-native-svg";

import authHeroImage from "../../assets/auth-login-hero.png";
import logoMarkImage from "../../assets/nav/logo.png";
import { CustomerCookieConsentBanner } from "@mobile/components/CustomerCookieConsentBanner";
import { CustomerDesktopFooter } from "@mobile/components/CustomerDesktopFooter";
import { CustomerDesktopHeader } from "@mobile/components/CustomerDesktopHeader";
import { InviteCodeField } from "@mobile/components/InviteCodeField";
import { KeyboardAwareScreen } from "@mobile/components/KeyboardAwareScreen";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { ToastContext } from "@mobile/hooks/useToast";
import {
  lineAppLoginNoticeBody,
  lineAppLoginNoticeTitle,
  shouldShowLineAppLoginNotice,
} from "@mobile/account/lineAppSignInCompleteness";
import {
  authEmailNoticeMessages,
  authSendErrorMessages,
  toastErrorMessages,
} from "@mobile/i18n/toastMessages";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { toValidPhoneE164 } from "@mobile/auth/phoneE164";
import { maskEmailForDisplay } from "@mobile/auth/maskEmail";
import {
  canAttemptPhoneOtpSend,
  nextOtpSendCooldownSeconds,
  PASSWORD_RESET_COOLDOWN_SECONDS,
} from "@mobile/auth/otpSendCooldown";
import {
  secondsUntilDeadline,
  useDeadlineCountdown,
} from "@mobile/auth/useDeadlineCountdown";
import {
  clearPendingConsent,
  consumePendingAgeAttestation,
  consumePendingPrivacyAcceptance,
  peekPendingAgeAttestation,
  peekPendingPrivacyAcceptance,
  setPendingAgeAttestation,
  setPendingPrivacyAcceptance,
} from "@mobile/auth/pendingAgeAttestation";
import {
  consumePendingReferralId,
  peekPendingReferralId,
} from "@mobile/auth/pendingReferral";
import {
  AUTH_SOCIAL_TOAST_DURATION_MS,
  consumePendingLineAuthError,
  peekPendingLineAuthError,
  type PendingLineAuthError,
} from "@mobile/auth/pendingLineAuthError";
import {
  exchangeTelegramAuth,
  getTelegramBotId,
  isTelegramLoginConfigured,
  requestTelegramLogin,
} from "@mobile/auth/telegramLogin";
import { useFirebasePhoneRecaptcha } from "@mobile/auth/useFirebasePhoneRecaptcha";
import { reportReferralStep } from "@mobile/auth/referralStep";
import {
  beginMobileAuthIntent,
  buildDemoMobileSession,
  captureMobileAuthIntent,
  isMobileAuthIntentCurrent,
  persistMobileSession,
  runMobileAuthTransition,
  type MobileSession,
} from "@mobile/auth/session";
import { buildMockSession, isMockSignInEnabled } from "@mobile/auth/mockSignIn";
import { sanitizeCallbackPath } from "@mobile/auth/routeGuard";
import {
  isBrowserSocialProviderId,
} from "@mobile/auth/nativeSocialBrowserHandoff";
import { isNativeFacebookSignInEnabled } from "@mobile/auth/nativeFacebookAuth";
import { isNativeLineSignInEnabled } from "@mobile/auth/nativeLineAuth";
import type { PlatformProviderAvailability } from "@gogocash/contracts";
import {
  fetchAuthProviderAvailability,
  resolveAvailabilityPlatform,
} from "@mobile/auth/authProviderAvailability";
import { useNativeAppleSignInAvailable } from "@mobile/auth/useNativeAppleSignInAvailable";
import { useNativeFirebaseAuthAvailable } from "@mobile/auth/useNativeFirebaseAuthAvailable";
import { resolveAuthSocialProviders } from "@mobile/api/backendIntegrationScope";
import { getUiFlag } from "@mobile/analytics/uiFlags";
import {
  forgetRememberedSignIn,
  rememberSignIn,
  useRememberedSignIn,
} from "@mobile/auth/rememberedSignIn";
import {
  SIGNIN_B1_FLAG_DEFAULT,
  SIGNIN_B1_FLAG_KEY,
  SIGNIN_B1_FLAG_VARIANTS,
  orderSignInProviders,
} from "@mobile/screens/guide/signin/signInB1";
import {
  isMiniPayRuntime,
  signInWithMiniPaySiwe,
} from "@mobile/auth/minipaySiwe";
import { CustomerMobileBottomNav } from "@mobile/components/CustomerMobileBottomNav";
import { bottomNavScrollProps } from "@mobile/components/bottomNavScrollCollapse";
import { resolveDefaultPostLoginPath } from "@mobile/account/myCashbackSurfaces";
import { noteSignInLanding } from "@mobile/screens/v2/auth/youreInLatch";
import { getMobileEnv } from "@mobile/config/env";
import type { PhoneOtpConfirmation } from "@mobile/auth/firebasePhoneAuth";
import {
  getDesktopShellHorizontalPadding,
  getDeviceClass,
  getTabletContentFrame,
  mobileShellLayout,
  webAccountSettingsPage,
  webAuthPage,
} from "@mobile/design/webDesignParity";
import { motion } from "@mobile/theme/motion";

// Custom-scheme callbacks cannot authenticate the initiating app. Keep the
// browser-to-native handoff dark until GoGoCash has verified Universal/App
// Links or device-attested initiation; native providers use their SDK paths.
const NATIVE_BROWSER_AUTH_HANDOFF_ENABLED = false;

/**
 * Height of every primary mobile control — country dropdown, dial-code box,
 * phone input and the primary CTA.
 *
 * 44 is the minimum tap target in Apple's HIG and WCAG 2.5.8. The owner briefly
 * set this to 40 on 2026-08-05 and reversed it the same day once the trade-off
 * was clear, so 44 is now the floor for every interactive control — never lower
 * this to gain visual compactness.
 */
const CONTROL_HEIGHT = 44;
// Brand mark size in the full-width "Continue with X" rows: sits with the 15px
// label the way Google's sign-in button pairs its logo with 14–15px text.
const SOCIAL_ROW_ICON_SIZE = 20;
import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, typography } from "@mobile/theme/tokens";
import { useRuntimeLegalRevision } from "@mobile/legal/useRuntimeLegalDocument";
import { getRegistrationTermsEvidence } from "@mobile/legal/registrationTermsEvidence";
import { useSecureWindow } from "../../modules/secure-window/useSecureWindow";

// Premium polish for the consent checkbox checked state (web-only transform smoothing).
const webConsentCheckboxMotionStyle = {
  transitionDuration: motion.cssTransition.duration,
  transitionProperty: "transform, opacity",
  transitionTimingFunction: motion.cssTransition.timingFunction,
} as unknown as ViewStyle;

// Static elevation when checked — not CSS-transitioned (compositor-safe).
const webConsentCheckboxGlowStyle = {
  boxShadow: "0 4px 12px rgba(0, 204, 153, 0.45)",
} as unknown as ViewStyle;

const webConsentCheckboxFocusStyle = {
  boxShadow: "0 0 0 4px rgba(0, 204, 153, 0.28)",
} as unknown as ViewStyle;

// Premium OTP cell motion (web-only transform smoothing; native shows states instantly).
const webOtpBoxMotionStyle = {
  transitionDuration: motion.cssTransition.duration,
  transitionProperty: "transform, opacity",
  transitionTimingFunction: motion.cssTransition.timingFunction,
} as unknown as ViewStyle;

// Static focus ring when active — not CSS-transitioned (compositor-safe).
const webOtpBoxActiveGlowStyle = {
  boxShadow: "0 0 0 4px rgba(86, 212, 170, 0.18), 0 6px 16px rgba(0, 204, 153, 0.18)",
} as unknown as ViewStyle;

// Faint resting elevation so the social provider cards feel like they float.
const webSocialButtonRestStyle = {
  boxShadow: "0 1px 2px rgba(16, 24, 40, 0.05)",
} as unknown as ViewStyle;

const authDesktopPageHorizontalPadding = 56;
const otpResendDurationSeconds = 59;

// Floating country dropdown — soft elevation so the menu reads as an overlay above the form.
const webCountryMenuShadowStyle = {
  boxShadow: "0 16px 40px rgba(16, 24, 40, 0.18)",
} as unknown as ViewStyle;

type AuthPhase = "phone" | "otp" | "email";
type FirebaseExchangeFailureKind =
  | "account-disabled"
  | "identity-verification"
  | "service-unavailable"
  | "unknown";
type OtpFailureKind =
  | "code"
  | "code-expired"
  | "link-required"
  | "sign-in-stale"
  | "system"
  | FirebaseExchangeFailureKind;
type SocialProvider = (typeof webAuthPage.socialProviders)[number];
type AuthCountry = (typeof webAuthPage.countries)[number];
type PhoneOtpAttemptSnapshot = {
  countryCode: AuthCountry["code"];
  maskedDestination: string;
  phoneE164: string;
};
type PhoneOtpAttempt = PhoneOtpAttemptSnapshot & {
  confirmation: PhoneOtpConfirmation | null;
};

function socialProviderLabel(providerId: string): string {
  switch (providerId) {
    case "google":
      return "Google";
    case "facebook":
      return "Facebook";
    case "apple":
      return "Apple";
    case "microsoft":
      return "Microsoft";
    case "x":
      return "X";
    case "line":
      return "LINE";
    case "telegram":
      return "Telegram";
    default:
      return "this provider";
  }
}

/**
 * #4430: the API refuses a social sign-in whose Firebase login another
 * GoGoCash account already holds with EMAIL_LINK_REQUIRED, which the exchange
 * maps to "phone-link-required". That kind's own copy is about a phone
 * number, so a social sign-in says what happened and what to do instead.
 * Google and Facebook can be linked from Profile; other providers cannot.
 */
function socialLoginHeldCopy(providerId: string): string {
  switch (providerId) {
    case "google":
      return "This Google account is already used by a GoGoCash account. Sign in with your original method, then link Google from Profile.";
    case "facebook":
      return "This Facebook account is already used by a GoGoCash account. Sign in with your original method, then link Facebook from Profile.";
    default:
      return "This sign-in is already used by a GoGoCash account. Sign in with your original method.";
  }
}

function formatOtpCountdown(totalSeconds: number) {
  const clampedSeconds = Math.max(0, totalSeconds);
  const minutes = Math.floor(clampedSeconds / 60);
  const seconds = clampedSeconds % 60;

  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function getOtpFailureCopy(failure: OtpFailureKind): string {
  switch (failure) {
    case "code":
      return webAuthPage.otp.errorAria;
    case "code-expired":
      return webAuthPage.otp.expiredAria;
    case "link-required":
      return authSendErrorMessages.unlinkedPhone;
    case "sign-in-stale":
      // #2816: the API's PHONE_SIGN_IN_STALE. Resend is unlocked with it.
      return "Your phone sign-in has expired. Request a new code and try again.";
    case "account-disabled":
      return "This account is disabled. Contact support.";
    case "identity-verification":
      return "We couldn't verify this sign-in. Please sign in again.";
    case "service-unavailable":
      // Matches the `mobileAuthSignInUnavailable` catalog value verbatim; `tc()`
      // is a reverse lookup on the English string, so a near-miss falls back to
      // English inside a Thai screen.
      return "Sign-in is temporarily unavailable. Please try again later.";
    case "unknown":
      return "We couldn't finish signing you in. Please try again.";
    default:
      return toastErrorMessages.signInFailed;
  }
}

function createPhoneOtpAttemptSnapshot(
  country: AuthCountry,
  phoneDigits: string,
  phoneE164: string,
): PhoneOtpAttemptSnapshot {
  const maskedDestination = phoneDigits.length <= 4
    ? `${country.dialCode} ${phoneDigits}`
    : `${country.dialCode} ${"*".repeat(
        Math.max(2, phoneDigits.length - 4)
      )}${phoneDigits.slice(-4)}`;

  return {
    countryCode: country.code,
    maskedDestination: phoneDigits ? maskedDestination : country.dialCode,
    phoneE164,
  };
}

export function CustomerAuthScreen({
  callbackUrl,
  inTabs = false,
  mode,
}: {
  /** Where to land after sign-in when this screen is mounted outside /login (overrides the URL param). */
  callbackUrl?: string;
  /** Mounted inside (tabs), under the dock: leave room for it. */
  inTabs?: boolean;
  mode: "login" | "register";
}) {
  // Sign-in and phone one-time code entry: Android window protection
  // (obscured touches, overlays) while this route is focused.
  useSecureWindow();
  const styles = useThemedStyles(createAuthScreenStyles);
  // Launch market for NEW accounts: the region the user sees (picked or
  // geo-detected), not the phone dial-code dropdown below.
  const { region: marketRegion } = useRegion();
  // Sign-in B1 (LINE first in Thailand, Welcome back): one PostHog UI flag,
  // off by default, read once per mount so nothing moves under the member
  // (see signInB1.ts).
  const [signInB1On] = useState(
    () =>
      getUiFlag(
        SIGNIN_B1_FLAG_KEY,
        SIGNIN_B1_FLAG_DEFAULT,
        SIGNIN_B1_FLAG_VARIANTS,
      ) === "on",
  );
  const rememberedSignIn = useRememberedSignIn(signInB1On);
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const termsRevision = useRuntimeLegalRevision("terms-of-service").revision;
  const registrationTermsEvidence = getRegistrationTermsEvidence(termsRevision);
  const signupStartedAtRef = useRef<number | null>(null);
  const signupStartedKeyRef = useRef<string | null>(null);
  const loginAttemptRef = useRef(0);
  const {
    callbackUrl: callbackUrlParam,
    codeChallenge: codeChallengeParam,
    nativeReturn: nativeReturnParam,
    nativeState: nativeStateParam,
    provider: providerParam,
  } = useLocalSearchParams<{
    callbackUrl?: string | string[];
    codeChallenge?: string | string[];
    nativeReturn?: string | string[];
    nativeState?: string | string[];
    provider?: string | string[];
  }>();
  const postLoginPathForSession = (session: MobileSession) => {
    const isNewUser = session.is_new_user === true;
    const path = resolvePostLoginPath(callbackUrl ?? callbackUrlParam, isNewUser);
    // Local design mix: a sign-in that just created the account and lands on
    // the new-member page (/welcome) sets the one-shot latch the page spends.
    // With the piece off nothing lands there and the latch is never written.
    if (isDesignMixOn("guideNewMember")) {
      noteSignInLanding(path, isNewUser);
    }
    return path;
  };
  const nativeState = useMemo(
    () => normalizeSearchParam(nativeStateParam),
    [nativeStateParam],
  );
  const nativeCodeChallenge = useMemo(
    () => normalizeSearchParam(codeChallengeParam),
    [codeChallengeParam],
  );
  const nativeReturnRequested = useMemo(
    () =>
      NATIVE_BROWSER_AUTH_HANDOFF_ENABLED &&
      normalizeSearchParam(nativeReturnParam) === "1" &&
      /^[0-9a-f]{32}$/i.test(nativeState) &&
      /^[A-Za-z0-9_-]{43}$/.test(nativeCodeChallenge),
    [nativeCodeChallenge, nativeReturnParam, nativeState],
  );
  const requestedSocialProviderId = useMemo(
    () => normalizeSearchParam(providerParam),
    [providerParam],
  );
  const nativeReturnAutoStartedRef = useRef(false);
  // #990 — resume Firebase `signInWithRedirect` once on /login mount.
  const firebaseRedirectResumeRef = useRef(false);
  const toastCtx = useContext(ToastContext);
  const { width } = useWindowDimensions();
  // A1 — when reduce-motion is on, the screen-local Animated timelines (consent
  // checkmark, country menu) snap to their end state instantly (duration 0) instead
  // of easing. MotionPressable already handles its own press-feedback reduction.
  const reducedMotion = useReducedMotion();
  // Design mix: the reset-link page hands an address over (memory only).
  // Peeked for the first state, spent once in the effect after the reset send.
  const [arrivedWith] = useState(peekSignInHandoff);
  const arrivedWithRef = useRef(arrivedWith);
  const [authPhase, setAuthPhase] = useState<AuthPhase>(arrivedWith ? "email" : "phone");
  const [otpFailure, setOtpFailure] = useState<OtpFailureKind | null>(null);
  const [sendError, setSendError] = useState<SendErrorKind | null>(null);
  // Countdowns are stored as absolute deadlines, not remaining-second counters —
  // see useDeadlineCountdown for why a tick counter drifts across the trip to the
  // SMS app.
  const [sendCooldownUntil, setSendCooldownUntil] = useState<number | null>(null);
  const [otpSendBusy, setOtpSendBusy] = useState(false);
  const [otpSubmitBusy, setOtpSubmitBusy] = useState(false);
  const [emailInput, setEmailInput] = useState(arrivedWith?.email ?? "");
  const [passwordInput, setPasswordInput] = useState("");
  /**
   * `reset` is a third surface, not a flag on sign-in.
   *
   * Asking for the password and the reset address on the same screen is what
   * produced the dead end this replaces: "Forgot password?" answered a stuck
   * member with a toast telling them to go fill in a field first. Reset now asks
   * one question — the address — and nothing else is on screen to answer.
   */
  const [emailMode, setEmailMode] = useState<"signin" | "signup" | "reset">(
    arrivedWith?.then === "newLink" ? "reset" : "signin",
  );
  const [emailError, setEmailError] = useState<EmailAuthErrorKind | null>(null);
  const [emailBusy, setEmailBusy] = useState(false);
  // #1865 — reset confirmation is a panel, not a 2.5s toast: the member leaves
  // for their mail app and comes back, and the toast is long gone by then. Holds
  // the MASKED form of the address they typed themselves, so the rendered
  // response stays byte-identical for registered and unregistered emails.
  const [resetSentMask, setResetSentMask] = useState<string | null>(null);
  const [resetCooldownUntil, setResetCooldownUntil] = useState<number | null>(null);
  const [otpInput, setOtpInput] = useState("");
  const [resendUnlocksAt, setResendUnlocksAt] = useState<number | null>(
    () => Date.now() + otpResendDurationSeconds * 1000,
  );
  const resendSecondsRemaining = useDeadlineCountdown(resendUnlocksAt);
  const sendCooldownSeconds = useDeadlineCountdown(sendCooldownUntil);
  const resetCooldownSeconds = useDeadlineCountdown(resetCooldownUntil);
  const [phoneLocal, setPhoneLocal] = useState("");
  const [phoneFocused, setPhoneFocused] = useState(false);
  const [legalConsentFocused, setLegalConsentFocused] = useState(false);
  const [privacyAccepted, setPrivacyAccepted] = useState(() =>
    mode === "register" || mode === "login"
      ? peekPendingPrivacyAcceptance()
      : false,
  );
  const [ageAttested, setAgeAttested] = useState(() =>
    mode === "register" || mode === "login"
      ? peekPendingAgeAttestation()
      : false,
  );
  // #1477 — set when a social tap is refused for missing consent. Drives the red
  // row border + prompt. Per-row error is DERIVED from this plus the row's own
  // checkbox, so ticking a box clears its highlight without an extra effect.
  const [consentErrorVisible, setConsentErrorVisible] = useState(false);
  // Sticky LINE/social failure from /auth/line-callback (#1053) — outlasts toast.
  const [providerError, setProviderError] = useState<PendingLineAuthError | null>(
    () => (mode === "login" ? peekPendingLineAuthError() : null),
  );

  // Hydrate attestation after OAuth full-page return (Firebase redirect / LINE).
  useEffect(() => {
    if (
      (mode === "register" || mode === "login") &&
      peekPendingAgeAttestation()
    ) {
      setAgeAttested(true);
    }
    if (
      (mode === "register" || mode === "login") &&
      peekPendingPrivacyAcceptance()
    ) {
      setPrivacyAccepted(true);
    }
  }, [mode]);

  // Consume parked LINE callback failure once login has painted the banner.
  useEffect(() => {
    if (mode !== "login") {
      return;
    }
    const parked = consumePendingLineAuthError();
    if (parked) {
      setProviderError(parked);
    }
  }, [mode]);
  const [selectedCountry, setSelectedCountry] = useState<AuthCountry>(webAuthPage.countries[0]);
  const [countryMenuOpen, setCountryMenuOpen] = useState(false);
  const [socialBusyProviderId, setSocialBusyProviderId] = useState<string | null>(null);
  const countryWrapRef = useRef<View>(null);
  // #1477 — native has no DOM anchor, so the blocked-tap scroll measures the
  // consent block against the page ScrollView (same shape as CustomerHomeScreen's
  // top-brands focus).
  const pageScrollRef = useRef<ScrollView>(null);
  const privacyRowRef = useRef<View>(null);
  // Live (backend-mode) phone auth: the SDK confirmation handle is a live,
  // non-serializable object — held in a ref between OTP send and confirm.
  const liveAuth = getMobileEnv().accountDataSource === "backend";
  const { sendPhoneOtpWithRecaptcha, recaptchaModal } = useFirebasePhoneRecaptcha();
  const [activePhoneOtpSnapshot, setActivePhoneOtpSnapshot] =
    useState<PhoneOtpAttemptSnapshot | null>(null);
  const activePhoneOtpAttemptRef = useRef<PhoneOtpAttempt | null>(null);
  const authOperationInFlightRef = useRef(false);
  const otpSendInFlightRef = useRef(false);

  const otpSubmitInFlightRef = useRef(false);
  // Once Firebase accepts the OTP, downstream retries must resume at the
  // exchange/persist step instead of consuming another SMS + reCAPTCHA check.
  // These credentials stay in memory only and are cleared for every fresh SMS.
  const verifiedIdTokenRef = useRef<string | null>(null);
  const pendingSessionRef = useRef<MobileSession | null>(null);

  const emitSignupStarted = (authProvider: string, source: string) => {
    const key = `${authProvider}:${source}`;
    if (signupStartedKeyRef.current === key) {
      return;
    }
    signupStartedKeyRef.current = key;
    if (signupStartedAtRef.current === null) {
      signupStartedAtRef.current = Date.now();
    }
    trackSignupStarted(null, { authProvider, source });
  };

  const emitLoginFailed = (authProvider: string, failureReason: string) => {
    loginAttemptRef.current += 1;
    trackLoginFailed(null, {
      authProvider,
      failureReason,
      attemptNumber: loginAttemptRef.current,
    });
  };

  // Register route entry — phone is the default start provider.
  useEffect(() => {
    if (mode === "register") {
      emitSignupStarted("phone", "register");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per register mount
  }, [mode]);

  const consentCheckProgress = useMemo(() => new Animated.Value(0), []);
  const ageCheckProgress = useMemo(() => new Animated.Value(0), []);
  useEffect(() => {
    Animated.timing(consentCheckProgress, {
      duration: reducedMotion
        ? 0
        : privacyAccepted
          ? motion.duration.base
          : motion.duration.fast,
      easing: privacyAccepted ? motion.easing.spring : motion.easing.in,
      toValue: privacyAccepted ? 1 : 0,
      useNativeDriver: motion.useNativeDriver,
    }).start();
  }, [consentCheckProgress, privacyAccepted, reducedMotion]);
  useEffect(() => {
    Animated.timing(ageCheckProgress, {
      duration: reducedMotion
        ? 0
        : ageAttested
          ? motion.duration.base
          : motion.duration.fast,
      easing: ageAttested ? motion.easing.spring : motion.easing.in,
      toValue: ageAttested ? 1 : 0,
      useNativeDriver: motion.useNativeDriver,
    }).start();
  }, [ageAttested, ageCheckProgress, reducedMotion]);
  const consentCheckmarkMotion = {
    opacity: consentCheckProgress,
    transform: [
      { scale: consentCheckProgress.interpolate({ inputRange: [0, 1], outputRange: [0.4, 1] }) },
    ],
  };
  const ageCheckmarkMotion = {
    opacity: ageCheckProgress,
    transform: [
      { scale: ageCheckProgress.interpolate({ inputRange: [0, 1], outputRange: [0.4, 1] }) },
    ],
  };
  // Premium country dropdown: one progress value rotates the caret AND fades/slides/settles the
  // menu, so the trigger and panel can never desync. Spring easing on open gives a subtle bounce.
  const countryMenuProgress = useMemo(() => new Animated.Value(0), []);
  useEffect(() => {
    Animated.timing(countryMenuProgress, {
      duration: reducedMotion
        ? 0
        : countryMenuOpen
          ? motion.duration.base
          : motion.duration.fast,
      easing: countryMenuOpen ? motion.easing.spring : motion.easing.in,
      toValue: countryMenuOpen ? 1 : 0,
      useNativeDriver: motion.useNativeDriver,
    }).start();
  }, [countryMenuOpen, countryMenuProgress, reducedMotion]);
  const countryCaretRotate = countryMenuProgress.interpolate({
    inputRange: [0, 1],
    outputRange: ["0deg", "180deg"],
  });
  const countryMenuMotion = {
    opacity: countryMenuProgress,
    transform: [
      { translateY: countryMenuProgress.interpolate({ inputRange: [0, 1], outputRange: [-8, 0] }) },
      { scale: countryMenuProgress.interpolate({ inputRange: [0, 1], outputRange: [0.97, 1] }) },
    ],
  };
  // Dismiss the country menu on outside-click or Escape. These are web-only document listeners
  // (the app runs on Expo web); native relies on the trigger toggle + select-to-close. The
  // pointerdown is captured so an outside click closes the menu before it lands on a field.
  useEffect(() => {
    if (Platform.OS !== "web" || !countryMenuOpen) {
      return undefined;
    }
    const onPointerDown = (event: Event) => {
      const node = countryWrapRef.current as unknown as HTMLElement | null;
      if (node && event.target instanceof Node && !node.contains(event.target)) {
        setCountryMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setCountryMenuOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [countryMenuOpen]);
  const deviceClass = getDeviceClass(width);
  const isMobileShell = deviceClass === "mobile";
  const isTabletShell = deviceClass === "tablet";
  const isDesktopShell = deviceClass === "desktop";
  const isWideDesktop = isDesktopShell && width >= 1280;
  const tabletFrame = isTabletShell ? getTabletContentFrame(width) : null;
  const usesMobileFormLayout = isMobileShell;
  const usesFullWidthPrimaryAction = isMobileShell || isTabletShell;
  const usesDesktopSocialLayout = isTabletShell || isDesktopShell;
  // Match the auth content to the header's content box (row max width minus the same gutters) so
  // the hero/form never extend past the navbar's logo and actions.
  const desktopContentWidth =
    mobileShellLayout.desktopContentMaxWidth - 2 * getDesktopShellHorizontalPadding(width);
  // i18n: all auth copy resolves through useCopy — a reverse-lookup into the reused web ICU catalogs
  // that falls back to the webDesignParity English when no catalog key matches the string.
  const tc = useCopy();
  const env = useMemo(() => getMobileEnv(), []);
  const platform = Platform.OS;
  const minipayRuntime = platform === "web" && isMiniPayRuntime();
  const nativeFacebookEnabled = platform !== "web" && isNativeFacebookSignInEnabled();
  const nativeLineEnabled = isNativeLineSignInEnabled();
  // #1782 — the env client IDs prove the app is CONFIGURED for native Google;
  // they say nothing about whether this binary can reach RNFB, which is where the
  // credential is actually minted. Without the availability probe the button
  // rendered on a binary that could not honour it, and the member found out only
  // after completing the Google account picker.
  const nativeFirebaseAuthAvailable = useNativeFirebaseAuthAvailable();
  const nativeGoogleEnabled = Boolean(
    platform !== "web" &&
    nativeFirebaseAuthAvailable &&
    process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID?.trim() &&
    (platform !== "ios" || process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID?.trim()),
  );
  // Sign in with Apple needs no client id — Firebase validates the identity token
  // against the bundle id — so unlike Google there is nothing to configure and the
  // only question is whether the device can honour it.
  const nativeAppleEnabled = useNativeAppleSignInAvailable();

  /*
   * The admin-controlled matrix (#1823 slice 2).
   *
   * Starts undefined and stays undefined until a trusted answer arrives, so the
   * first render — and every failed, slow, or malformed fetch — shows exactly the
   * compiled provider set this build has always shown. The matrix can only ever
   * remove buttons from that set, never add one, which is what stops a remote
   * value surfacing a provider the binary cannot honour.
   */
  const [remoteAvailability, setRemoteAvailability] = useState<
    PlatformProviderAvailability | undefined
  >(undefined);
  const availabilityPlatform = useMemo(
    () => resolveAvailabilityPlatform(platform, { miniAppRuntime: minipayRuntime }),
    [minipayRuntime, platform],
  );
  useEffect(() => {
    if (!availabilityPlatform) {
      return;
    }
    let cancelled = false;
    void fetchAuthProviderAvailability(env.apiUrl, fetch, marketRegion).then((matrix) => {
      // A resolved screen must not be mutated by a request from a previous one.
      if (cancelled || !matrix) {
        return;
      }
      setRemoteAvailability(matrix[availabilityPlatform]);
    });
    return () => {
      cancelled = true;
    };
  }, [availabilityPlatform, env.apiUrl]);

  const authSocialProviders = useMemo(
    () =>
      resolveAuthSocialProviders(webAuthPage.socialProviders, env.accountDataSource, {
        minipayRuntime,
        nativeAppleEnabled,
        nativeFacebookEnabled,
        nativeGoogleEnabled,
        nativeLineEnabled,
        platform,
        remoteAvailability,
      }),
    [
      env.accountDataSource,
      minipayRuntime,
      nativeAppleEnabled,
      nativeFacebookEnabled,
      nativeGoogleEnabled,
      nativeLineEnabled,
      platform,
      remoteAvailability,
    ],
  );
  // A single provider stretched across the grid reads as a wide tile with a small
  // centred label, so the solo case borrows the row variant instead: icon left,
  // "Continue with X", full width and CONTROL_HEIGHT like the Sign in button
  // above it. Derived from the RESOLVED list, not a hardcoded platform check, so
  // re-enabling a provider in the registry restores the grid with no edit here.
  const usesSoloSocialRow = authSocialProviders.length === 1;
  // B1: LINE first when the member shops in Thailand (the guide only).
  const guideSocialProviders = useMemo(
    () =>
      signInB1On
        ? orderSignInProviders(authSocialProviders, marketRegion)
        : authSocialProviders,
    [authSocialProviders, marketRegion, signInB1On],
  );
  const title = tc(webAuthPage.titleByMode[mode]);
  const phoneDigits = phoneLocal.replace(/\D/g, "");
  const phoneE164 = toValidPhoneE164(selectedCountry.code, phoneDigits);
  const showLocalPhoneValidationError =
    phoneDigits.length > 0 && !phoneFocused && phoneE164 === null;
  const phoneOtpOperationBusy = otpSendBusy || otpSubmitBusy;
  const authOperationBusy =
    phoneOtpOperationBusy || emailBusy || socialBusyProviderId !== null;
  // Terms §3.1 — Thai majority attestation for new accounts.
  // /login is the create-account surface (register CTA disabled for launch):
  // phone + social (Google/Facebook/LINE/Telegram) all mint accounts here.
  // Linking a second method later is Profile-side — do not block signup.
  // Email password sign-in keeps the existing-user path (age only for signup).
  const isCreateAccountSurface = mode === "login" || mode === "register";
  const blockCreateAccountIfPlayAgeRequires = useCallback(async (): Promise<boolean> => {
    if (!isCreateAccountSurface) {
      return false;
    }
    const { checkPlayAgeAdmission, presentPlayAgeAdmission } = await import(
      "@mobile/auth/playAgeSignals"
    );
    const presentation = presentPlayAgeAdmission(await checkPlayAgeAdmission());
    if (!presentation.blocked || !presentation.copy) {
      return false;
    }
    const spoken = tc(presentation.copy);
    toastCtx?.show(spoken, {
      durationMs: AUTH_SOCIAL_TOAST_DURATION_MS,
      variant: "error",
    });
    AccessibilityInfo.announceForAccessibility(spoken);
    playHaptic("saveFailed");
    if (presentation.playStoreUrl) {
      await Linking.openURL(presentation.playStoreUrl).catch(() => undefined);
    }
    return true;
  }, [isCreateAccountSurface, tc, toastCtx]);
  const requiresAgeAttestation =
    mode === "register" ||
    emailMode === "signup" ||
    (mode === "login" && authPhase === "phone");
  const ageGateSatisfied = !requiresAgeAttestation || ageAttested;
  // #1477 — social sign-in mints accounts on every create-account surface, so it is
  // gated on the raw `ageAttested` (NOT `ageGateSatisfied`, which is relaxed for
  // existing-user email sign-in).
  const socialConsentMissing =
    isCreateAccountSurface && (!ageAttested || !privacyAccepted);
  /*
   * Owner call 2026-08-06 — the consent gate becomes PREVENTIVE: a consent-blocked
   * social button is now truly inert rather than tappable-and-explaining.
   *
   * #1477 refused to dim it, correctly: an INTERACTIVE control loses WCAG's
   * inactive-component exemption, and colors.muted on card is only 4.00:1 before
   * any dimming. Making the control genuinely inactive changes that maths rather
   * than ignoring it — an inert control IS exempt, so the 0.55 dim is legitimate
   * here. The reason is carried by the hint under the consent rows and by
   * accessibilityState.disabled, not by the user discovering it through failure.
   *
   * #1477's refusal path is deliberately KEPT as a second line of defence for any
   * route that reaches sign-in without passing this gate.
   */
  const socialGateBlocks = socialConsentMissing;
  /*
   * The phone path mints an account too, so it takes the same gate. Kept separate
   * from socialGateBlocks on purpose: the email surfaces deliberately require less
   * (age is relaxed for an existing user), and one shared flag would newly dead-end
   * their Sign in button — the regression the ageGateSatisfied comment warns about.
   */
  // RENDER-ONLY widening of the age row. On the email sign-in phase the row is
  // hidden, yet social is still gated on it — a blocked tap there would otherwise
  // point at a row that does not exist, leaving the user no way to unblock. This
  // must never feed `ageGateSatisfied`, or an existing user who tapped a social
  // button would find their email Sign in button newly dead.
  /*
   * Was gated on `consentErrorVisible`, i.e. only revealed AFTER a refused tap.
   * Once the gate is preventive there is no refused tap, so on the email phase the
   * social buttons would sit disabled while the very checkbox that unblocks them
   * stayed hidden — a dead end with no way out.
   *
   * Now it appears whenever the social gate is actually blocking on age. Still
   * RENDER-ONLY: it must never feed `ageGateSatisfied`, or an existing user
   * signing in with email would find their Sign in button newly dead.
   */
  const showsAgeAttestationRow =
    requiresAgeAttestation || (socialGateBlocks && !ageAttested);
  const privacyConsentError = consentErrorVisible && !privacyAccepted;
  const ageConsentError =
    consentErrorVisible && showsAgeAttestationRow && !ageAttested;
  const consentPromptVisible = consentErrorVisible && socialConsentMissing;
  // One string drives the rendered prompt, the native screen-reader announcement,
  // and the button's hint. Deliberately NOT spatial ("above" means nothing to a
  // non-visual user); which row is missing is carried by the red border and by
  // each row's own hint.
  const consentPromptMessage = tc(
    "Please accept the required terms to continue",
  );
  /*
   * Owner call 2026-08-12 — the gate is INTERACTIVE again (#1477 pattern).
   * A consent-blocked tap stays reachable so it can refuse loudly: red borders
   * on both consent rows, the prompt in red, an a11y announcement, and a scroll
   * to the blocking row. The tap never reaches the provider (Terms §3.1).
   */
  const consentBlockedHint = socialConsentMissing
    ? consentPromptMessage
    : undefined;
  const consentRowAccessibilityHint = isCreateAccountSurface
    ? tc("Required to sign in")
    : undefined;
  const canSubmitPhone =
    !authOperationBusy &&
    canAttemptPhoneOtpSend({
      ageAttested,
      cooldownSecondsRemaining: sendCooldownSeconds,
      phoneIsValid: Boolean(phoneE164),
      privacyAccepted,
    });
  // Design mix sign-in: Continue lights up on a valid number alone; consent is
  // asked by the sheet on the tap (handlePhoneSubmit itself still refuses without it).
  const canSubmitPhoneBeforeAgreement =
    !authOperationBusy &&
    canAttemptPhoneOtpSend({
      ageAttested: true,
      cooldownSecondsRemaining: sendCooldownSeconds,
      phoneIsValid: Boolean(phoneE164),
      privacyAccepted: true,
    });
  const canResendOtp =
    resendSecondsRemaining <= 0 &&
    sendCooldownSeconds <= 0 &&
    !authOperationBusy;
  const canSubmitOtp = !authOperationBusy;
  const dividerText = usesMobileFormLayout
    ? webAuthPage.mobileSocialDividerByMode[mode]
    : webAuthPage.socialDividerByMode[mode];
  const resendCountdownLabel = formatOtpCountdown(resendSecondsRemaining);
  const sendCooldownLabel = formatOtpCountdown(sendCooldownSeconds);
  const resetCooldownLabel = formatOtpCountdown(resetCooldownSeconds);
  const canRequestPasswordReset = !authOperationBusy && resetCooldownSeconds <= 0;
  const maskedPhone = activePhoneOtpSnapshot?.maskedDestination ?? selectedCountry.dialCode;

  const isAuthOperationInFlight = () => authOperationInFlightRef.current;

  const startResendCountdown = () => {
    setResendUnlocksAt(Date.now() + otpResendDurationSeconds * 1000);
  };

  // An expired code is not a rate limit: the remedy the error names is Resend, so
  // unlock it immediately instead of leaving the member staring at a countdown
  // they cannot skip. A latched provider cooldown still wins via canResendOtp.
  const unlockResendNow = () => {
    setResendUnlocksAt(null);
  };

  const latchSendCooldown = (kind: SendErrorKind) => {
    setSendCooldownUntil((current) => {
      const now = Date.now();
      const nextSeconds = nextOtpSendCooldownSeconds(
        kind,
        secondsUntilDeadline(current, now),
      );
      return nextSeconds > 0 ? now + nextSeconds * 1000 : null;
    });
  };

  const installPhoneOtpAttempt = (attempt: PhoneOtpAttempt) => {
    activePhoneOtpAttemptRef.current = attempt;
    setActivePhoneOtpSnapshot({
      countryCode: attempt.countryCode,
      maskedDestination: attempt.maskedDestination,
      phoneE164: attempt.phoneE164,
    });
  };

  const clearPhoneOtpAttempt = () => {
    activePhoneOtpAttemptRef.current = null;
    setActivePhoneOtpSnapshot(null);
  };

  const handlePhoneChange = (nextValue: string) => {
    if (isAuthOperationInFlight()) {
      return;
    }
    setSendError(null);
    setPhoneLocal(nextValue.replace(/\D/g, "").slice(0, 15));
  };

  const handleCountryMenuToggle = () => {
    if (isAuthOperationInFlight()) {
      return;
    }
    setCountryMenuOpen((open) => !open);
  };

  const handleCountrySelect = (country: AuthCountry) => {
    if (isAuthOperationInFlight()) {
      return;
    }
    setSelectedCountry(country);
    setCountryMenuOpen(false);
  };

  const handleOpenEmailAuth = () => {
    if (isAuthOperationInFlight()) {
      return;
    }
    setEmailError(null);
    setAuthPhase("email");
    if (mode === "register" || emailMode === "signup") {
      emitSignupStarted("email", "email_phase");
    }
  };

  const handleOpenPhoneAuth = () => {
    if (isAuthOperationInFlight()) {
      return;
    }
    setEmailError(null);
    setResetSentMask(null);
    setAuthPhase("phone");
  };

  const handleEmailChange = (value: string) => {
    if (isAuthOperationInFlight()) {
      return;
    }
    setEmailInput(value);
    // The panel names the address the link went to; once that address is being
    // edited the panel is about something else. The COOLDOWN deliberately
    // survives — otherwise a keystroke would be a one-character bypass.
    setResetSentMask(null);
  };

  const handlePasswordChange = (value: string) => {
    if (isAuthOperationInFlight()) {
      return;
    }
    setPasswordInput(value);
  };

  const handleEmailModeToggle = () => {
    if (isAuthOperationInFlight()) {
      return;
    }
    setEmailMode((current) => {
      // Reset is a detour off sign-in, so its only way back is sign-in. Toggling
      // it to signup would drop a member who came here stuck into a form that
      // mints a second account on the address they are trying to recover.
      if (current === "reset") {
        return "signin";
      }
      const next = current === "signin" ? "signup" : "signin";
      if (next === "signup") {
        emitSignupStarted("email", "email_toggle");
      }
      return next;
    });
    setEmailError(null);
    setResetSentMask(null);
  };

  /**
   * Open the reset surface. Deliberately not gated on the send cooldown —
   * reaching the screen is free, and only the send itself is rate limited. A
   * link that refuses to open while a countdown runs reads as broken.
   */
  const handleOpenPasswordReset = () => {
    if (isAuthOperationInFlight()) {
      return;
    }
    setEmailMode("reset");
    setEmailError(null);
  };

  const clearVerifiedPhoneAttempt = () => {
    verifiedIdTokenRef.current = null;
    pendingSessionRef.current = null;
  };

  const handlePhoneSubmit = () => {
    // Owner 2026-08-12 — the field is typeable before consent, so an Enter-key
    // submit must refuse the same way a social tap does, not die silently.
    if (isCreateAccountSurface && (!ageAttested || !privacyAccepted)) {
      setConsentErrorVisible(true);
      AccessibilityInfo.announceForAccessibility(consentPromptMessage);
      scrollBlockingConsentRowIntoView({
        ageAttested,
        onNativeScroll: scrollConsentRowNative,
        privacyAccepted,
        reducedMotion,
      });
      return;
    }
    if (!canSubmitPhone || isAuthOperationInFlight()) {
      return;
    }
    if (!phoneE164) {
      return;
    }
    const attemptSnapshot = createPhoneOtpAttemptSnapshot(
      selectedCountry,
      phoneDigits,
      phoneE164,
    );

    if (liveAuth) {
      // Real flow: request a Firebase SMS OTP first; only advance once it sent.
      // Dynamic import keeps the firebase package out of fixtures-mode bundles
      // and the render-test transform path.
      authOperationInFlightRef.current = true;
      otpSendInFlightRef.current = true;
      setOtpSendBusy(true);
      setSendError(null);
      void (async () => {
        const step: PhoneAuthOperationStep = "send";
        try {
          if (await blockCreateAccountIfPlayAgeRequires()) {
            return;
          }
          // Login and register both send OTP for unknown phones — /login is the
          // create-account path (register CTA disabled for launch). Existing
          // linked numbers still resolve to login via POST /auth/register.
          const confirmation = await sendPhoneOtpWithRecaptcha(
            attemptSnapshot.phoneE164
          );
          installPhoneOtpAttempt({ ...attemptSnapshot, confirmation });
          clearVerifiedPhoneAttempt();
          setAuthPhase("otp");
          setOtpInput("");
          setOtpFailure(null);
          startResendCountdown();
        } catch (error) {
          // Send failed (invalid number, rate limit, unsupported platform):
          // surface the error visibly and keep the user on the phone step.
          // Never include the phone number or provider internals in the notice.
          const kind = toSendErrorKind(error);
          setSendError(kind);
          emitLoginFailed("phone", kind);
          latchSendCooldown(kind);
          if (toExpectedPhoneAuthOutcome(error, step) === null) {
            const { captureHandledException } =
              await import("@mobile/observability/client");
            captureHandledException(error, {
              feature: "phone-otp-login",
              step,
              // #1782 — without this every unexpected send cause grouped on one
              // minified frame and PostHog titled the issue "Error". Named with
              // the same `kind` the member was shown just above.
              $exception_fingerprint: phoneAuthExceptionFingerprint(step, kind),
              ...nativeFirebaseAuthUnavailableContext(error),
            });
          }
          playHaptic("saveFailed");
        } finally {
          authOperationInFlightRef.current = false;
          otpSendInFlightRef.current = false;
          setOtpSendBusy(false);
        }
      })();
      return;
    }

    installPhoneOtpAttempt({ ...attemptSnapshot, confirmation: null });
    setAuthPhase("otp");
    setOtpInput("");
    setOtpFailure(null);
    startResendCountdown();
  };

  const handleChangePhone = () => {
    if (isAuthOperationInFlight()) {
      return;
    }
    clearPhoneOtpAttempt();
    clearVerifiedPhoneAttempt();
    setAuthPhase("phone");
    setOtpInput("");
    setOtpFailure(null);
    startResendCountdown();
  };

  const autoSubmitPhoneOtp = (code: string) => {
    if (!liveAuth || code.length !== 6 || isAuthOperationInFlight()) {
      return;
    }
    submitLivePhoneOtp(code);
  };

  const handleOtpChange = (nextValue: string) => {
    if (isAuthOperationInFlight()) {
      return;
    }
    const nextDigits = nextValue.replace(/\D/g, "").slice(0, 6);
    // In live auth only Firebase knows whether the code is right, so the
    // demo-stub instant check applies to fixtures mode alone.
    const isInvalidFullCode = !liveAuth && nextDigits.length === 6 && nextDigits !== "123456";

    // Typing a digit is silent, as the system one-time-code field is: a tap per
    // digit is the phone that buzzes on every touch (haptic language,
    // 2026-10-24). Only the answer to the full code is felt: an error buzz the
    // moment it is wrong, success when it signs the member in.
    if (isInvalidFullCode) {
      playHaptic("saveFailed");
    }

    setOtpInput(nextDigits);
    setOtpFailure(isInvalidFullCode ? "code" : null);
    // SMS autofill pastes all 6 at once — submit without forcing another tap.
    autoSubmitPhoneOtp(nextDigits);
  };

  const submitLivePhoneOtp = (code: string) => {
    if (isAuthOperationInFlight()) {
      return;
    }
    const hasVerifiedProgress =
      verifiedIdTokenRef.current !== null || pendingSessionRef.current !== null;
    if (!hasVerifiedProgress && code.length !== 6) {
      // Refused on the device before Firebase is asked: the inline error, no haptic.
      setOtpFailure("code");
      return;
    }
    const attempt = activePhoneOtpAttemptRef.current;
    if (!attempt) {
      setOtpFailure("system");
      playHaptic("saveFailed");
      return;
    }
    // Issue #250: track which step fails so a backend/exchange failure is
    // never presented as a wrong code (a correct OTP was once rejected as
    // "incorrect" with no way to diagnose why). Once confirm succeeds, keep
    // its ID token in-memory so a downstream retry never requires a new SMS.
    let step: PhoneAuthOperationStep = pendingSessionRef.current
      ? "persist"
      : verifiedIdTokenRef.current
        ? "exchange"
        : "confirm";
    authOperationInFlightRef.current = true;
    otpSubmitInFlightRef.current = true;
    setOtpSubmitBusy(true);
    setOtpFailure(null);
    const intentGeneration = beginMobileAuthIntent();
    void (async () => {
      try {
        let session = pendingSessionRef.current;
        if (!session) {
          let idToken = verifiedIdTokenRef.current;
          if (!idToken) {
            const confirmation = attempt.confirmation;
            if (!confirmation) {
              throw new Error("Phone OTP confirmation is unavailable.");
            }
            const { confirmPhoneOtp } = await import("@mobile/auth/firebasePhoneAuth");
            ({ idToken } = await confirmPhoneOtp(confirmation, code));
            verifiedIdTokenRef.current = idToken;
          }

          step = "exchange";
          const { exchangeFirebaseIdToken } = await import("@mobile/auth/firebaseLogin");
          // Phone OTP always hits /auth/register: creates when unknown, logs
          // in when the number is already linked. Login endpoint rejects new
          // phones with PHONE_LINK_REQUIRED.
          const phoneAgeAttested =
            ageAttested || peekPendingAgeAttestation();
          const phoneReferralId = (await peekPendingReferralId()) ?? undefined;
          session = await exchangeFirebaseIdToken({
            ...(phoneAgeAttested
              ? { ageAttested: true, termsEvidence: registrationTermsEvidence }
              : {}),
            apiUrl: getMobileEnv().apiUrl,
            country: attempt.countryCode,
            idToken,
            intent: "register",
            market: marketRegion,
            referralId: phoneReferralId,
          });
          if (phoneAgeAttested) {
            consumePendingAgeAttestation();
          }
          // Burn the invite only if we actually spent it AND the backend
          // confirms a NEW account — this endpoint also logs in known numbers,
          // and those must leave the referral intact for a genuine signup on
          // the same device.
          if (phoneReferralId && session.is_new_user === true) {
            await consumePendingReferralId();
          }
          pendingSessionRef.current = session;
        }

        step = "persist";
        await persistSessionForIntent(session, intentGeneration);
        rememberSignInOnPhone(session, "phone");
        trackRegistrationIfNewUser(session);
        clearVerifiedPhoneAttempt();
        playHaptic("saveLanded");
        router.replace(postLoginPathForSession(session) as never);
      } catch (error) {
        // No session is written, no navigation happens. Record the failing
        // step (token/phone fields are redacted by the telemetry client) and
        // only blame the entered code when Firebase actually rejected it.
        // Invalid/missing/expired codes are expected user-correctable outcomes,
        // not application exceptions; genuine confirm/exchange/persist
        // failures must remain observable.
        if (toExpectedPhoneAuthOutcome(error, step) === null) {
          const { captureHandledException } =
            await import("@mobile/observability/client");
          captureHandledException(error, {
            feature: "phone-otp-login",
            step,
            // #1782 — confirm/exchange/persist each get their own issue instead
            // of sharing the send path's minified frame. This path has no
            // member-facing send copy, so it classifies the error itself.
            $exception_fingerprint: phoneAuthExceptionFingerprint(
              step,
              toSendErrorKind(error),
            ),
            ...nativeFirebaseAuthUnavailableContext(error),
          });
        }
        const { getFirebaseLoginExchangeErrorKind } =
          await import("@mobile/auth/firebaseLogin");
        let failure: OtpFailureKind = "system";
        if (step === "confirm" && isOtpCodeExpiredError(error)) {
          failure = "code-expired";
        } else if (step === "confirm" && isOtpInvalidCodeError(error)) {
          failure = "code";
        } else if (step === "exchange") {
          const exchangeFailure = getFirebaseLoginExchangeErrorKind(error);
          if (exchangeFailure === "phone-sign-in-stale") {
            failure = "sign-in-stale";
          } else if (exchangeFailure === "phone-link-required") {
            failure = "link-required";
          } else if (
            exchangeFailure === "account-disabled" ||
            exchangeFailure === "identity-verification" ||
            exchangeFailure === "service-unavailable" ||
            exchangeFailure === "unknown"
          ) {
            failure = exchangeFailure;
          } else {
            // age-attestation and any future kinds stay on the generic OTP path.
            failure = "system";
          }
        }
        // #2816: the API refused this Firebase sign-in itself, so sending it
        // again can never work. Forget it and sign Firebase out: the next
        // attempt confirms a new code. A failure the API did not decide
        // (network, 5xx, 429, unknown) keeps the token for a retry (#250).
        if (
          failure === "sign-in-stale" ||
          failure === "link-required" ||
          failure === "identity-verification"
        ) {
          clearVerifiedPhoneAttempt();
          const { signOutRefusedFirebaseSignIn } =
            await import("@mobile/auth/firebaseLogin");
          await signOutRefusedFirebaseSignIn();
        }
        if (failure === "code-expired" || failure === "sign-in-stale") {
          unlockResendNow();
        }
        setOtpFailure(failure);
        emitLoginFailed("phone", failure);
        playHaptic("saveFailed");
      } finally {
        // Phone never parks the flags, but it peeks them and must still drop
        // leftovers from an abandoned social redirect in this tab (#5166).
        clearPendingConsent();
        authOperationInFlightRef.current = false;
        otpSubmitInFlightRef.current = false;
        setOtpSubmitBusy(false);
      }
    })();
  };

  const handleOtpSubmit = () => {
    if (liveAuth) {
      submitLivePhoneOtp(otpInput);
      return;
    }

    const isValid = otpInput.length === 6 && otpInput === "123456";
    setOtpFailure(isValid ? null : "code");
    if (isValid) {
      // Success haptic on a verified sign-in, then persist the session so the
      // auth guard flips to signed-in. Demo sessions are returning users
      // (is_new_user: false) so they land on home, not the link/payment funnel.
      playHaptic("saveLanded");
      void runMobileAuthTransition(async (transitionLease) => {
        try {
          const session = buildDemoMobileSession({
            mobile: `${selectedCountry.dialCode}${phoneDigits}`,
          });
          await persistMobileSession(session, transitionLease);
          rememberSignInOnPhone(session, "phone");
          router.replace(postLoginPathForSession(session) as never);
        } catch {
          // A failed session write must not silently land the user on a "signed-in"
          // destination — surface the error and keep them on the OTP step.
          setOtpFailure("system");
          playHaptic("saveFailed");
        }
      });
    } else {
      playHaptic("saveFailed");
    }
  };

  const handleOtpResend = () => {
    if (!canResendOtp || isAuthOperationInFlight()) {
      return;
    }

    if (liveAuth) {
      const currentAttempt = activePhoneOtpAttemptRef.current;
      if (!currentAttempt) {
        setOtpFailure("system");
        playHaptic("saveFailed");
        return;
      }
      authOperationInFlightRef.current = true;
      otpSendInFlightRef.current = true;
      setOtpSendBusy(true);
      setSendError(null);
      void (async () => {
        try {
          const confirmation = await sendPhoneOtpWithRecaptcha(
            currentAttempt.phoneE164
          );
          // A fresh SMS creates a new Firebase verification attempt. Only now,
          // after the send succeeds, discard any token/session from the prior
          // attempt; a failed resend can still recover downstream without SMS.
          installPhoneOtpAttempt({ ...currentAttempt, confirmation });
          clearVerifiedPhoneAttempt();
          setOtpInput("");
          setOtpFailure(null);
          setSendError(null);
          startResendCountdown();
        } catch (error) {
          const step: PhoneAuthOperationStep = "send";
          const kind = toSendErrorKind(error);
          setSendError(kind);
          emitLoginFailed("phone", kind);
          latchSendCooldown(kind);
          if (toExpectedPhoneAuthOutcome(error, step) === null) {
            const { captureHandledException } =
              await import("@mobile/observability/client");
            captureHandledException(error, {
              feature: "phone-otp-login",
              step,
              $exception_fingerprint: phoneAuthExceptionFingerprint(step, kind),
              ...nativeFirebaseAuthUnavailableContext(error),
            });
          }
          playHaptic("saveFailed");
        } finally {
          authOperationInFlightRef.current = false;
          otpSendInFlightRef.current = false;
          setOtpSendBusy(false);
        }
      })();
      return;
    }

    setOtpInput("");
    setOtpFailure(null);
    startResendCountdown();
  };

  // Fire complete_registration only when the backend says this session created a
  // new account (is_new_user), so ordinary sign-ins never inflate the registration
  // conversion. Provider/flow only — never email/phone/name. Fires at the auth
  // moment (fresh response), not from persisted state, so a cold start can't re-fire.
  // Do NOT emit client user_login — EVENT_METADATA.user_login.source === "server".
  const trackRegistrationIfNewUser = (session: MobileSession) => {
    if (session.is_new_user !== true) {
      return;
    }
    const startedAt = signupStartedAtRef.current;
    trackCompleteRegistration(null, {
      authProvider:
        typeof session.provider === "string" ? session.provider : "unknown",
      source:
        typeof session.auth_flow === "string" ? session.auth_flow : undefined,
      timeToSignupS:
        startedAt === null
          ? undefined
          : Math.max(0, Math.round((Date.now() - startedAt) / 1000)),
    });
  };

  /**
   * B1 Welcome back: after a sign-in has been persisted, keep the member's
   * first name and the method on this phone (only with the flag on).
   */
  const rememberSignInOnPhone = (session: MobileSession, method: string) => {
    if (!signInB1On) {
      return;
    }
    void rememberSignIn({ method, username: session.username });
  };

  const persistSessionForIntent = async (
    session: MobileSession,
    intentGeneration: number,
  ) => {
    await runMobileAuthTransition(async (transitionLease) => {
      if (!isMobileAuthIntentCurrent(intentGeneration)) {
        throw new Error("A newer authentication action superseded this attempt.");
      }
      await persistMobileSession(session, transitionLease);
    });
  };

  // Local developer shortcut (see mockSignIn.ts). Resolved once per render; the
  // guards read build-time-inlined env, so this is constant for a given build.
  const mockSignInAvailable = isMockSignInEnabled();
  const [mockSignInBusy, setMockSignInBusy] = useState(false);
  const handleMockSignIn = () => {
    void (async () => {
      const session = buildMockSession();
      if (!session) return;
      setMockSignInBusy(true);
      try {
        await persistSessionForIntent(session, beginMobileAuthIntent());
        router.replace(postLoginPathForSession(session) as never);
      } finally {
        setMockSignInBusy(false);
      }
    })();
  };

  const completeSocialSession = async (
    session: MobileSession,
    intentGeneration: number,
    /** The provider id, or "email": what Welcome back offers next time. */
    method: string,
  ) => {
    await persistSessionForIntent(session, intentGeneration);
    rememberSignInOnPhone(session, method);
    playHaptic("saveLanded");
    consumePendingPrivacyAcceptance();
    trackRegistrationIfNewUser(session);
    router.replace(postLoginPathForSession(session) as never);
  };

  const isPasswordResetSurface = emailMode === "reset";

  const canSubmitEmail =
    emailInput.trim().length > 0 &&
    passwordInput.length > 0 &&
    privacyAccepted &&
    ageGateSatisfied &&
    !authOperationBusy;

  /**
   * The reset surface asks for an address and nothing else, so consent and the
   * password do not gate it — a member recovering an existing account already
   * accepted the terms when they made it, and requiring a password to reset a
   * password is the loop this screen exists to break.
   */
  const canSubmitPasswordReset = emailInput.trim().length > 0 && canRequestPasswordReset;

  /** Whichever gate the visible primary action answers to. */
  const canSubmitEmailSurface = isPasswordResetSurface
    ? canSubmitPasswordReset
    : canSubmitEmail;

  const handleEmailSubmit = () => {
    if (!canSubmitEmail || isAuthOperationInFlight()) {
      return;
    }
    if (!liveAuth) {
      toastCtx?.show(tc(webAccountSettingsPage.notifications.comingSoonLabel));
      return;
    }
    authOperationInFlightRef.current = true;
    setEmailBusy(true);
    setEmailError(null);
    const intentGeneration = beginMobileAuthIntent();
    void (async () => {
      try {
        if (emailMode === "signup" && (await blockCreateAccountIfPlayAgeRequires())) {
          return;
        }
        // Dynamic import mirrors the phone/social flows: the firebase package
        // stays out of fixtures-mode bundles and the render-test transform path.
        const { registerWithEmail, signInWithEmail } = await import(
          "@mobile/auth/emailPasswordAuth"
        );
        const { idToken } =
          emailMode === "signup"
            ? await registerWithEmail(emailInput.trim(), passwordInput)
            : await signInWithEmail(emailInput.trim(), passwordInput);
        const emailRegisterIntent = emailMode === "signup";
        const emailAgeAttested =
          emailRegisterIntent &&
          (ageAttested || peekPendingAgeAttestation());
        const { exchangeFirebaseIdToken } = await import("@mobile/auth/firebaseLogin");
        const emailReferralId = emailRegisterIntent
          ? ((await peekPendingReferralId()) ?? undefined)
          : undefined;
        const session = await exchangeFirebaseIdToken({
          ...(emailAgeAttested
            ? { ageAttested: true, termsEvidence: registrationTermsEvidence }
            : {}),
          apiUrl: env.apiUrl,
          country: selectedCountry.code,
          idToken,
          intent: emailRegisterIntent ? "register" : "login",
          market: marketRegion,
          referralId: emailReferralId,
        });
        if (emailRegisterIntent) {
          consumePendingAgeAttestation();
        }
        if (emailReferralId && session.is_new_user === true) {
          await consumePendingReferralId();
        }
        await completeSocialSession(session, intentGeneration, "email");
      } catch (error) {
        // Drop leftovers from an abandoned social redirect in this tab (#5166).
        // Success already clears via completeSocialSession + age consume.
        clearPendingConsent();
        // Never include the email or provider internals in the notice.
        const { toEmailAuthErrorKind } = await import("@mobile/auth/emailAuthErrorKind");
        const kind = toEmailAuthErrorKind(error);
        setEmailError(kind);
        emitLoginFailed("email", kind);
        playHaptic("saveFailed");
      } finally {
        authOperationInFlightRef.current = false;
        setEmailBusy(false);
      }
    })();
  };

  // Recovery escape hatch for migrated users with no Firebase password
  // credential (and anyone who forgot theirs): fire a Firebase reset email.
  const handleForgotPassword = () => {
    if (isAuthOperationInFlight() || resetCooldownSeconds > 0) {
      return;
    }
    const email = emailInput.trim();
    if (!email) {
      toastCtx?.show(tc(authEmailNoticeMessages.missingEmail));
      return;
    }
    if (!liveAuth) {
      toastCtx?.show(tc(webAccountSettingsPage.notifications.comingSoonLabel));
      return;
    }
    authOperationInFlightRef.current = true;
    setEmailBusy(true);
    setEmailError(null);
    // ENUMERATION (#1220, #1865): latch the gate BEFORE the provider answers, so
    // the cooldown is a property of "a request went out", never of what came
    // back. Setting it inside the success branch alone would make "is there a
    // countdown?" answer "does this address have an account?" just as loudly as
    // a distinct error message would.
    setResetCooldownUntil(Date.now() + PASSWORD_RESET_COOLDOWN_SECONDS * 1000);
    // Masked from the member's OWN typed input — echoing it back reveals nothing
    // they did not just type, so it is identical whether or not an account exists.
    const maskedDestination = maskEmailForDisplay(email);
    void (async () => {
      try {
        const { sendEmailPasswordReset } = await import(
          "@mobile/auth/emailPasswordAuth"
        );
        await sendEmailPasswordReset(email);
        setResetSentMask(maskedDestination);
        playHaptic("saveLanded");
      } catch (error) {
        const { toEmailAuthErrorKind } = await import(
          "@mobile/auth/emailAuthErrorKind"
        );
        const kind = toEmailAuthErrorKind(error);
        // A malformed address or a rate-limit is worth correcting inline;
        // anything else (crucially unknown-email) collapses to the neutral
        // notice so a reset request can never confirm which emails exist.
        if (kind === "invalid-email" || kind === "rate-limit") {
          setEmailError(kind);
          if (kind === "invalid-email") {
            // Releasing the gate here leaks nothing: an address Firebase rejects
            // as malformed cannot be an account, and the inline error already
            // says so out loud. Without this a single typo costs five minutes.
            // `rate-limit` KEEPS the gate — that is the case it exists for.
            setResetCooldownUntil(null);
          }
          playHaptic("saveFailed");
        } else {
          setResetSentMask(maskedDestination);
          playHaptic("saveLanded");
        }
      } finally {
        authOperationInFlightRef.current = false;
        setEmailBusy(false);
      }
    })();
  };

  useEffect(() => {
    const handoff = arrivedWithRef.current;
    if (!handoff) {
      return;
    }
    arrivedWithRef.current = null;
    spendSignInHandoff();
    if (handoff.then === "newLink") {
      handleForgotPassword();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, on arrival
  }, []);

  // #1477 — native fallback for the blocked-tap scroll. Web scrolls via the DOM
  // anchor inside the helper; native has to measure the row against the page
  // ScrollView, mirroring CustomerHomeScreen's top-brands focus.
  const scrollConsentRowNative = useCallback(
    () => {
      const scroll = pageScrollRef.current;
      const row = privacyRowRef.current;
      if (!scroll || !row) {
        return;
      }
      const scrollHandle = findNodeHandle(scroll);
      if (!scrollHandle) {
        return;
      }
      row.measureLayout(
        scrollHandle,
        (_x, y) => {
          // Leave the row clear of the top edge so the label reads as a row, not
          // a cropped strip. A1: reduce-motion users get the jump, not the glide.
          scroll.scrollTo({ animated: !reducedMotion, y: Math.max(0, y - 24) });
        },
        () => undefined,
      );
    },
    [reducedMotion],
  );

  const handleSocialSignIn = (provider: SocialProvider) => {
    // An invited friend has started actually signing up. Reports nothing for a
    // visit that came from no invitation.
    reportReferralStep({ apiUrl: env.apiUrl, step: "signup_started" });
    if (socialBusyProviderId || isAuthOperationInFlight()) {
      return;
    }

    // Terms §3.1 legal gate — unchanged. The tap now explains why it was refused
    // (#1477) instead of being swallowed, but it still never reaches the provider.
    if (isCreateAccountSurface && (!ageAttested || !privacyAccepted)) {
      setConsentErrorVisible(true);
      // RN's accessibilityRole="alert" is a role trait, NOT a live region: iOS has
      // no live-region API in RN at all, so a freshly-rendered alert Text is never
      // announced on native and the whole feature would be silent for VoiceOver /
      // TalkBack. Unconditional by design — RNW's implementation is an empty no-op,
      // and web already announces via the DOM's real role="alert".
      AccessibilityInfo.announceForAccessibility(consentPromptMessage);
      scrollBlockingConsentRowIntoView({
        ageAttested,
        onNativeScroll: scrollConsentRowNative,
        privacyAccepted,
        reducedMotion,
      });
      return;
    }

    // Retire any prior provider failure as soon as a new, legally permitted
    // attempt starts. Unsupported/config guards below also clear stale copy so
    // it cannot be mistaken for the result of the latest tap.
    setProviderError(null);

    if (!liveAuth) {
      toastCtx?.show(tc(webAccountSettingsPage.notifications.comingSoonLabel));
      return;
    }

    if (provider.id === "line") {
      if (Platform.OS !== "web" && !nativeLineEnabled) {
        toastCtx?.show(tc(authSendErrorMessages.webOnly));
        return;
      }
      authOperationInFlightRef.current = true;
      setSocialBusyProviderId(provider.id);
      setProviderError(null);
      const intentGeneration = beginMobileAuthIntent();
      void (async () => {
        try {
          if (await blockCreateAccountIfPlayAgeRequires()) {
            return;
          }
          const {
            exchangeLineAuth,
            isLineLoginConfigured,
            requestLineLogin,
          } = await import("@mobile/auth/lineLogin");
          if (Platform.OS === "web" && !isLineLoginConfigured()) {
            toastCtx?.show(tc(webAccountSettingsPage.notifications.comingSoonLabel));
            return;
          }
          const { LINE_DEVELOPING_CHANNEL_WARNING, shouldWarnLineDevelopingChannel } =
            await import("@mobile/auth/lineChannelStatus");
          if (
            Platform.OS === "web" &&
            shouldWarnLineDevelopingChannel({
              appEnv: env.appEnv,
              apiUrl: env.apiUrl,
              frontendUrl: env.frontendUrl,
            })
          ) {
            // LINE's Developing-channel 400 is shown on access.line.me before
            // our callback — warn Testers/non-testers before the redirect.
            toastCtx?.show(tc(LINE_DEVELOPING_CHANNEL_WARNING));
          }
          if (isCreateAccountSurface && ageAttested) {
            setPendingAgeAttestation(true);
            setPendingPrivacyAcceptance(privacyAccepted);
          }
          const lineAgeAttested =
            ageAttested || peekPendingAgeAttestation();
          // Read before the provider round-trip: on web `requestLineLogin()`
          // redirects away, so anything after it never runs in this document.
          const lineReferralId = (await peekPendingReferralId()) ?? undefined;
          const { accessToken, profile } =
            Platform.OS === "web"
              ? await requestLineLogin()
              : await (
                  await import("@mobile/auth/nativeLineAuth")
                ).signInWithNativeLine();
          const session = await exchangeLineAuth({
            accessToken,
            ...(lineAgeAttested
              ? { ageAttested: true, termsEvidence: registrationTermsEvidence }
              : {}),
            apiUrl: env.apiUrl,
            country: selectedCountry.code,
            market: marketRegion,
            profile,
            referralId: lineReferralId,
          });
          if (lineAgeAttested) {
            consumePendingAgeAttestation();
          }
          if (lineReferralId && session.is_new_user === true) {
            await consumePendingReferralId();
          }
          await completeSocialSession(session, intentGeneration, "line");
        } catch (error) {
          // On web `requestLineLogin()` throws once `liff.login()` has started
          // the redirect to LINE. That is a page leaving, not a refusal: the
          // callback screen reads the age flag on the way back (#1009). Any
          // other end of the attempt drops the pending flags (#5166).
          const redirectStarted =
            error instanceof Error &&
            error.name === "LineLoginRedirectStartedError";
          if (!redirectStarted) {
            clearPendingConsent();
          }
          if (
            error instanceof Error &&
            (error.name === "LineLoginNotConfiguredError" ||
              error.name === "NativeLineNotConfiguredError")
          ) {
            toastCtx?.show(tc(webAccountSettingsPage.notifications.comingSoonLabel));
            return;
          }
          const code = (error as { code?: string })?.code;
          if (
            code === "auth/popup-closed-by-user" ||
            code === "auth/cancelled-popup-request" ||
            code === "auth/user-cancelled" ||
            (error instanceof Error &&
              error.name === "NativeLineSignInCancelledError")
          ) {
            return;
          }
          const { getLineAuthUserMessage } =
            await import("@mobile/auth/lineLogin");
          const body =
            getLineAuthUserMessage(error) ??
            sendErrorCopy[toSendErrorKind(error)];
          const kind =
            typeof error === "object" &&
            error !== null &&
            "kind" in error &&
            typeof (error as { kind?: unknown }).kind === "string"
              ? (error as { kind: string }).kind
              : "error";
          setProviderError({
            body,
            kind,
            title: "Could not sign in with LINE",
          });
          toastCtx?.show(tc(body), {
            durationMs: AUTH_SOCIAL_TOAST_DURATION_MS,
          });
          emitLoginFailed("line", toSendErrorKind(error));
          playHaptic("saveFailed");
        } finally {
          authOperationInFlightRef.current = false;
          setSocialBusyProviderId(null);
        }
      })();
      return;
    }

    if (provider.id === "telegram") {
      // Telegram browser login is web-only (no native SDK path); mirror the LINE flow.
      if (Platform.OS !== "web") {
        toastCtx?.show(tc(authSendErrorMessages.webOnly));
        return;
      }
      authOperationInFlightRef.current = true;
      setSocialBusyProviderId(provider.id);
      const intentGeneration = beginMobileAuthIntent();
      void (async () => {
        try {
          if (await blockCreateAccountIfPlayAgeRequires()) {
            return;
          }
          if (!isTelegramLoginConfigured()) {
            // No public Telegram bot id (or known GoGoCash bot mapping) is available.
            toastCtx?.show(tc(webAccountSettingsPage.notifications.comingSoonLabel));
            return;
          }
          if (isCreateAccountSurface && ageAttested) {
            setPendingAgeAttestation(true);
            setPendingPrivacyAcceptance(privacyAccepted);
          }
          const telegramAgeAttested =
            ageAttested || peekPendingAgeAttestation();
          const telegramReferralId =
            (await peekPendingReferralId()) ?? undefined;
          const payload = await requestTelegramLogin(getTelegramBotId());
          const session = await exchangeTelegramAuth({
            ...(telegramAgeAttested
              ? { ageAttested: true, termsEvidence: registrationTermsEvidence }
              : {}),
            apiUrl: env.apiUrl,
            payload,
            referralId: telegramReferralId,
          });
          if (telegramAgeAttested) {
            consumePendingAgeAttestation();
          }
          if (telegramReferralId && session.is_new_user === true) {
            await consumePendingReferralId();
          }
          await completeSocialSession(session, intentGeneration, "telegram");
        } catch (error) {
          // The Telegram widget is a popup, never a redirect: any end without a
          // session drops the pending flags (#5166).
          clearPendingConsent();
          const code = (error as { code?: string })?.code;
          if (
            code === "auth/popup-closed-by-user" ||
            code === "auth/cancelled-popup-request"
          ) {
            // User closed the Telegram widget — silent cancel, same as LINE.
            return;
          }
          const kind = toSendErrorKind(error);
          toastCtx?.show(tc(sendErrorCopy[kind]));
          emitLoginFailed("telegram", kind);
          playHaptic("saveFailed");
        } finally {
          authOperationInFlightRef.current = false;
          setSocialBusyProviderId(null);
        }
      })();
      return;
    }

    if (provider.id === "wallet") {
      // MiniPay SIWE — web + MiniPay runtime only (#951).
      if (Platform.OS !== "web" || !isMiniPayRuntime()) {
        toastCtx?.show(tc(webAccountSettingsPage.notifications.comingSoonLabel));
        return;
      }
      authOperationInFlightRef.current = true;
      setSocialBusyProviderId(provider.id);
      const intentGeneration = beginMobileAuthIntent();
      void (async () => {
        try {
          if (await blockCreateAccountIfPlayAgeRequires()) {
            return;
          }
          const walletReferralId = (await peekPendingReferralId()) ?? undefined;
          const session = await signInWithMiniPaySiwe({
            ...(isCreateAccountSurface && ageAttested
              ? { ageAttested: true, termsEvidence: registrationTermsEvidence }
              : {}),
            apiUrl: env.apiUrl,
            referralId: walletReferralId,
          });
          if (walletReferralId && session.is_new_user === true) {
            await consumePendingReferralId();
          }
          await completeSocialSession(session, intentGeneration, "wallet");
        } catch (error) {
          // MiniPay never parks the flags, but a refused attempt still drops
          // leftovers from an abandoned social redirect in this tab (#5166).
          clearPendingConsent();
          const kind = toSendErrorKind(error);
          toastCtx?.show(
            tc(
              error instanceof Error && error.message.trim()
                ? error.message
                : sendErrorCopy[kind],
            ),
          );
          emitLoginFailed("wallet", kind);
          playHaptic("saveFailed");
        } finally {
          authOperationInFlightRef.current = false;
          setSocialBusyProviderId(null);
        }
      })();
      return;
    }

    const isNativeGoogle = platform !== "web" && provider.id === "google";
    const isNativeFacebook = platform !== "web" && provider.id === "facebook";
    const isNativeApple = platform === "ios" && provider.id === "apple";
    if (platform !== "web" && !isNativeGoogle && !isNativeFacebook && !isNativeApple) {
      toastCtx?.show(tc(authSendErrorMessages.webOnly));
      return;
    }

    authOperationInFlightRef.current = true;
    setSocialBusyProviderId(provider.id);
    const intentGeneration = beginMobileAuthIntent();
    void (async () => {
      try {
        if (await blockCreateAccountIfPlayAgeRequires()) {
          return;
        }

        // Stay or jump (founder decision 2026-08-31). Invite links land on the
        // web app, and in Thailand they are opened from LINE chats — so this
        // screen runs inside LINE's webview a lot. Phone, email and LINE all
        // finish there; Google, Apple and Facebook cannot, because Firebase
        // popup/redirect is refused by embedded browsers. Bounce only those
        // three, and carry the invite on the URL: Safari has its own storage,
        // so a code left behind in LINE's localStorage would be lost.
        if (platform === "web") {
          const [
            {
              buildSignInBreakoutUrl,
              shouldFinishSignInInExternalBrowser,
              SIGN_IN_BREAKOUT_BLOCKED_MESSAGE,
            },
            { openUrlInExternalBrowser },
          ] = await Promise.all([
            import("@mobile/auth/authExternalBrowser"),
            import("@mobile/account/socialLinkInAppBrowser"),
          ]);
          const userAgent =
            typeof navigator === "undefined" ? "" : navigator.userAgent;
          if (
            shouldFinishSignInInExternalBrowser({
              provider: provider.id,
              userAgent,
            })
          ) {
            const breakoutUrl = buildSignInBreakoutUrl({
              href: typeof window === "undefined" ? "" : window.location.href,
              referralId: (await peekPendingReferralId()) ?? undefined,
            });
            // Say it before the screen changes under them: an unexplained jump
            // into another browser reads as the app breaking.
            toastCtx?.show(
              tc("Opening Safari to finish with {provider}", {
                provider: socialProviderLabel(provider.id),
              }),
              { durationMs: AUTH_SOCIAL_TOAST_DURATION_MS },
            );
            if (
              breakoutUrl &&
              (await openUrlInExternalBrowser(breakoutUrl, { userAgent }))
            ) {
              return;
            }
            // Breakout refused (popup blocked, no LIFF). Tell them what to do
            // rather than dropping them into a popup that cannot work.
            setProviderError({
              body: SIGN_IN_BREAKOUT_BLOCKED_MESSAGE,
              kind: "error",
              title: `Could not sign in with ${socialProviderLabel(provider.id)}`,
            });
            return;
          }
        }

        // Persist after Play Age Signals so a refused minor cannot leave a
        // leftover 20+ flag. Still before Firebase redirect (#1009).
        if (isCreateAccountSurface && ageAttested) {
          setPendingAgeAttestation(true);
          setPendingPrivacyAcceptance(privacyAccepted);
        }
        let idToken: string;

        if (isNativeApple) {
          const { AppleSignInNotConfiguredError, signInWithNativeApple } = await import(
            "@mobile/auth/nativeAppleAuth"
          );
          try {
            ({ idToken } = await signInWithNativeApple());
          } catch (error) {
            if (
              error instanceof AppleSignInNotConfiguredError ||
              (error instanceof Error && error.name === "AppleSignInNotConfiguredError")
            ) {
              // Same fail-closed rule as Google: a binary that cannot honour the
              // button must not fall back to a Safari handoff, because Safari
              // keeps an independent Firebase/IdP session that native logout
              // cannot revoke.
              throw Object.assign(error, {
                code: FIREBASE_NOT_CONFIGURED_CODE,
              });
            }
            throw error;
          }
        } else if (isNativeGoogle) {
          const { GoogleSignInNotConfiguredError, signInWithNativeGoogle } = await import(
            "@mobile/auth/nativeGoogleAuth"
          );
          try {
            ({ idToken } = await signInWithNativeGoogle());
          } catch (error) {
            if (
              error instanceof GoogleSignInNotConfiguredError ||
              (error instanceof Error && error.name === "GoogleSignInNotConfiguredError")
            ) {
              // A production OTA missing Google client IDs must fail closed.
              // Safari keeps an independent Firebase/IdP session that native
              // logout cannot revoke, so it is not a safe config fallback.
              throw Object.assign(error, {
                code: FIREBASE_NOT_CONFIGURED_CODE,
              });
            }
            throw error;
          }
        } else if (isNativeFacebook) {
          const { NativeFacebookNotConfiguredError, signInWithNativeFacebook } = await import(
            "@mobile/auth/nativeFacebookAuth"
          );
          try {
            ({ idToken } = await signInWithNativeFacebook());
          } catch (error) {
            if (
              error instanceof NativeFacebookNotConfiguredError ||
              (error instanceof Error && error.name === "NativeFacebookNotConfiguredError")
            ) {
              throw Object.assign(error, {
                code: FIREBASE_NOT_CONFIGURED_CODE,
              });
            }
            throw error;
          }
        } else {
          const { isFirebaseSocialProviderId, signInWithSocialProvider } = await import(
            "@mobile/auth/firebaseSocialAuth"
          );
          if (!isFirebaseSocialProviderId(provider.id)) {
            // Flags may already be parked above — this end is not a redirect.
            clearPendingConsent();
            toastCtx?.show(tc(webAccountSettingsPage.notifications.comingSoonLabel));
            return;
          }
          if (nativeReturnRequested) {
            // Native handoff must redirect; Android popup in Custom Tabs is flaky.
            ({ idToken } = await signInWithSocialProvider(provider.id, {
              forceRedirect: true,
              redirectAttemptId: nativeState,
            }));
          } else {
            ({ idToken } = await signInWithSocialProvider(provider.id));
          }
        }

        const { exchangeFirebaseIdToken } = await import("@mobile/auth/firebaseLogin");
        // Social always hits /auth/register on the create-account surface:
        // unknown identities mint accounts; existing ones still log in.
        const socialAgeAttested =
          ageAttested || peekPendingAgeAttestation();
        const socialReferralId = (await peekPendingReferralId()) ?? undefined;
        const session = await exchangeFirebaseIdToken({
          ...(socialAgeAttested
            ? { ageAttested: true, termsEvidence: registrationTermsEvidence }
            : {}),
          apiUrl: env.apiUrl,
          country: selectedCountry.code,
          idToken,
          intent: "register",
          market: marketRegion,
          referralId: socialReferralId,
        });
        if (socialAgeAttested) {
          consumePendingAgeAttestation();
        }
        if (socialReferralId && session.is_new_user === true) {
          await consumePendingReferralId();
        }
        await completeSocialSession(session, intentGeneration, provider.id);
      } catch (error) {
        const code = (error as { code?: string })?.code;
        // A redirect is starting: the page is about to leave, and the pending
        // age and privacy flags are what carry the ticks across it (#1009).
        if (code === "auth/redirect-pending") {
          return;
        }
        // Every other end of the attempt drops them (#5166), so the next person
        // to open sign-in in this tab or app session is not handed ticked boxes.
        // The ticks on this screen stay, so an immediate retry still works.
        clearPendingConsent();
        // Web popup and native SDK cancellation are user intent, not errors.
        if (
          code === "auth/popup-closed-by-user" ||
          code === "auth/cancelled-popup-request" ||
          code === "auth/web-context-canceled" ||
          code === "auth/web-context-cancelled" ||
          code === "auth/user-cancelled"
        ) {
          return;
        }
        const { getFirebaseLoginExchangeErrorKind } = await import(
          "@mobile/auth/firebaseLogin"
        );
        const exchangeKind = getFirebaseLoginExchangeErrorKind(error);
        const kind = toSendErrorKind(error);
        // Prefer mapped copy for Firebase/config/SDK failures so native bridge
        // internals (including HostFunction messages) never reach the member.
        // Exchange errors keep their typed backend message.
        const body =
          exchangeKind === "phone-link-required"
            ? socialLoginHeldCopy(provider.id)
            : exchangeKind !== null
              ? error instanceof Error && error.message.trim()
                ? error.message
                : sendErrorCopy[kind]
              : sendErrorCopy[kind];
        setProviderError({
          body,
          kind: exchangeKind ?? kind,
          title: `Could not sign in with ${socialProviderLabel(provider.id)}`,
        });
        emitLoginFailed(provider.id, kind);
        playHaptic("saveFailed");
      } finally {
        authOperationInFlightRef.current = false;
        setSocialBusyProviderId(null);
      }
    })();
  };

  // #1477 — `disabled` is reserved for genuinely inert states. A consent-blocked
  // button stays pressable so the tap can reach handleSocialSignIn and explain the
  // block; the guard there is what actually stops the sign-in.
  const socialSignInDisabled = authOperationBusy;

  // #990 + nativeReturn handoff — MUST be one ordered effect.
  // Returning from Google to `/login?provider=google&nativeReturn=1` used to
  // auto-start OAuth in a sibling effect while `getRedirectResult` was still
  // pending, which discarded the token / started a second Google trip (loop).
  // Resume first; only auto-start when there is no pending redirect result.
  // #1118 — a null resume after we left for Google must show a sticky banner,
  // never a silent bounce back to the login form.
  useEffect(() => {
    if (Platform.OS !== "web" || !liveAuth) {
      return;
    }
    if (firebaseRedirectResumeRef.current) {
      return;
    }
    firebaseRedirectResumeRef.current = true;

    const intentGeneration = captureMobileAuthIntent();
    void (async () => {
      const redirectAttemptId = nativeReturnRequested ? nativeState : undefined;
      const markedRedirectProvider = findPendingFirebaseSocialRedirect(
        ["facebook", "google", "apple", "x", "microsoft"],
        redirectAttemptId,
      );
      const busyProviderId =
        markedRedirectProvider ??
        (isBrowserSocialProviderId(requestedSocialProviderId)
          ? requestedSocialProviderId
          : "google");
      const providerLabel = socialProviderLabel(busyProviderId);
      try {
        const pending = await completeFirebaseSocialRedirect({
          clearUnboundUser: nativeReturnRequested,
          providerId: busyProviderId,
          redirectAttemptId,
        });
        if (pending?.idToken) {
          clearPendingFirebaseSocialRedirect(busyProviderId);
          clearNativeReturnAutoStarted(busyProviderId);
          authOperationInFlightRef.current = true;
          setSocialBusyProviderId(busyProviderId);
          setProviderError(null);
          try {
            const { exchangeFirebaseIdToken } = await import(
              "@mobile/auth/firebaseLogin"
            );
            // Redirect wiped React state — recover attestation from sessionStorage.
            const resumeAgeAttested =
              ageAttested || peekPendingAgeAttestation();
            const resumeReferralId = (await peekPendingReferralId()) ?? undefined;
            const session = await exchangeFirebaseIdToken({
              ...(resumeAgeAttested
                ? { ageAttested: true, termsEvidence: registrationTermsEvidence }
                : {}),
              apiUrl: env.apiUrl,
              country: selectedCountry.code,
              idToken: pending.idToken,
              intent: "register",
              market: marketRegion,
              referralId: resumeReferralId,
            });
            if (resumeAgeAttested) {
              consumePendingAgeAttestation();
            }
            if (resumeReferralId && session.is_new_user === true) {
              await consumePendingReferralId();
            }
            await completeSocialSession(session, intentGeneration, busyProviderId);
          } catch (error) {
            // The return trip is over and the member was not signed in (#5166).
            clearPendingConsent();
            const { getFirebaseLoginExchangeErrorKind } = await import(
              "@mobile/auth/firebaseLogin"
            );
            const exchangeKind = getFirebaseLoginExchangeErrorKind(error);
            const body =
              exchangeKind === "phone-link-required"
                ? socialLoginHeldCopy(busyProviderId)
                : error instanceof Error && error.message.trim()
                  ? error.message
                  : sendErrorCopy[toSendErrorKind(error)];
            setProviderError({
              body,
              kind: exchangeKind ?? toSendErrorKind(error),
              title: `Could not sign in with ${providerLabel}`,
            });
            toastCtx?.show(tc(body), {
              durationMs: AUTH_SOCIAL_TOAST_DURATION_MS,
            });
            emitLoginFailed(busyProviderId, toSendErrorKind(error));
            playHaptic("saveFailed");
          } finally {
            authOperationInFlightRef.current = false;
            setSocialBusyProviderId(null);
          }
          return;
        }

        const expectedRedirectReturn =
          readPendingFirebaseSocialRedirect(
            busyProviderId,
            redirectAttemptId,
          ) ||
          readNativeReturnAutoStarted(
            busyProviderId,
            redirectAttemptId,
          );
        if (expectedRedirectReturn) {
          clearPendingFirebaseSocialRedirect(busyProviderId);
          clearNativeReturnAutoStarted(busyProviderId);
          // Nothing came back to exchange: the attempt is over (#5166).
          clearPendingConsent();
          setProviderError({
            body: "Sign-in did not finish after you chose an account. Please try again. If it keeps happening, contact support.",
            kind: "redirect-resume-empty",
            title: `Could not sign in with ${providerLabel}`,
          });
          emitLoginFailed(busyProviderId, "generic");
          playHaptic("saveFailed");
          return;
        }

        if (!nativeReturnRequested || nativeReturnAutoStartedRef.current) {
          return;
        }
        if (!isBrowserSocialProviderId(requestedSocialProviderId)) {
          return;
        }
        // Prior auto-start in this tab already left for Google — do not loop.
        if (
          readNativeReturnAutoStarted(
            requestedSocialProviderId,
            nativeState,
          )
        ) {
          return;
        }
        const provider = authSocialProviders.find(
          (entry) => entry.id === requestedSocialProviderId,
        );
        if (!provider) {
          return;
        }
        // Create-account surface requires age before auto-starting OAuth.
        if (
          isCreateAccountSurface &&
          (!ageAttested || !privacyAccepted) &&
          (!peekPendingAgeAttestation() ||
            !peekPendingPrivacyAcceptance())
        ) {
          return;
        }
        nativeReturnAutoStartedRef.current = true;
        markNativeReturnAutoStarted(requestedSocialProviderId, nativeState);
        handleSocialSignIn(provider);
      } catch (error) {
        // Reading the redirect result failed: the attempt is over (#5166).
        clearPendingConsent();
        const kind = toSendErrorKind(error);
        const body = sendErrorCopy[kind];
        setProviderError({
          body,
          kind,
          title: `Could not sign in with ${providerLabel}`,
        });
        toastCtx?.show(tc(body), {
          durationMs: AUTH_SOCIAL_TOAST_DURATION_MS,
        });
        emitLoginFailed(busyProviderId, kind);
        playHaptic("saveFailed");
        authOperationInFlightRef.current = false;
        setSocialBusyProviderId(null);
      }
    })();
    // Once on mount for redirect resume + optional nativeReturn auto-start.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- ordered oauth resume
  }, [liveAuth, nativeReturnRequested, requestedSocialProviderId, authSocialProviders]);

  // Shared by the phone and email forms — consent is one screen-level state.
  const legalConsentAccessibilityLabel = [
    tc(webAuthPage.privacyLead),
    tc(webAuthPage.privacyNoticeLabel),
    tc(webAuthPage.legalConsentJoiner),
    tc(webAuthPage.termsOfServiceLabel),
  ].join(" ");
  const togglePrivacyAccepted = () =>
    setPrivacyAccepted((accepted) => !accepted);
  const privacyConsentRow = (
                    <Pressable
                      accessible={false}
                      focusable={false}
                      onPress={togglePrivacyAccepted}
                      style={[
                        styles.privacyWrap,
                        usesMobileFormLayout ? styles.privacyWrapMobile : null,
                        privacyConsentError ? styles.privacyWrapError : null,
                      ]}
                      ref={privacyRowRef}
                      testID={LEGAL_CONSENT_ROW_TEST_ID}
                    >
                      <MotionPressable
                        accessibilityLabel={legalConsentAccessibilityLabel}
                        // Native-only. RN has no cross-platform aria-describedby
                        // (accessibilityLabelledBy is Android-only and means label),
                        // so the hint is how a VoiceOver/TalkBack user on the
                        // checkbox learns it gates sign-in.
                        accessibilityHint={consentRowAccessibilityHint}
                        accessibilityRole="checkbox"
                        accessibilityState={{ checked: privacyAccepted }}
                        aria-checked={privacyAccepted}
                        hoverLift={false}
                        onBlur={() => setLegalConsentFocused(false)}
                        onFocus={() => setLegalConsentFocused(true)}
                        onPress={(event) => {
                          event.stopPropagation();
                          togglePrivacyAccepted();
                        }}
                        pressScale={motion.scale.subtlePress}
                        style={styles.legalConsentCheckboxControl}
                      >
                        <View
                          style={[
                            styles.checkbox,
                            webConsentCheckboxMotionStyle,
                            privacyAccepted ? styles.checkboxChecked : null,
                            privacyAccepted ? webConsentCheckboxGlowStyle : null,
                            legalConsentFocused ? styles.checkboxFocused : null,
                            legalConsentFocused ? webConsentCheckboxFocusStyle : null,
                          ]}
                          testID="legal-consent-checkbox-mark"
                        >
                          <Animated.View style={consentCheckmarkMotion}>
                            <Check color={colors.white} size={14} weight="bold" />
                          </Animated.View>
                        </View>
                      </MotionPressable>
                      <View
                        style={[
                          styles.privacyCopy,
                          usesMobileFormLayout ? styles.privacyCopyMobile : null,
                        ]}
                      >
                        <Text style={styles.privacyText}>
                          {tc(webAuthPage.privacyLead)}{" "}
                        </Text>
                        <Link asChild href="/privacy-notice">
                          <Pressable
                            accessibilityRole="link"
                            onPress={(event) => event.stopPropagation()}
                          >
                            <Text style={styles.privacyLink}>
                              {tc(webAuthPage.privacyNoticeLabel)}
                            </Text>
                          </Pressable>
                        </Link>
                        <Text style={styles.privacyText}>
                          {` ${tc(webAuthPage.legalConsentJoiner)} `}
                        </Text>
                        <Link asChild href="/terms-of-service">
                          <Pressable
                            accessibilityRole="link"
                            onPress={(event) => event.stopPropagation()}
                          >
                            <Text style={styles.privacyLink}>
                              {tc(webAuthPage.termsOfServiceLabel)}
                            </Text>
                          </Pressable>
                        </Link>
                      </View>
                    </Pressable>
  );

  // Terms §3.1 Thai majority — required on create-account surfaces (login phone
  // + social, register, email signup). Linking extra methods is Profile-side.
  const ageAttestationRow = showsAgeAttestationRow ? (
                    <MotionPressable
                      accessibilityLabel={webAuthPage.ageAttestationLabel}
                      accessibilityHint={consentRowAccessibilityHint}
                      accessibilityRole="checkbox"
                      accessibilityState={{ checked: ageAttested }}
                      // RN Web does not map accessibilityState.checked to aria-checked here, so
                      // the row announced as a checkbox with NO state. The privacy row already
                      // carries the explicit prop; this one was missed. It now gates every
                      // sign-in method, so an unreadable state is a dead end for AT users.
                      aria-checked={ageAttested}
                      hoverLift={false}
                      onPress={() => setAgeAttested((attested) => !attested)}
                      pressScale={motion.scale.subtlePress}
                      style={[
                        styles.privacyWrap,
                        usesMobileFormLayout ? styles.privacyWrapMobile : null,
                        ageConsentError ? styles.privacyWrapError : null,
                      ]}
                      testID={AGE_ATTESTATION_ROW_TEST_ID}
                    >
                      <View style={styles.checkboxHitArea}>
                        <View
                          style={[
                            styles.checkbox,
                            webConsentCheckboxMotionStyle,
                            ageAttested ? styles.checkboxChecked : null,
                            ageAttested ? webConsentCheckboxGlowStyle : null,
                          ]}
                        >
                          <Animated.View style={ageCheckmarkMotion}>
                            <Check color={colors.white} size={14} weight="bold" />
                          </Animated.View>
                        </View>
                      </View>
                      <View
                        style={[
                          styles.privacyCopy,
                          usesMobileFormLayout ? styles.privacyCopyMobile : null,
                        ]}
                      >
                        <Text style={styles.privacyText}>
                          {tc(webAuthPage.ageAttestationLabel)}
                        </Text>
                      </View>
                    </MotionPressable>
  ) : null;

  // #1477 — the spoken half of the block. Colour alone fails users with a colour
  // vision deficiency, so the text is what does the real work; the red border is
  // reinforcement. "above" is positionally correct: this renders under both rows.
  /*
   * The standing reason the gated controls are inert, shown UNDER the consent rows
   * (owner call) so the eye travels greyed control -> reason -> the boxes that fix
   * it. Reuses consentPromptMessage rather than adding a second string: it says
   * exactly this, and it is already translated.
   *
   * Not an alert — it is present before any interaction, so announcing it as one
   * would interrupt a screen reader with something that is not an error. The
   * per-control explanation stays on accessibilityState.disabled and the row hints.
   */
  const consentStandingHint = socialGateBlocks && !consentPromptVisible ? (
    <Text style={styles.consentStandingHintText} testID="legal-consent-hint">
      {consentPromptMessage}
    </Text>
  ) : null;

  const consentErrorNotice = consentPromptVisible ? (
    <Text
      accessibilityRole="alert"
      style={styles.consentErrorText}
      testID="legal-consent-error"
    >
      {consentPromptMessage}
    </Text>
  ) : null;

  // Send failures can happen both before the OTP screen and during resend.
  // Keep the same actionable notice beside the control that can recover.
  const sendErrorNotice = sendError || sendCooldownSeconds > 0 ? (
    <View>
      {sendError ? (
        <Text accessibilityRole="alert" style={styles.otpError}>
          {tc(sendErrorCopy[sendError])}
        </Text>
      ) : null}
      {sendCooldownSeconds > 0 ? (
        <Text accessibilityRole="timer" style={styles.otpError}>
          {sendCooldownLabel}
        </Text>
      ) : null}
    </View>
  ) : null;
  const phoneErrorNotice = sendErrorNotice ?? (
    showLocalPhoneValidationError ? (
      <Text accessibilityRole="alert" style={styles.otpError}>
        {tc(sendErrorCopy["invalid-phone"])}
      </Text>
    ) : null
  );

if (
    isDesignMixOn("guideSignIn") &&
    (mode === "login" || mode === "register") &&
    isMobileShell
  ) {
    return (
      <SignInGuide
        code={{
          maskedPhone,
          onChangePhone: handleChangePhone,
          value: otpInput,
          onChangeText: handleOtpChange,
          disabled: authOperationBusy,
          errorText: otpFailure ? tc(getOtpFailureCopy(otpFailure)) : null,
          notice: sendError
            ? tc(sendErrorCopy[sendError])
            : sendCooldownSeconds > 0
              ? sendCooldownLabel
              : null,
          canResend: canResendOtp,
          onResend: handleOtpResend,
          resendSecondsRemaining,
          resendCountdownLabel,
          // As drawn: Next stays grey until all 6 digits are in.
          canSubmit: canSubmitOtp && otpInput.length === 6,
          busy: otpSubmitBusy,
          onSubmit: handleOtpSubmit,
        }}
        banners={{
          lineNotice: shouldShowLineAppLoginNotice(mode)
            ? { title: lineAppLoginNoticeTitle, body: lineAppLoginNoticeBody }
            : null,
          providerError: providerError
            ? { title: providerError.title, body: providerError.body }
            : null,
          onDismissProviderError: () => setProviderError(null),
          mockSignIn: {
            available: mockSignInAvailable,
            busy: mockSignInBusy,
            onPress: handleMockSignIn,
          },
        }}
        consent={{
          privacyAccepted,
          ageAttested,
          onTogglePrivacy: togglePrivacyAccepted,
          onToggleAge: () => setAgeAttested((attested) => !attested),
        }}
        email={{
          value: emailInput,
          onChangeText: handleEmailChange,
          password: passwordInput,
          onPasswordChange: handlePasswordChange,
          signUp: emailMode === "signup",
          onModeChange: (signUp) => {
            setEmailMode(signUp ? "signup" : "signin");
            setEmailError(null);
          },
          errorText: emailError ? tc(emailAuthErrorCopy[emailError]) : null,
          // The ticks are asked for on the sheet, as on the phone page.
          canSubmit:
            emailInput.trim().length > 0 &&
            passwordInput.length > 0 &&
            !authOperationBusy,
          busy: emailBusy,
          disabled: authOperationBusy,
          onSubmit: handleEmailSubmit,
          onForgotPassword: handleOpenPasswordReset,
          onUsePhone: handleOpenPhoneAuth,
        }}
        method={authPhase === "email" ? "email" : "phone"}
        reset={
          authPhase === "email" && isPasswordResetSurface
            ? {
                value: emailInput,
                onChangeText: handleEmailChange,
                disabled: authOperationBusy,
                errorText: emailError ? tc(emailAuthErrorCopy[emailError]) : null,
                canSubmit: canSubmitPasswordReset,
                busy: emailBusy,
                onSubmit: handleForgotPassword,
                sentTo: resetSentMask,
                waitLabel: resetCooldownSeconds > 0 ? resetCooldownLabel : null,
                // Reset's only way back is sign-in (the toggle's own rule).
                onBack: handleEmailModeToggle,
              }
            : null
        }
        pageScrollRef={pageScrollRef}
        phase={authPhase === "otp" ? "otp" : "phone"}
        phone={{
          country: selectedCountry,
          countries: webAuthPage.countries,
          countryMenuOpen,
          onCountryPress: handleCountryMenuToggle,
          onCountrySelect: handleCountrySelect,
          onCountryClose: () => setCountryMenuOpen(false),
          value: phoneLocal,
          onChangeText: handlePhoneChange,
          focused: phoneFocused,
          onFocus: () => setPhoneFocused(true),
          onBlur: () => setPhoneFocused(false),
          onSubmit: handlePhoneSubmit,
          disabled: authOperationBusy,
          canSubmit: canSubmitPhoneBeforeAgreement,
          busy: otpSendBusy,
          notice: sendError
            ? tc(sendErrorCopy[sendError])
            : sendCooldownSeconds > 0
              ? sendCooldownLabel
              : showLocalPhoneValidationError
                ? tc(sendErrorCopy["invalid-phone"])
                : null,
          onEmailPress: (signUp) => {
            setEmailMode(signUp ? "signup" : "signin");
            handleOpenEmailAuth();
          },
        }}
        providers={
          guideSocialProviders.length > 0
            ? {
                list: guideSocialProviders,
                onPress: handleSocialSignIn,
                disabled: socialSignInDisabled,
                busyProviderId: socialBusyProviderId,
                renderIcon: (provider) => (
                  <SocialProviderIcon provider={provider} />
                ),
              }
            : null
        }
        recaptchaModal={liveAuth ? recaptchaModal : null}
        returning={
          signInB1On && rememberedSignIn
            ? {
                ...rememberedSignIn,
                onForget: () => void forgetRememberedSignIn(),
              }
            : null
        }
        startTab={
          (authPhase === "email" ? emailMode === "signup" : mode === "register")
            ? "new"
            : "member"
        }
        underDock={inTabs}
      />
    );
  }

  return (
    <View style={styles.viewport} testID={mode === "login" ? "login-screen" : "register-screen"}>
      <View
        style={[
          styles.shell,
          isDesktopShell ? styles.desktopShell : null,
          isMobileShell ? styles.phoneFrame : null,
          isTabletShell ? styles.tabletFrame : null,
        ]}
      >
        {isDesktopShell ? <CustomerDesktopHeader viewportWidth={width} /> : null}
        {/* A4 — KeyboardAwareScreen wraps the phone/OTP form so the on-screen keyboard
            never covers the focused field (the #1 bug-hunt finding). It supplies the
            keyboard-avoiding ScrollView and forwards contentContainerStyle, so the
            existing page padding/layout is unchanged; on web it is a layout no-op. */}
        <KeyboardAwareScreen
          {...bottomNavScrollProps}
          contentContainerStyle={[
            styles.page,
            isDesktopShell ? styles.pageDesktop : styles.pageMobile,
            usesMobileFormLayout ? styles.pageAuthMobile : null,
            isTabletShell ? styles.pageAuthTablet : null,
            {
              paddingTop: isDesktopShell ? 80 : Math.max(64, insets.top + 40),
            },
          ]}
          scrollRef={pageScrollRef}
          showsVerticalScrollIndicator={!usesMobileFormLayout}
        >
          <View
            style={[
              styles.authLayout,
              isWideDesktop ? styles.authLayoutDesktop : null,
              isDesktopShell ? { maxWidth: desktopContentWidth } : null,
              isTabletShell && tabletFrame ? { maxWidth: tabletFrame.maxWidth } : null,
            ]}
          >
            {isWideDesktop ? (
              <View style={styles.heroFrame}>
                <Image
                  alt={webAuthPage.heroAlt}
                  accessibilityIgnoresInvertColors
                  accessibilityLabel={webAuthPage.heroAlt}
                  resizeMode="cover"
                  source={authHeroImage}
                  style={styles.heroImage}
                />
              </View>
            ) : null}

            <View
              accessibilityLabel={`${title} form`}
              style={[
                styles.card,
                isWideDesktop ? styles.cardDesktop : null,
                !isWideDesktop ? styles.cardStacked : null,
                usesMobileFormLayout ? styles.cardMobile : null,
                isTabletShell ? styles.cardStackedTablet : null,
              ]}
              testID="auth-card"
            >
              <View
                style={[
                  styles.cardInner,
                  usesMobileFormLayout ? styles.cardInnerMobile : null,
                  isTabletShell ? styles.cardInnerTablet : null,
                ]}
              >
                <View
                  style={[
                    styles.brandBlock,
                    usesMobileFormLayout ? styles.brandBlockMobile : null,
                  ]}
                >
                  <Image
                    alt="GoGoCash logo"
                    accessibilityLabel="GoGoCash logo"
                    source={logoMarkImage}
                    style={[
                      styles.formLogo,
                      usesMobileFormLayout ? styles.formLogoMobile : null,
                    ]}
                  />
                  <Text style={styles.formTitle}>{title}</Text>
                  <Text style={styles.formSubtitle}>{tc(webAuthPage.subtitle)}</Text>
                </View>

                {shouldShowLineAppLoginNotice(mode) ? (
                  <View
                    style={styles.lineAppLoginNotice}
                    testID="line-app-login-notice"
                  >
                    <Text style={styles.lineAppLoginNoticeTitle}>
                      {tc(lineAppLoginNoticeTitle)}
                    </Text>
                    <Text style={styles.lineAppLoginNoticeBody}>
                      {tc(lineAppLoginNoticeBody)}
                    </Text>
                  </View>
                ) : null}

                {providerError ? (
                  <View
                    accessibilityRole="alert"
                    style={styles.authProviderErrorBanner}
                    testID="auth-provider-error-banner"
                  >
                    <View style={styles.authProviderErrorBannerCopy}>
                      <Text style={styles.authProviderErrorBannerTitle}>
                        {tc(providerError.title)}
                      </Text>
                      <Text style={styles.authProviderErrorBannerBody}>
                        {tc(providerError.body)}
                      </Text>
                    </View>
                    <Pressable
                      accessibilityLabel={tc("Close")}
                      accessibilityRole="button"
                      onPress={() => setProviderError(null)}
                      testID="auth-provider-error-dismiss"
                    >
                      <Text style={styles.authProviderErrorBannerDismiss}>
                        {tc("Close")}
                      </Text>
                    </Pressable>
                  </View>
                ) : null}

                {/* Local developer shortcut. Renders only when every guard in
                    isMockSignInEnabled() passes — opt-in flag, a token supplied
                    by the environment, a non-production build and a loopback or
                    private-network API host. Absent from every shipped build. */}
                {mockSignInAvailable ? (
                  <View style={styles.mockSignInCard} testID="mock-sign-in">
                    <Text style={styles.mockSignInKicker}>
                      QUICK ACCESS (INTERNAL USE)
                    </Text>
                    <Pressable
                      accessibilityLabel="Sign in with mock account"
                      accessibilityRole="button"
                      accessibilityState={{ busy: mockSignInBusy }}
                      disabled={mockSignInBusy}
                      onPress={handleMockSignIn}
                      style={styles.mockSignInButton}
                    >
                      <Text style={styles.mockSignInButtonText}>
                        Sign in with mock account
                      </Text>
                    </Pressable>
                    <Text style={styles.mockSignInHint}>
                      Local build only — not available in staging or production
                    </Text>
                  </View>
                ) : null}

                {authPhase === "phone" ? (
                  <View
                    style={[
                      styles.formStack,
                      usesMobileFormLayout ? styles.formStackMobile : null,
                    ]}
                  >
                    {countryMenuOpen && Platform.OS !== "web" ? (
                      <Pressable
                        accessibilityLabel="Close country menu"
                        accessibilityRole="button"
                        onPress={() => setCountryMenuOpen(false)}
                        style={styles.countryMenuBackdrop}
                      />
                    ) : null}
                    <View
                      style={[
                        styles.countryRow,
                        usesMobileFormLayout ? styles.countryRowMobile : null,
                      ]}
                    >
                      <Text style={styles.fieldLabel}>{tc(webAuthPage.selectCountryLabel)}</Text>
                      <View
                        ref={countryWrapRef}
                        style={[
                          styles.countrySelectWrap,
                          usesMobileFormLayout ? styles.countrySelectWrapMobile : null,
                        ]}
                      >
                        <MotionPressable
                          accessibilityLabel={webAuthPage.countryPlaceholder}
                          accessibilityRole="button"
                          accessibilityState={{
                            disabled: authOperationBusy,
                            expanded: countryMenuOpen,
                          }}
                          disabled={authOperationBusy}
                          hoverLift={false}
                          onPress={handleCountryMenuToggle}
                          pressScale={motion.scale.subtlePress}
                          style={[
                            styles.countrySelect,
                            usesMobileFormLayout ? styles.countrySelectMobile : null,
                            countryMenuOpen ? styles.countrySelectOpen : null,
                            authOperationBusy ? styles.phoneOtpTransitionDisabled : null,
                          ]}
                        >
                          <Text style={styles.countryFlag}>{selectedCountry.flag}</Text>
                          <Text style={styles.countryText}>{selectedCountry.label}</Text>
                          <Animated.View style={{ transform: [{ rotate: countryCaretRotate }] }}>
                            <ChevronDownIcon color="#2B6454" size={16} strokeWidth={2} />
                          </Animated.View>
                        </MotionPressable>
                        {countryMenuOpen ? (
                          <Animated.View
                            accessibilityRole="menu"
                            style={[styles.countryMenu, webCountryMenuShadowStyle, countryMenuMotion]}
                          >
                            {webAuthPage.countries.map((country) => {
                              const isSelected = country.code === selectedCountry.code;
                              return (
                                <MotionPressable
                                  accessibilityLabel={`${country.label} ${country.dialCode}`}
                                  accessibilityRole="menuitem"
                                  accessibilityState={{
                                    disabled: authOperationBusy,
                                    selected: isSelected,
                                  }}
                                  disabled={authOperationBusy}
                                  hoverLift={false}
                                  key={country.code}
                                  onPress={() => {
                                    // Only a real change ticks: the country already in use changes nothing.
                                    if (!isSelected) playHaptic("segmentChange");
                                    handleCountrySelect(country);
                                  }}
                                  pressScale={motion.scale.subtlePress}
                                  style={[
                                    styles.countryMenuItem,
                                    isSelected ? styles.countryMenuItemSelected : null,
                                    authOperationBusy
                                      ? styles.phoneOtpTransitionDisabled
                                      : null,
                                  ]}
                                >
                                  <Text style={styles.countryMenuFlag}>{country.flag}</Text>
                                  <Text style={styles.countryMenuLabel}>{country.label}</Text>
                                  <Text style={styles.countryMenuDial}>{country.dialCode}</Text>
                                  {isSelected ? (
                                    <Check color="#0E9F6E" size={16} weight="bold" />
                                  ) : (
                                    <View style={styles.countryMenuCheckSpacer} />
                                  )}
                                </MotionPressable>
                              );
                            })}
                          </Animated.View>
                        ) : null}
                      </View>
                    </View>

                    <View style={styles.fieldGroup}>
                      <Text style={styles.fieldLabel}>{tc(webAuthPage.phoneLabelByMode[mode])}</Text>
                      <View style={styles.phoneRow}>
                        <View
                          style={[
                            styles.dialCodeBox,
                            usesMobileFormLayout ? styles.dialCodeBoxMobile : null,
                          ]}
                        >
                          <Text style={styles.dialCodeText}>
                            {selectedCountry.dialCode}
                          </Text>
                        </View>
                        <TextInput
                          accessibilityLabel={tc(webAuthPage.phonePlaceholder)}
                          accessibilityState={{ disabled: authOperationBusy }}
                          autoComplete="tel"
                          textContentType="telephoneNumber"
                          editable={!authOperationBusy}
                          keyboardType="phone-pad"
                          onBlur={() => setPhoneFocused(false)}
                          onChangeText={handlePhoneChange}
                          onFocus={() => setPhoneFocused(true)}
                          onSubmitEditing={handlePhoneSubmit}
                          placeholder={tc(webAuthPage.phonePlaceholder)}
                          placeholderTextColor={colors.placeholder}
                          returnKeyType="done"
                          style={[
                            styles.phoneInput,
                            usesMobileFormLayout ? styles.phoneInputMobile : null,
                            phoneFocused ? styles.phoneInputFocused : null,
                            authOperationBusy ? styles.phoneOtpTransitionDisabled : null,
                          ]}
                          value={phoneLocal}
                        />
                      </View>
                      {phoneErrorNotice}
                    </View>

                    {/*
                      "Did a friend invite you?" — with the FIELDS, directly
                      under the number, because it is another thing you type.
                      The first attempt put it below the button among the links,
                      where three dividing rules already stack; it read as
                      clutter because it was. Never on the OTP step: a second
                      code field beside the six-digit one is confusing.
                    */}
                    <InviteCodeField />

                    {privacyConsentRow}
                    {ageAttestationRow}
                    {consentStandingHint}
                    {consentErrorNotice}

                    <MotionPressable
                      accessibilityRole="button"
                      accessibilityState={{ disabled: !canSubmitPhone }}
                      disabled={!canSubmitPhone}
                      hoverLift={false}
                      onPress={handlePhoneSubmit}
                      pressScale={motion.scale.subtlePress}
                      style={[
                        styles.primaryAction,
                        usesFullWidthPrimaryAction ? styles.primaryActionMobile : null,
                        !canSubmitPhone ? styles.primaryActionDisabled : null,
                      ]}
                    >
                      <Text
                        style={[
                          styles.primaryActionText,
                          usesMobileFormLayout ? styles.primaryActionTextMobile : null,
                          !canSubmitPhone ? styles.primaryActionTextDisabled : null,
                        ]}
                      >
                        {title}
                      </Text>
                    </MotionPressable>

                    <MotionPressable
                      accessibilityRole="button"
                      accessibilityState={{ disabled: authOperationBusy }}
                      disabled={authOperationBusy}
                      hitSlop={8}
                      hoverLift={false}
                      onPress={handleOpenEmailAuth}
                      pressScale={motion.scale.subtlePress}
                      style={[
                        styles.changePhoneButton,
                        authOperationBusy ? styles.phoneOtpTransitionDisabled : null,
                      ]}
                    >
                      <Text style={styles.changePhoneText}>
                        {tc(usesMobileFormLayout ? "Use email instead" : "Sign in with email")}
                      </Text>
                    </MotionPressable>
                  </View>
                ) : authPhase === "email" ? (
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
                              : "Sign in with email"
                        )}
                      </Text>
                      {isPasswordResetSurface ? (
                        <Text style={styles.resetSentHint}>
                          {tc(
                            "Enter the email address for your account and we will send you a link to set a new password."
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
                          autoComplete={emailMode === "signup" ? "new-password" : "current-password"}
                          editable={!authOperationBusy}
                          textContentType={emailMode === "signup" ? "newPassword" : "password"}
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
                            authOperationBusy
                              ? styles.phoneOtpTransitionDisabled
                              : null,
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
                      onPress={isPasswordResetSurface ? handleForgotPassword : handleEmailSubmit}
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
                              : "Sign in"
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
                              : "Already have an account? Sign in"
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
                        <Text style={styles.changePhoneText}>{tc("Use phone number instead")}</Text>
                      </MotionPressable>
                    )}
                  </View>
                ) : (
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
                      <Text style={styles.changePhoneText}>{tc(webAuthPage.otp.changeNumber)}</Text>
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
                )}

                {authSocialProviders.length > 0 ? (
                  <View
                    style={[
                      styles.socialBlock,
                      usesMobileFormLayout ? styles.socialBlockMobile : null,
                    ]}
                  >
                    <View style={styles.dividerRow}>
                      <View style={styles.dividerLine} />
                      <Text
                        style={[
                          styles.dividerText,
                          usesMobileFormLayout ? styles.dividerTextMobile : null,
                        ]}
                      >
                        {tc(dividerText)}
                      </Text>
                      <View style={styles.dividerLine} />
                    </View>
                    {usesDesktopSocialLayout ? (
                      <View style={styles.socialStackDesktop}>
                        {authSocialProviders.map((provider) => (
                          <SocialProviderButton
                            blocked={socialConsentMissing}
                            blockedHint={consentBlockedHint}
                            disabled={socialSignInDisabled}
                            key={provider.id}
                            onPress={() => handleSocialSignIn(provider)}
                            provider={provider}
                            variant="row"
                          />
                        ))}
                      </View>
                    ) : (
                      <View style={styles.socialGridMobile}>
                        {authSocialProviders.map((provider) => (
                          <SocialProviderButton
                            blocked={socialConsentMissing}
                            blockedHint={consentBlockedHint}
                            disabled={socialSignInDisabled}
                            isMobile
                            key={provider.id}
                            onPress={() => handleSocialSignIn(provider)}
                            provider={provider}
                            variant={usesSoloSocialRow ? "row" : "tile"}
                          />
                        ))}
                      </View>
                    )}
                  </View>
                ) : null}

                {/* "Create new account" is disabled for launch (founder,
                    2026-07-12): only the register screen keeps its back-link
                    to login. Email signup inside the email phase stays. */}
                {!isDesktopShell && mode === "register" ? (
                  <Link asChild href="/login">
                    <Pressable style={styles.modeLink}>
                      <Text style={styles.modeLinkText}>{tc("Already have an account")}</Text>
                    </Pressable>
                  </Link>
                ) : null}
              </View>
              </View>
            </View>
            {isDesktopShell ? (
              <View style={styles.desktopFooter}>
                <CustomerDesktopFooter
                  horizontalPadding={authDesktopPageHorizontalPadding}
                  viewportWidth={width}
                />
              </View>
            ) : null}
          </KeyboardAwareScreen>
        </View>
      {/* Signed-out users land here from any bottom-nav tab (auth guard
          redirect) — keep the bar so they can always navigate away. */}
      {isMobileShell ? <CustomerMobileBottomNav bottomInset={insets.bottom} /> : null}
      <CustomerCookieConsentBanner isDesktop={isDesktopShell} />
      {liveAuth ? recaptchaModal : null}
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
  const activeIndex = isFocused && value.length < otpDigits.length ? value.length : -1;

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

function SocialProviderButton({
  blocked = false,
  blockedHint,
  disabled = false,
  isMobile = false,
  onPress,
  provider,
  variant = "tile",
}: {
  // #1477 — `blocked` means "refused until consent is given": still pressable, so
  // the tap can explain itself. `disabled` means inert (an auth call in flight).
  blocked?: boolean;
  blockedHint?: string;
  disabled?: boolean;
  isMobile?: boolean;
  onPress: () => void;
  provider: SocialProvider;
  variant?: "tile" | "row";
}) {
  const styles = useThemedStyles(createAuthScreenStyles);
  const [hovered, setHovered] = useState(false);
  const isRow = variant === "row";
  const label = isRow ? `Continue with ${provider.label}` : provider.label;

  const handlePress = () => {
    if (disabled) {
      return;
    }
    onPress();
  };

  return (
    <MotionPressable
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      // Native-only (RNW does not map it): says what is required BEFORE the user
      // spends a tap finding out. aria-invalid used to live here — dropped, it is
      // not a supported ARIA attribute on role="button" and RN ignores it outright.
      accessibilityHint={blocked ? blockedHint : undefined}
      disabled={disabled}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      onPress={handlePress}
      pressScale={motion.scale.subtlePress}
      style={[
        styles.socialButton,
        webSocialButtonRestStyle,
        isRow ? styles.socialButtonRow : null,
        isMobile ? styles.socialButtonMobile : null,
        // Order matters: the mobile block clears the row height and pins the
        // two-column basis, so the solo full-width geometry has to land after it.
        isRow && isMobile ? styles.socialButtonRowMobile : null,
        hovered ? styles.socialButtonHovered : null,
        // Only a TRULY inert control gets dimmed. A consent-blocked button is
        // interactive, so it loses WCAG's inactive-component exemption and its
        // label must keep full contrast — colors.muted on card is already only
        // 4.00:1, and opacity 0.55 drove it to ~1.95:1. It also should not look
        // dead when tapping it does something.
        disabled ? styles.socialButtonDisabled : null,
      ]}
    >
      {isRow ? (
        // Row layout follows Google's sign-in button: the logo is left-aligned
        // and the text centred. Every icon gets the same slot, so the icons
        // line up in one column whatever the label length.
        <View style={styles.socialIconSlotRow}>
          <SocialProviderIcon provider={provider} size={SOCIAL_ROW_ICON_SIZE} />
        </View>
      ) : (
        <SocialProviderIcon provider={provider} />
      )}
      <Text
        numberOfLines={1}
        style={[styles.socialLabel, isRow ? styles.socialLabelRow : null]}
      >
        {label}
      </Text>
      {/* Empty twin of the icon slot: the label then centres on the whole
          button instead of on the space to the right of the icon. */}
      {isRow ? <View style={styles.socialIconSlotRow} /> : null}
    </MotionPressable>
  );
}

function SocialProviderIcon({
  provider,
  size,
}: {
  provider: SocialProvider;
  size?: number;
}) {
  const { colors } = useTheme();
  const monochromeBrandFill = (lightHex: string) => pickThemed(colors, lightHex, colors.ink);

  if (provider.id === "facebook") {
    return <FacebookBrandIcon size={size} />;
  }

  if (provider.id === "google") {
    return <GoogleBrandIcon size={size} />;
  }

  if (provider.id === "line") {
    return <LineBrandIcon size={size} />;
  }

  if (provider.id === "telegram") {
    return <TelegramBrandIcon size={size} />;
  }

  if (provider.id === "apple") {
    return <AppleBrandIcon fill={monochromeBrandFill("#3B3B3B")} size={size} />;
  }

  if (provider.id === "x") {
    return <XBrandIcon fill={monochromeBrandFill("#000000")} size={size} />;
  }

  if (provider.id === "microsoft") {
    return <MicrosoftBrandIcon size={size} />;
  }

  return <WalletConnectBrandIcon size={size} />;
}

function FacebookBrandIcon({ size = 24 }: { size?: number }) {
  return (
    <Svg height={size} viewBox="0 0 24 24" width={size}>
      <Path
        d="M24 12C24 17.9897 19.6116 22.9542 13.875 23.8542V15.4688H16.6711L17.2031 12H13.875V9.74906C13.875 8.79984 14.34 7.875 15.8306 7.875H17.3438V4.92188C17.3438 4.92188 15.9703 4.6875 14.6573 4.6875C11.9166 4.6875 10.125 6.34875 10.125 9.35625V12H7.07812V15.4688H10.125V23.8542C4.38844 22.9542 0 17.9897 0 12C0 5.37281 5.37281 0 12 0C18.6272 0 24 5.37281 24 12Z"
        fill="#1877F2"
      />
      <Path
        d="M16.6711 15.4688L17.2031 12H13.875V9.74902C13.875 8.80003 14.3399 7.875 15.8306 7.875H17.3438V4.92188C17.3438 4.92188 15.9705 4.6875 14.6576 4.6875C11.9165 4.6875 10.125 6.34875 10.125 9.35625V12H7.07812V15.4688H10.125V23.8542C10.736 23.95 11.3621 24 12 24C12.6379 24 13.264 23.95 13.875 23.8542V15.4688H16.6711Z"
        fill="#FFFFFF"
      />
    </Svg>
  );
}

function GoogleBrandIcon({ size = 24 }: { size?: number }) {
  return (
    <Svg height={size} viewBox="0 0 24 24" width={size}>
      <Path
        d="M5.31891 14.5066L4.4835 17.6252L1.43011 17.6898C0.517594 15.9973 0 14.0609 0 12.0031C0 10.0132 0.483938 8.13667 1.34175 6.48438H1.34241L4.06078 6.98275L5.25159 9.68481C5.00236 10.4114 4.86652 11.1914 4.86652 12.0031C4.86661 12.8839 5.02617 13.7279 5.31891 14.5066Z"
        fill="#FBBB00"
      />
      <Path
        d="M23.7921 9.75781C23.93 10.4837 24.0018 11.2334 24.0018 11.9996C24.0018 12.8587 23.9115 13.6967 23.7394 14.5051C23.1553 17.2558 21.6289 19.6578 19.5144 21.3576L19.5137 21.3569L16.0898 21.1822L15.6052 18.1572C17.0083 17.3343 18.1048 16.0466 18.6823 14.5051H12.2656V9.75781H18.776H23.7921Z"
        fill="#518EF8"
      />
      <Path
        d="M19.5114 21.3538L19.5121 21.3545C17.4556 23.0074 14.8433 23.9965 11.9996 23.9965C7.42969 23.9965 3.45652 21.4422 1.42969 17.6833L5.31848 14.5C6.33187 17.2046 8.94089 19.1299 11.9996 19.1299C13.3143 19.1299 14.546 18.7745 15.6029 18.154L19.5114 21.3538Z"
        fill="#28B446"
      />
      <Path
        d="M19.6616 2.76262L15.7741 5.94525C14.6803 5.26153 13.3872 4.86656 12.002 4.86656C8.87408 4.86656 6.21627 6.88017 5.25364 9.68175L1.34441 6.48131H1.34375C3.34091 2.63077 7.36419 0 12.002 0C14.9136 0 17.5833 1.03716 19.6616 2.76262Z"
        fill="#F14336"
      />
    </Svg>
  );
}

function LineBrandIcon({ size = 24 }: { size?: number }) {
  return (
    <Svg height={size} viewBox="0 0 24 24" width={size}>
      <Path
        d="M19.3627 9.86356C19.4475 9.86064 19.5319 9.8748 19.611 9.90521C19.6901 9.93561 19.7623 9.98163 19.8233 10.0405C19.8842 10.0994 19.9327 10.17 19.9658 10.248C19.9989 10.326 20.016 10.4099 20.016 10.4947C20.016 10.5794 19.9989 10.6633 19.9658 10.7414C19.9327 10.8194 19.8842 10.89 19.8233 10.9489C19.7623 11.0077 19.6901 11.0538 19.611 11.0842C19.5319 11.1146 19.4475 11.1287 19.3627 11.1258H17.6085V12.2508H19.3627C19.448 12.2466 19.5331 12.2598 19.6131 12.2896C19.6931 12.3193 19.7662 12.365 19.828 12.4238C19.8897 12.4827 19.9389 12.5535 19.9725 12.6319C20.0062 12.7103 20.0235 12.7947 20.0235 12.8801C20.0235 12.9654 20.0062 13.0498 19.9725 13.1282C19.9389 13.2067 19.8897 13.2774 19.828 13.3363C19.7662 13.3951 19.6931 13.4408 19.6131 13.4705C19.5331 13.5003 19.448 13.5135 19.3627 13.5093H16.98C16.8134 13.5087 16.6539 13.4422 16.5362 13.3243C16.4186 13.2063 16.3524 13.0466 16.3522 12.8801V8.11006C16.3522 7.76281 16.6335 7.47781 16.98 7.47781H19.3673C19.5292 7.48618 19.6817 7.55653 19.7932 7.67429C19.9047 7.79204 19.9666 7.94818 19.9662 8.11035C19.9657 8.27251 19.9028 8.42828 19.7906 8.54537C19.6784 8.66247 19.5255 8.73191 19.3635 8.73931H17.6092V9.86431L19.3627 9.86356ZM15.5123 12.8793C15.5109 13.0464 15.4436 13.2061 15.325 13.3238C15.2065 13.4415 15.0463 13.5076 14.8793 13.5078C14.7803 13.5088 14.6826 13.4867 14.5937 13.4434C14.5048 13.4 14.4272 13.3366 14.367 13.2581L11.9257 9.93781V12.8786C11.9257 13.0454 11.8595 13.2055 11.7414 13.3235C11.6234 13.4415 11.4634 13.5078 11.2965 13.5078C11.1296 13.5078 10.9696 13.4415 10.8516 13.3235C10.7335 13.2055 10.6672 13.0454 10.6672 12.8786V8.10856C10.6672 7.83931 10.8435 7.59781 11.097 7.51156C11.1598 7.49011 11.2257 7.47921 11.292 7.47931C11.487 7.47931 11.667 7.58506 11.7878 7.73356L14.2485 11.0613V8.10856C14.2485 7.76131 14.5297 7.47631 14.8778 7.47631C15.2257 7.47631 15.5107 7.76131 15.5107 8.10856L15.5123 12.8793ZM9.77025 12.8793C9.76946 13.0466 9.70239 13.2068 9.58375 13.3247C9.4651 13.4426 9.30454 13.5088 9.13725 13.5086C8.9712 13.5072 8.81242 13.4403 8.69543 13.3225C8.57843 13.2046 8.51269 13.0454 8.5125 12.8793V8.10931C8.5125 7.76206 8.79375 7.47706 9.14175 7.47706C9.48975 7.47706 9.771 7.76206 9.771 8.10931L9.77025 12.8793ZM7.305 13.5086H4.91775C4.75064 13.5082 4.59042 13.4419 4.4719 13.3241C4.35339 13.2062 4.28613 13.0464 4.28475 12.8793V8.10931C4.28475 7.76206 4.56975 7.47706 4.91775 7.47706C5.26575 7.47706 5.547 7.76206 5.547 8.10931V12.2501H7.305C7.47189 12.2501 7.63194 12.3164 7.74995 12.4344C7.86795 12.5524 7.93425 12.7124 7.93425 12.8793C7.93425 13.0462 7.86795 13.2063 7.74995 13.3243C7.63194 13.4423 7.47189 13.5086 7.305 13.5086ZM24 10.3121C24 4.94131 18.6128 0.570312 12 0.570312C5.38725 0.570312 0 4.94131 0 10.3121C0 15.1248 4.26975 19.1561 10.035 19.9218C10.4257 20.0036 10.9567 20.1798 11.094 20.5121C11.2148 20.8121 11.172 21.2771 11.133 21.5943L10.9688 22.6136C10.9215 22.9143 10.7265 23.7978 12.0157 23.2586C13.3088 22.7193 18.9338 19.1808 21.453 16.2813C23.1758 14.3951 24 12.4571 24 10.3121Z"
        fill="#00C500"
      />
    </Svg>
  );
}

function TelegramBrandIcon({ size = 24 }: { size?: number }) {
  return (
    <Svg height={size} viewBox="0 0 24 24" width={size}>
      <Defs>
        <LinearGradient id="telegramBrandGradient" x1="12" x2="12" y1="0" y2="24">
          <Stop stopColor="#2AABEE" />
          <Stop offset="1" stopColor="#229ED9" />
        </LinearGradient>
      </Defs>
      <Path
        d="M12 0C8.81812 0 5.76375 1.26506 3.51562 3.51469C1.2652 5.76522 0.000643966 8.81734 0 12C0 15.1813 1.26562 18.2357 3.51562 20.4853C5.76375 22.7349 8.81812 24 12 24C15.1819 24 18.2362 22.7349 20.4844 20.4853C22.7344 18.2357 24 15.1813 24 12C24 8.81869 22.7344 5.76431 20.4844 3.51469C18.2362 1.26506 15.1819 0 12 0Z"
        fill="url(#telegramBrandGradient)"
      />
      <Path
        d="M5.43477 11.876C8.93352 10.352 11.266 9.34723 12.4323 8.86173C15.766 7.47554 16.4579 7.23479 16.9098 7.22663C17.0091 7.22504 17.2304 7.2496 17.3748 7.36632C17.4948 7.46476 17.5285 7.59788 17.5454 7.69135C17.5604 7.78473 17.581 7.99754 17.5641 8.16367C17.3841 10.0612 16.6023 14.6658 16.2048 16.7911C16.0379 17.6904 15.706 17.9919 15.3854 18.0213C14.6879 18.0854 14.1591 17.5608 13.4841 17.1185C12.4285 16.426 11.8323 15.9952 10.8066 15.3196C9.62165 14.5389 10.3904 14.1097 11.0654 13.4084C11.2416 13.2249 14.3129 10.432 14.371 10.1787C14.3785 10.147 14.386 10.0289 14.3148 9.96666C14.2454 9.90423 14.1423 9.9256 14.0673 9.94248C13.9604 9.96648 12.2748 11.0817 9.00477 13.288C8.52665 13.6169 8.09352 13.7772 7.70352 13.7688C7.27602 13.7596 6.45102 13.5265 5.8379 13.3274C5.0879 13.0831 4.48977 12.9539 4.54227 12.539C4.56852 12.323 4.86665 12.1019 5.43477 11.876Z"
        fill="#FFFFFF"
      />
    </Svg>
  );
}

function AppleBrandIcon({ fill, size = 24 }: { fill: string; size?: number }) {
  return (
    <Svg height={size} viewBox="0 0 24 24" width={size}>
      <Path
        d="M21.2798 18.424C20.932 19.2275 20.5203 19.9672 20.0433 20.6472C19.393 21.5743 18.8606 22.216 18.4503 22.5724C17.8143 23.1573 17.1329 23.4568 16.4031 23.4739C15.8792 23.4739 15.2475 23.3248 14.5121 23.0224C13.7742 22.7214 13.0962 22.5724 12.4762 22.5724C11.826 22.5724 11.1286 22.7214 10.3827 23.0224C9.63565 23.3248 9.03383 23.4824 8.5737 23.498C7.87393 23.5278 7.17643 23.2197 6.4802 22.5724C6.03583 22.1848 5.48002 21.5204 4.81417 20.5791C4.09977 19.5739 3.51244 18.4084 3.05231 17.0795C2.55953 15.6442 2.3125 14.2543 2.3125 12.9087C2.3125 11.3673 2.64556 10.0379 3.31269 8.92385C3.83698 8.029 4.53449 7.32312 5.40747 6.80493C6.28045 6.28674 7.2237 6.02267 8.23951 6.00578C8.79532 6.00578 9.5242 6.1777 10.43 6.51559C11.3332 6.85462 11.9131 7.02655 12.1674 7.02655C12.3575 7.02655 13.0018 6.82552 14.094 6.42473C15.1268 6.05305 15.9985 5.89916 16.7126 5.95978C18.6477 6.11595 20.1015 6.87876 21.0683 8.25303C19.3377 9.30163 18.4816 10.7703 18.4986 12.6544C18.5142 14.122 19.0466 15.3432 20.0929 16.3129C20.5671 16.7629 21.0967 17.1107 21.6859 17.3578C21.5581 17.7283 21.4232 18.0832 21.2798 18.424ZM16.8418 0.960131C16.8418 2.11039 16.4216 3.18439 15.5839 4.17847C14.5731 5.36023 13.3505 6.04311 12.0246 5.93536C12.0077 5.79736 11.9979 5.65213 11.9979 5.49951C11.9979 4.39526 12.4786 3.21349 13.3323 2.24724C13.7585 1.75801 14.3005 1.35122 14.9579 1.02671C15.6138 0.707053 16.2342 0.530273 16.8177 0.5C16.8347 0.653772 16.8418 0.807554 16.8418 0.960116V0.960131Z"
        fill={fill}
      />
    </Svg>
  );
}

function XBrandIcon({ fill, size = 24 }: { fill: string; size?: number }) {
  return (
    <Svg height={size} viewBox="0 0 24 24" width={size}>
      <Path
        d="M13.9379 10.392L21.5324 1.5H19.7324L13.1399 9.2205L7.87188 1.5H1.79688L9.76188 13.176L1.79688 22.5H3.59688L10.5599 14.346L16.1234 22.5H22.1984L13.9379 10.392ZM11.4734 13.278L10.6664 12.1155L4.24488 2.865H7.00938L12.1904 10.3305L12.9974 11.493L19.7339 21.198H16.9694L11.4734 13.278Z"
        fill={fill}
      />
    </Svg>
  );
}

function MicrosoftBrandIcon({ size = 18 }: { size?: number }) {
  return (
    <Svg height={size} viewBox="0 0 18 18" width={size}>
      <Path d="M8.55464 8.55464H0V0H8.55464V8.55464Z" fill="#F1511B" />
      <Path d="M17.9999 8.55464H9.44531V0H17.9999V8.55464Z" fill="#80CC28" />
      <Path d="M8.55443 18H0V9.44531H8.55443V18Z" fill="#00ADEF" />
      <Path d="M17.9999 18H9.44531V9.44531H17.9999V18Z" fill="#FBBC09" />
    </Svg>
  );
}

function WalletConnectBrandIcon({ size = 18 }: { size?: number }) {
  return (
    <Svg height={size} viewBox="0 0 18 18" width={size}>
      <Rect fill="#3B99FC" height={18} rx={6} width={18} />
      <Path
        d="M3.6842 6.10975C6.6192 3.29675 11.3792 3.29675 14.3142 6.10975L14.6672 6.44875C14.702 6.48148 14.7298 6.52099 14.7487 6.56484C14.7677 6.6087 14.7775 6.65597 14.7775 6.70375C14.7775 6.75153 14.7677 6.7988 14.7487 6.84266C14.7298 6.88651 14.702 6.92602 14.6672 6.95875L13.4592 8.11675C13.4232 8.15064 13.3756 8.16952 13.3262 8.16952C13.2768 8.16952 13.2292 8.15064 13.1932 8.11675L12.7072 7.65075C10.6592 5.68775 7.3392 5.68775 5.2912 7.65075L4.7712 8.14875C4.73521 8.18264 4.68764 8.20152 4.6382 8.20152C4.58876 8.20152 4.54119 8.18264 4.5052 8.14875L3.2962 6.99175C3.26139 6.95902 3.23365 6.91951 3.21469 6.87566C3.19572 6.8318 3.18594 6.78453 3.18594 6.73675C3.18594 6.68897 3.19572 6.6417 3.21469 6.59784C3.23365 6.55399 3.26139 6.51448 3.2962 6.48175L3.6842 6.10975ZM16.8142 8.50575L17.8892 9.53575C17.924 9.56848 17.9518 9.60799 17.9707 9.65184C17.9897 9.6957 17.9995 9.74297 17.9995 9.79075C17.9995 9.83853 17.9897 9.8858 17.9707 9.92966C17.9518 9.97351 17.924 10.013 17.8892 10.0457L13.0392 14.6938C12.9671 14.7608 12.8722 14.7981 12.7737 14.7981C12.6752 14.7981 12.5804 14.7608 12.5082 14.6938L9.0652 11.3947C9.04726 11.3781 9.02368 11.3688 8.9992 11.3688C8.97472 11.3688 8.95114 11.3781 8.9332 11.3947L5.4912 14.6947C5.419 14.7621 5.32394 14.7995 5.2252 14.7995C5.12647 14.7995 5.03141 14.7621 4.9592 14.6947L0.109201 10.0448C0.0747049 10.012 0.0472318 9.97266 0.0284572 9.92899C0.00968253 9.88532 0 9.83828 0 9.79075C0 9.74322 0.00968253 9.69618 0.0284572 9.65251C0.0472318 9.60884 0.0747049 9.56945 0.109201 9.53675L1.1852 8.50575C1.25702 8.43803 1.35199 8.40031 1.4507 8.40031C1.54941 8.40031 1.64439 8.43803 1.7162 8.50575L5.1582 11.8047C5.1762 11.8217 5.19998 11.8311 5.2247 11.8311C5.24942 11.8311 5.27321 11.8217 5.2912 11.8047L8.7332 8.50475C8.80507 8.43674 8.90026 8.39884 8.9992 8.39884C9.09815 8.39884 9.19333 8.43674 9.2652 8.50475L12.7072 11.8047C12.7252 11.8217 12.749 11.8311 12.7737 11.8311C12.7984 11.8311 12.8222 11.8217 12.8402 11.8047L16.2822 8.50475C16.3544 8.43769 16.4492 8.40042 16.5477 8.40042C16.6462 8.40042 16.741 8.43769 16.8132 8.50475"
        fill="#FFFFFF"
      />
    </Svg>
  );
}

function createAuthScreenStyles(colors: ThemeColors) {
  return StyleSheet.create({
  viewport: {
    alignItems: "center",
    backgroundColor: colors.background,
    flex: 1,
  },
  shell: {
    backgroundColor: colors.background,
    flex: 1,
    width: "100%",
  },
  desktopShell: {
    maxWidth: "100%",
  },
  phoneFrame: {
    maxWidth: mobileShellLayout.bottomNavMaxWidth,
  },
  tabletFrame: {
    alignSelf: "center",
    maxWidth: mobileShellLayout.tabletContentMaxWidth,
    width: "100%",
  },
  page: {
    flexGrow: 1,
  },
  pageDesktop: {
    alignItems: "center",
    paddingHorizontal: authDesktopPageHorizontalPadding,
  },
  pageMobile: {
    paddingBottom: mobileShellLayout.bottomNavClearance,
    paddingHorizontal: mobileShellLayout.contentHorizontalPadding,
  },
  pageAuthMobile: {
    // Floating nav + Wallet FAB (#992) covered Facebook/LINE on Seeker Chrome.
    // Clearance + FAB overhang keeps the full social grid tappable.
    paddingBottom: mobileShellLayout.bottomNavClearance + mobileShellLayout.authSocialFabClearance,
    paddingHorizontal: 20,
  },
  pageAuthTablet: {
    paddingHorizontal: mobileShellLayout.tabletContentHorizontalPadding,
  },
  authLayout: {
    alignItems: "center",
    alignSelf: "center",
    gap: 28,
    maxWidth: webAuthPage.desktop.maxWidth,
    width: "100%",
  },
  authLayoutDesktop: {
    alignItems: "stretch",
    flexDirection: "row",
    gap: webAuthPage.desktop.contentGap,
    justifyContent: "center",
  },
  desktopFooter: {
    // Push the footer to the bottom of the (flex-grow) scroll content so there's no grey shell gap
    // below it when the auth content is shorter than the viewport — absorbs free space above instead.
    marginTop: "auto",
    width: "100%",
  },
  heroFrame: {
    backgroundColor: colors.card,
    borderColor: colors.border,
    borderRadius: 24,
    borderWidth: 2,
    height: webAuthPage.desktop.cardHeight,
    maxWidth: webAuthPage.desktop.heroWidth,
    overflow: "hidden",
    width: webAuthPage.desktop.heroWidth,
  },
  heroImage: {
    height: "100%",
    width: "100%",
  },
  card: {
    backgroundColor: colors.card,
    borderColor: colors.border,
    borderRadius: 24,
    borderWidth: 2,
    overflow: "hidden",
  },
  cardDesktop: {
    // #1228 — minHeight, not height. A fixed 690 (the hero frame's size) plus
    // `card`'s overflow:hidden cropped the bottom of the form once it grew past
    // the design's original length: country + phone + BOTH consents (privacy +
    // the Thai age attestation, which wraps) + Sign in + email link + divider +
    // two social buttons. The page ScrollView scrolls the page, not the card
    // interior, so the clipped social buttons were unreachable — a sign-in
    // blocker. The card now grows; `heroFrame` keeps the fixed 690 and the row's
    // align-items:stretch leaves it alone because its height is not auto.
    minHeight: webAuthPage.desktop.cardHeight,
    maxWidth: webAuthPage.desktop.formCardWidth,
    width: webAuthPage.desktop.formCardWidth,
  },
  cardStacked: {
    maxWidth: webAuthPage.desktop.formCardWidth,
    width: "100%",
  },
  cardMobile: {
    backgroundColor: colors.background,
    borderRadius: 0,
    borderWidth: 0,
    overflow: "visible",
  },
  cardStackedTablet: {
    maxWidth: "100%",
    width: "100%",
  },
  // Deliberately warning-coloured and unmistakably "not product UI" — this card
  // only ever renders on a local developer build (see mockSignIn.ts).
  mockSignInCard: {
    alignItems: "center",
    borderColor: "#B45309",
    borderRadius: 12,
    borderWidth: 1,
    gap: 8,
    marginBottom: 20,
    paddingHorizontal: 16,
    paddingVertical: 14,
    width: "100%",
  },
  mockSignInKicker: {
    color: "#D97706",
    fontSize: 13,
    fontWeight: "700",
    letterSpacing: 0.6,
  },
  mockSignInButton: {
    alignItems: "center",
    borderColor: "#B45309",
    borderRadius: 999,
    borderWidth: 1,
    justifyContent: "center",
    minHeight: 40,
    paddingHorizontal: 20,
    width: "100%",
  },
  mockSignInButtonText: {
    color: "#D97706",
    fontSize: 17,
    fontWeight: "600",
  },
  mockSignInHint: {
    color: colors.muted,
    fontSize: 13,
    textAlign: "center",
  },
  cardInner: {
    alignItems: "center",
    flex: 1,
    justifyContent: "flex-start",
    // Equal on all four sides. paddingBottom was absent, so it resolved to 0 and
    // the social grid sat flush against the card's bottom edge while the sides
    // held 40 — measured 2px of clearance at the bottom against 32 at the top.
    paddingBottom: 40,
    paddingHorizontal: 40,
    paddingTop: 40,
  },
  cardInnerMobile: {
    // The mobile card is continuous with the page, so the page owns the only
    // horizontal gutter instead of compounding 20px + 16px insets.
    paddingBottom: 24,
    paddingHorizontal: 0,
    paddingTop: 0,
  },
  cardInnerTablet: {
    // Same fix at the tablet scale: bottom was missing entirely.
    paddingBottom: 32,
    paddingHorizontal: 32,
    paddingTop: 32,
  },
  brandBlock: {
    alignItems: "center",
    gap: 8,
    paddingBottom: 32,
    width: "100%",
  },
  brandBlockMobile: {
    gap: 4,
    paddingBottom: 24,
  },
  lineAppLoginNotice: {
    backgroundColor: colors.warningSoft,
    borderColor: pickThemed(colors, "#F0D9A8", "#6B5A2E"),
    borderRadius: 14,
    borderWidth: 1,
    gap: 4,
    marginBottom: 16,
    paddingHorizontal: 14,
    paddingVertical: 12,
    width: "100%",
  },
  lineAppLoginNoticeTitle: {
    color: colors.ink,
    fontFamily: typography.family,
    fontSize: 15,
    fontWeight: "700",
    lineHeight: 20,
  },
  lineAppLoginNoticeBody: {
    color: colors.ink,
    fontFamily: typography.family,
    fontSize: 15,
    fontWeight: "500",
    lineHeight: 18,
  },
  authProviderErrorBanner: {
    alignItems: "flex-start",
    backgroundColor: pickThemed(colors, "#FEF2F2", "#3F1D1D"),
    borderColor: colors.danger,
    borderRadius: 14,
    borderWidth: 1,
    flexDirection: "row",
    gap: 12,
    marginBottom: 16,
    paddingHorizontal: 14,
    paddingVertical: 12,
    width: "100%",
  },
  authProviderErrorBannerCopy: {
    flex: 1,
    gap: 4,
  },
  authProviderErrorBannerTitle: {
    color: colors.danger,
    fontFamily: typography.family,
    fontSize: 15,
    fontWeight: "700",
    lineHeight: 20,
  },
  authProviderErrorBannerBody: {
    color: colors.ink,
    fontFamily: typography.family,
    fontSize: 15,
    fontWeight: "500",
    lineHeight: 18,
  },
  authProviderErrorBannerDismiss: {
    color: colors.muted,
    fontFamily: typography.family,
    fontSize: 15,
    fontWeight: "600",
    lineHeight: 18,
    paddingTop: 2,
  },
  formLogo: {
    borderRadius: 14,
    height: 56,
    width: 56,
  },
  formLogoMobile: {
    marginBottom: 8,
  },
  formTitle: {
    color: "#00CC99",
    fontFamily: typography.family,
    fontSize: 28,
    fontWeight: "600",
    letterSpacing: 0,
    lineHeight: 32.5,
  },
  formSubtitle: {
    color: colors.muted,
    fontFamily: typography.family,
    fontSize: 15,
    fontWeight: "400",
    lineHeight: 17.875,
  },
  formStack: {
    gap: 14,
    width: "100%",
    // Lift the whole phone-form container above its sibling sections (divider, social buttons)
    // so the country menu — trapped inside this stacking context — can overlay the items below it.
    zIndex: 20,
  },
  formStackMobile: {
    gap: 16,
  },
  countryRow: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
    minHeight: 56,
    width: "100%",
    // Lift the whole row (a flex item) above later fields so the floating country
    // menu wins hit-testing — not just paint order — over the phone field below it.
    zIndex: 30,
  },
  countryRowMobile: {
    alignItems: "stretch",
    flexDirection: "column",
    gap: 8,
    justifyContent: "flex-start",
    minHeight: 84,
  },
  fieldGroup: {
    gap: 8,
    width: "100%",
  },
  fieldLabel: {
    color: colors.ink,
    fontFamily: typography.family,
    fontSize: 15,
    fontWeight: "500",
    lineHeight: 19.25,
  },
  countrySelect: {
    alignItems: "center",
    backgroundColor: colors.card,
    borderColor: "#56D4AA",
    borderRadius: 16,
    borderWidth: 2,
    flexDirection: "row",
    gap: 8,
    height: 56,
    justifyContent: "space-between",
    paddingHorizontal: 16,
    width: 208,
  },
  countrySelectMobile: {
    backgroundColor: colors.field,
    borderColor: colors.controlLine,
    height: CONTROL_HEIGHT,
    width: "100%",
  },
  countrySelectWrap: {
    position: "relative",
    zIndex: 50,
  },
  // Tap-catcher behind the country menu (sits above the form fields at z:0, below the
  // country row at z:30 so menu items stay tappable). Closes the menu on outside tap —
  // the native counterpart to the web document listeners.
  countryMenuBackdrop: {
    bottom: 0,
    left: 0,
    position: "absolute",
    right: 0,
    top: 0,
    zIndex: 25,
  },
  countrySelectWrapMobile: {
    width: "100%",
  },
  countrySelectOpen: {
    borderColor: "#00CC99",
  },
  countryMenu: {
    backgroundColor: colors.card,
    borderColor: "#E6E8EC",
    borderRadius: 16,
    borderWidth: 1.5,
    elevation: 12,
    left: 0,
    paddingVertical: 6,
    position: "absolute",
    right: 0,
    top: 64,
    zIndex: 50,
  },
  countryMenuItem: {
    alignItems: "center",
    borderRadius: 12,
    flexDirection: "row",
    gap: 10,
    marginHorizontal: 6,
    paddingHorizontal: 12,
    paddingVertical: 11,
  },
  countryMenuItemSelected: {
    backgroundColor: pickThemed(colors, "#ECFDF5", colors.primarySoft),
  },
  countryMenuFlag: {
    fontSize: 22,
    lineHeight: 22,
  },
  countryMenuLabel: {
    color: colors.ink,
    flex: 1,
    fontFamily: typography.family,
    fontSize: 17,
    fontWeight: "500",
    lineHeight: 20,
  },
  countryMenuDial: {
    color: colors.muted,
    fontFamily: typography.family,
    fontSize: 15,
    fontWeight: "500",
    lineHeight: 18,
  },
  countryMenuCheckSpacer: {
    height: 16,
    width: 16,
  },
  countryFlag: {
    fontSize: 22,
    lineHeight: 22,
  },
  countryText: {
    color: colors.ink,
    flex: 1,
    fontFamily: typography.family,
    fontSize: 17,
    fontWeight: "400",
    lineHeight: 23,
  },
  phoneRow: {
    flexDirection: "row",
    gap: 8,
    width: "100%",
  },
  dialCodeBox: {
    alignItems: "center",
    backgroundColor: colors.card,
    borderColor: colors.controlLine,
    borderRadius: 16,
    borderWidth: 1.5,
    height: 48,
    justifyContent: "center",
    width: 100,
  },
  dialCodeBoxMobile: {
    backgroundColor: colors.field,
    borderColor: colors.controlLine,
    height: CONTROL_HEIGHT,
    width: 80,
  },
  dialCodeText: {
    color: colors.muted,
    fontFamily: typography.family,
    fontSize: 17,
    fontWeight: "400",
    lineHeight: 23,
  },
  emailStack: {
    gap: 12,
    width: "100%",
  },
  emailField: {
    backgroundColor: colors.card,
    borderColor: colors.controlLine,
    borderRadius: 16,
    borderWidth: 1.5,
    color: colors.ink,
    fontFamily: typography.family,
    fontSize: typography.label,
    fontWeight: "400",
    height: 48,
    paddingHorizontal: 16,
    width: "100%",
  },
  emailFieldMobile: {
    backgroundColor: colors.field,
    borderColor: colors.controlLine,
    height: 54,
  },
  phoneInput: {
    backgroundColor: colors.card,
    borderColor: colors.controlLine,
    borderRadius: 16,
    borderWidth: 1.5,
    color: colors.ink,
    flex: 1,
    fontFamily: typography.family,
    fontSize: typography.label,
    fontWeight: "400",
    height: 48,
    lineHeight: 23,
    minWidth: 0,
    // Web: kill the browser's default focus ring (the OS-accent-tinted UA outline that renders orange);
    // focus is conveyed by the brand-green border below instead.
    outlineColor: "transparent",
    outlineWidth: 0,
    paddingHorizontal: 16,
  },
  phoneInputMobile: {
    backgroundColor: colors.field,
    borderColor: colors.controlLine,
    height: CONTROL_HEIGHT,
  },
  phoneInputFocused: {
    borderColor: "#00CC99",
  },
  privacyWrap: {
    // flex-start on BOTH axes. `center` made the left text origin depend on content
    // width, so the 1-line privacy row and the 3-line age row started at different x
    // positions, and the checkbox floated against the middle of the wrapped block
    // instead of its first line.
    alignItems: "flex-start",
    borderColor: colors.border,
    borderRadius: 14,
    borderWidth: 1.5,
    columnGap: 10,
    flexDirection: "row",
    justifyContent: "flex-start",
    minHeight: 48,
    // Web: kill the browser's default focus ring (the OS-accent-tinted UA outline
    // that renders orange). An amber ring on a legal-consent row reads as a
    // validation error — same reset every other pressable in this screen uses.
    outlineColor: "transparent",
    outlineWidth: 0,
    paddingHorizontal: 16,
    paddingVertical: 12,
    width: "100%",
  },
  // #1477 — applied to the ROW, never the checkbox box: auth-consent-rows.render
  // asserts the two rows keep identical box metrics, and a border-width change on
  // the 22px box would break that as well as shifting the copy.
  privacyWrapError: {
    borderColor: colors.danger,
  },
  consentErrorText: {
    color: colors.danger,
    fontFamily: typography.family,
    fontSize: 13,
    fontWeight: "600",
    lineHeight: 18,
  },
  privacyWrapMobile: {
    alignItems: "flex-start",
    backgroundColor: colors.field,
    borderColor: colors.border,
    minHeight: 64,
    paddingHorizontal: 12,
    paddingVertical: 12,
  },
  checkboxHitArea: {
    // Sized to the box itself so the checkbox tops out level with the first line of
    // copy. The whole row is the MotionPressable, so the tap target is the row —
    // this wrapper is purely for alignment and never needed to be 32px.
    alignItems: "center",
    height: 22,
    justifyContent: "center",
    width: 22,
  },
  legalConsentCheckboxControl: {
    alignItems: "center",
    height: 44,
    justifyContent: "center",
    marginHorizontal: -11,
    marginVertical: -11,
    outlineColor: "transparent",
    outlineWidth: 0,
    // RN-web: every View is z-index 0, so the later privacy-copy sibling would
    // paint over this 44 box's -11 hang and steal edge taps (#5928 / #5938 class).
    width: 44,
    zIndex: 1,
  },
  checkbox: {
    alignItems: "center",
    backgroundColor: colors.card,
    // Themed: the old hardcoded #D0D5DD is a light blue-grey that stayed light in
    // dark mode, where it read as a bright outline. `controlLine` is the 3:1
    // ring WCAG 1.4.11 asks of an empty checkbox (#2524).
    borderColor: colors.controlLine,
    borderRadius: 7,
    borderWidth: 2,
    height: 22,
    justifyContent: "center",
    width: 22,
  },
  checkboxChecked: {
    backgroundColor: colors.primary,
    borderColor: colors.primary,
  },
  checkboxFocused: {
    borderColor: colors.primary,
  },
  privacyCopy: {
    alignItems: "center",
    flexDirection: "row",
    // RNW's View defaults to flexShrink: 0, so without this the copy refused to wrap
    // inside the row on the tablet/desktop branch (only privacyCopyMobile set flex).
    flex: 1,
    flexWrap: "wrap",
  },
  privacyCopyMobile: {
    flex: 1,
    flexWrap: "wrap",
    minHeight: 32,
  },
  privacyText: {
    color: colors.ink,
    fontFamily: typography.family,
    fontSize: 15,
    fontWeight: "400",
    lineHeight: 18,
  },
  privacyLink: {
    color: pickThemed(colors, "#3E3E3E", colors.link),
    fontFamily: typography.family,
    fontSize: 15,
    fontWeight: "600",
    lineHeight: 18,
  },
  primaryAction: {
    alignItems: "center",
    alignSelf: "stretch",
    backgroundColor: colors.primary,
    borderRadius: radii.chip,
    height: 48,
    justifyContent: "center",
    marginTop: 6,
    width: "100%",
  },
  primaryActionMobile: {
    borderRadius: radii.chip,
    height: CONTROL_HEIGHT,
    width: "100%",
  },
  primaryActionDisabled: {
    backgroundColor: pickThemed(colors, "#ECECEC", colors.fieldMuted),
  },
  primaryActionText: {
    color: colors.onPrimary,
    fontFamily: typography.family,
    fontSize: 15,
    fontWeight: "400",
    lineHeight: 20,
  },
  primaryActionTextMobile: {
    // Teal CTA — white label (founder Seeker, 2026-07-27). Ink #053B30 failed contrast.
    color: colors.white,
    fontWeight: "600",
  },
  primaryActionTextDisabled: {
    color: pickThemed(colors, "#9A9A9A", colors.muted),
  },
  otpStack: {
    alignItems: "center",
    gap: 14,
    width: "100%",
  },
  otpIntro: {
    color: colors.ink,
    fontFamily: typography.family,
    fontSize: 15,
    fontWeight: "400",
    lineHeight: 21,
    textAlign: "center",
  },
  otpPhoneRow: {
    alignItems: "center",
    gap: 4,
  },
  otpSentTo: {
    color: colors.muted,
    fontFamily: typography.family,
    fontSize: 15,
    fontWeight: "600",
  },
  otpPhone: {
    color: colors.ink,
    fontFamily: typography.family,
    fontSize: 17,
    fontWeight: "800",
  },
  changePhoneButton: {
    // Centered like the rest of the auth card — pinned by mobile-nav-coverage.
    alignSelf: "center",
    justifyContent: "center",
    minHeight: 44,
  },
  phoneOtpTransitionDisabled: {
    opacity: 0.45,
  },
  changePhoneText: {
    color: colors.primary,
    fontFamily: typography.family,
    fontSize: 15,
    fontWeight: "400",
    textDecorationLine: "underline",
  },
  // Right-aligned under the password field, like a standard reset affordance.
  forgotPasswordButton: {
    alignSelf: "flex-end",
    justifyContent: "center",
    minHeight: 32,
  },
  forgotPasswordText: {
    color: colors.primary,
    fontFamily: typography.family,
    fontSize: 15,
    fontWeight: "500",
  },
  // #1865 — reset-sent confirmation. Styled as a quiet inset panel rather than an
  // alert surface: nothing has gone wrong, and a danger-toned block next to a
  // sign-in form reads as a failure.
  resetSentCooldownRow: {
    alignItems: "center",
    alignSelf: "flex-end",
    flexDirection: "row",
    gap: 4,
  },
  resetSentCooldownLabel: {
    color: colors.muted,
    fontFamily: typography.family,
    fontSize: 13,
    fontWeight: "400",
    lineHeight: 18,
  },
  resetSentCooldownValue: {
    color: colors.ink,
    fontFamily: typography.family,
    fontSize: 13,
    fontWeight: "700",
    lineHeight: 18,
  },
  resetSentPanel: {
    backgroundColor: colors.fieldMuted,
    borderColor: colors.border,
    borderRadius: 12,
    borderWidth: 1,
    gap: 6,
    padding: 12,
    width: "100%",
  },
  resetSentTitle: {
    color: colors.ink,
    fontFamily: typography.family,
    fontSize: 15,
    fontWeight: "700",
    lineHeight: 19,
  },
  resetSentDestinationRow: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 4,
  },
  resetSentLabel: {
    color: colors.muted,
    fontFamily: typography.family,
    fontSize: 13,
    fontWeight: "600",
    lineHeight: 18,
  },
  resetSentDestination: {
    color: colors.ink,
    fontFamily: typography.family,
    fontSize: 15,
    fontWeight: "800",
    lineHeight: 18,
  },
  resetSentHint: {
    color: colors.muted,
    fontFamily: typography.family,
    fontSize: 13,
    fontWeight: "400",
    lineHeight: 18,
  },
  otpInputWrap: {
    height: 48,
    position: "relative",
    width: "100%",
  },
  otpHiddenInput: {
    bottom: 0,
    color: "transparent",
    left: 0,
    opacity: 0.02,
    position: "absolute",
    right: 0,
    top: 0,
    zIndex: 2,
  },
  otpBoxRow: {
    flexDirection: "row",
    gap: 8,
    height: 48,
    pointerEvents: "none",
    width: "100%",
  },
  otpBox: {
    alignItems: "center",
    backgroundColor: colors.card,
    borderColor: colors.controlLine,
    borderRadius: 14,
    borderWidth: 1.5,
    flex: 1,
    justifyContent: "center",
  },
  otpBoxFilled: {
    borderColor: colors.primary,
  },
  otpBoxActive: {
    borderColor: "#56D4AA",
    borderWidth: 2,
  },
  otpBoxError: {
    borderColor: colors.danger,
  },
  otpBoxText: {
    color: colors.ink,
    fontFamily: typography.family,
    fontSize: 22,
    fontWeight: "800",
  },
  otpError: {
    color: colors.danger,
    fontFamily: typography.family,
    fontSize: 13,
    fontWeight: "600",
    lineHeight: 18,
    textAlign: "center",
  },
  resendRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
    justifyContent: "center",
  },
  resendText: {
    color: colors.primary,
    fontFamily: typography.family,
    fontSize: 15,
    fontWeight: "400",
  },
  resendTextDisabled: {
    opacity: 0.45,
  },
  resendCountdown: {
    color: colors.textSoft,
    fontFamily: typography.family,
    fontSize: 15,
    fontVariant: ["tabular-nums"],
    fontWeight: "400",
  },
  socialBlock: {
    gap: 14,
    marginTop: 20,
    width: "100%",
  },
  socialBlockMobile: {
    marginTop: 20,
  },
  dividerRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 10,
    width: "100%",
  },
  dividerLine: {
    backgroundColor: colors.border,
    flex: 1,
    height: 1,
  },
  dividerText: {
    color: colors.muted,
    fontFamily: typography.family,
    fontSize: 13,
    fontWeight: "400",
    lineHeight: 16,
  },
  dividerTextMobile: {
    fontSize: 13,
    fontWeight: "600",
    letterSpacing: 0.2,
  },
  socialStackDesktop: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
    width: "100%",
  },
  socialGridMobile: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 12,
    justifyContent: "space-between",
    width: "100%",
  },
  socialButton: {
    alignItems: "center",
    backgroundColor: colors.card,
    borderColor: colors.border,
    borderRadius: radii.chip,
    borderWidth: 1.5,
    gap: 4,
    height: 60,
    justifyContent: "center",
    minWidth: 0,
    paddingHorizontal: 10,
    width: 112,
  },
  socialButtonRow: {
    alignItems: "center",
    // One provider per row (owner call 2026-10-17). Two per row at a 46% basis
    // still truncated the copy to "Continue with Faceb…" on desktop.
    borderWidth: 1,
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: "100%",
    flexDirection: "row",
    gap: 12,
    // The Sign in button's height: Google asks for sign-in buttons of similar
    // size and weight, and a taller secondary row outweighed the primary CTA.
    height: 48,
    justifyContent: "center",
    paddingHorizontal: 20,
    width: undefined,
  },
  socialIconSlotRow: {
    alignItems: "center",
    height: SOCIAL_ROW_ICON_SIZE,
    justifyContent: "center",
    width: SOCIAL_ROW_ICON_SIZE,
  },
  socialButtonHovered: {
    borderColor: "#56D4AA",
  },
  consentStandingHintText: {
    color: colors.muted,
    fontFamily: typography.family,
    fontSize: 13,
    lineHeight: 16,
    marginTop: 2,
  },
  socialButtonDisabled: {
    opacity: 0.55,
  },
  socialButtonMobile: {
    // Equal gap on all four sides: the base block supplies paddingHorizontal 10
    // and the matching vertical pad is added here. The base `height: 60` must be
    // cleared too — a fixed height props the box open and centres the content
    // inside it, which measured ~6pt above the icon against ~13pt below the
    // label. With the height released the box is content + 10 all round.
    height: undefined,
    paddingVertical: 10,
    // Elastic, not a fixed `width: "48%"`. The basis keeps the two-column intent
    // and `flexGrow` closes whatever is left over, so the row follows the
    // provider count with no threshold constant to keep in step with the
    // registry: 2 providers split the row, 3 wrap as two plus one stretched, 4
    // form a clean 2x2. A fixed 48% left a lone provider in half a row with dead
    // space beside it, which is what shipped once native was filtered to Google
    // only (2026-08-13). One provider takes the row variant instead — see
    // `socialButtonRowMobile`.
    flexBasis: "48%",
    flexGrow: 1,
  },
  socialButtonRowMobile: {
    // The solo case mirrors the Sign in button directly above it: full width,
    // CONTROL_HEIGHT, pill radius. Applied AFTER `socialButtonMobile` because
    // that block clears the height and pins the two-column basis, both of which
    // have to be undone here. Card background and border stay — this is the
    // secondary action, so it must not read as a second primary button.
    borderRadius: radii.chip,
    flexBasis: "100%",
    height: CONTROL_HEIGHT,
    paddingVertical: 0,
  },
  socialLabel: {
    color: colors.muted,
    fontFamily: typography.family,
    fontSize: 13,
    fontWeight: "500",
    lineHeight: 16,
    textAlign: "center",
    width: "100%",
  },
  socialLabelRow: {
    color: colors.ink,
    // Fills the space between the icon slot and its empty twin, so the text
    // centres on the button and still truncates on a very narrow row.
    flex: 1,
    // Same type as the Sign in button (15/400, owner 2026-08-12).
    fontSize: 15,
    fontWeight: "400",
    lineHeight: 20,
    textAlign: "center",
    width: undefined,
  },
  modeLink: {
    alignItems: "center",
    minHeight: 44,
    justifyContent: "center",
    marginTop: 16,
  },
  modeLinkText: {
    color: colors.primaryDark,
    fontFamily: typography.family,
    fontSize: typography.body,
    fontWeight: typography.bodyWeight,
  },
});
}

function resolvePostLoginPath(
  callbackUrlParam: string | string[] | undefined,
  isNewUser: boolean,
): string {
  const raw = Array.isArray(callbackUrlParam) ? callbackUrlParam[0] : callbackUrlParam;
  const sanitized = sanitizeCallbackPath(raw);

  // Returning users → home (intro modal + popup + browse). New users → funnel
  // (#957: claim-dark builds skip the dead-end link intro).
  return sanitized === "/"
    ? resolveDefaultPostLoginPath(getMobileEnv().accountDataSource, isNewUser, {
        // Local design mix: a new account lands on the new-member page (/welcome).
        welcomeV2: isDesignMixOn("guideNewMember"),
      })
    : sanitized;
}

function normalizeSearchParam(value: string | string[] | undefined): string {
  if (Array.isArray(value)) {
    return value[0]?.trim() ?? "";
  }
  return value?.trim() ?? "";
}
