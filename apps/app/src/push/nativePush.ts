import {
  registerPushDevice,
  type PushPlatformName,
} from "@mobile/push/pushDeviceRegistry";

/**
 * Native (iOS/Android) push enablement: ask once, then register the token.
 *
 * `expo-notifications` is NOT imported here. It has no web support, and this
 * module is reachable from shared code and from the render-test harness, where
 * pulling in `expo-modules-core` crashes the environment (the same reason the
 * GoGoTrack screens take an injected detector instead of importing
 * `detectorInstance`). The adapter is therefore a REQUIRED parameter — an
 * optional one would let a new call site accidentally re-couple the web bundle
 * to a native-only module by forgetting it. The live adapter lives in
 * `expoNotificationsAdapter.ts` and is the only file that imports the package.
 */
export type NativePushPermissionStatus = "granted" | "denied" | "undetermined";

export type NativePushAdapter = {
  getPermissionStatus(): Promise<NativePushPermissionStatus>;
  requestPermission(): Promise<NativePushPermissionStatus>;
  getExpoPushToken(): Promise<string | null>;
};

/**
 * Why the attempt ended. Reported rather than thrown so a caller can decide
 * whether to show anything at all — and so the "we never asked" cases stay
 * distinguishable from a real denial in telemetry.
 */
export type NativePushOutcome =
  | "disabled"
  | "unsupported-platform"
  | "already-granted-registered"
  | "registered"
  | "denied"
  | "failed";

export type EnableNativePushArgs = {
  adapter: NativePushAdapter;
  /** Injected so the decision stays pure and assertable per platform. */
  platformOS: string;
  /** Injected so the flag read stays in the caller and this stays testable. */
  enabled: boolean;
  locale?: string;
  register?: typeof registerPushDevice;
};

function platformName(platformOS: string): PushPlatformName | null {
  if (platformOS === "ios") return "ios";
  if (platformOS === "android") return "android";
  return null;
}

/**
 * Ask for the OS notification permission and register the resulting token.
 *
 * MUST be called from an intentional user moment, never on app launch. The OS
 * prompt is one-shot: once a member denies it, neither iOS nor Android lets the
 * app ask again — the only path back is the system settings screen. Spending
 * that single ask on a cold start, before the member has any reason to want
 * notifications, permanently costs us the channel for everyone who taps "Don't
 * Allow" out of reflex.
 *
 * Order is deliberate: flag, then platform, then the ALREADY-granted check,
 * then the prompt. A member who has previously granted must never see a second
 * prompt, and an unsupported platform must never reach the adapter at all.
 */
export async function enableNativePushNotifications(
  args: EnableNativePushArgs,
): Promise<NativePushOutcome> {
  if (!args.enabled) {
    return "disabled";
  }

  const platform = platformName(args.platformOS);
  if (!platform) {
    // Web has its own service worker and the standard Push API;
    // expo-notifications cannot serve it.
    return "unsupported-platform";
  }

  const register = args.register ?? registerPushDevice;

  try {
    const existing = await args.adapter.getPermissionStatus();
    const status =
      existing === "granted"
        ? existing
        : await args.adapter.requestPermission();

    if (status !== "granted") {
      return "denied";
    }

    const token = (await args.adapter.getExpoPushToken())?.trim();
    if (!token) {
      return "failed";
    }

    const registered = await register({
      transport: "expo",
      platform,
      token,
      ...(args.locale ? { locale: args.locale } : {}),
    });
    if (!registered) {
      return "failed";
    }
    return existing === "granted" ? "already-granted-registered" : "registered";
  } catch {
    // A permission read or a token fetch can fail on a device with no network
    // or no Google Play services. That is a missing feature, not a broken app.
    return "failed";
  }
}

/**
 * Refresh an EXISTING registration on cold start, without ever prompting.
 *
 * Separate from `enableNativePushNotifications` so the prompt and the refresh
 * can never be confused: this is safe to call on launch precisely because it
 * stops at `denied` unless permission has already been granted.
 */
export async function refreshNativePushRegistration(
  args: EnableNativePushArgs,
): Promise<NativePushOutcome> {
  if (!args.enabled) {
    return "disabled";
  }
  if (!platformName(args.platformOS)) {
    return "unsupported-platform";
  }
  try {
    if ((await args.adapter.getPermissionStatus()) !== "granted") {
      return "denied";
    }
  } catch {
    return "failed";
  }
  return enableNativePushNotifications(args);
}

export async function resolveCurrentNativePushDevice(args: {
  adapter: NativePushAdapter;
  platformOS: string;
}): Promise<{ transport: "expo"; token: string } | null> {
  if (!platformName(args.platformOS)) return null;
  try {
    const token = (await args.adapter.getExpoPushToken())?.trim();
    return token ? { transport: "expo", token } : null;
  } catch {
    return null;
  }
}
