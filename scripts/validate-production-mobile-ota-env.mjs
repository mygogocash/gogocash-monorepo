#!/usr/bin/env node

import path from "node:path";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import { APPROVED_PRODUCTION_PUBLIC_VALUE_SHA256 } from "./mobile-production-public-identities.mjs";

const EXPECTED_VALUES = Object.freeze({
  EXPO_PUBLIC_ACCOUNT_DATA_SOURCE: "backend",
  EXPO_PUBLIC_API_URL: "https://api.gogocash.co",
  EXPO_PUBLIC_APP_ENV: "production",
  EXPO_PUBLIC_EAS_PROJECT_ID: "0039c25f-f88e-491d-8da9-85b8d6e66558",
  EXPO_PUBLIC_ENABLE_GOGOPASS: "0",
  EXPO_PUBLIC_ENABLE_COMPARE: "1",
  EXPO_PUBLIC_ENABLE_GOTOTRACK: "0",
  EXPO_PUBLIC_ENABLE_GOTOTRACK_CATALOG: "1",
  EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN: "gogocash-7518f.firebaseapp.com",
  EXPO_PUBLIC_FIREBASE_PROJECT_ID: "gogocash-7518f",
  EXPO_PUBLIC_FRONTEND_URL: "https://app.gogocash.co",
  // GoLink is LAUNCHED, and its flag fails CLOSED — anything but the literal
  // "0" renders the surface coming-soon. eas.json pins it for native builds,
  // but OTA publishes read this environment instead, so an omission here
  // silently un-ships the feature on every update. Pinned so it cannot.
  EXPO_PUBLIC_GOLINK_COMING_SOON: "0",
  // The GoGoLink server resolver is launched (founder decision D32, #2587) and
  // fails CLOSED: only the literal "1" turns it on. eas.json and the web
  // Dockerfiles pin "1", but OTA publishes read this environment, so an
  // omission or a stale "0" would switch the server resolver off for installed
  // apps. Pinned so it cannot. A rollback changes this pin and the EAS
  // production value to "0" together, and the change must be promoted before
  // the OTA runs.
  EXPO_PUBLIC_ENABLE_GOLINK_SERVER_RESOLVER: "1",
  EXPO_PUBLIC_LINE_CHANNEL_ID: "2009098578",
  EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS: "line,facebook",
  EXPO_PUBLIC_POSTHOG_HOST: "https://us.i.posthog.com",
});

const REQUIRED_PUBLIC_VALUES = Object.freeze([
  // Native Facebook Login is on for production builds from 1.0.12 (owner,
  // 2026-10-24). An update without the Meta values would hide the button on a
  // binary built with them, so both are required and both are pinned below.
  "EXPO_PUBLIC_FACEBOOK_APP_ID",
  "EXPO_PUBLIC_FACEBOOK_CLIENT_TOKEN",
  "EXPO_PUBLIC_FIREBASE_API_KEY",
  "EXPO_PUBLIC_FIREBASE_APP_ID",
  "EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID",
  "EXPO_PUBLIC_POSTHOG_KEY",
]);

/**
 * Optional public values: shape-checked and pinned only once set.
 *
 * History: native Facebook sign-in was withdrawn in #1777, and its Meta values
 * sat here as optional because requiring them blocked every production OTA on
 * credentials for a feature that no longer existed. iOS Limited Login came back
 * on 2026-10-19 and production builds turn Facebook on from 1.0.12, so both
 * values are now REQUIRED above. Nothing is optional today; an entry added here
 * is still checked and pinned once it is present.
 */
const OPTIONAL_PUBLIC_VALUES = Object.freeze([]);

const FINGERPRINTED_PUBLIC_VALUES = Object.freeze([
  "EXPO_PUBLIC_FIREBASE_API_KEY",
  "EXPO_PUBLIC_FIREBASE_APP_ID",
  "EXPO_PUBLIC_FACEBOOK_APP_ID",
  "EXPO_PUBLIC_FACEBOOK_CLIENT_TOKEN",
  "EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID",
  "EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID",
  "EXPO_PUBLIC_POSTHOG_KEY",
]);

