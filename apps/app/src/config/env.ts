import { envDefaults } from "@mobile/config/mobileAppConfig";
import type { AccountDataSource } from "@mobile/auth/routeGuard";

export type MobileEnv = {
  apiUrl: string;
  appEnv: string;
  accountDataSource: AccountDataSource;
  frontendUrl: string;
  learnUrl: string;
  posthogHost: string;
  posthogKey: string;
  sentryDsn: string;
};

export function getMobileEnv(): MobileEnv {
  const expoExtra = getExpoRuntimeExtra();

  return validateMobileEnv({
    accountDataSource: parseAccountDataSource(
      process.env.EXPO_PUBLIC_ACCOUNT_DATA_SOURCE ?? expoExtra.accountDataSource
    ),
    apiUrl: process.env.EXPO_PUBLIC_API_URL?.trim() || expoExtra.apiUrl || envDefaults.apiUrl,
    appEnv: process.env.EXPO_PUBLIC_APP_ENV?.trim() || expoExtra.appEnv || envDefaults.appEnv,
    frontendUrl:
      process.env.EXPO_PUBLIC_FRONTEND_URL?.trim() ||
      expoExtra.frontendUrl ||
      envDefaults.frontendUrl,
    learnUrl:
      process.env.EXPO_PUBLIC_LEARN_URL?.trim() ||
      expoExtra.learnUrl ||
      envDefaults.learnUrl,
    posthogHost: process.env.EXPO_PUBLIC_POSTHOG_HOST?.trim() || expoExtra.posthogHost || "",
    posthogKey: process.env.EXPO_PUBLIC_POSTHOG_KEY?.trim() || expoExtra.posthogKey || "",
    sentryDsn: process.env.EXPO_PUBLIC_SENTRY_DSN?.trim() || expoExtra.sentryDsn || "",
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
  // Post-cutover hosts.
  "api.gogocash.co",
  "app.gogocash.co",
  // The hosts production ACTUALLY serves today. Omitting these defeated the
  // whole point of this fallback: the live production build runs on
  // beta.gogocash.co + api-beta.gogocash.co with EXPO_PUBLIC_APP_ENV left at
  // "staging", so isProductionMobileEnv() returned false and every guard keyed
  // off it stayed inert — including shouldBlockProductionFixtureData, which is
  // the protection against production silently serving mock data.
  "beta.gogocash.co",
  "api-beta.gogocash.co",
] as const;

function isProductionHost(url: string): boolean {
  try {
    const { host } = new URL(url);
    return PRODUCTION_HOSTS.some((production) => host === production);
  } catch {
    return false;
  }
}

/** True when this build is production by declaration OR by where it points. */
export function isProductionMobileEnv(env: MobileEnv): boolean {
  return (
    env.appEnv === "production" ||
    isProductionHost(env.apiUrl) ||
    isProductionHost(env.frontendUrl)
  );
}

export function validateMobileEnv(env: MobileEnv): MobileEnv {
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
    frontendUrl: typeof extra.frontendUrl === "string" ? extra.frontendUrl.trim() : undefined,
    learnUrl: typeof extra.learnUrl === "string" ? extra.learnUrl.trim() : undefined,
    posthogHost: typeof extra.posthogHost === "string" ? extra.posthogHost.trim() : undefined,
    posthogKey: typeof extra.posthogKey === "string" ? extra.posthogKey.trim() : undefined,
    sentryDsn: typeof extra.sentryDsn === "string" ? extra.sentryDsn.trim() : undefined,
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
    return constantsModule.default?.expoConfig?.extra ?? constantsModule.expoConfig?.extra;
  } catch {
    return undefined;
  }
}
