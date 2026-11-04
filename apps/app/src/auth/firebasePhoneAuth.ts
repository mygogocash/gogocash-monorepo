import {
  initializeRecaptchaConfig,
  RecaptchaVerifier,
  signInWithPhoneNumber,
} from "firebase/auth";
import type { ApplicationVerifier, ConfirmationResult } from "firebase/auth";
import { Platform } from "react-native";

import { FIREBASE_NOT_CONFIGURED_CODE } from "@mobile/auth/authSendErrorKind";
import { runAuthProviderLifecycle } from "@mobile/auth/authProviderLifecycle";
import {
  getClientAuth,
  isFirebaseConfigured,
} from "@mobile/auth/firebaseClient";

export const FIREBASE_NATIVE_RECAPTCHA_REQUIRED_MESSAGE =
  "Firebase phone sign-in on native requires a reCAPTCHA application verifier.";

export const PHONE_OTP_NO_CREDENTIAL_MESSAGE =
  "Phone sign-in did not return a credential.";

/**
 * Minimal structural contract shared by BOTH phone-auth SDKs: firebase/auth's
 * ConfirmationResult (web) and @react-native-firebase/auth's ConfirmationResult
 * (native, whose confirm() may resolve null). The auth screen and confirmPhoneOtp
 * depend on this shape, not on either SDK's concrete type.
 */
export type PhoneOtpConfirmation = {
  confirm(
    code: string,
  ): Promise<{ user: { getIdToken(): Promise<string> } } | null>;
  /**
   * Present on @react-native-firebase/auth confirmations. When set, confirm
   * must use PhoneAuthProvider.credential + signInWithCredential — RNFB iOS
   * `confirmationResultConfirm` reads NSUserDefaults `authVerificationID` and
   * can hard-crash when that key is missing even though JS still has this id.
   */
  verificationId?: string | null;
  /**
   * E.164 we asked Firebase to SMS. Native Android auto-verify can sign that
   * number in before JS confirm; matching against this value is what stops a
   * leftover Google/other-phone session from being treated as this OTP.
   */
  phoneE164?: string | null;
  /**
   * #3665: the Firebase sign-in this device already held for this number when
   * the code was requested. `authTime` is its `auth_time` claim, or null when
   * there was none. Under freshSignIn a session-expired recovery accepts only a
   * sign-in newer than this. Missing means it could not be read, and then no
   * recovery is accepted.
   */
  priorPhoneSignIn?: { authTime: number | null };
};

// Phone OTP via Firebase. Web uses the SDK's invisible verifier so normal,
// low-risk users are not forced through an always-visible checkbox. Firebase
// still evaluates every fresh SMS request and may escalate verification when
// risk requires it; native uses its platform ApplicationVerifier.
const RECAPTCHA_CONTAINER_ID = "gogocash-recaptcha-container";
const RECAPTCHA_PLACEMENT_STYLE_ID = "gogocash-phone-recaptcha-placement";

export type PhoneOtpRecaptchaOwner = object;

type WebRecaptchaHandle = {
  owner: PhoneOtpRecaptchaOwner;
  verifier: RecaptchaVerifier;
  container: HTMLElement;
};

const defaultRecaptchaOwner: PhoneOtpRecaptchaOwner = {};
const activeRecaptchaHandles = new Set<WebRecaptchaHandle>();
let recaptchaContainerSequence = 0;
let enterpriseConfigWarm: Promise<void> | null = null;

function ensureRecaptchaPlacementStyle(): void {
  if (document.getElementById(RECAPTCHA_PLACEMENT_STYLE_ID)) return;

  const style = document.createElement("style");
  style.id = RECAPTCHA_PLACEMENT_STYLE_ID;
  // Firebase's internal Enterprise verifier has no caller-owned container or
  // badge-position option. Keep its standard badge visible and interactive,
  // but move it above the app's <1024px bottom navigation.
  style.textContent = `
    [data-gogocash-recaptcha="phone-otp"] {
      bottom: 14px;
      position: fixed;
      right: 0;
      z-index: 2147483646;
    }

    @media (max-width: 1023px) {
      [data-gogocash-recaptcha="phone-otp"],
      .grecaptcha-badge[data-style="bottomright"] {
        bottom: calc(104px + env(safe-area-inset-bottom, 0px)) !important;
      }
    }
  `;
  document.head.appendChild(style);
}

