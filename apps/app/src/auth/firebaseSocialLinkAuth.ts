import { deleteApp, getApps, initializeApp } from "firebase/app";
import {
  getAuth,
  initializeAuth,
  inMemoryPersistence,
  signInWithPopup,
  signOut,
} from "firebase/auth";
import { Platform } from "react-native";

import { FIREBASE_NOT_CONFIGURED_CODE } from "@mobile/auth/authSendErrorKind";
import {
  getFirebaseClientConfig,
  isFirebaseConfigured,
} from "@mobile/auth/firebaseClient";
import { createSocialAuthProvider } from "@mobile/auth/firebaseSocialAuth";

/**
 * Obtain a Google/Facebook Firebase ID token for LINKING, without disturbing the
 * signed-in Firebase credential.
 *
 * `signInWithSocialProvider` (the sign-in path) runs `signInWithPopup` on the
 * PRIMARY auth instance, which replaces `currentUser`. Doing that mid-session
 * would also replace the provider identity used by later login/link flows and
 * could silently re-authenticate a different member on a shared browser.
 *
 * So the popup runs on a throwaway secondary app with in-memory persistence:
 * nothing is written to localStorage, the primary credential is untouched, and
 * the app is torn down as soon as the token is in hand. The backend link call is
 * authorised by the backend JWT, so this token only ever has to prove ownership
 * of the provider identity.
 */

const LINK_APP_NAME = "gogocash-social-link";

export type FirebaseLinkProvider = "facebook" | "google";

export async function requestFirebaseSocialLinkToken(
  provider: FirebaseLinkProvider,
): Promise<string> {
  if (Platform.OS !== "web" || typeof window === "undefined") {
    throw new Error(
      "Firebase social linking currently supports Expo web only.",
    );
  }
  if (!isFirebaseConfigured()) {
    throw Object.assign(new Error("Firebase is not configured"), {
      code: FIREBASE_NOT_CONFIGURED_CODE,
    });
  }

  // A previous attempt that threw between initialize and teardown leaves the
  // named app behind; reuse it rather than failing on a duplicate name.
  const existing = getApps().find((app) => app.name === LINK_APP_NAME);
  const linkApp =
    existing ?? initializeApp(getFirebaseClientConfig(), LINK_APP_NAME);
  const auth = existing
    ? getAuth(linkApp)
    : initializeAuth(linkApp, { persistence: inMemoryPersistence });

  try {
    const result = await signInWithPopup(
      auth,
      createSocialAuthProvider(provider),
    );
    const idToken = await result.user.getIdToken();
    await signOut(auth).catch(() => {
      // Teardown is best-effort; the app is deleted below either way.
    });
    return idToken;
  } finally {
    await deleteApp(linkApp).catch(() => {
      // Leaving the secondary app alive is harmless — it holds no persisted
      // credential — and must never mask the popup's own error.
    });
  }
}
