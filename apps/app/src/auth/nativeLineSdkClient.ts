import { Platform, TurboModuleRegistry } from "react-native";

import {
  clearNativeLineCleanupPending,
  hasPendingNativeLineCleanup,
} from "@mobile/auth/nativeLineSessionMarker";

/**
 * Thin adapter over `@xmartlabs/react-native-line` so login/logout never
 * evaluate the TurboModule on the web, or on an iOS binary without it. The
 * vendor default export calls `TurboModuleRegistry.getEnforcing('LineLogin')`,
 * which throws when the native module is not in the binary — iOS store
 * binaries up to 1.0.10 excluded it from autolinking.
 */

type NativeLineProfile = {
  displayName?: string;
  pictureUrl?: string;
  userId?: string;
};

type NativeLineLoginResult = {
  // #3670 s3b: `idToken` comes only when `openid` is asked; Android sends null.
  accessToken?: { accessToken?: string; idToken?: string | null };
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
  // #3670 review F1: Android's SDK answers a logout with no cached token as
  // INTERNAL_ERROR "access token is null". There is no session to revoke then.
  return (
    /not (logged|signed) in/i.test(message) ||
    /no (access )?token/i.test(message) ||
    (readErrorCode(error) === "INTERNAL_ERROR" &&
      /access token is null/i.test(message))
  );
}

function readLineChannelId(): string {
  return process.env.EXPO_PUBLIC_LINE_CHANNEL_ID?.trim() ?? "";
}

/** LineSDK Swift's LineSDKError.authorizeFailed(.userCancelled): the member closed the login page. */
const IOS_LINE_USER_CANCELLED_CODE = "3003";

export function isNativeLineUserCancelError(error: unknown): boolean {
  const code = readErrorCode(error);
  if (code === "LOGIN_CANCELLED" || code === "CANCEL" || code === IOS_LINE_USER_CANCELLED_CODE) {
    return true;
  }
  const message = error instanceof Error ? error.message : "";
  return /login was cancelled by the user/i.test(message);
}

const LINE_TURBO_MODULE = "LineLogin";

/** iOS only needs the probe: every Android store binary since 1.0.3 links the SDK. */
export function isNativeLineModuleLinked(): boolean {
  try {
    return TurboModuleRegistry?.get?.(LINE_TURBO_MODULE) != null;
  } catch {
    return false;
  }
}

function binaryMayHaveNativeLineSdk(): boolean {
  if (Platform.OS === "android") return true;
  return Platform.OS === "ios" && isNativeLineModuleLinked();
}

async function loadNativeLineSdk(): Promise<NativeLineSdk> {
  if (!binaryMayHaveNativeLineSdk()) {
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
 * #3670 s3b: "Confirm it's you" with LINE. A LINE login made now that asks
 * for `openid` beside `profile` (the Android module refuses a login result
 * without a profile), and returns only that login's OpenID Connect ID token,
 * or "" when LINE sent none (`openid` not granted). This adapter keeps and
 * logs none of the access token, the profile or the ID token; LINE's SDK keeps
 * its own copy of the session until logoutNativeLineSdk runs (after the proof
 * request, #3670).
 */
export async function loginNativeLineSdkForIdToken(
  channelId: string,
): Promise<string> {
  const Line = await ensureNativeLineSdkSetup(channelId);
  const result = await Line.login({ scopes: ["profile", "openid"] });
  const idToken = result.accessToken?.idToken;
  return typeof idToken === "string" ? idToken.trim() : "";
}

/**
 * Revoke the native LINE session. `Line.logout()` needs `setup(channelId)`
 * first: the native client is in-process, the access token is not. After
 * process death, calling logout without setup returns NOT_SETUP and would
 * otherwise leave the previous LINE identity warm.
 *
 * Missing module with no pending cleanup is success (this binary never
 * created a LINE session). A pending marker without a channel id or SDK
 * must still fail so GoGoCash logout cannot report a clean teardown.
 */
export async function logoutNativeLineSdk(): Promise<void> {
  if (Platform.OS !== "android" && Platform.OS !== "ios") {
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