function clearWebRecaptchaHandle(handle: WebRecaptchaHandle): void {
  if (!activeRecaptchaHandles.delete(handle)) return;

  try {
    handle.verifier.clear();
  } catch {
    // Cleanup must not turn a successful OTP send into a sign-in failure when
    // the SDK has already destroyed its widget.
  } finally {
    // `badge: "inline"` keeps the visible badge inside this owned container,
    // so removing it cannot disturb another Firebase security challenge.
    handle.container.remove();
  }
}

/** Removes the web-only verifier and its injected badge from the document. */
export function clearPhoneOtpRecaptcha(owner?: PhoneOtpRecaptchaOwner): void {
  for (const handle of [...activeRecaptchaHandles]) {
    if (!owner || handle.owner === owner) {
      clearWebRecaptchaHandle(handle);
    }
  }
  if (!owner) {
    // Full teardown (tests, or no owner) also drops the in-flight enterprise
    // config warm so the next session can retry a failed preload.
    enterpriseConfigWarm = null;
  }
}

function startEnterpriseRecaptchaWarm(): Promise<void> {
  if (!enterpriseConfigWarm) {
    enterpriseConfigWarm = initializeRecaptchaConfig(getClientAuth()).then(
      () => undefined,
      (error: unknown) => {
        enterpriseConfigWarm = null;
        throw error;
      },
    );
  }
  return enterpriseConfigWarm;
}

function createInvisibleRecaptcha(
  owner: PhoneOtpRecaptchaOwner,
): WebRecaptchaHandle {
  ensureRecaptchaPlacementStyle();
  const container = document.createElement("div");
  recaptchaContainerSequence += 1;
  container.id = `${RECAPTCHA_CONTAINER_ID}-${recaptchaContainerSequence}`;
  container.dataset.gogocashRecaptcha = "phone-otp";
  document.body.appendChild(container);

  try {
    const verifier = new RecaptchaVerifier(getClientAuth(), container, {
      badge: "inline",
      size: "invisible",
    });
    const handle = { owner, verifier, container };
    activeRecaptchaHandles.add(handle);
    return handle;
  } catch (error) {
    container.remove();
    throw error;
  }
}

function webRecaptchaForOwner(
  owner: PhoneOtpRecaptchaOwner,
): WebRecaptchaHandle | undefined {
  for (const handle of activeRecaptchaHandles) {
    if (handle.owner === owner) {
      return handle;
    }
  }
  return undefined;
}

function getOrCreateWebRecaptcha(
  owner: PhoneOtpRecaptchaOwner,
): WebRecaptchaHandle {
  return webRecaptchaForOwner(owner) ?? createInvisibleRecaptcha(owner);
}

/**
 * Start loading phone reCAPTCHA before the member taps Send.
 *
 * `signInWithPhoneNumber` restarts the auth flow when enterprise config is
 * missing (`initializeRecaptchaConfig`), and RecaptchaVerifier only fetches
 * recaptchaConfig / grecaptcha inside `render()`. Preview login paid that
 * (~2–3s) on the tap. Warming on login-screen mount overlaps it with the
 * privacy/age checkboxes. No-op off web or when Firebase is not configured.
 */
export function warmPhoneOtpRecaptcha(
  owner: PhoneOtpRecaptchaOwner = defaultRecaptchaOwner,
): void {
  if (!isWebPhoneAuthEnvironment() || !isFirebaseConfigured()) {
    return;
  }
  try {
    void startEnterpriseRecaptchaWarm().catch(() => {
      // Send still initializes enterprise config inside signInWithPhoneNumber.
    });
    void getOrCreateWebRecaptcha(owner)
      .verifier.render()
      .catch(() => {
        // verify() renders on demand if this warm lost the race.
      });
  } catch {
    // Send still constructs on demand if warm loses a race with SDK setup.
  }
}

function isWebPhoneAuthEnvironment(): boolean {
  return Platform.OS === "web" && typeof document !== "undefined";
}

function resolveApplicationVerifier(
  applicationVerifier?: ApplicationVerifier,
): ApplicationVerifier {
  if (!applicationVerifier) {
    throw new Error(FIREBASE_NATIVE_RECAPTCHA_REQUIRED_MESSAGE);
  }
  return applicationVerifier;
}

