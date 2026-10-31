import { Platform } from "react-native";

import { runAuthProviderLifecycle } from "@mobile/auth/authProviderLifecycle";
import type { LineProfilePayload } from "@mobile/auth/lineLogin";
import {
  hasPendingNativeLineCleanup,
  markNativeLineCleanupPending,
} from "@mobile/auth/nativeLineSessionMarker";
import {
  isNativeLineModuleLinked,
  isNativeLineUserCancelError,
  loginNativeLineSdk,
  loginNativeLineSdkForIdToken,
  logoutNativeLineSdk,
  NATIVE_LINE_SDK_UNAVAILABLE_MESSAGE,
} from "@mobile/auth/nativeLineSdkClient";

/**
 * LINE Login for the store app: Android (#2112 follow-on), and iOS since the
 * owner's 2026-10-19 call.
 *
 * The credential is a LINE access token, exchanged by the existing
 * `POST /auth/line-login` path — the same one LIFF uses on web. On iOS LINE is
 * offered only behind Sign in with Apple (Guideline 4.8); the provider rail in
 * backendIntegrationScope enforces that.
 *
 * The button stays hidden until this binary has the LINE SDK AND
 * `EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS` contains `line` AND
 * `EXPO_PUBLIC_LINE_CHANNEL_ID` is set. On iOS the SDK is probed at runtime:
 * store binaries up to 1.0.10 excluded it from autolinking, and JS that
 * reaches one over the air must not grow a LINE button that then faults.
 */

export class NativeLineNotConfiguredError extends Error {
  constructor(message = "Native LINE Sign-In is not configured") {
    super(message);
    this.name = "NativeLineNotConfiguredError";
  }
}

export class NativeLineSignInCancelledError extends Error {
  readonly code = "auth/user-cancelled";

  constructor(message = "LINE Sign-In was cancelled") {
    super(message);
    this.name = "NativeLineSignInCancelledError";
  }
}

function lineIsAllowlisted(): boolean {
  return (process.env.EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS ?? "")
    .split(",")
    .map((entry: string) => entry.trim().toLowerCase())
    .includes("line");
}

function readLineChannelId(): string {
  return process.env.EXPO_PUBLIC_LINE_CHANNEL_ID?.trim() ?? "";
}

export function isNativeLineSignInEnabled(): boolean {
  const binaryHasSdk =
    Platform.OS === "android" ||
    (Platform.OS === "ios" && isNativeLineModuleLinked());
  return Boolean(binaryHasSdk && lineIsAllowlisted() && readLineChannelId());
}

/** Native LINE logins begun in this process, sign-in and proof alike (#3670 review F3). */
let nativeLineLoginCount = 0;
/** The number a proof login began with, keyed by the promise it returned. */
const proofLoginNumbers = new WeakMap<Promise<string>, number>();

/** Counts a native LINE login as begun now, before its queued work runs. */
function beginNativeLineLogin(): number {
  nativeLineLoginCount += 1;
  return nativeLineLoginCount;
}

export function signInWithNativeLine(): Promise<{
  accessToken: string;
  profile: LineProfilePayload;
}> {
  beginNativeLineLogin();
  return runAuthProviderLifecycle(signInWithNativeLineOnce);
}

async function signInWithNativeLineOnce(): Promise<{
  accessToken: string;
  profile: LineProfilePayload;
}> {
  const channelId = readLineChannelId();
  if (!isNativeLineSignInEnabled() || !channelId) {
    throw new NativeLineNotConfiguredError();
  }

  if (await hasPendingNativeLineCleanup()) {
    await logoutNativeLineSdk();
  }

  await markNativeLineCleanupPending();

  try {
    return await loginNativeLineSdk(channelId);
  } catch (error) {
    try {
      await logoutNativeLineSdk();
    } catch {
      // Prefer the login failure; leftover cleanup is retried on the next tap.
    }
    if (error instanceof NativeLineSignInCancelledError) {
      throw error;
    }
    if (isNativeLineUserCancelError(error)) {
      throw new NativeLineSignInCancelledError();
    }
    if (
      error instanceof Error &&
      error.message === NATIVE_LINE_SDK_UNAVAILABLE_MESSAGE
    ) {
      throw new NativeLineNotConfiguredError(
        "Native LINE Sign-In requires a store build with the LINE SDK.",
      );
    }
    throw error;
  }
}

/**
 * #3670 s3b: "Confirm it's you" with LINE on the phone apps, a proof-only
 * login. A LINE login made now through the LINE SDK in this binary, asking
 * for `openid`; it resolves with that login's ID token, or "" when LINE sent
 * none. It never calls the sign-in exchange and never writes a session, so
 * who is signed in does not change. As sign-in does, it first revokes a LINE
 * session an earlier LINE login left (best effort here), and it sets the
 * cleanup mark before LINE opens. LINE's SDK keeps the new session until
 * {@link logoutNativeLineAfterProof}, which the step-up flow runs once the
 * proof request has settled; until then the mark makes GoGoCash's logout
 * revoke it. A closed LINE login rejects with NativeLineSignInCancelledError.
 * The app never stores or logs the ID token.
 */
export function requestNativeLineIdToken(): Promise<string> {
  const login = beginNativeLineLogin();
  const idToken = runAuthProviderLifecycle(requestNativeLineIdTokenOnce);
  proofLoginNumbers.set(idToken, login);
  return idToken;
}

async function requestNativeLineIdTokenOnce(): Promise<string> {
  const channelId = readLineChannelId();
  if (!isNativeLineSignInEnabled() || !channelId) {
    throw new NativeLineNotConfiguredError();
  }

  // #3670: a LINE session an earlier LINE login left is revoked first, as
  // sign-in does. Best effort here: the new login replaces the session the
  // SDK stores anyway, and a failed revoke keeps the mark for the next logout.
  try {
    if (await hasPendingNativeLineCleanup()) {
      await logoutNativeLineSdk();
    }
  } catch {
    // The confirmation goes on; the mark below is still required.
  }

  await markNativeLineCleanupPending();

  try {
    return await loginNativeLineSdkForIdToken(channelId);
  } catch (error) {
    if (isNativeLineUserCancelError(error)) {
      throw new NativeLineSignInCancelledError();
    }
    if (
      error instanceof Error &&
      error.message === NATIVE_LINE_SDK_UNAVAILABLE_MESSAGE
    ) {
      throw new NativeLineNotConfiguredError(
        "Native LINE Sign-In requires a store build with the LINE SDK.",
      );
    }
    throw error;
  }
}

/**
 * #3670: after "Confirm it's you" with LINE, once the proof request has
 * settled, success or failure, logs LINE's SDK out of the session that proof
 * login left: LINE revokes it, the SDK deletes its stored tokens and the
 * cleanup mark is cleared. It runs in the provider queue, so it never overlaps
 * a LINE login or a GoGoCash logout. It does nothing once a newer native LINE
 * login has begun (#3670 review F3): that login's own release or sign-out owns
 * LINE's session. Best effort: it never rejects, and on a failure the mark
 * stays, so the next GoGoCash logout or LINE login revokes the session.
 */
export function logoutNativeLineAfterProof(
  proofLogin: Promise<string>,
): Promise<void> {
  if (proofLoginNumbers.get(proofLogin) !== nativeLineLoginCount) {
    return Promise.resolve();
  }
  return runAuthProviderLifecycle(logoutNativeLineAfterProofOnce);
}

async function logoutNativeLineAfterProofOnce(): Promise<void> {
  try {
    await logoutNativeLineSdk();
  } catch {
    // The mark stays: the next GoGoCash logout or LINE login revokes it.
  }
}
