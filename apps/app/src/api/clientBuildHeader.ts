import * as Application from "expo-application";
import Constants from "expo-constants";
import { Platform } from "react-native";

import { resolveAvailabilityPlatform } from "@mobile/auth/authProviderAvailability";
// Not "@mobile/auth/minipaySiwe": the sign-in transports import this module,
// and minipaySiwe imports firebaseLogin, so that path is a require cycle.
import { isMiniPayRuntime } from "@mobile/auth/miniPayRuntime";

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
 * Platforms that put the header on the wire: all of them.
 *
 * The API allows the header in every environment. It is listed in
 * API_CORS_ALLOWED_HEADERS (apps/api/src/common/cors-origins.ts), and main.ts
 * passes that list to CORS allowedHeaders, so a browser preflight (web, and the
 * MiniApp web view) accepts it. Native requests are not subject to CORS at all.
 */
export const CLIENT_BUILD_HEADER_WIRE_PLATFORMS: ReadonlySet<ClientBuildPlatform> =
  new Set<ClientBuildPlatform>(["ios", "android", "web", "miniapp"]);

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

/**
 * #5364 — the same header as an object to spread into a plain fetch's headers.
 *
 * The sign-in requests (firebaseLogin, lineLogin, telegramLogin,
 * telegramMiniApp) are plain fetches outside MobileApiClient, so they need
 * this to send the header. The API records the platform and app version on
 * each member sign-in row from it (apps/api/src/member-sign-in). `{}` when
 * readClientBuildHeader() has no value, so nothing is sent rather than an
 * empty header. Never throws, because readClientBuildHeader() never does.
 */
export function readClientBuildHeaders(): Record<string, string> {
  const value = readClientBuildHeader();
  return value ? { [CLIENT_BUILD_HEADER]: value } : {};
}
