import { runAuthProviderLifecycle } from "@mobile/auth/authProviderLifecycle";
import {
  clearNativeFacebookCleanupPending,
  hasPendingNativeFacebookCleanup,
  markNativeFacebookCleanupPending,
} from "@mobile/auth/nativeFacebookSessionMarker";
import {
  initializeNativeFacebookSdk,
  logoutNativeFacebookSdk,
} from "@mobile/auth/nativeFacebookSdkInitializer";
import {
  openNativeFacebookLogin,
  readNativeFacebookAccessToken,
} from "@mobile/auth/nativeFacebookSdkClient";
import { Platform } from "react-native";

export class NativeFacebookNotConfiguredError extends Error {
  constructor(message = "Native Facebook Sign-In is not configured") {
    super(message);
    this.name = "NativeFacebookNotConfiguredError";
  }
}

/** The member dismissed Meta's account picker; callers treat this silently. */
export class NativeFacebookSignInCancelledError extends Error {
  readonly code = "auth/user-cancelled";

  constructor(message = "Facebook Sign-In was cancelled") {
    super(message);
    this.name = "NativeFacebookSignInCancelledError";
  }
}

const NATIVE_FACEBOOK_AUTH_UNAVAILABLE_MESSAGE =
  "Native Facebook sign-in is unavailable on this build.";

function facebookIsAllowlisted(): boolean {
  return (process.env.EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS ?? "")
    .split(",")
    .map((entry: string) => entry.trim().toLowerCase())
    .includes("facebook");
}

/**
 * The allowlist alone is insufficient: the Expo config plugin also needs both
 * public Meta client values at native-build time. Requiring all three here
 * keeps an incompletely configured binary from advertising a broken button.
 */
export function isNativeFacebookSignInEnabled(): boolean {
  return Boolean(
    Platform.OS === "android" &&
    facebookIsAllowlisted() &&
    process.env.EXPO_PUBLIC_FACEBOOK_APP_ID?.trim() &&
    process.env.EXPO_PUBLIC_FACEBOOK_CLIENT_TOKEN?.trim(),
  );
}

/**
 * Android Meta SDK access token -> RNFirebase credential -> backend-ready ID token.
 *
 * GoGoCash removes Meta's process-start content provider. Its local native
 * bridge performs both SDK initialization phases only after
 * CustomerAuthScreen's legal gate, while app events, ad-ID collection, and
 * ad-related permissions remain disabled/removed.
 */
export function signInWithNativeFacebook(): Promise<{ idToken: string }> {
  return runAuthProviderLifecycle(signInWithNativeFacebookOnce);
}

async function signInWithNativeFacebookOnce(): Promise<{ idToken: string }> {
  if (!isNativeFacebookSignInEnabled()) {
    throw new NativeFacebookNotConfiguredError();
  }

  let rnfbAuth: typeof import("@react-native-firebase/auth");
  try {
    rnfbAuth = await import("@react-native-firebase/auth");
  } catch {
    throw new Error(NATIVE_FACEBOOK_AUTH_UNAVAILABLE_MESSAGE);
  }

  // A process can die after Meta creates a provider session but before local
  // cleanup. Resolve that debt before showing a new account picker so an
  // interrupted identity cannot be silently reused.
  if (await hasPendingNativeFacebookCleanup()) {
    await initializeNativeFacebookSdk();
    await logoutNativeFacebookSdk();
    await clearNativeFacebookCleanupPending();
  }

  // This write is the crash boundary. Abort without touching Meta if durable
  // cleanup intent cannot be recorded.
  await markNativeFacebookCleanupPending();

  let auth: ReturnType<typeof rnfbAuth.getAuth> | undefined;
  let facebookInitialized = false;
  let outcome:
    { ok: true; result: { idToken: string } } | { error: unknown; ok: false };
  try {
    await initializeNativeFacebookSdk();
    facebookInitialized = true;
    const login = await openNativeFacebookLogin(["public_profile", "email"]);
    if (login.isCancelled) {
      throw new NativeFacebookSignInCancelledError();
    }

    auth = rnfbAuth.getAuth();
    const token = await readNativeFacebookAccessToken();
    const accessToken = token?.accessToken?.trim() ?? "";
    if (!accessToken) {
      throw new Error("Facebook Sign-In did not return an access token.");
    }

    const firebaseCredential =
      rnfbAuth.FacebookAuthProvider.credential(accessToken);
    const userCredential = await rnfbAuth.signInWithCredential(
      auth,
      firebaseCredential,
    );
    if (
      !userCredential?.user ||
      typeof userCredential.user.getIdToken !== "function"
    ) {
      throw new Error("Facebook Sign-In did not return a Firebase credential.");
    }

    outcome = {
      ok: true,
      result: { idToken: await userCredential.user.getIdToken() },
    };
  } catch (error) {
    outcome = { error, ok: false };
  }

  const cleanupErrors: unknown[] = [];
  if (facebookInitialized) {
    try {
      await logoutNativeFacebookSdk();
      await clearNativeFacebookCleanupPending();
    } catch (error) {
      cleanupErrors.push(error);
    }
  }
  if (auth) {
    try {
      await rnfbAuth.signOut(auth);
    } catch (error) {
      cleanupErrors.push(error);
    }
  }

  if (!outcome.ok) {
    if (cleanupErrors.length === 0) {
      throw outcome.error;
    }
    throw new AggregateError(
      [outcome.error, ...cleanupErrors],
      "Facebook Sign-In failed and provider cleanup was incomplete.",
    );
  }

  if (cleanupErrors.length > 0) {
    throw new AggregateError(
      cleanupErrors,
      "Facebook Sign-In provider cleanup failed.",
    );
  }

  return outcome.result;
}
