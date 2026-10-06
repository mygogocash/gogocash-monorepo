#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

import { APPROVED_PRODUCTION_PUBLIC_VALUE_SHA256 } from "./mobile-production-public-identities.mjs";

// Production-extending profiles that preflight validates. `gogopass` is the
// required EXPO_PUBLIC_ENABLE_GOGOPASS value. The optional keys add rules for
// the Solana dApp Store listing build (#2995): `solana` is the required
// EXPO_PUBLIC_ENABLE_SOLANA_WALLET value, `platforms` limits the build
// platform, `runner` is the required EAS_BUILD_RUNNER (EAS sets
// local-build-plugin for `eas build --local`, eas-build on its cloud), and
// `extraRequired` names more variables that must be present (values are never
// printed).
export const PRODUCTION_BUILD_PROFILE_CONTRACTS = {
  production: { gogopass: "0" },
  "production-closed": { gogopass: "0" },
  "production-gogopass": { gogopass: "1" },
  "production-dappstore": {
    gogopass: "0",
    solana: "0",
    platforms: ["android"],
    runner: "local-build-plugin",
    extraRequired: [
      "ANDROID_DAPPSTORE_SIGNING_CERT_SHA1",
      "ANDROID_DAPPSTORE_SIGNING_CERT_SHA256",
    ],
  },
};
const DAPP_STORE_DEVNET_PROFILE = "dappstore-devnet";
const PRODUCTION_HOSTS = new Set(["api.gogocash.co", "app.gogocash.co"]);
const EXPECTED_VALUES = {
  EXPO_PUBLIC_ACCOUNT_DATA_SOURCE: "backend",
  EXPO_PUBLIC_API_URL: "https://api.gogocash.co",
  EXPO_PUBLIC_APP_ENV: "production",
  EXPO_PUBLIC_EAS_PROJECT_ID: "0039c25f-f88e-491d-8da9-85b8d6e66558",
  EXPO_PUBLIC_ENABLE_GOTOTRACK: "0",
  EXPO_PUBLIC_ENABLE_GOTOTRACK_CATALOG: "1",
  EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN: "gogocash-7518f.firebaseapp.com",
  EXPO_PUBLIC_FIREBASE_PROJECT_ID: "gogocash-7518f",
  EXPO_PUBLIC_FRONTEND_URL: "https://app.gogocash.co",
  EXPO_PUBLIC_LINE_CHANNEL_ID: "2009098578",
  EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS: "line",
  EXPO_PUBLIC_POSTHOG_HOST: "https://us.i.posthog.com",
};
const COMMON_REQUIRED_VALUES = [
  "EXPO_PUBLIC_EAS_PROJECT_ID",
  "EXPO_PUBLIC_FIREBASE_API_KEY",
  "EXPO_PUBLIC_FIREBASE_APP_ID",
  "EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN",
  "EXPO_PUBLIC_FIREBASE_PROJECT_ID",
  "EXPO_PUBLIC_FACEBOOK_APP_ID",
  "EXPO_PUBLIC_FACEBOOK_CLIENT_TOKEN",
  "EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID",
  "EXPO_PUBLIC_POSTHOG_HOST",
  "EXPO_PUBLIC_POSTHOG_KEY",
];
const FINGERPRINTED_PUBLIC_VALUES = [
  "EXPO_PUBLIC_FIREBASE_API_KEY",
  "EXPO_PUBLIC_FIREBASE_APP_ID",
  "EXPO_PUBLIC_FACEBOOK_APP_ID",
  "EXPO_PUBLIC_FACEBOOK_CLIENT_TOKEN",
  "EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID",
  "EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID",
  "EXPO_PUBLIC_POSTHOG_KEY",
];
const PLATFORM_REQUIRED_VALUES = {
  android: [
    "ANDROID_APP_SIGNING_CERT_SHA1",
    "ANDROID_FIREBASE_API_FINGERPRINT_SHA256",
    "GOOGLE_SERVICES_JSON",
  ],
  ios: [
    "EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID",
    "GOOGLE_SERVICE_INFO_PLIST",
    "IOS_FIREBASE_API_FINGERPRINT_SHA256",
  ],
};
const PLATFORM_REVENUECAT_PUBLIC_KEYS = {
  android: {
    name: "EXPO_PUBLIC_REVENUECAT_ANDROID_API_KEY",
    prefix: "goog_",
  },
  ios: {
    name: "EXPO_PUBLIC_REVENUECAT_IOS_API_KEY",
    prefix: "appl_",
  },
  web: {
    name: "EXPO_PUBLIC_REVENUECAT_WEB_API_KEY",
    prefix: "rcb_",
  },
};
const ANDROID_PACKAGE = "co.gogocash.app";
const IOS_BUNDLE_ID = "co.gogocash.app";
const SHAPED_PLACEHOLDER_PATTERN =
  /(?:REPLACE_WITH|SET_VIA|CHANGE_ME|YOUR_[A-Z0-9_]+_HERE)/i;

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

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function validSha256Fingerprint(value) {
  return /^[a-f0-9]{64}$/i.test(value);
}

