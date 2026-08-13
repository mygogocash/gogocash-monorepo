import { GoogleSignin } from "@react-native-google-signin/google-signin";

import { runAuthProviderLifecycle } from "@mobile/auth/authProviderLifecycle";
import { loadNativeFirebaseAuth } from "@mobile/auth/nativeFirebaseAuthModule";

export class GoogleSignInNotConfiguredError extends Error {
  constructor(message = "Google Sign-In is not configured") {
    super(message);
    this.name = "GoogleSignInNotConfiguredError";
  }
}

/** User dismissed the Google account picker — treat like Firebase popup cancel. */
export class GoogleSignInCancelledError extends Error {
  readonly code = "auth/user-cancelled";

  constructor(message = "Google Sign-In was cancelled") {
    super(message);
    this.name = "GoogleSignInCancelledError";
  }
}

function readGoogleWebClientId(): string {
  return process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID?.trim() ?? "";
}

function readGoogleIosClientId(): string {
  return process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID?.trim() ?? "";
}

/**
 * Native Android/iOS Google Sign-In → RNFB credential → backend-ready ID token.
 *
 * Uses `@react-native-firebase/auth` (same stack as phone / Facebook / Apple)
 * instead of the Firebase JS SDK. The JS SDK calls Identity Toolkit with an
 * empty HTTP referer; after the #1058 browser-key referrer lockdown that
 * surfaces as `auth/requests-from-referer-<empty>-are-blocked` on TestFlight.
 *
 * Dormant until EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID is set (throws
 * GoogleSignInNotConfiguredError).
 */
export function signInWithNativeGoogle(): Promise<{ idToken: string }> {
  return runAuthProviderLifecycle(signInWithNativeGoogleOnce);
}

async function signInWithNativeGoogleOnce(): Promise<{ idToken: string }> {
  const webClientId = readGoogleWebClientId();
  if (!webClientId) {
    throw new GoogleSignInNotConfiguredError();
  }

  const iosClientId = readGoogleIosClientId();
  GoogleSignin.configure({
    webClientId,
    ...(iosClientId ? { iosClientId } : {}),
  });

  await GoogleSignin.hasPlayServices({ showPlayServicesUpdateDialog: true });
  const response = await GoogleSignin.signIn();
  if (response.type !== "success") {
    throw new GoogleSignInCancelledError();
  }
  const googleIdToken = response.data.idToken;
  if (!googleIdToken) {
    throw new Error("Google Sign-In did not return an ID token.");
  }

  // #1782 — was its own try/catch throwing a bare
  // "Native Google sign-in is unavailable on this build." That is the SAME
  // failure phone OTP hits, so it now goes through the shared seam and arrives
  // coded and reason-tagged. Two consequences that matter: the exception is
  // triageable, and the phone path can no longer tell members to "use Google"
  // when Google is dying on this exact lookup one function away.
  //
  // Note the cost of reaching here: the member has already completed the Google
  // account picker. `useNativeFirebaseAuthAvailable` hides the button up front on
  // a binary that cannot honour it, so this stays a backstop rather than the
  // first thing a member discovers.
  const { rnfbAuth, auth } = await loadNativeFirebaseAuth();

  // RNFB's native bridge has separate ID-token and access-token slots. Passing
  // only the ID token currently serializes the access-token slot as an empty
  // string on Android, which Firebase rejects before sign-in can start.
  const tokens = await GoogleSignin.getTokens();
  const firebaseIdToken = tokens.idToken?.trim();
  const googleAccessToken = tokens.accessToken?.trim();
  if (!firebaseIdToken || !googleAccessToken) {
    throw new Error(
      "Google Sign-In did not return the tokens required for Firebase.",
    );
  }

  const googleCredential = rnfbAuth.GoogleAuthProvider.credential(
    firebaseIdToken,
    googleAccessToken,
  );
  const userCredential = await rnfbAuth.signInWithCredential(
    auth,
    googleCredential,
  );
  if (
    !userCredential?.user ||
    typeof userCredential.user.getIdToken !== "function"
  ) {
    throw new Error("Google Sign-In did not return a Firebase credential.");
  }

  return { idToken: await userCredential.user.getIdToken() };
}
