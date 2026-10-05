import * as Application from "expo-application";
import Constants from "expo-constants";
import { Platform } from "react-native";

import { resolveAvailabilityPlatform } from "@mobile/auth/authProviderAvailability";
import { isMiniPayRuntime } from "@mobile/auth/minipaySiwe";

/**
 * #3096 — tell the API which app build made a request.
 *
 * Sent as `X-GoGoCash-Client: <platform>/<version>`, e.g. `android/1.0.10`. The
 * API stores the two parts on every tracking-tap row, which is how ops answers
 * "which builds still open links" (apps/api/src/tracking-tap/tap-client.ts is
 * the server side and the authority: it drops anything that does not match).
 *
 * Only the platform and the app version leave the device: no device model, no
 * OS version, no User-Agent.
 */
export const CLIENT_BUILD_HEADER = "X-GoGoCash-Client";

export type ClientBuildPlatform = "ios" | "android" | "web" | "miniapp";

/**
 * Platforms that put the header on the wire today.
 *
 * Native requests are not subject to CORS, so iOS and Android can send it now.
 * A browser (web, and the MiniApp web view) must not send it until the API
 * release that lists it in API_CORS_ALLOWED_HEADERS is live in every
 * environment the web build talks to: before that, preflight would block the
 * Shop Now mint the header rides on. Same rollout rule as the Android-only
 * Play Integrity headers. Add "web" and "miniapp" here once that API is live.
 */
export const CLIENT_BUILD_HEADER_WIRE_PLATFORMS: ReadonlySet<ClientBuildPlatform> =
  new Set<ClientBuildPlatform>(["ios", "android"]);

/** Mirrors the API rule, so the app never sends a value the API would drop. */
const VERSION_PATTERN = /^[0-9]+(\.[0-9]+){0,3}$/;
const VERSION_MAX_LENGTH = 20;

export function formatClientBuildHeader(
  platform: ClientBuildPlatform | undefined,
  version: string | null | undefined,
): string | null {
  if (!platform || typeof version !== "string") return null;
  if (version.length > VERSION_MAX_LENGTH || !VERSION_PATTERN.test(version)) {
    return null;
  }
  return `${platform}/${version}`;
}

/**
 * The same platform rule the admin provider matrix uses, so "miniapp" means
 * one thing across the app: the MiniApp runtime wins over the web OS.
 */
export function resolveClientBuildPlatform(
  platformOS: string,
  options?: { miniAppRuntime?: boolean },
): ClientBuildPlatform | undefined {
  return resolveAvailabilityPlatform(platformOS, options);
}

/**
 * The header value for this runtime, or null when this platform does not send
 * it yet or the version is unknown. Never throws.
 */
export function readClientBuildHeader(): string | null {
  try {
    const platformOS = Platform.OS;
    const platform = resolveClientBuildPlatform(platformOS, {
      miniAppRuntime: platformOS === "web" && isMiniPayRuntime(),
    });
    if (!platform || !CLIENT_BUILD_HEADER_WIRE_PLATFORMS.has(platform)) {
      return null;
    }
    // The same version source as the analytics super properties (bus.ts):
    // the native binary version, falling back to the Expo config on web.
    const version =
      Application.nativeApplicationVersion || Constants.expoConfig?.version;
    return formatClientBuildHeader(platform, version);
  } catch {
    return null;
  }
}
