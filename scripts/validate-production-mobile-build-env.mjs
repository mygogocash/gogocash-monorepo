#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PRODUCTION_BUILD_PROFILES = new Set(["production", "production-closed"]);
const EXPECTED_VALUES = {
  EXPO_PUBLIC_ACCOUNT_DATA_SOURCE: "backend",
  EXPO_PUBLIC_API_URL: "https://api.gogocash.co",
  EXPO_PUBLIC_APP_ENV: "production",
  EXPO_PUBLIC_EAS_PROJECT_ID: "0039c25f-f88e-491d-8da9-85b8d6e66558",
  EXPO_PUBLIC_ENABLE_GOGOPASS: "0",
  EXPO_PUBLIC_ENABLE_GOTOTRACK: "0",
  EXPO_PUBLIC_FRONTEND_URL: "https://app.gogocash.co",
};
const REQUIRED_VALUES = [
  "EXPO_PUBLIC_EAS_PROJECT_ID",
  "EXPO_PUBLIC_FIREBASE_API_KEY",
  "EXPO_PUBLIC_FIREBASE_APP_ID",
  "EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN",
  "EXPO_PUBLIC_FIREBASE_PROJECT_ID",
  "EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID",
  "EXPO_PUBLIC_POSTHOG_HOST",
  "EXPO_PUBLIC_POSTHOG_KEY",
  "EXPO_PUBLIC_SENTRY_DSN",
  "GOOGLE_SERVICES_JSON",
];
const ANDROID_PACKAGE = "co.gogocash.app";

function trimmed(env, name) {
  return typeof env[name] === "string" ? env[name].trim() : "";
}

function validHttpsUrl(value) {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

function fail(errors) {
  throw new Error(
    [
      "Production mobile build preflight failed:",
      ...errors.map((error) => `- ${error}`),
      "No secret values were printed.",
    ].join("\n"),
  );
}

export function validateProductionMobileBuildEnv({
  env = process.env,
  readFile = (filePath) => fs.readFileSync(filePath, "utf8"),
} = {}) {
  const profile = trimmed(env, "EAS_BUILD_PROFILE");
  if (!PRODUCTION_BUILD_PROFILES.has(profile)) {
    return { checked: false, profile: profile || null };
  }

  const errors = [];
  for (const name of REQUIRED_VALUES) {
    if (!trimmed(env, name)) errors.push(`${name} is required`);
  }
  for (const [name, expected] of Object.entries(EXPECTED_VALUES)) {
    const actual = trimmed(env, name);
    if (actual !== expected) {
      errors.push(`${name} must equal the production release contract`);
    }
  }

  const posthogHost = trimmed(env, "EXPO_PUBLIC_POSTHOG_HOST");
  if (posthogHost && !validHttpsUrl(posthogHost)) {
    errors.push("EXPO_PUBLIC_POSTHOG_HOST must be an HTTPS URL");
  }
  const sentryDsn = trimmed(env, "EXPO_PUBLIC_SENTRY_DSN");
  if (
    sentryDsn &&
    (!validHttpsUrl(sentryDsn) ||
      !new URL(sentryDsn).hostname.endsWith("sentry.io"))
  ) {
    errors.push("EXPO_PUBLIC_SENTRY_DSN must be an HTTPS sentry.io DSN");
  }
  const authDomain = trimmed(env, "EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN");
  if (authDomain && authDomain.includes("://")) {
    errors.push("EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN must be a hostname");
  }
  if (trimmed(env, "SENTRY_DISABLE_AUTO_UPLOAD") !== "true") {
    for (const name of ["SENTRY_AUTH_TOKEN", "SENTRY_ORG", "SENTRY_PROJECT"]) {
      if (!trimmed(env, name)) {
        errors.push(`${name} is required when Sentry source upload is enabled`);
      }
    }
  }

  let googleServices;
  const googleServicesPath = trimmed(env, "GOOGLE_SERVICES_JSON");
  if (googleServicesPath) {
    try {
      googleServices = JSON.parse(readFile(path.resolve(googleServicesPath)));
    } catch {
      errors.push("GOOGLE_SERVICES_JSON must reference readable valid JSON");
    }
  }

  if (googleServices) {
    const projectId = String(googleServices.project_info?.project_id ?? "");
    if (projectId !== trimmed(env, "EXPO_PUBLIC_FIREBASE_PROJECT_ID")) {
      errors.push(
        "GOOGLE_SERVICES_JSON project_id must match EXPO_PUBLIC_FIREBASE_PROJECT_ID",
      );
    }

    const androidClient = Array.isArray(googleServices.client)
      ? googleServices.client.find(
          (client) =>
            client?.client_info?.android_client_info?.package_name ===
            ANDROID_PACKAGE,
        )
      : undefined;
    if (!androidClient) {
      errors.push(
        `GOOGLE_SERVICES_JSON must contain Android package ${ANDROID_PACKAGE}`,
      );
    } else {
      const appId = String(
        androidClient.client_info?.mobilesdk_app_id ?? "",
      ).trim();
      if (appId !== trimmed(env, "EXPO_PUBLIC_FIREBASE_APP_ID")) {
        errors.push(
          "GOOGLE_SERVICES_JSON mobilesdk_app_id must match EXPO_PUBLIC_FIREBASE_APP_ID",
        );
      }

      const apiKeys = Array.isArray(androidClient.api_key)
        ? androidClient.api_key.map((entry) =>
            String(entry?.current_key ?? "").trim(),
          )
        : [];
      if (!apiKeys.includes(trimmed(env, "EXPO_PUBLIC_FIREBASE_API_KEY"))) {
        errors.push(
          "GOOGLE_SERVICES_JSON API key must match EXPO_PUBLIC_FIREBASE_API_KEY",
        );
      }
    }

    const webClientIds = Array.isArray(googleServices.client)
      ? googleServices.client.flatMap((client) =>
          Array.isArray(client?.oauth_client)
            ? client.oauth_client
                .filter((entry) => Number(entry?.client_type) === 3)
                .map((entry) => String(entry?.client_id ?? "").trim())
            : [],
        )
      : [];
    if (
      !webClientIds.includes(trimmed(env, "EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID"))
    ) {
      errors.push(
        "GOOGLE_SERVICES_JSON web OAuth client must match EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID",
      );
    }
  }

  if (errors.length > 0) fail(errors);

  console.log(
    `[production-mobile-preflight] ${profile}: required environment and native Firebase identity validated`,
  );
  return {
    checked: true,
    profile,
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
    validateProductionMobileBuildEnv();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
