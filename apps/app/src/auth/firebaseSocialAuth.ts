import {
  FacebookAuthProvider,
  GoogleAuthProvider,
  OAuthProvider,
  getRedirectResult,
  signOut,
  signInWithPopup,
  signInWithRedirect,
  type AuthProvider,
} from "firebase/auth";
import { Platform } from "react-native";

import { FIREBASE_NOT_CONFIGURED_CODE } from "@mobile/auth/authSendErrorKind";
import { runAuthProviderLifecycle } from "@mobile/auth/authProviderLifecycle";
import {
  getClientAuth,
  isFirebaseConfigured,
} from "@mobile/auth/firebaseClient";
import {
  markPendingFirebaseSocialRedirect,
  readPendingFirebaseSocialRedirect,
} from "@mobile/auth/pendingFirebaseSocialRedirect";

export type FirebaseSocialProviderId =
  "facebook" | "google" | "apple" | "x" | "microsoft";

const FIREBASE_SOCIAL_PROVIDER_IDS: readonly FirebaseSocialProviderId[] = [
  "facebook",
  "google",
  "apple",
  "x",
  "microsoft",
];

/** Thrown after `signInWithRedirect` starts — the page is about to navigate away. */
export const FIREBASE_SOCIAL_REDIRECT_PENDING_CODE = "auth/redirect-pending";

export class FirebaseSocialRedirectStartedError extends Error {
  readonly code = FIREBASE_SOCIAL_REDIRECT_PENDING_CODE;

  constructor(message = "Firebase social redirect started") {
    super(message);
    this.name = "FirebaseSocialRedirectStartedError";
  }
}

export function isFirebaseSocialProviderId(
  id: string,
): id is FirebaseSocialProviderId {
  return (FIREBASE_SOCIAL_PROVIDER_IDS as readonly string[]).includes(id);
}

/**
 * iOS WebKit (Safari + every iOS browser) partitions/clears storage around
 * Firebase's `*.firebaseapp.com` helper. Popup often falls through to a full
 * redirect there and then dies with "missing initial state" (#990). Prefer an
 * explicit redirect + `getRedirectResult` resume on the app origin instead.
 *
 * Android Chrome mobile has the same class of failure for Facebook/Google
 * popups (Custom Tab / third-party cookie partitioning) — prefer redirect
 * there too (Seeker + Android Chrome, 2026-07-27).
 */
export function shouldPreferFirebaseRedirect(
  userAgent: string = typeof navigator !== "undefined"
    ? navigator.userAgent
    : "",
  maxTouchPoints: number = typeof navigator !== "undefined"
    ? navigator.maxTouchPoints
    : 0,
): boolean {
  if (/iPhone|iPad|iPod/i.test(userAgent)) {
    return true;
  }
  // iPadOS 13+ desktop UA with touch.
  if (/Macintosh/i.test(userAgent) && maxTouchPoints > 1) {
    return true;
  }
  // Android phones (Mobile token). Tablets without Mobile keep popup.
  if (/Android/i.test(userAgent) && /Mobile/i.test(userAgent)) {
    return true;
  }
  return false;
}

export function createSocialAuthProvider(
  id: FirebaseSocialProviderId,
): AuthProvider {
  switch (id) {
    case "google": {
      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({ prompt: "select_account" });
      return provider;
    }
    case "facebook":
      return new FacebookAuthProvider();
    case "apple": {
      const provider = new OAuthProvider("apple.com");
      provider.addScope("email");
      provider.addScope("name");
      return provider;
    }
    case "x":
      return new OAuthProvider("twitter.com");
    case "microsoft": {
      const provider = new OAuthProvider("microsoft.com");
      provider.addScope("email");
      return provider;
    }
    default: {
      const exhaustive: never = id;
      return exhaustive;
    }
  }
}

function assertWebFirebaseReady(): void {
  if (Platform.OS !== "web" || typeof window === "undefined") {
    throw new Error(
      "Firebase social sign-in currently supports Expo web only.",
    );
  }
  if (!isFirebaseConfigured()) {
    throw Object.assign(new Error("Firebase is not configured"), {
      code: FIREBASE_NOT_CONFIGURED_CODE,
    });
  }
}

