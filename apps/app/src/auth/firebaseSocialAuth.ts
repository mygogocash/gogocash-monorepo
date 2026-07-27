import {
  FacebookAuthProvider,
  GoogleAuthProvider,
  OAuthProvider,
  getRedirectResult,
  signInWithPopup,
  signInWithRedirect,
  type AuthProvider,
} from "firebase/auth";
import { Platform } from "react-native";

import { FIREBASE_NOT_CONFIGURED_CODE } from "@mobile/auth/authSendErrorKind";
import { getClientAuth, isFirebaseConfigured } from "@mobile/auth/firebaseClient";

export type FirebaseSocialProviderId = "facebook" | "google" | "apple" | "x" | "microsoft";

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

export function isFirebaseSocialProviderId(id: string): id is FirebaseSocialProviderId {
  return (FIREBASE_SOCIAL_PROVIDER_IDS as readonly string[]).includes(id);
}

/**
 * iOS WebKit (Safari + every iOS browser) partitions/clears storage around
 * Firebase's `*.firebaseapp.com` helper. Popup often falls through to a full
 * redirect there and then dies with "missing initial state" (#990). Prefer an
 * explicit redirect + `getRedirectResult` resume on the app origin instead.
 */
export function shouldPreferFirebaseRedirect(
  userAgent: string = typeof navigator !== "undefined" ? navigator.userAgent : "",
  maxTouchPoints: number = typeof navigator !== "undefined" ? navigator.maxTouchPoints : 0,
): boolean {
  if (/iPhone|iPad|iPod/i.test(userAgent)) {
    return true;
  }
  // iPadOS 13+ desktop UA with touch.
  if (/Macintosh/i.test(userAgent) && maxTouchPoints > 1) {
    return true;
  }
  return false;
}

export function createSocialAuthProvider(id: FirebaseSocialProviderId): AuthProvider {
  switch (id) {
    case "google":
      return new GoogleAuthProvider();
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
    throw new Error("Firebase social sign-in currently supports Expo web only.");
  }
  if (!isFirebaseConfigured()) {
    throw Object.assign(new Error("Firebase is not configured"), {
      code: FIREBASE_NOT_CONFIGURED_CODE,
    });
  }
}

/**
 * Complete a pending Firebase OAuth redirect on the app origin (#990).
 * Returns null when there is no pending result (normal cold open).
 */
export async function completeFirebaseSocialRedirect(): Promise<{
  idToken: string;
} | null> {
  if (Platform.OS !== "web" || typeof window === "undefined") {
    return null;
  }
  if (!isFirebaseConfigured()) {
    return null;
  }

  const result = await getRedirectResult(getClientAuth());
  if (!result?.user) {
    return null;
  }
  const idToken = await result.user.getIdToken();
  return { idToken };
}

/** Firebase OAuth — Expo web only; native uses provider SDKs / browser handoff. */
export async function signInWithSocialProvider(
  providerId: FirebaseSocialProviderId,
): Promise<{ idToken: string }> {
  assertWebFirebaseReady();

  const provider = createSocialAuthProvider(providerId);
  const auth = getClientAuth();

  if (shouldPreferFirebaseRedirect()) {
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
    if (code === "auth/popup-blocked" || code === "auth/operation-not-supported-in-this-environment") {
      await signInWithRedirect(auth, provider);
      throw new FirebaseSocialRedirectStartedError();
    }
    throw error;
  }
}
