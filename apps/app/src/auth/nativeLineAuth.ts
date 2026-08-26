import { Platform } from "react-native";

import { runAuthProviderLifecycle } from "@mobile/auth/authProviderLifecycle";
import type { LineProfilePayload } from "@mobile/auth/lineLogin";
import {
  hasPendingNativeLineCleanup,
  markNativeLineCleanupPending,
} from "@mobile/auth/nativeLineSessionMarker";
import {
  isNativeLineUserCancelError,
  loginNativeLineSdk,
  logoutNativeLineSdk,
  NATIVE_LINE_SDK_UNAVAILABLE_MESSAGE,
} from "@mobile/auth/nativeLineSdkClient";

/**
 * Android LINE Login for the store app (#2112 follow-on).
 *
 * The credential is a LINE access token, exchanged by the existing
 * `POST /auth/line-login` path — the same one LIFF uses on web. iOS stays
 * off: Sign in with Apple is still disabled, and offering LINE without it is
 * Guideline 4.8.
 *
 * The button stays hidden until this binary has the LINE Android SDK AND
 * `EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS` contains `line` AND
 * `EXPO_PUBLIC_LINE_CHANNEL_ID` is set. That is what stops a LINE button from
 * rendering and then failing.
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
  return Boolean(
    Platform.OS === "android" && lineIsAllowlisted() && readLineChannelId(),
  );
}

export function signInWithNativeLine(): Promise<{
  accessToken: string;
  profile: LineProfilePayload;
}> {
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
