import { Platform } from "react-native";

import type { LineProfilePayload } from "@mobile/auth/lineLogin";

/**
 * Android LINE Login for the store app (#2112 follow-up).
 *
 * The credential is a LINE access token, exchanged by the existing
 * `POST /auth/line-login` path — the same one LIFF uses on web. iOS stays
 * off: Sign in with Apple is still disabled, and offering LINE without it is
 * Guideline 4.8.
 *
 * The native LINE SDK is not in this binary yet. `isNativeLineSignInEnabled`
 * stays false until a later store build ships the SDK AND
 * `EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS` contains `line`. That is what stops a
 * LINE button from rendering and then failing.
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

export async function signInWithNativeLine(): Promise<{
  accessToken: string;
  profile: LineProfilePayload;
}> {
  if (!isNativeLineSignInEnabled()) {
    throw new NativeLineNotConfiguredError();
  }
  // Filled when the LINE Android SDK lands in a store binary. Until then the
  // login button is hidden by `isNativeLineSignInEnabled` (allowlist + channel
  // id), so this throw is a backstop, not the first thing a member sees.
  throw new NativeLineNotConfiguredError(
    "Native LINE Sign-In requires a store build with the LINE SDK.",
  );
}
