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
import { scrollBlockingConsentRowIntoView } from "@mobile/auth/consentFocus";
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
import { useLocale, useRegion } from "@mobile/i18n/LocaleProvider";
import { useCopy } from "@mobile/i18n/useCopy";
import { welcomeCards } from "@mobile/onboarding/onboardingCards";
import { buildWelcomeModel } from "@mobile/onboarding/v2/welcomeModel";
import { useWelcomeBrandCount } from "@mobile/onboarding/v2/useWelcomeBrandCount";
import { useSessionAppChrome } from "@mobile/navigation/appChrome";
import { Text } from "@mobile/theme/AppText";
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
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import authHeroImage from "../../assets/auth-login-hero.png";
import { CustomerCookieConsentBanner } from "@mobile/components/CustomerCookieConsentBanner";
import { CustomerDesktopFooter } from "@mobile/components/CustomerDesktopFooter";
import { CustomerDesktopHeader } from "@mobile/components/CustomerDesktopHeader";
import { KeyboardAwareScreen } from "@mobile/components/KeyboardAwareScreen";
import { ToastContext } from "@mobile/hooks/useToast";
import {
  lineAppLoginNoticeBody,
  lineAppLoginNoticeTitle,
  shouldShowLineAppLoginNotice,
} from "@mobile/account/lineAppSignInCompleteness";
import {
  authEmailNoticeMessages,
  authSendErrorMessages,
} from "@mobile/i18n/toastMessages";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { haptics } from "@mobile/lib/haptics";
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
import { COMPILED_COUNTRY_CODES, type PlatformProviderAvailability } from "@gogocash/contracts";
import {
  fetchAuthProviderAvailability,
  resolveAvailabilityPlatform,
} from "@mobile/auth/authProviderAvailability";
import { useNativeAppleSignInAvailable } from "@mobile/auth/useNativeAppleSignInAvailable";
import { useNativeFirebaseAuthAvailable } from "@mobile/auth/useNativeFirebaseAuthAvailable";
import { resolveAuthSocialProviders } from "@mobile/api/backendIntegrationScope";
import {
  isMiniPayRuntime,
  signInWithMiniPaySiwe,
} from "@mobile/auth/minipaySiwe";
import { CustomerMobileBottomNav } from "@mobile/components/CustomerMobileBottomNav";
import { useBottomNavHosted } from "@mobile/navigation/bottomNavHost";
import { bottomNavScrollProps } from "@mobile/components/bottomNavScrollCollapse";
import { resolveDefaultPostLoginPath } from "@mobile/account/myCashbackSurfaces";
import { getMobileEnv } from "@mobile/config/env";
import { isDesignMixOn } from "@mobile/design/designMix";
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

