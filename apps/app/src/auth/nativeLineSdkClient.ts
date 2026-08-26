import { Platform } from "react-native";

import {
  clearNativeLineCleanupPending,
  hasPendingNativeLineCleanup,
} from "@mobile/auth/nativeLineSessionMarker";

/**
 * Thin adapter over `@xmartlabs/react-native-line` so login/logout never
 * evaluate the TurboModule on web or iOS. The vendor default export calls
 * `TurboModuleRegistry.getEnforcing('LineLogin')`, which throws when the
 * native module is not in the binary — iOS autolinking excludes it on
 * purpose (Guideline 4.8 / Sign in with Apple still off).
 */

type NativeLineProfile = {
  displayName?: string;
  pictureUrl?: string;
  userId?: string;
};

type NativeLineLoginResult = {
  accessToken?: { accessToken?: string };
  userProfile?: NativeLineProfile;
};

type NativeLineSdk = {
  getProfile?: () => Promise<NativeLineProfile>;
  login: (params?: { scopes?: string[] }) => Promise<NativeLineLoginResult>;
  logout: () => Promise<void>;
  setup: (params: { channelId: string }) => Promise<void>;
};

export const NATIVE_LINE_SDK_UNAVAILABLE_MESSAGE =
  "Native LINE Sign-In is unavailable on this build.";

let setupChannelId: string | null = null;
let setupPromise: Promise<void> | null = null;

function readErrorCode(error: unknown): string {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return "";
  }
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : "";
}

export function isNativeLineNotSetupError(error: unknown): boolean {
  return readErrorCode(error) === "NOT_SETUP";
}

function isNoNativeLineSessionError(error: unknown): boolean {
  if (isNativeLineNotSetupError(error)) {
    return true;
  }
  const message = error instanceof Error ? error.message : "";
  return /not (logged|signed) in/i.test(message) || /no (access )?token/i.test(message);
}

function readLineChannelId(): string {
  return process.env.EXPO_PUBLIC_LINE_CHANNEL_ID?.trim() ?? "";
}

export function isNativeLineUserCancelError(error: unknown): boolean {
  const code = readErrorCode(error);
  if (code === "LOGIN_CANCELLED" || code === "CANCEL") {
    return true;
  }
  const message = error instanceof Error ? error.message : "";
  return /login was cancelled by the user/i.test(message);
}

async function loadNativeLineSdk(): Promise<NativeLineSdk> {
  if (Platform.OS !== "android") {
    throw new Error(NATIVE_LINE_SDK_UNAVAILABLE_MESSAGE);
  }

  let loaded: { default?: NativeLineSdk };
  try {
    loaded = (await import("@xmartlabs/react-native-line")) as {
      default?: NativeLineSdk;
    };
  } catch {
    throw new Error(NATIVE_LINE_SDK_UNAVAILABLE_MESSAGE);
  }

  const Line = loaded.default;
  if (
    !Line ||
    typeof Line.setup !== "function" ||
    typeof Line.login !== "function" ||
    typeof Line.logout !== "function"
  ) {
    throw new Error(NATIVE_LINE_SDK_UNAVAILABLE_MESSAGE);
  }
  return Line;
}

export async function ensureNativeLineSdkSetup(
  channelId: string,
): Promise<NativeLineSdk> {
  const Line = await loadNativeLineSdk();
  if (setupPromise && setupChannelId === channelId) {
    await setupPromise;
    return Line;
  }

  setupChannelId = channelId;
  setupPromise = Line.setup({ channelId }).catch((error: unknown) => {
    setupPromise = null;
    setupChannelId = null;
    throw error;
  });
  await setupPromise;
  return Line;
}

export async function loginNativeLineSdk(channelId: string): Promise<{
  accessToken: string;
  profile: {
    displayName?: string;
    pictureUrl?: string;
    userId: string;
  };
}> {
  const Line = await ensureNativeLineSdkSetup(channelId);
  const result = await Line.login({ scopes: ["profile"] });
  const accessToken = result.accessToken?.accessToken?.trim() ?? "";
  if (!accessToken) {
    throw new Error("LINE Sign-In did not return an access token.");
  }

  let profile = result.userProfile;
  if (!profile?.userId && typeof Line.getProfile === "function") {
    profile = await Line.getProfile();
  }
  const userId = profile?.userId?.trim() ?? "";
  if (!userId) {
    throw new Error("LINE profile missing userId");
  }

  return {
    accessToken,
    profile: {
      userId,
      ...(profile?.displayName ? { displayName: profile.displayName } : {}),
      ...(profile?.pictureUrl ? { pictureUrl: profile.pictureUrl } : {}),
    },
  };
}

/**
 * Revoke the LINE Android session. `Line.logout()` needs `setup(channelId)`
 * first: the native client is in-process, the access token is not. After
 * process death, calling logout without setup returns NOT_SETUP and would
 * otherwise leave the previous LINE identity warm.
 *
 * Missing module with no pending cleanup is success (this binary never
 * created a LINE session). A pending marker without a channel id or SDK
 * must still fail so GoGoCash logout cannot report a clean teardown.
 */
export async function logoutNativeLineSdk(): Promise<void> {
  if (Platform.OS !== "android") {
    return;
  }

  const channelId = readLineChannelId();
  const pending = await hasPendingNativeLineCleanup();
  if (!pending) {
    return;
  }
  if (!channelId) {
    throw new Error(
      "LINE session cleanup is pending but the channel id is missing.",
    );
  }

  let Line: NativeLineSdk;
  try {
    Line = await ensureNativeLineSdkSetup(channelId);
  } catch (error) {
    if (
      error instanceof Error &&
      error.message === NATIVE_LINE_SDK_UNAVAILABLE_MESSAGE &&
      !pending
    ) {
      return;
    }
    throw error;
  }

  try {
    await Line.logout();
  } catch (error) {
    if (!isNoNativeLineSessionError(error)) {
      throw error;
    }
  }
  await clearNativeLineCleanupPending();
}