function normalizeSha1Fingerprint(value) {
  return value.replaceAll(":", "").toUpperCase();
}

function validSha1Fingerprint(value) {
  return /^[A-F0-9]{40}$/.test(normalizeSha1Fingerprint(value));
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

function decodeXmlText(value) {
  return value
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'");
}

function readPlistString(plist, key) {
  const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = plist.match(
    new RegExp(`<key>\\s*${escapedKey}\\s*</key>\\s*<string>([^<]*)</string>`),
  );
  return match ? decodeXmlText(match[1].trim()) : "";
}

function isFirebaseAppIdForProject(value, projectNumber, platform) {
  if (!/^\d+$/.test(projectNumber)) return false;
  return new RegExp(`^1:${projectNumber}:${platform}:[A-Za-z0-9]+$`).test(
    value,
  );
}

export function validateProductionMobileBuildEnv({
  env = process.env,
  expectedPublicValueFingerprints = APPROVED_PRODUCTION_PUBLIC_VALUE_SHA256,
  readFile = (filePath) => fs.readFileSync(filePath, "utf8"),
} = {}) {
  const profile = trimmed(env, "EAS_BUILD_PROFILE");
  if (profile === DAPP_STORE_DEVNET_PROFILE) {
    return validateDappStoreDevnetBuildEnv({ env });
  }
  if (!Object.hasOwn(PRODUCTION_BUILD_PROFILE_CONTRACTS, profile)) {
    return { checked: false, profile: profile || null };
  }

  const errors = [];
  const contract = PRODUCTION_BUILD_PROFILE_CONTRACTS[profile];
  const expectedGoGoPassFlag = contract.gogopass;
  const platform = trimmed(env, "EAS_BUILD_PLATFORM").toLowerCase();
  if (contract.platforms && !contract.platforms.includes(platform)) {
    errors.push(`${profile} builds ${contract.platforms.join(" or ")} only`);
  }
  if (contract.runner && trimmed(env, "EAS_BUILD_RUNNER") !== contract.runner) {
    errors.push(`${profile} must be built with eas build --local`);
  }
  const platformRequiredValues = Object.hasOwn(
    PLATFORM_REQUIRED_VALUES,
    platform,
  )
    ? PLATFORM_REQUIRED_VALUES[platform]
    : [];
  if (platformRequiredValues.length === 0) {
    errors.push("EAS_BUILD_PLATFORM must equal android or ios");
  }
  const revenueCatPublicKey = Object.hasOwn(
    PLATFORM_REVENUECAT_PUBLIC_KEYS,
    platform,
  )
    ? PLATFORM_REVENUECAT_PUBLIC_KEYS[platform]
    : null;
  const requiredValues = [...COMMON_REQUIRED_VALUES, ...platformRequiredValues];
  if (expectedGoGoPassFlag === "1" && revenueCatPublicKey) {
    requiredValues.push(revenueCatPublicKey.name);
  }
  requiredValues.push(...(contract.extraRequired ?? []));
  for (const name of requiredValues) {
    const value = trimmed(env, name);
    if (!value) {
      errors.push(`${name} is required`);
    } else if (SHAPED_PLACEHOLDER_PATTERN.test(value)) {
      errors.push(`${name} must not contain a release placeholder`);
    }
  }
  for (const [name, expected] of Object.entries(EXPECTED_VALUES)) {
    const actual = trimmed(env, name);
    if (actual !== expected) {
      errors.push(`${name} must equal the production release contract`);
    }
  }
  if (trimmed(env, "EXPO_PUBLIC_ENABLE_GOGOPASS") !== expectedGoGoPassFlag) {
    errors.push(
      "EXPO_PUBLIC_ENABLE_GOGOPASS must equal the production release contract",
    );
  }
  if (
    contract.solana !== undefined &&
    trimmed(env, "EXPO_PUBLIC_ENABLE_SOLANA_WALLET") !== contract.solana
  ) {
    errors.push(
      "EXPO_PUBLIC_ENABLE_SOLANA_WALLET must equal the production release contract",
    );
  }
  const facebookAppId = trimmed(env, "EXPO_PUBLIC_FACEBOOK_APP_ID");
  if (facebookAppId && !/^\d+$/.test(facebookAppId)) {
    errors.push("EXPO_PUBLIC_FACEBOOK_APP_ID must contain digits only");
  }

  for (const { name, prefix } of Object.values(
    PLATFORM_REVENUECAT_PUBLIC_KEYS,
  )) {
    const apiKey = trimmed(env, name);
    if (!apiKey) continue;
    if (SHAPED_PLACEHOLDER_PATTERN.test(apiKey)) {
      if (!requiredValues.includes(name)) {
        errors.push(`${name} must not contain a release placeholder`);
      }
    } else if (apiKey.startsWith("test_")) {
      errors.push(`${name} must not use a RevenueCat Test Store key`);
    } else if (!apiKey.startsWith(prefix) || apiKey.length === prefix.length) {
      errors.push(`${name} must use the ${prefix} public SDK key prefix`);
    }
  }

  const posthogHost = trimmed(env, "EXPO_PUBLIC_POSTHOG_HOST");
  if (posthogHost && !validHttpsUrl(posthogHost)) {
    errors.push("EXPO_PUBLIC_POSTHOG_HOST must be an HTTPS URL");
  }
  const posthogKey = trimmed(env, "EXPO_PUBLIC_POSTHOG_KEY");
  if (posthogKey && !posthogKey.startsWith("phc_")) {
    errors.push("EXPO_PUBLIC_POSTHOG_KEY must be a public project key");
  }

  for (const name of FINGERPRINTED_PUBLIC_VALUES) {
    if (!requiredValues.includes(name)) continue;
    const value = trimmed(env, name);
    const expectedFingerprint = expectedPublicValueFingerprints[name];
    if (!validSha256Fingerprint(expectedFingerprint ?? "")) {
      errors.push(
        `${name} approved production identity fingerprint is required`,
      );
    } else if (value && sha256(value) !== expectedFingerprint.toLowerCase()) {
      errors.push(`${name} must match the approved production identity`);
    }
  }
  const authDomain = trimmed(env, "EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN");
  if (authDomain && authDomain.includes("://")) {
    errors.push("EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN must be a hostname");
  }
  for (const name of [
    "ANDROID_FIREBASE_API_FINGERPRINT_SHA256",
    "IOS_FIREBASE_API_FINGERPRINT_SHA256",
  ]) {
    const fingerprint = trimmed(env, name);
    if (
      requiredValues.includes(name) &&
      fingerprint &&
      !validSha256Fingerprint(fingerprint)
    ) {
      errors.push(`${name} must be a SHA-256 fingerprint`);
    }
  }
  const androidAppSigningCertSha1 = trimmed(
    env,
    "ANDROID_APP_SIGNING_CERT_SHA1",
  );
  if (
    requiredValues.includes("ANDROID_APP_SIGNING_CERT_SHA1") &&
    androidAppSigningCertSha1 &&
    !validSha1Fingerprint(androidAppSigningCertSha1)
  ) {
    errors.push("ANDROID_APP_SIGNING_CERT_SHA1 must be a SHA-1 fingerprint");
  }
  if (profile === "production-dappstore") {
    // The dApp Store APK is signed with its own key, so its fingerprints must be
    // well-formed and the SHA-1 must not be the Play app-signing certificate.
    const dappStoreSha1 = trimmed(env, "ANDROID_DAPPSTORE_SIGNING_CERT_SHA1");
    const dappStoreSha256 = trimmed(
      env,
      "ANDROID_DAPPSTORE_SIGNING_CERT_SHA256",
    );
    if (
      dappStoreSha1 &&
      !SHAPED_PLACEHOLDER_PATTERN.test(dappStoreSha1) &&
      !validSha1Fingerprint(dappStoreSha1)
    ) {
      errors.push(
        "ANDROID_DAPPSTORE_SIGNING_CERT_SHA1 must be a SHA-1 fingerprint",
      );
    } else if (
      validSha1Fingerprint(dappStoreSha1) &&
      normalizeSha1Fingerprint(dappStoreSha1) ===
        normalizeSha1Fingerprint(androidAppSigningCertSha1)
    ) {
      errors.push(
        "ANDROID_DAPPSTORE_SIGNING_CERT_SHA1 must differ from the Play app-signing certificate",
      );
    }
    if (
      dappStoreSha256 &&
      !SHAPED_PLACEHOLDER_PATTERN.test(dappStoreSha256) &&
      !validSha256Fingerprint(dappStoreSha256.replaceAll(":", ""))
    ) {
      errors.push(
        "ANDROID_DAPPSTORE_SIGNING_CERT_SHA256 must be a SHA-256 fingerprint",
      );
    }
  }

  let googleServices;
  const googleServicesPath = trimmed(env, "GOOGLE_SERVICES_JSON");
  if (platform === "android" && googleServicesPath) {
    try {
      googleServices = JSON.parse(readFile(path.resolve(googleServicesPath)));
    } catch {
      errors.push("GOOGLE_SERVICES_JSON must reference readable valid JSON");
    }
  }

  if (googleServices) {
    const projectId = String(googleServices.project_info?.project_id ?? "");
    const projectNumber = String(
      googleServices.project_info?.project_number ?? "",
    ).trim();
    if (projectId !== trimmed(env, "EXPO_PUBLIC_FIREBASE_PROJECT_ID")) {
      errors.push(
        "GOOGLE_SERVICES_JSON project_id must match EXPO_PUBLIC_FIREBASE_PROJECT_ID",
      );
    }
    if (!/^\d+$/.test(projectNumber)) {
      errors.push("GOOGLE_SERVICES_JSON project_number is required");
    }
    if (
      projectNumber &&
      !isFirebaseAppIdForProject(
        trimmed(env, "EXPO_PUBLIC_FIREBASE_APP_ID"),
        projectNumber,
        "web",
      )
    ) {
      errors.push(
        "EXPO_PUBLIC_FIREBASE_APP_ID must belong to the native Firebase project",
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
      const nativeAppId = String(
        androidClient.client_info?.mobilesdk_app_id ?? "",
      ).trim();
      if (!isFirebaseAppIdForProject(nativeAppId, projectNumber, "android")) {
        errors.push(
          "GOOGLE_SERVICES_JSON mobilesdk_app_id must belong to the native Firebase project",
        );
      }
      const apiKeys = Array.isArray(androidClient.api_key)
        ? androidClient.api_key.map((entry) =>
            String(entry?.current_key ?? "").trim(),
          )
        : [];
      if (
        !apiKeys.some(
          (apiKey) => apiKey && !SHAPED_PLACEHOLDER_PATTERN.test(apiKey),
        )
      ) {
        errors.push("GOOGLE_SERVICES_JSON must contain a native API key");
      } else {
        const nativeApiKey = apiKeys.find(
          (apiKey) => apiKey && !SHAPED_PLACEHOLDER_PATTERN.test(apiKey),
        );
        const expectedFingerprint = trimmed(
          env,
          "ANDROID_FIREBASE_API_FINGERPRINT_SHA256",
        );
        if (
          nativeApiKey &&
          validSha256Fingerprint(expectedFingerprint) &&
          sha256(nativeApiKey) !== expectedFingerprint.toLowerCase()
        ) {
          errors.push(
            "GOOGLE_SERVICES_JSON native API key must match the approved fingerprint",
          );
        }
      }

      const expectedAppSigningSha1 = normalizeSha1Fingerprint(
        androidAppSigningCertSha1,
      );
      const matchingAndroidOAuthClient = Array.isArray(
        androidClient.oauth_client,
      )
        ? androidClient.oauth_client.some((entry) => {
            const androidInfo = entry?.android_info;
            return (
              Number(entry?.client_type) === 1 &&
              androidInfo?.package_name === ANDROID_PACKAGE &&
              validSha1Fingerprint(
                String(androidInfo?.certificate_hash ?? ""),
              ) &&
              normalizeSha1Fingerprint(
                String(androidInfo?.certificate_hash ?? ""),
              ) === expectedAppSigningSha1
            );
          })
        : false;
      if (!matchingAndroidOAuthClient) {
        errors.push(
          `GOOGLE_SERVICES_JSON must contain an Android OAuth client for ${ANDROID_PACKAGE} with the reviewed app-signing SHA-1`,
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

  let googleServiceInfo;
  const googleServiceInfoPath = trimmed(env, "GOOGLE_SERVICE_INFO_PLIST");
  if (platform === "ios" && googleServiceInfoPath) {
    try {
      googleServiceInfo = readFile(path.resolve(googleServiceInfoPath));
    } catch {
      errors.push(
        "GOOGLE_SERVICE_INFO_PLIST must reference a readable valid plist",
      );
    }
  }

  if (googleServiceInfo) {
    const projectId = readPlistString(googleServiceInfo, "PROJECT_ID");
    const projectNumber = readPlistString(googleServiceInfo, "GCM_SENDER_ID");
    if (projectId !== trimmed(env, "EXPO_PUBLIC_FIREBASE_PROJECT_ID")) {
      errors.push(
        "GOOGLE_SERVICE_INFO_PLIST PROJECT_ID must match EXPO_PUBLIC_FIREBASE_PROJECT_ID",
      );
    }
    if (readPlistString(googleServiceInfo, "BUNDLE_ID") !== IOS_BUNDLE_ID) {
      errors.push(
        `GOOGLE_SERVICE_INFO_PLIST BUNDLE_ID must equal ${IOS_BUNDLE_ID}`,
      );
    }
    if (!/^\d+$/.test(projectNumber)) {
      errors.push("GOOGLE_SERVICE_INFO_PLIST GCM_SENDER_ID is required");
    }
    if (
      projectNumber &&
      !isFirebaseAppIdForProject(
        trimmed(env, "EXPO_PUBLIC_FIREBASE_APP_ID"),
        projectNumber,
        "web",
      )
    ) {
      errors.push(
        "EXPO_PUBLIC_FIREBASE_APP_ID must belong to the native Firebase project",
      );
    }
    const iosApiKey = readPlistString(googleServiceInfo, "API_KEY");
    if (!iosApiKey || SHAPED_PLACEHOLDER_PATTERN.test(iosApiKey)) {
      errors.push("GOOGLE_SERVICE_INFO_PLIST API_KEY is required");
    } else {
      const expectedFingerprint = trimmed(
        env,
        "IOS_FIREBASE_API_FINGERPRINT_SHA256",
      );
      if (
        validSha256Fingerprint(expectedFingerprint) &&
        sha256(iosApiKey) !== expectedFingerprint.toLowerCase()
      ) {
        errors.push(
          "GOOGLE_SERVICE_INFO_PLIST API_KEY must match the approved fingerprint",
        );
      }
    }
    if (
      readPlistString(googleServiceInfo, "CLIENT_ID") !==
      trimmed(env, "EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID")
    ) {
      errors.push(
        "GOOGLE_SERVICE_INFO_PLIST CLIENT_ID must match EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID",
      );
    }
    if (
      !isFirebaseAppIdForProject(
        readPlistString(googleServiceInfo, "GOOGLE_APP_ID"),
        projectNumber,
        "ios",
      )
    ) {
      errors.push(
        "GOOGLE_SERVICE_INFO_PLIST GOOGLE_APP_ID must belong to the native Firebase project",
      );
    }
  }

  if (errors.length > 0) fail(errors);

  console.log(
    `[production-mobile-preflight] ${profile}/${platform}: required environment and native Firebase identity validated`,
  );
  return {
    checked: true,
    platform,
    profile,
  };
}

function isOffProductionHttpsUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !PRODUCTION_HOSTS.has(url.hostname);
  } catch {
    return false;
  }
}

/**
 * The Solana devnet demo lane (#2995): an internal Android APK on api-preview
 * with the Solana UI on against devnet. It needs no production secret, so it
 * checks only the flags and that nothing points at production.
 */
export function validateDappStoreDevnetBuildEnv({ env = process.env } = {}) {
  const profile = DAPP_STORE_DEVNET_PROFILE;
  const errors = [];
  const platform = trimmed(env, "EAS_BUILD_PLATFORM").toLowerCase();
  if (platform !== "android") {
    errors.push(`${profile} builds android only`);
  }
  for (const [name, expected] of [
    ["EXPO_PUBLIC_ENABLE_SOLANA_WALLET", "1"],
    ["EXPO_PUBLIC_SOLANA_CLUSTER", "devnet"],
    ["EXPO_PUBLIC_ENABLE_GOGOPASS", "0"],
  ]) {
    if (trimmed(env, name) !== expected) {
      errors.push(`${name} must equal "${expected}" on ${profile}`);
    }
  }
  if (trimmed(env, "EXPO_PUBLIC_APP_ENV") === "production") {
    errors.push(`EXPO_PUBLIC_APP_ENV must not be production on ${profile}`);
  }
  for (const name of ["EXPO_PUBLIC_API_URL", "EXPO_PUBLIC_FRONTEND_URL"]) {
    if (!isOffProductionHttpsUrl(trimmed(env, name))) {
      errors.push(`${name} must be an HTTPS URL off the production host`);
    }
  }

  if (errors.length > 0) fail(errors);

  console.log(
    `[production-mobile-preflight] ${profile}/${platform}: devnet lane flags and non-production hosts validated`,
  );
  return { checked: true, platform, profile };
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