import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { useRuntimeLegalDocument } from "@mobile/legal/useRuntimeLegalDocument";
import { getRegistrationTermsEvidence } from "@mobile/legal/registrationTermsEvidence";
import { useSecureWindow } from "../../modules/secure-window/useSecureWindow";
import { CustomerAuthV2View } from "@mobile/screens/v2/auth/CustomerAuthV2View";
import type { CustomerAuthV2ViewModel } from "@mobile/screens/v2/auth/authV2ViewModel";
import {
  orderCountriesLaunchFirst,
  resolveAuthCountryForRegion,
  resolveAuthIntent,
  welcomeLanguageChipLabel,
} from "@mobile/screens/v2/auth/authWelcomeModel";
import { noteSignInLanding } from "@mobile/screens/v2/auth/youreInLatch";
import { CustomerLocaleRegionSheet } from "@mobile/components/CustomerLocaleRegionSheet";
import { resolveHomeGreetingName } from "@mobile/screens/home/homeGreeting";
import {
  loadEmailPasswordAuth,
  loadFirebasePhoneAuth,
  loadFirebaseSocialAuth,
} from "@mobile/auth/loadFirebaseAuth";
import { AuthCardIntro } from "@mobile/screens/customerAuth/AuthCardIntro";
import {
  AuthAgeAttestationRow,
  AuthPrivacyConsentRow,
} from "@mobile/screens/customerAuth/AuthConsentRows";
import { AuthEmailStep } from "@mobile/screens/customerAuth/AuthEmailStep";
import { AuthOtpStep } from "@mobile/screens/customerAuth/AuthOtpStep";
import { AuthPhoneStep } from "@mobile/screens/customerAuth/AuthPhoneStep";
import {
  AuthSocialSection,
  SocialProviderIcon,
} from "@mobile/screens/customerAuth/AuthSocialSection";
import {
  createPhoneOtpAttemptSnapshot,
  formatOtpCountdown,
  getOtpFailureCopy,
  otpResendDurationSeconds,
  socialProviderLabel,
  splitWelcomeProviderGroups,
  type AuthCountry,
  type AuthPhase,
  type OtpFailureKind,
  type PhoneOtpAttempt,
  type PhoneOtpAttemptSnapshot,
  type SocialProvider,
} from "@mobile/screens/customerAuth/customerAuthModel";
import {
  authDesktopPageHorizontalPadding,
  createAuthScreenStyles,
} from "@mobile/screens/customerAuth/customerAuthStyles";
import { useInviteLinkInviterName } from "@mobile/screens/customerAuth/useInviteLinkInviterName";
import {
  peekSignInHandoff,
  spendSignInHandoff,
} from "@mobile/screens/guide/resetLink/signInHandoff";
import { SignInGuide } from "@mobile/screens/guide/signin/SignInGuide";