/** Sends the OTP SMS. Returns the confirmation handle `confirmPhoneOtp` consumes. */
export async function sendPhoneOtp(
  phoneE164: string,
  applicationVerifier?: ApplicationVerifier,
  recaptchaOwner: PhoneOtpRecaptchaOwner = defaultRecaptchaOwner,
): Promise<ConfirmationResult> {
  return runAuthProviderLifecycle(() =>
    sendPhoneOtpOnce(phoneE164, applicationVerifier, recaptchaOwner),
  );
}

async function sendPhoneOtpOnce(
  phoneE164: string,
  applicationVerifier?: ApplicationVerifier,
  recaptchaOwner: PhoneOtpRecaptchaOwner = defaultRecaptchaOwner,
): Promise<ConfirmationResult> {
  if (!isFirebaseConfigured()) {
    throw Object.assign(new Error("Firebase is not configured"), {
      code: FIREBASE_NOT_CONFIGURED_CODE,
    });
  }

  const webRecaptcha = isWebPhoneAuthEnvironment()
    ? getOrCreateWebRecaptcha(recaptchaOwner)
    : null;
  const verifier =
    webRecaptcha?.verifier ?? resolveApplicationVerifier(applicationVerifier);

  if (webRecaptcha) {
    try {
      await startEnterpriseRecaptchaWarm();
    } catch {
      // SDK still loads enterprise config inside signInWithPhoneNumber.
    }
    try {
      await webRecaptcha.verifier.render();
    } catch {
      // verify() renders on demand if this warm lost the race.
    }
  }

  try {
    return await signInWithPhoneNumber(getClientAuth(), phoneE164, verifier);
  } catch (error) {
    // A failed send can leave a dead token on this widget. Drop it so retry
    // (and the next warm) gets a fresh verifier instead of reusing a dud.
    if (webRecaptcha) clearWebRecaptchaHandle(webRecaptcha);
    throw error;
  }
}

function hasNativeVerificationId(
  confirmation: PhoneOtpConfirmation,
): confirmation is PhoneOtpConfirmation & { verificationId: string } {
  return (
    typeof confirmation.verificationId === "string" &&
    confirmation.verificationId.trim().length > 0
  );
}

/** #3665: how confirmPhoneOtp signs in. */
export type ConfirmPhoneOtpOptions = {
  /**
   * On the phone apps, always sign in with the typed code: never hand back a
   * phone sign-in the device already holds for this number, even one made in
   * the last two minutes. A screen that treats the code as proof that the
   * member holds the number now sets this (#3665). After auth/session-expired
   * only a matching sign-in whose auth_time is newer than the one the device
   * held for this number when this code was requested is accepted, which is how
   * Android auto-verify completes (#2083, #2816); an equal or older one never
   * stands in. Web always signs in with the code.
   */
  freshSignIn?: boolean;
};

/** Confirms the user's code and returns the auto-refreshing Firebase ID token. */
export async function confirmPhoneOtp(
  confirmation: PhoneOtpConfirmation,
  code: string,
  options: ConfirmPhoneOtpOptions = {},
): Promise<{ idToken: string }> {
  // Native RNFB: prefer the explicit verificationId credential path so iOS
  // never hits confirmationResultConfirm's NSUserDefaults lookup (crash risk).
  // Gate on platform, not the field alone: firebase/auth's Web ConfirmationResult
  // ALSO exposes a `verificationId`, so a field-only check routed web sessions
  // into the native @react-native-firebase/auth import — absent from the web
  // bundle — and made every web OTP confirm throw NATIVE_PHONE_AUTH_UNAVAILABLE.
  if (Platform.OS !== "web" && hasNativeVerificationId(confirmation)) {
    const { confirmNativePhoneOtp } =
      await import("@mobile/auth/nativePhoneAuth");
    return confirmNativePhoneOtp(confirmation, code, options);
  }

  return runAuthProviderLifecycle(async () => {
    const credential = await confirmation.confirm(code);
    if (!credential?.user || typeof credential.user.getIdToken !== "function") {
      throw new Error(PHONE_OTP_NO_CREDENTIAL_MESSAGE);
    }
    const idToken = await credential.user.getIdToken();
    return { idToken };
  });
}
