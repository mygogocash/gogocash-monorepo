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
  isNativeFacebookSdkLinked,
  openNativeFacebookLimitedLogin,
  openNativeFacebookLogin,
  readNativeFacebookAccessToken,
  readNativeFacebookAuthenticationToken,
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
 * The allowlist alone is insufficient: the Expo config plugins also need both
 * public Meta client values at native-build time. Requiring all three here
 * keeps an incompletely configured binary from advertising a broken button.
 *
 * iOS (owner, 2026-10-19) also probes the Meta SDK at runtime: store binaries up
 * to 1.0.10 excluded it from iOS autolinking, and JS that reaches one over the
 * air must not grow a Facebook button that then faults.
 */
export function isNativeFacebookSignInEnabled(): boolean {
  const binaryHasSdk =
    Platform.OS === "android" ||
    (Platform.OS === "ios" && isNativeFacebookSdkLinked());
  return Boolean(
    binaryHasSdk &&
    facebookIsAllowlisted() &&
    process.env.EXPO_PUBLIC_FACEBOOK_APP_ID?.trim() &&
    process.env.EXPO_PUBLIC_FACEBOOK_CLIENT_TOKEN?.trim(),
  );
}

/**
 * Android: Meta SDK access token -> RNFirebase credential -> backend-ready ID token.
 * iOS: Limited Login authentication token + raw nonce -> the same credential path.
 *
 * GoGoCash removes Meta's process-start content provider. Its local native
 * bridge performs both SDK initialization phases only after
 * CustomerAuthScreen's legal gate, while app events, ad-ID collection, and
 * ad-related permissions remain disabled/removed.
 */
export function signInWithNativeFacebook(): Promise<{ idToken: string }> {
  return runAuthProviderLifecycle(signInWithNativeFacebookOnce);
}

const FACEBOOK_PERMISSIONS = ["public_profile", "email"];

type RnfbAuthModule = typeof import("@react-native-firebase/auth");
type FacebookCredential = ReturnType<RnfbAuthModule["FacebookAuthProvider"]["credential"]>;

/** Two steps, so the caller can take the Firebase auth handle between them. */
type FacebookLoginFlow = {
  /** Opens Meta's login; throws NativeFacebookSignInCancelledError on cancel. */
  login(): Promise<void>;
  credential(rnfbAuth: RnfbAuthModule): Promise<FacebookCredential>;
};

/** Android: the classic login and its Graph access token. */
function accessTokenFlow(): FacebookLoginFlow {
  return {
    async login() {
      const login = await openNativeFacebookLogin(FACEBOOK_PERMISSIONS);
      if (login.isCancelled) {
        throw new NativeFacebookSignInCancelledError();
      }
    },
    async credential(rnfbAuth) {
      const token = await readNativeFacebookAccessToken();
      const accessToken = token?.accessToken?.trim() ?? "";
      if (!accessToken) {
        throw new Error("Facebook Sign-In did not return an access token.");
      }
      return rnfbAuth.FacebookAuthProvider.credential(accessToken);
    },
  };
}

/**
 * iOS Limited Login (owner, 2026-10-19): Meta gets the SHA-256 of a fresh nonce
 * and signs it into an OIDC token; Firebase gets the token and the RAW nonce,
 * hashes it and checks the claim. A token whose claim is not our hash is refused
 * here, before Firebase, so a replayed token cannot ride a new sign-in.
 */
function limitedLoginFlow(): FacebookLoginFlow {
  let rawNonce = "";
  let hashedNonce = "";
  return {
    async login() {
      const { CryptoDigestAlgorithm, digestStringAsync, randomUUID } = await import("expo-crypto");
      rawNonce = randomUUID();
      hashedNonce = await digestStringAsync(CryptoDigestAlgorithm.SHA256, rawNonce);
      const login = await openNativeFacebookLimitedLogin(FACEBOOK_PERMISSIONS, hashedNonce);
      if (login.isCancelled) {
        throw new NativeFacebookSignInCancelledError();
      }
    },
    async credential(rnfbAuth) {
      const token = await readNativeFacebookAuthenticationToken();
      const authenticationToken = token?.authenticationToken?.trim() ?? "";
      if (!authenticationToken) {
        throw new Error("Facebook Sign-In did not return an authentication token.");
      }
      if (!hashedNonce || token?.nonce !== hashedNonce) {
        throw new Error("Facebook Sign-In returned a token for a different nonce.");
      }
      return rnfbAuth.FacebookAuthProvider.credential(authenticationToken, rawNonce);
    },
  };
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
    const flow = Platform.OS === "ios" ? limitedLoginFlow() : accessTokenFlow();
    await flow.login();

    auth = rnfbAuth.getAuth();
    const firebaseCredential = await flow.credential(rnfbAuth);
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
