import * as AppleAuthentication from "expo-apple-authentication";
import { CryptoDigestAlgorithm, digestStringAsync, randomUUID } from "expo-crypto";
import { Platform } from "react-native";

import { runAuthProviderLifecycle } from "@mobile/auth/authProviderLifecycle";
import { loadNativeFirebaseAuth } from "@mobile/auth/nativeFirebaseAuthModule";

export class AppleSignInNotConfiguredError extends Error {
  constructor(message = "Sign in with Apple is not available on this platform") {
    super(message);
    this.name = "AppleSignInNotConfiguredError";
  }
}

/** User dismissed the Apple sheet — same code the screen already swallows silently. */
export class AppleSignInCancelledError extends Error {
  readonly code = "auth/user-cancelled";

  constructor(message = "Sign in with Apple was cancelled") {
    super(message);
    this.name = "AppleSignInCancelledError";
  }
}

/**
 * Native Sign in with Apple → RNFB credential → backend-ready Firebase ID token.
 *
 * Added for App Review Guideline 4.8: offering any third-party login service
 * obliges an equivalent option, and Sign in with Apple is the one Apple names.
 *
 * THE NONCE IS THE PART THAT BREAKS. Two different values, and swapping them
 * fails at `signInWithCredential` with `auth/invalid-credential`:
 *
 *   - Apple gets the SHA-256 HASH. `expo-apple-authentication` passes our value
 *     straight through to `ASAuthorizationAppleIDRequest.nonce`
 *     (ios/AppleAuthenticationRequest.swift: `request.nonce = options.nonce`) —
 *     it does no hashing of its own, so we must hash before calling it. Apple
 *     embeds that hash in the identity token's `nonce` claim.
 *   - Firebase gets the RAW string, as `rawNonce`. It hashes the raw value and
 *     compares it against the claim in the token, which is what proves the token
 *     was minted for this request and not replayed.
 *
 * Both facts were read out of the installed packages rather than recalled,
 * because this failure is indistinguishable from a credentials misconfiguration.
 *
 * iOS only. Apple's guidance is not to show the button where it cannot be
 * honoured, and Android would need the web redirect flow instead.
 */
export function signInWithNativeApple(): Promise<{ idToken: string }> {
  return runAuthProviderLifecycle(signInWithNativeAppleOnce);
}

async function signInWithNativeAppleOnce(): Promise<{ idToken: string }> {
  if (Platform.OS !== "ios") {
    throw new AppleSignInNotConfiguredError();
  }

  const rawNonce = randomUUID();
  const hashedNonce = await digestStringAsync(
    CryptoDigestAlgorithm.SHA256,
    rawNonce,
  );

  let credential: AppleAuthentication.AppleAuthenticationCredential;
  try {
    credential = await AppleAuthentication.signInAsync({
      requestedScopes: [
        AppleAuthentication.AppleAuthenticationScope.FULL_NAME,
        AppleAuthentication.AppleAuthenticationScope.EMAIL,
      ],
      nonce: hashedNonce,
    });
  } catch (error) {
    if ((error as { code?: string } | null)?.code === "ERR_REQUEST_CANCELED") {
      throw new AppleSignInCancelledError();
    }
    throw error;
  }

  const identityToken = credential.identityToken?.trim();
  if (!identityToken) {
    throw new Error("Sign in with Apple did not return an identity token.");
  }

  // Shared #1782 seam: a binary that cannot reach RNFB fails coded and
  // reason-tagged rather than with a bare message. Do not wrap this in a local
  // catch that discards the reason.
  const { rnfbAuth, auth } = await loadNativeFirebaseAuth();

  // `fullName` arrives only on the FIRST authorization per Apple ID per app —
  // Apple sends null every time after that. On iOS the native SDK stores it as
  // the Firebase user's displayName at account creation, so later sign-ins still
  // carry a `name` claim even though Apple sent none. Omit the key entirely when
  // absent; RNFB only retains a fullName with at least one non-empty field.
  const appleCredential = new rnfbAuth.OAuthProvider("apple.com").credential({
    idToken: identityToken,
    rawNonce,
    ...(credential.fullName ? { fullName: credential.fullName } : {}),
  });

  const userCredential = await rnfbAuth.signInWithCredential(
    auth,
    appleCredential,
  );
  if (
    !userCredential?.user ||
    typeof userCredential.user.getIdToken !== "function"
  ) {
    throw new Error("Sign in with Apple did not return a Firebase credential.");
  }

  return { idToken: await userCredential.user.getIdToken() };
}