const LANE_PLATFORMS = Object.freeze({
  production: "all",
  "production-closed": "android",
});

const SHAPED_PLACEHOLDER_PATTERN =
  /(?:REPLACE_WITH|SET_VIA|CHANGE_ME|YOUR_[A-Z0-9_]+_HERE)/i;

function trimmed(env, name) {
  return typeof env[name] === "string" ? env[name].trim() : "";
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function validSha256Fingerprint(value) {
  return /^[a-f0-9]{64}$/i.test(value);
}

function readCurrentAppConfig() {
  const require = createRequire(import.meta.url);
  const appConfigPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../apps/app/app.config.js",
  );
  const appConfigFactory = require(appConfigPath);
  return appConfigFactory({ config: {} });
}

function fail(errors) {
  throw new Error(
    [
      "Production mobile OTA preflight failed:",
      ...errors.map((error) => `- ${error}`),
      "No environment values were printed.",
    ].join("\n"),
  );
}

/**
 * Validate the EAS production environment before Metro creates an OTA bundle.
 * Values are checked but never returned or rendered in errors.
 */
export function validateProductionMobileOtaEnv({
  env = process.env,
  expectedPublicValueFingerprints = APPROVED_PRODUCTION_PUBLIC_VALUE_SHA256,
  readAppConfig = readCurrentAppConfig,
} = {}) {
  const errors = [];
  const channel = trimmed(env, "GOGOCASH_OTA_CHANNEL");
  const platform = trimmed(env, "GOGOCASH_OTA_PLATFORM");
  const expectedPlatform = LANE_PLATFORMS[channel];

  if (!expectedPlatform) {
    errors.push(
      "GOGOCASH_OTA_CHANNEL must equal production or production-closed",
    );
  } else if (platform !== expectedPlatform) {
    errors.push(
      `GOGOCASH_OTA_PLATFORM must equal ${expectedPlatform} for the selected lane`,
    );
  }

  // The update bundles every EXPO_PUBLIC_ value exactly as the EAS environment
  // holds it, and the app compares flags such as
  // EXPO_PUBLIC_ENABLE_GOLINK_SERVER_RESOLVER to the literal "1" (#2587). The
  // checks below compare trimmed values, so a padded value would pass them and
  // still ship padded. Refuse it by name; the value is never printed.
  for (const [name, value] of Object.entries(env)) {
    if (
      name.startsWith("EXPO_PUBLIC_") &&
      typeof value === "string" &&
      value !== value.trim()
    ) {
      errors.push(`${name} must not start or end with whitespace`);
    }
  }

  for (const [name, expected] of Object.entries(EXPECTED_VALUES)) {
    if (trimmed(env, name) !== expected) {
      errors.push(`${name} must equal the production release contract`);
    }
  }

  const requiredValues = [...REQUIRED_PUBLIC_VALUES];
  if (platform === "all") {
    requiredValues.push("EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID");
  }
  for (const name of requiredValues) {
    const value = trimmed(env, name);
    if (!value) {
      errors.push(`${name} is required`);
    } else if (SHAPED_PLACEHOLDER_PATTERN.test(value)) {
      errors.push(`${name} must not contain a release placeholder`);
    }
  }
  for (const name of OPTIONAL_PUBLIC_VALUES) {
    const value = trimmed(env, name);
    if (value && SHAPED_PLACEHOLDER_PATTERN.test(value)) {
      errors.push(`${name} must not contain a release placeholder`);
    }
  }

  const firebaseAppId = trimmed(env, "EXPO_PUBLIC_FIREBASE_APP_ID");
  if (firebaseAppId && !/^1:\d+:web:[A-Za-z0-9]+$/.test(firebaseAppId)) {
    errors.push("EXPO_PUBLIC_FIREBASE_APP_ID must be a Firebase web app id");
  }
  const facebookAppId = trimmed(env, "EXPO_PUBLIC_FACEBOOK_APP_ID");
  if (facebookAppId && !/^\d+$/.test(facebookAppId)) {
    errors.push("EXPO_PUBLIC_FACEBOOK_APP_ID must contain digits only");
  }
  const googleWebClientId = trimmed(env, "EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID");
  if (
    googleWebClientId &&
    !googleWebClientId.endsWith(".apps.googleusercontent.com")
  ) {
    errors.push(
      "EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID must be a Google OAuth client id",
    );
  }
  const googleIosClientId = trimmed(env, "EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID");
  if (
    googleIosClientId &&
    !googleIosClientId.endsWith(".apps.googleusercontent.com")
  ) {
    errors.push(
      "EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID must be a Google OAuth client id",
    );
  }
  const posthogKey = trimmed(env, "EXPO_PUBLIC_POSTHOG_KEY");
  if (posthogKey && !posthogKey.startsWith("phc_")) {
    errors.push("EXPO_PUBLIC_POSTHOG_KEY must be a public project key");
  }
  for (const name of FINGERPRINTED_PUBLIC_VALUES) {
    const value = trimmed(env, name);
    // An optional identity is fingerprinted only once it is actually set.
    // Skipping on "not required" alone would let an unpinned Meta app id ship
    // silently; demanding a pin for an unset optional value is what blocked the
    // lane in the first place.
    if (!requiredValues.includes(name) && !value) continue;
    const expectedFingerprint = expectedPublicValueFingerprints[name];
    if (!validSha256Fingerprint(expectedFingerprint ?? "")) {
      errors.push(
        `${name} approved production identity fingerprint is required`,
      );
    } else if (value && sha256(value) !== expectedFingerprint.toLowerCase()) {
      errors.push(`${name} must match the approved production identity`);
    }
  }
  if (trimmed(env, "EXPO_PUBLIC_SENTRY_DSN")) {
    errors.push("EXPO_PUBLIC_SENTRY_DSN must remain unset by founder policy");
  }

  let config;
  try {
    config = readAppConfig();
  } catch {
    errors.push(
      "app.config.js must evaluate with the reviewed EAS environment",
    );
  }

  if (config) {
    if (!/^\d+\.\d+\.\d+$/.test(String(config.version ?? ""))) {
      errors.push("app.config.js version must be a semantic app version");
    }
    if (config.runtimeVersion?.policy !== "appVersion") {
      errors.push("app.config.js runtimeVersion policy must equal appVersion");
    }

    const extraContract = {
      accountDataSource: "EXPO_PUBLIC_ACCOUNT_DATA_SOURCE",
      apiUrl: "EXPO_PUBLIC_API_URL",
      appEnv: "EXPO_PUBLIC_APP_ENV",
      frontendUrl: "EXPO_PUBLIC_FRONTEND_URL",
      googleWebClientId: "EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID",
      googleIosClientId: "EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID",
      posthogHost: "EXPO_PUBLIC_POSTHOG_HOST",
      posthogKey: "EXPO_PUBLIC_POSTHOG_KEY",
    };
    for (const [extraName, envName] of Object.entries(extraContract)) {
      if (String(config.extra?.[extraName] ?? "") !== trimmed(env, envName)) {
        errors.push(`app.config.js extra.${extraName} must match ${envName}`);
      }
    }
    if (
      String(config.extra?.eas?.projectId ?? "") !==
      trimmed(env, "EXPO_PUBLIC_EAS_PROJECT_ID")
    ) {
      errors.push(
        "app.config.js extra.eas.projectId must match EXPO_PUBLIC_EAS_PROJECT_ID",
      );
    }
  }

  if (errors.length > 0) fail(errors);

  return {
    channel,
    platform,
    runtime: String(config.version),
  };
}

function isDirectExecution() {
  return (
    process.argv[1] &&
    path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
  );
}

if (isDirectExecution()) {
  try {
    const result = validateProductionMobileOtaEnv();
    console.log(
      `[production-mobile-ota-preflight] ${result.channel}/${result.platform} runtime ${result.runtime}: reviewed environment validated`,
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
