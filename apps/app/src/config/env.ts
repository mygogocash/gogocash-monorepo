import { envDefaults } from "@mobile/config/mobileAppConfig";
import type { AccountDataSource } from "@mobile/auth/routeGuard";
import { readNativeUpdateChannel } from "@mobile/config/distributionChannel";

export {
  DAPP_STORE_UPDATE_CHANNELS,
  isDappStoreUpdateChannel,
} from "@mobile/config/distributionChannel";

/**
 * Update channels whose builds carry the production identity: they extend the
 * `production` EAS profile and point at `api.gogocash.co`, so they must pass the
 * exact-identity validation below and resolve production feature posture (for
 * example GoGoTrack catalog mode) the same way the Play store build does.
 *
 * `production-push-internal` is the founder push dogfood APK (#2303). It extends
 * `production` and only flips the push client flag, so leaving it out silently
 * gave that device a different GoGoTrack posture from store customers.
 *
 * `production-gototrack` is deliberately NOT listed: it extends `production` but
 * sets `EXPO_PUBLIC_ENABLE_GOTOTRACK=1` to run the native detector, and the
 * production branch of `resolveGoGoTrackMode` would collapse it to catalog mode.
 *
 * `production-dappstore` is the Solana dApp Store listing build (#2995). It
 * extends `production` and points at `api.gogocash.co`, so it gets the same
 * exact-identity check. `dappstore-devnet` points at api-preview and is not
 * listed.
 */
export function isProductionUpdateChannel(
  channel: string | undefined,
): boolean {
  return (
    channel === "production" ||
    channel === "production-closed" ||
    channel === "production-gogopass" ||
    channel === "production-push-internal" ||
    channel === "production-dappstore"
  );
}

export type MobileEnv = {
  apiUrl: string;
  appEnv: string;
  accountDataSource: AccountDataSource;
  frontendUrl: string;
  posthogHost: string;
  posthogKey: string;
  /** GA4 web measurement id (G-…). Empty = client GA stays dark. */
  gaMeasurementId: string;
  /** Immutable expo-updates lane; unavailable in Expo Go/local web. */
  updateChannel?: string;
};

export function getMobileEnv(): MobileEnv {
  const expoExtra = getExpoRuntimeExtra();

  return validateMobileEnv({
    accountDataSource: parseAccountDataSource(
      process.env.EXPO_PUBLIC_ACCOUNT_DATA_SOURCE ??
        expoExtra.accountDataSource,
    ),
    apiUrl:
      process.env.EXPO_PUBLIC_API_URL?.trim() ||
      expoExtra.apiUrl ||
      envDefaults.apiUrl,
    appEnv:
      process.env.EXPO_PUBLIC_APP_ENV?.trim() ||
      expoExtra.appEnv ||
      envDefaults.appEnv,
    frontendUrl:
      process.env.EXPO_PUBLIC_FRONTEND_URL?.trim() ||
      expoExtra.frontendUrl ||
      envDefaults.frontendUrl,
    posthogHost:
      process.env.EXPO_PUBLIC_POSTHOG_HOST?.trim() ||
      expoExtra.posthogHost ||
      "",
    // EAS stores this under EXPO_PUBLIC_POSTHOG_API_KEY. Both spellings are
    // accepted so a build cannot silently fall through to the no-op client
    // (createPostHogClient.native.ts returns noOpPostHogClient on a falsy key).
    posthogKey:
      process.env.EXPO_PUBLIC_POSTHOG_KEY?.trim() ||
      process.env.EXPO_PUBLIC_POSTHOG_API_KEY?.trim() ||
      expoExtra.posthogKey ||
      "",
    gaMeasurementId:
      process.env.EXPO_PUBLIC_GA4_MEASUREMENT_ID?.trim() ||
      expoExtra.gaMeasurementId ||
      "",
    updateChannel: getMobileUpdateChannel(),
  });
}

/**
 * Production hosts, matched independently of `appEnv`.
 *
 * `envDefaults.appEnv` is "staging", so a deploy that forgot
 * EXPO_PUBLIC_APP_ENV resolved to "staging" and every check below was skipped —
 * on a build that was nevertheless pointed at the production API. Treating the
 * URLs themselves as evidence of production means the guards cannot be disabled
 * by omitting a variable.
 */