export type SignInWithSocialProviderOptions = {
  /**
   * Native → browser handoff (`?nativeReturn=1`) runs inside a Chrome Custom
   * Tab on Android. Popup auth is unreliable there; force the redirect +
   * `getRedirectResult` resume path instead.
   */
  forceRedirect?: boolean;
  /** Native SecureStore state mirrored into this tab's redirect marker. */
  redirectAttemptId?: string;
};

/**
 * Complete a pending Firebase OAuth redirect on the app origin (#990).
 * Returns null when there is no pending result (normal cold open).
 *
 * Also recovers when `getRedirectResult` is null but Firebase already
 * persisted `currentUser` (Custom Tab / storage edge cases after Google).
 */
export async function completeFirebaseSocialRedirect(options: {
  clearUnboundUser?: boolean;
  providerId: string;
  redirectAttemptId?: string;
}): Promise<{
  idToken: string;
} | null> {
  return runAuthProviderLifecycle(() =>
    completeFirebaseSocialRedirectOnce(options),
  );
}

async function completeFirebaseSocialRedirectOnce(options: {
  clearUnboundUser?: boolean;
  providerId: string;
  redirectAttemptId?: string;
}): Promise<{
  idToken: string;
} | null> {
  if (Platform.OS !== "web" || typeof window === "undefined") {
    return null;
  }
  if (!isFirebaseConfigured()) {
    return null;
  }

  const auth = getClientAuth();
  const hasMatchingMarker = readPendingFirebaseSocialRedirect(
    options.providerId,
    options.redirectAttemptId,
  );
  const result = await getRedirectResult(auth);
  if (!hasMatchingMarker) {
    // A native browser starts with Safari/Chrome's persistent Firebase state,
    // which the native app cannot clear on logout. Never turn that ambient
    // currentUser (or an unrelated redirect result) into a mobile session.
    if (options.clearUnboundUser && (result?.user || auth.currentUser)) {
      await signOut(auth);
    }
    return null;
  }
  if (result?.user) {
    const idToken = await result.user.getIdToken();
    return { idToken };
  }

  const currentUser = auth.currentUser;
  if (currentUser) {
    const idToken = await currentUser.getIdToken();
    return { idToken };
  }

  return null;
}

/** Firebase OAuth — Expo web only; native uses provider SDKs / browser handoff. */
export async function signInWithSocialProvider(
  providerId: FirebaseSocialProviderId,
  options: SignInWithSocialProviderOptions = {},
): Promise<{ idToken: string }> {
  return runAuthProviderLifecycle(() =>
    signInWithSocialProviderOnce(providerId, options),
  );
}

async function signInWithSocialProviderOnce(
  providerId: FirebaseSocialProviderId,
  options: SignInWithSocialProviderOptions = {},
): Promise<{ idToken: string }> {
  assertWebFirebaseReady();

  const provider = createSocialAuthProvider(providerId);
  const auth = getClientAuth();
  const preferRedirect =
    options.forceRedirect === true || shouldPreferFirebaseRedirect();

  if (preferRedirect) {
    markPendingFirebaseSocialRedirect(providerId, options.redirectAttemptId);
    await signInWithRedirect(auth, provider);
    throw new FirebaseSocialRedirectStartedError();
  }

  try {
    const result = await signInWithPopup(auth, provider);
    const idToken = await result.user.getIdToken();
    return { idToken };
  } catch (error) {
    const code = (error as { code?: string } | null)?.code;
    // Popup blocked / unsupported → same redirect path iOS needs.
    if (
      code === "auth/popup-blocked" ||
      code === "auth/operation-not-supported-in-this-environment"
    ) {
      markPendingFirebaseSocialRedirect(providerId, options.redirectAttemptId);
      await signInWithRedirect(auth, provider);
      throw new FirebaseSocialRedirectStartedError();
    }
    throw error;
  }
}