export function CustomerAuthScreen({ mode, presentation = "legacy", welcomeV2 = false }: { mode: "login" | "register"; presentation?: "legacy" | "v2"; welcomeV2?: boolean }) {
  // Sign-in and phone one-time code entry: Android window protection
  // (obscured touches, overlays) while this route is focused.
  useSecureWindow();
  const styles = useThemedStyles(createAuthScreenStyles);
  // Launch market for NEW accounts: the region the user sees (picked or
  // geo-detected), not the phone dial-code dropdown below.
  const { region: marketRegion } = useRegion();
  const { locale } = useLocale();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const termsDocument = useRuntimeLegalDocument("terms-of-service").document;
  const registrationTermsEvidence = getRegistrationTermsEvidence(termsDocument);
  const signupStartedAtRef = useRef<number | null>(null);
  const signupStartedKeyRef = useRef<string | null>(null);
  const loginAttemptRef = useRef(0);
  const {
    callbackUrl: callbackUrlParam,
    codeChallenge: codeChallengeParam,
    nativeReturn: nativeReturnParam,
    nativeState: nativeStateParam,
    provider: providerParam,
    source: sourceParam,
  } = useLocalSearchParams<{
    callbackUrl?: string | string[];
    codeChallenge?: string | string[];
    nativeReturn?: string | string[];
    nativeState?: string | string[];
    provider?: string | string[];
    source?: string | string[];
  }>();
  const postLoginPathForSession = (session: MobileSession) => {
    const isNewUser = session.is_new_user === true;
    const path = resolvePostLoginPath(callbackUrlParam, isNewUser, welcomeV2);
    // You're in opens only for the account this sign-in just created: a
    // one-shot latch /welcome spends, so a link there greets no one else.
    noteSignInLanding(path, isNewUser);
    return path;
  };
  // Welcome & Get started: what the member was doing when sign-in was asked
  // for. Names signup_started.source_section in every build; with welcomeV2 it
  // also picks the intent header and the post-sign-in toast. The callback is
  // sanitised here, never in the v2 view.
  const authIntent = resolveAuthIntent({
    callbackPath: sanitizeCallbackPath(
      Array.isArray(callbackUrlParam) ? callbackUrlParam[0] : callbackUrlParam,
    ),
    mode,
    source: normalizeSearchParam(sourceParam),
  });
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
  // Welcome v2: the chip starts on the member's detected (or picked) region
  // until they choose a country themselves. Off: Thailand, exactly as before.
  const countryPickedRef = useRef(false);
  useEffect(() => {
    if (!welcomeV2 || countryPickedRef.current) {
      return;
    }
    setSelectedCountry(resolveAuthCountryForRegion(webAuthPage.countries, marketRegion));
  }, [marketRegion, welcomeV2]);
  // Welcome v2: who sent the invite LINK this friend arrived by, for the
  // "{name} invited you" banner at the top. There is no typed code field on
  // sign-in any more (owner 2026-09-29): a friend without a link names their
  // inviter after sign-up instead (NameInviterCard). Inert while welcomeV2 is off.
  const inviteLinkInviterName = useInviteLinkInviterName(welcomeV2);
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
  const bottomNavHosted = useBottomNavHosted();
  const isTabletShell = deviceClass === "tablet";
  const isDesktopShell = deviceClass === "desktop";
  const isWideDesktop = isDesktopShell && width >= 1280;
  /*
   * Welcome v2 follows the Gojek sign-in flow (owner call 2026-09-30, B1): no
   * consent checkboxes on the page. The first Continue (or provider, or email
   * submit) opens Gojek's "To continue, please agree to our terms and
   * policies first" sheet, and its "I agree" is the explicit act that accepts
   * the Terms, the Privacy Notice and the 20+ age line (AuthAgreeSheetV2).
   * Registration sends the same evidence as the checkboxes (age_attested plus
   * the terms version and hash). Only where the v2 view renders; the desktop
   * fallback keeps the checkboxes.
   */
  const consentBySheet = welcomeV2 && !isDesktopShell;
  const acceptTermsFromSheet = useCallback(() => {
    setPrivacyAccepted(true);
    setAgeAttested(true);
  }, []);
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
    haptics.error();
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
  // Welcome v2: Continue lights up on a valid number alone; consent is asked by
  // the sheet on the tap (the handler itself still refuses without it).
  const canSubmitPhoneBeforeAgreement =
    !authOperationBusy &&
    canAttemptPhoneOtpSend({
      ageAttested: true,
      cooldownSecondsRemaining: sendCooldownSeconds,
      phoneIsValid: Boolean(phoneE164),
      privacyAccepted: true,
    });
  // The Gojek welcome's slides on the sign-in intro: the same builder as
  // first-launch onboarding, for this market.
  // The same answers as first-launch onboarding: the market's live brand
  // count, and quests named only where the chrome says they are live.
  const welcomeBrandCount = useWelcomeBrandCount(marketRegion);
  const welcomeQuestsLive = useSessionAppChrome().features.quest === "live";
  const welcomeIntroCards = useMemo(
    () =>
      welcomeCards(
        buildWelcomeModel({
          brandCount: welcomeBrandCount,
          market: marketRegion,
          questsLive: welcomeQuestsLive,
        }),
      ),
    [marketRegion, welcomeBrandCount, welcomeQuestsLive],
  );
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
    countryPickedRef.current = true;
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
          emitSignupStarted("phone", authIntent.sourceSection);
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
          haptics.error();
        } finally {
          authOperationInFlightRef.current = false;
          otpSendInFlightRef.current = false;
          setOtpSendBusy(false);
        }
      })();
      return;
    }

    installPhoneOtpAttempt({ ...attemptSnapshot, confirmation: null });
    emitSignupStarted("phone", authIntent.sourceSection);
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

    // Light tap as each digit lands; an error buzz the moment a full code is wrong.
    if (nextDigits.length > otpInput.length) {
      haptics.impact();
    }
    if (isInvalidFullCode) {
      haptics.error();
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
      setOtpFailure("code");
      haptics.error();
      return;
    }
    const attempt = activePhoneOtpAttemptRef.current;
    if (!attempt) {
      setOtpFailure("system");
      haptics.error();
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
            const { confirmPhoneOtp } = await loadFirebasePhoneAuth();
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
        trackRegistrationIfNewUser(session);
        clearVerifiedPhoneAttempt();
        haptics.success();
        announceSignIn(session);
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
          if (exchangeFailure === "phone-link-required") {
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
        if (failure === "code-expired") {
          unlockResendNow();
        }
        setOtpFailure(failure);
        emitLoginFailed("phone", failure);
        haptics.error();
      } finally {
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
      haptics.success();
      void runMobileAuthTransition(async (transitionLease) => {
        try {
          const session = buildDemoMobileSession({
            mobile: `${selectedCountry.dialCode}${phoneDigits}`,
          });
          await persistMobileSession(session, transitionLease);
          announceSignIn(session);
          router.replace(postLoginPathForSession(session) as never);
        } catch {
          // A failed session write must not silently land the user on a "signed-in"
          // destination — surface the error and keep them on the OTP step.
          setOtpFailure("system");
          haptics.error();
        }
      });
    } else {
      haptics.error();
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
        haptics.error();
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
          haptics.error();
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

  // Welcome & Get started (welcomeV2 only). A returning member is greeted by
  // first name; a new member going back to an intent is told so. A new member
  // with no intent lands on You're in, which says it itself. Never before OTP:
  // this runs only once a session exists, so it reveals no account existence.
  const announceSignIn = (session: MobileSession) => {
    if (!welcomeV2) {
      return;
    }
    if (session.is_new_user === true) {
      if (authIntent.resumes) {
        toastCtx?.show(
          tc(authIntent.kind === "shop" ? "You're in. Opening the shop for you." : "You're in"),
        );
      }
      return;
    }
    const firstName = resolveHomeGreetingName(
      typeof session.username === "string" ? session.username : undefined,
    );
    toastCtx?.show(
      firstName ? tc("Welcome back, {name}", { name: firstName }) : tc("Welcome back"),
    );
  };

  // Welcome v2 Close: back to wherever sign-in was asked from, else guest Home.
  const handleCloseAuth = () => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    router.replace("/" as never);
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
        announceSignIn(session);
        router.replace(postLoginPathForSession(session) as never);
      } finally {
        setMockSignInBusy(false);
      }
    })();
  };

  const completeSocialSession = async (
    session: MobileSession,
    intentGeneration: number,
  ) => {
    await persistSessionForIntent(session, intentGeneration);
    haptics.success();
    consumePendingPrivacyAcceptance();
    trackRegistrationIfNewUser(session);
    announceSignIn(session);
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
        const { registerWithEmail, signInWithEmail } = await loadEmailPasswordAuth();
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
        await completeSocialSession(session, intentGeneration);
      } catch (error) {
        // Never include the email or provider internals in the notice.
        const { toEmailAuthErrorKind } = await import("@mobile/auth/emailAuthErrorKind");
        const kind = toEmailAuthErrorKind(error);
        setEmailError(kind);
        emitLoginFailed("email", kind);
        haptics.error();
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
        const { sendEmailPasswordReset } = await loadEmailPasswordAuth();
        await sendEmailPasswordReset(email);
        setResetSentMask(maskedDestination);
        haptics.success();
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
          haptics.error();
        } else {
          setResetSentMask(maskedDestination);
          haptics.success();
        }
      } finally {
        authOperationInFlightRef.current = false;
        setEmailBusy(false);
      }
    })();
  };

  // An old reset link's "Request a new link" arrives already asked: send it now,
  // through the same gate, cooldown and neutral notice as a tap here.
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

    // A legally permitted attempt with a real provider: /login is where accounts
    // are created, so this is a sign-up start (the server decides new or not).
    emitSignupStarted(provider.id, authIntent.sourceSection);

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
          await completeSocialSession(session, intentGeneration);
        } catch (error) {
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
          haptics.error();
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
          await completeSocialSession(session, intentGeneration);
        } catch (error) {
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
          haptics.error();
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
          await completeSocialSession(session, intentGeneration);
        } catch (error) {
          const kind = toSendErrorKind(error);
          toastCtx?.show(
            tc(
              error instanceof Error && error.message.trim()
                ? error.message
                : sendErrorCopy[kind],
            ),
          );
          emitLoginFailed("wallet", kind);
          haptics.error();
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
          const { isFirebaseSocialProviderId, signInWithSocialProvider } =
            await loadFirebaseSocialAuth();
          if (!isFirebaseSocialProviderId(provider.id)) {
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
        await completeSocialSession(session, intentGeneration);
      } catch (error) {
        const code = (error as { code?: string })?.code;
        // Web popup and native SDK cancellation are user intent, not errors.
        if (
          code === "auth/popup-closed-by-user" ||
          code === "auth/cancelled-popup-request" ||
          code === "auth/web-context-canceled" ||
          code === "auth/web-context-cancelled" ||
          code === "auth/user-cancelled" ||
          code === "auth/redirect-pending"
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
          exchangeKind !== null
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
        haptics.error();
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
        // Dynamic, like the other Firebase auth calls on this screen: a static
        // import put the Firebase social-auth module on /login's load path
        // for every visitor, although only a returning redirect needs it.
        const { completeFirebaseSocialRedirect } = await loadFirebaseSocialAuth();
        const pending = await completeFirebaseSocialRedirect({
          clearUnboundUser: nativeReturnRequested,
          providerId: busyProviderId,
          redirectAttemptId,
        });
        if (pending?.idToken) {
          clearPendingFirebaseSocialRedirect(busyProviderId);
          clearNativeReturnAutoStarted(busyProviderId);
          // The form stays interactive while the redirect result (and, since
          // #2920, its module chunk) loads. If the member started phone, email
          // or another provider in that window, that flow owns the in-flight
          // lock: exchanging this token too would run a second sign-in.
          if (isAuthOperationInFlight()) {
            return;
          }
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
            await completeSocialSession(session, intentGeneration);
          } catch (error) {
            const { getFirebaseLoginExchangeErrorKind } = await import(
              "@mobile/auth/firebaseLogin"
            );
            const exchangeKind = getFirebaseLoginExchangeErrorKind(error);
            const body =
              error instanceof Error && error.message.trim()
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
            haptics.error();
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
          setProviderError({
            body: "Sign-in did not finish after you chose an account. Please try again. If it keeps happening, contact support.",
            kind: "redirect-resume-empty",
            title: `Could not sign in with ${providerLabel}`,
          });
          emitLoginFailed(busyProviderId, "generic");
          haptics.error();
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
        haptics.error();
        // Do not release the in-flight lock or busy state here. The resume
        // only takes the lock inside the token branch, whose own finally
        // releases it; reaching this catch means the lock (if held) belongs to
        // a phone, email or social flow the member started meanwhile.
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
    <AuthPrivacyConsentRow
      consentCheckmarkMotion={consentCheckmarkMotion}
      consentRowAccessibilityHint={consentRowAccessibilityHint}
      legalConsentAccessibilityLabel={legalConsentAccessibilityLabel}
      legalConsentFocused={legalConsentFocused}
      privacyAccepted={privacyAccepted}
      privacyConsentError={privacyConsentError}
      privacyRowRef={privacyRowRef}
      setLegalConsentFocused={setLegalConsentFocused}
      togglePrivacyAccepted={togglePrivacyAccepted}
      usesMobileFormLayout={usesMobileFormLayout}
    />
  );

  // Terms §3.1 Thai majority — required on create-account surfaces (login phone
  // + social, register, email signup). Linking extra methods is Profile-side.
  const ageAttestationRow = showsAgeAttestationRow ? (
    <AuthAgeAttestationRow
      ageAttested={ageAttested}
      ageCheckmarkMotion={ageCheckmarkMotion}
      ageConsentError={ageConsentError}
      consentRowAccessibilityHint={consentRowAccessibilityHint}
      setAgeAttested={setAgeAttested}
      usesMobileFormLayout={usesMobileFormLayout}
    />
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

  // v2 (Gojek-pattern) presentation. Presentation only: the view model carries
  // this screen's existing state, derived values and handlers, using the same
  // display expressions as the legacy JSX below. Every rule, side effect and
  // handler above runs identically for both presentations. No hook may be
  // called after this point (see auth-v2-seam.test.ts).
  if (presentation === "v2" && !isDesktopShell) {
    const consent: CustomerAuthV2ViewModel["phone"]["consent"] = {
      privacyAccepted,
      onTogglePrivacy: togglePrivacyAccepted,
      privacyError: privacyConsentError,
      privacyAccessibilityLabel: legalConsentAccessibilityLabel,
      privacyFocused: legalConsentFocused,
      onPrivacyFocus: () => setLegalConsentFocused(true),
      onPrivacyBlur: () => setLegalConsentFocused(false),
      privacyRowRef,
      showsAgeRow: showsAgeAttestationRow,
      ageAttested,
      onToggleAge: () => setAgeAttested((attested) => !attested),
      ageError: ageConsentError,
      rowAccessibilityHint: consentRowAccessibilityHint,
      standingHintVisible: socialGateBlocks && !consentPromptVisible,
      errorVisible: consentPromptVisible,
      message: consentPromptMessage,
    };
    const vm: CustomerAuthV2ViewModel = {
      mode,
      title,
      phase: authPhase,
      isMobileShell,
      pageScrollRef,
      banners: {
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
      },
      phone: {
        label: welcomeV2 ? tc("Phone number") : tc(webAuthPage.phoneLabelByMode[mode]),
        country: selectedCountry,
        countries: welcomeV2
          ? orderCountriesLaunchFirst(webAuthPage.countries, COMPILED_COUNTRY_CODES)
          : webAuthPage.countries,
        countryMenuOpen,
        onCountryPress: handleCountryMenuToggle,
        onCountrySelect: handleCountrySelect,
        onCountryClose: () => setCountryMenuOpen(false),
        countryPanelRef: countryWrapRef,
        value: phoneLocal,
        onChangeText: handlePhoneChange,
        focused: phoneFocused,
        onFocus: () => setPhoneFocused(true),
        onBlur: () => setPhoneFocused(false),
        onSubmit: handlePhoneSubmit,
        disabled: authOperationBusy,
        errorText: sendError ? tc(sendErrorCopy[sendError]) : null,
        cooldownLabel: sendCooldownSeconds > 0 ? sendCooldownLabel : null,
        invalidText:
          !sendError && sendCooldownSeconds <= 0 && showLocalPhoneValidationError
            ? tc(sendErrorCopy["invalid-phone"])
            : null,
        consent,
        layout: welcomeV2 ? "merged" : "classic",
        submitLabel: welcomeV2 ? tc("Continue") : title,
        canSubmit: consentBySheet ? canSubmitPhoneBeforeAgreement : canSubmitPhone,
        busy: otpSendBusy,
        emailLinkLabel: tc(usesMobileFormLayout ? "Use email instead" : "Sign in with email"),
        onEmailPress: handleOpenEmailAuth,
      },
      otp: {
        maskedPhone,
        onChangePhone: handleChangePhone,
        value: otpInput,
        onChangeText: handleOtpChange,
        disabled: authOperationBusy,
        failureText: otpFailure ? tc(getOtpFailureCopy(otpFailure)) : null,
        sendErrorText: sendError ? tc(sendErrorCopy[sendError]) : null,
        sendCooldownLabel: sendCooldownSeconds > 0 ? sendCooldownLabel : null,
        canResend: canResendOtp,
        onResend: handleOtpResend,
        resendSecondsRemaining,
        resendTotalSeconds: otpResendDurationSeconds,
        resendCountdownLabel,
        submitLabel: tc(webAuthPage.otp.next),
        canSubmit: canSubmitOtp,
        busy: otpSubmitBusy,
        onSubmit: handleOtpSubmit,
      },
      email: {
        emailMode,
        email: emailInput,
        onEmailChange: handleEmailChange,
        password: passwordInput,
        onPasswordChange: handlePasswordChange,
        disabled: authOperationBusy,
        errorText: emailError ? tc(emailAuthErrorCopy[emailError]) : null,
        onForgotPassword: handleOpenPasswordReset,
        resetCooldownLabel:
          isPasswordResetSurface && resetCooldownSeconds > 0 ? resetCooldownLabel : null,
        resetSentMask,
        consent: isPasswordResetSurface ? null : consent,
        canSubmit: canSubmitEmailSurface,
        busy: emailBusy,
        onSubmit: isPasswordResetSurface ? handleForgotPassword : handleEmailSubmit,
        onToggleMode: handleEmailModeToggle,
        onUsePhone: handleOpenPhoneAuth,
      },
      providers:
        authSocialProviders.length > 0
          ? {
              list: authSocialProviders,
              dividerText: welcomeV2 ? tc("or") : tc(dividerText),
              onPress: handleSocialSignIn,
              // The sheet asks for consent first on Welcome v2.
              blocked: consentBySheet ? false : socialConsentMissing,
              blockedHint: consentBlockedHint,
              disabled: socialSignInDisabled,
              busyProviderId: socialBusyProviderId,
              renderIcon: (provider) => <SocialProviderIcon provider={provider} />,
            }
          : null,
      welcome: welcomeV2
        ? {
            header:
              authIntent.kind === "shop"
                ? // The intent carries only a shop id today; a brand name
                  // needs the Shop now caller to hand it over.
                  { kind: "shop", brandName: null }
                : { kind: "generic" },
            inviterName: inviteLinkInviterName,
            onClose: handleCloseAuth,
            language: {
              label: welcomeLanguageChipLabel(locale),
              renderSheet: (onClose) => <CustomerLocaleRegionSheet onClose={onClose} />,
            },
            ...splitWelcomeProviderGroups(authSocialProviders),
            onTryAnotherMethod: handleChangePhone,
            agreed: privacyAccepted && ageAttested,
            onAgree: acceptTermsFromSheet,
            introCards: welcomeIntroCards,
            skipIntro: authIntent.welcomeSeen,
          }
        : null,
      shell: {
        showLegacyBottomNav: isMobileShell && !bottomNavHosted,
        bottomInset: insets.bottom,
        recaptchaModal: liveAuth ? recaptchaModal : null,
      },
    };
    return <CustomerAuthV2View vm={vm} />;
  }

  // Local design mix only (dev builds; owner picked design B 2026-10-09): the
  // Sign in page from the guide, the 2 ticks on a sheet. Presentation only, like
  // the v2 gate above: the same state, rules and handlers, no new side effects.
  // The code step is the owner's second pick (B page + A boxes); Sign in and
  // Sign up share the page behind the owner's switch B (phone and social reach
  // the same account either way). Email swaps in on the same page (owner's
  // pick A); "Forgot password?" opens its own step (owner's pick A); desktop
  // keeps today's page.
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
          authSocialProviders.length > 0
            ? {
                list: authSocialProviders,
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
        startTab={
          (authPhase === "email" ? emailMode === "signup" : mode === "register")
            ? "new"
            : "member"
        }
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
                <AuthCardIntro
                  handleMockSignIn={handleMockSignIn}
                  mockSignInAvailable={mockSignInAvailable}
                  mockSignInBusy={mockSignInBusy}
                  mode={mode}
                  providerError={providerError}
                  setProviderError={setProviderError}
                  title={title}
                  usesMobileFormLayout={usesMobileFormLayout}
                />

                {authPhase === "phone" ? (
                  <AuthPhoneStep
                    ageAttestationRow={ageAttestationRow}
                    authOperationBusy={authOperationBusy}
                    canSubmitPhone={canSubmitPhone}
                    consentErrorNotice={consentErrorNotice}
                    consentStandingHint={consentStandingHint}
                    countryCaretRotate={countryCaretRotate}
                    countryMenuMotion={countryMenuMotion}
                    countryMenuOpen={countryMenuOpen}
                    countryWrapRef={countryWrapRef}
                    handleCountryMenuToggle={handleCountryMenuToggle}
                    handleCountrySelect={handleCountrySelect}
                    handleOpenEmailAuth={handleOpenEmailAuth}
                    handlePhoneChange={handlePhoneChange}
                    handlePhoneSubmit={handlePhoneSubmit}
                    mode={mode}
                    phoneErrorNotice={phoneErrorNotice}
                    phoneFocused={phoneFocused}
                    phoneLocal={phoneLocal}
                    privacyConsentRow={privacyConsentRow}
                    selectedCountry={selectedCountry}
                    setCountryMenuOpen={setCountryMenuOpen}
                    setPhoneFocused={setPhoneFocused}
                    title={title}
                    usesFullWidthPrimaryAction={usesFullWidthPrimaryAction}
                    usesMobileFormLayout={usesMobileFormLayout}
                  />
                ) : authPhase === "email" ? (
                  <AuthEmailStep
                    ageAttestationRow={ageAttestationRow}
                    authOperationBusy={authOperationBusy}
                    canSubmitEmailSurface={canSubmitEmailSurface}
                    consentErrorNotice={consentErrorNotice}
                    consentStandingHint={consentStandingHint}
                    emailError={emailError}
                    emailInput={emailInput}
                    emailMode={emailMode}
                    handleEmailChange={handleEmailChange}
                    handleEmailModeToggle={handleEmailModeToggle}
                    handleEmailSubmit={handleEmailSubmit}
                    handleForgotPassword={handleForgotPassword}
                    handleOpenPasswordReset={handleOpenPasswordReset}
                    handleOpenPhoneAuth={handleOpenPhoneAuth}
                    handlePasswordChange={handlePasswordChange}
                    isPasswordResetSurface={isPasswordResetSurface}
                    passwordInput={passwordInput}
                    privacyConsentRow={privacyConsentRow}
                    resetCooldownLabel={resetCooldownLabel}
                    resetCooldownSeconds={resetCooldownSeconds}
                    resetSentMask={resetSentMask}
                    usesFullWidthPrimaryAction={usesFullWidthPrimaryAction}
                    usesMobileFormLayout={usesMobileFormLayout}
                  />
                ) : (
                  <AuthOtpStep
                    authOperationBusy={authOperationBusy}
                    canResendOtp={canResendOtp}
                    canSubmitOtp={canSubmitOtp}
                    handleChangePhone={handleChangePhone}
                    handleOtpChange={handleOtpChange}
                    handleOtpResend={handleOtpResend}
                    handleOtpSubmit={handleOtpSubmit}
                    maskedPhone={maskedPhone}
                    otpFailure={otpFailure}
                    otpInput={otpInput}
                    resendCountdownLabel={resendCountdownLabel}
                    sendErrorNotice={sendErrorNotice}
                    usesFullWidthPrimaryAction={usesFullWidthPrimaryAction}
                    usesMobileFormLayout={usesMobileFormLayout}
                  />
                )}

                {authSocialProviders.length > 0 ? (
                  <AuthSocialSection
                    authSocialProviders={authSocialProviders}
                    consentBlockedHint={consentBlockedHint}
                    dividerText={dividerText}
                    handleSocialSignIn={handleSocialSignIn}
                    socialConsentMissing={socialConsentMissing}
                    socialSignInDisabled={socialSignInDisabled}
                    usesDesktopSocialLayout={usesDesktopSocialLayout}
                    usesMobileFormLayout={usesMobileFormLayout}
                    usesSoloSocialRow={usesSoloSocialRow}
                  />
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
      {isMobileShell && !bottomNavHosted ? <CustomerMobileBottomNav bottomInset={insets.bottom} /> : null}
      <CustomerCookieConsentBanner isDesktop={isDesktopShell} />
      {liveAuth ? recaptchaModal : null}
    </View>
  );
}

function resolvePostLoginPath(
  callbackUrlParam: string | string[] | undefined,
  isNewUser: boolean,
  welcomeV2: boolean,
): string {
  const raw = Array.isArray(callbackUrlParam) ? callbackUrlParam[0] : callbackUrlParam;
  const sanitized = sanitizeCallbackPath(raw);

  // Returning users → home (intro modal + popup + browse). New users → funnel
  // (#957: claim-dark builds skip the dead-end link intro), or You're in when
  // Welcome v2 is live. A callback (the member's own intent) always wins.
  return sanitized === "/"
    ? resolveDefaultPostLoginPath(getMobileEnv().accountDataSource, isNewUser, {
        // Local design mix: a new account lands on the new-member page (/welcome).
        welcomeV2: welcomeV2 || isDesignMixOn("guideNewMember"),
      })
    : sanitized;
}

function normalizeSearchParam(value: string | string[] | undefined): string {
  if (Array.isArray(value)) {
    return value[0]?.trim() ?? "";
  }
  return value?.trim() ?? "";
}