const PRODUCTION_HOSTS = [
  // Canonical production (Railway post-cutover).
  "api.gogocash.co",
  "app.gogocash.co",
  // Former beta aliases — same Railway production services. Keep matching them
  // so builds that still point at *-beta (or leave EXPO_PUBLIC_APP_ENV at
  // "staging") still trip every guard that routes through
  // isProductionMobileEnv: the validateMobileEnv HTTPS and fixtures checks,
  // analytics gating in analytics/bus.ts, mock sign-in, and RevenueCat.
  "beta.gogocash.co",
  "api-beta.gogocash.co",
] as const;

function isProductionHost(url: string): boolean {
  try {
    // `hostname`, not `host`: the latter includes an explicit port, so a URL
    // like https://api.gogocash.co:8443 would miss the list and silently
    // disable every guard. A port does not change which service is addressed.
    const { hostname } = new URL(url);
    return PRODUCTION_HOSTS.some((production) => hostname === production);
  } catch {
    return false;
  }
}

/** True when this build is production by declaration OR by where it points. */
export function isProductionMobileEnv(env: MobileEnv): boolean {
  return (
    isProductionUpdateChannel(env.updateChannel) ||
    env.appEnv === "production" ||
    isProductionHost(env.apiUrl) ||
    isProductionHost(env.frontendUrl)
  );
}

export function validateMobileEnv(env: MobileEnv): MobileEnv {
  if (isProductionUpdateChannel(env.updateChannel)) {
    const apiUrl = env.apiUrl.replace(/\/+$/, "");
    const frontendUrl = env.frontendUrl.replace(/\/+$/, "");
    if (
      env.appEnv !== "production" ||
      env.accountDataSource !== "backend" ||
      apiUrl !== "https://api.gogocash.co" ||
      frontendUrl !== "https://app.gogocash.co"
    ) {
      throw new Error(
        "Production update channel requires the exact production mobile identity.",
      );
    }
  }

  if (!isProductionMobileEnv(env)) {
    return env;
  }

  if (!env.apiUrl.startsWith("https://")) {
    throw new Error("Production Expo API URL must use HTTPS.");
  }

  if (!env.frontendUrl.startsWith("https://")) {
    throw new Error("Production Expo frontend URL must use HTTPS.");
  }

  if (env.accountDataSource === "fixtures") {
    throw new Error("Production Expo account data source cannot use fixtures.");
  }

  return env;
}

export function getMobileUpdateChannel(): string | undefined {
  return readNativeUpdateChannel();
}

function parseAccountDataSource(value: string | undefined): AccountDataSource {
  if (value === "backend" || value === "disabled" || value === "fixtures") {
    return value;
  }

  return envDefaults.accountDataSource;
}

function getExpoRuntimeExtra(): Partial<MobileEnv> {
  const extra = getExpoConstantsExtra();

  if (!extra || typeof extra !== "object") {
    return {};
  }

  return {
    accountDataSource:
      typeof extra.accountDataSource === "string"
        ? parseAccountDataSource(extra.accountDataSource)
        : undefined,
    apiUrl: typeof extra.apiUrl === "string" ? extra.apiUrl.trim() : undefined,
    appEnv: typeof extra.appEnv === "string" ? extra.appEnv.trim() : undefined,
    frontendUrl:
      typeof extra.frontendUrl === "string"
        ? extra.frontendUrl.trim()
        : undefined,
    posthogHost:
      typeof extra.posthogHost === "string"
        ? extra.posthogHost.trim()
        : undefined,
    posthogKey:
      typeof extra.posthogKey === "string"
        ? extra.posthogKey.trim()
        : undefined,
    gaMeasurementId:
      typeof extra.gaMeasurementId === "string"
        ? extra.gaMeasurementId.trim()
        : undefined,
  };
}

type ExpoConstantsModule = {
  default?: {
    expoConfig?: {
      extra?: Record<string, unknown>;
    };
  };
  expoConfig?: {
    extra?: Record<string, unknown>;
  };
};

function getExpoConstantsExtra(): Record<string, unknown> | undefined {
  try {
    const constantsModule = require("expo-constants") as ExpoConstantsModule;
    return (
      constantsModule.default?.expoConfig?.extra ??
      constantsModule.expoConfig?.extra
    );
  } catch {
    return undefined;
  }
}
