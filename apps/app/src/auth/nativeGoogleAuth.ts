import { GoogleSignin } from "@react-native-google-signin/google-signin";

import { runAuthProviderLifecycle } from "@mobile/auth/authProviderLifecycle";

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

const NATIVE_GOOGLE_AUTH_UNAVAILABLE_MESSAGE =
  "Native Google sign-in is unavailable on this build.";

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

  let rnfbAuth: typeof import("@react-native-firebase/auth");
  let auth: ReturnType<typeof import("@react-native-firebase/auth").getAuth>;
  try {
    rnfbAuth = await import("@react-native-firebase/auth");
    auth = rnfbAuth.getAuth();
  } catch {
    throw new Error(NATIVE_GOOGLE_AUTH_UNAVAILABLE_MESSAGE);
  }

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
