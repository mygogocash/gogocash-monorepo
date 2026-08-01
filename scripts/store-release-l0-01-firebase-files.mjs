#!/usr/bin/env node

/**
 * #1124 L0-01 — local founder helper for production native Firebase files.
 *
 * Validates downloaded google-services.json / GoogleService-Info.plist against
 * the production contract (project gogocash-7518f, package co.gogocash.app),
 * emits SHA-256 fingerprints of native API keys, and prints eas env:create
 * commands. Never prints API key material. Does not upload to EAS.
 *
 * Usage:
 *   node scripts/store-release-l0-01-firebase-files.mjs \
 *     --android ./google-services.prod.json \
 *     --android-app-signing-sha1 AA:BB:... \
 *     --ios ./GoogleService-Info.prod.plist
 */

import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

export const EXPECTED_PRODUCTION_FIREBASE_PROJECT_ID = "gogocash-7518f";
export const FORBIDDEN_STAGING_FIREBASE_PROJECT_ID = "gogocash-staging";
export const ANDROID_PACKAGE = "co.gogocash.app";
export const IOS_BUNDLE_ID = "co.gogocash.app";

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function normalizeSha1Fingerprint(value) {
  return String(value ?? "").replaceAll(":", "").toUpperCase();
}

function validSha1Fingerprint(value) {
  return /^[A-F0-9]{40}$/.test(normalizeSha1Fingerprint(value));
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

/**
 * @param {unknown} googleServices
 * @returns {{
 *   projectId: string,
 *   projectNumber: string,
 *   packageName: string | null,
 *   mobilesdkAppId: string,
 *   apiKeyFingerprintSha256: string | null,
 *   webOAuthClientId: string | null,
 *   androidOAuthCertificateSha1s: string[],
 *   errors: string[],
 * }}
 */
export function inspectAndroidGoogleServices(googleServices) {
  const errors = [];
  const projectId = String(googleServices?.project_info?.project_id ?? "");
  const projectNumber = String(
    googleServices?.project_info?.project_number ?? "",
  ).trim();

  if (!projectId) {
    errors.push("ANDROID google-services.json missing project_info.project_id");
  }
  if (!/^\d+$/.test(projectNumber)) {
    errors.push(
      "ANDROID google-services.json missing project_info.project_number",
    );
  }

  const androidClient = Array.isArray(googleServices?.client)
    ? googleServices.client.find(
        (client) =>
          client?.client_info?.android_client_info?.package_name ===
          ANDROID_PACKAGE,
      )
    : undefined;

  let packageName = null;
  let mobilesdkAppId = "";
  let apiKeyFingerprintSha256 = null;
  let webOAuthClientId = null;
  let androidOAuthCertificateSha1s = [];

  if (!androidClient) {
    errors.push(
      `ANDROID google-services.json must contain package ${ANDROID_PACKAGE}`,
    );
    const firstPkg =
      googleServices?.client?.[0]?.client_info?.android_client_info
        ?.package_name;
    if (typeof firstPkg === "string") packageName = firstPkg;
  } else {
    packageName = ANDROID_PACKAGE;
    mobilesdkAppId = String(
      androidClient.client_info?.mobilesdk_app_id ?? "",
    ).trim();
    if (!isFirebaseAppIdForProject(mobilesdkAppId, projectNumber, "android")) {
      errors.push(
        "ANDROID mobilesdk_app_id must belong to the file's project_number",
      );
    }
    const apiKeys = Array.isArray(androidClient.api_key)
      ? androidClient.api_key
          .map((entry) => String(entry?.current_key ?? "").trim())
          .filter(Boolean)
      : [];
    if (apiKeys.length === 0) {
      errors.push("ANDROID google-services.json must contain a native API key");
    } else {
      apiKeyFingerprintSha256 = sha256(apiKeys[0]);
    }
    const webIds = Array.isArray(androidClient.oauth_client)
      ? androidClient.oauth_client
          .filter((entry) => Number(entry?.client_type) === 3)
          .map((entry) => String(entry?.client_id ?? "").trim())
          .filter(Boolean)
      : [];
    webOAuthClientId = webIds[0] ?? null;
    androidOAuthCertificateSha1s = Array.isArray(androidClient.oauth_client)
      ? androidClient.oauth_client
          .filter(
            (entry) =>
              Number(entry?.client_type) === 1 &&
              entry?.android_info?.package_name === ANDROID_PACKAGE &&
              validSha1Fingerprint(entry?.android_info?.certificate_hash),
          )
          .map((entry) =>
            normalizeSha1Fingerprint(entry.android_info.certificate_hash),
          )
      : [];
    if (androidOAuthCertificateSha1s.length === 0) {
      errors.push(
        "ANDROID google-services.json must contain an Android OAuth client with an app-signing SHA-1",
      );
    }
  }

  return {
    projectId,
    projectNumber,
    packageName,
    mobilesdkAppId,
    apiKeyFingerprintSha256,
    webOAuthClientId,
    androidOAuthCertificateSha1s,
    errors,
  };
}

/**
 * @param {string} plistText
 */
export function inspectIosGoogleServiceInfo(plistText) {
  const errors = [];
  const projectId = readPlistString(plistText, "PROJECT_ID");
  const projectNumber = readPlistString(plistText, "GCM_SENDER_ID");
  const bundleId = readPlistString(plistText, "BUNDLE_ID");
  const iosOAuthClientId = readPlistString(plistText, "CLIENT_ID");
  const googleAppId = readPlistString(plistText, "GOOGLE_APP_ID");
  const apiKey = readPlistString(plistText, "API_KEY");

  if (!projectId) {
    errors.push("IOS GoogleService-Info.plist missing PROJECT_ID");
  }
  if (!/^\d+$/.test(projectNumber)) {
    errors.push("IOS GoogleService-Info.plist missing GCM_SENDER_ID");
  }
  if (bundleId !== IOS_BUNDLE_ID) {
    errors.push(
      `IOS BUNDLE_ID must equal ${IOS_BUNDLE_ID} (got ${bundleId || "empty"})`,
    );
  }
  if (!apiKey) {
    errors.push("IOS GoogleService-Info.plist missing API_KEY");
  }
  if (!iosOAuthClientId) {
    errors.push("IOS GoogleService-Info.plist missing CLIENT_ID");
  }
  if (!isFirebaseAppIdForProject(googleAppId, projectNumber, "ios")) {
    errors.push(
      "IOS GOOGLE_APP_ID must belong to the file's GCM_SENDER_ID project",
    );
  }

  return {
    projectId,
    projectNumber,
    bundleId,
    iosOAuthClientId,
    googleAppId,
    apiKeyFingerprintSha256: apiKey ? sha256(apiKey) : null,
    errors,
  };
}

function assertProductionProjectId(projectId, surface, errors) {
  if (projectId === FORBIDDEN_STAGING_FIREBASE_PROJECT_ID) {
    errors.push(
      `${surface} project_id is ${FORBIDDEN_STAGING_FIREBASE_PROJECT_ID}; production native files must be ${EXPECTED_PRODUCTION_FIREBASE_PROJECT_ID}`,
    );
    return;
  }
  if (projectId !== EXPECTED_PRODUCTION_FIREBASE_PROJECT_ID) {
    errors.push(
      `${surface} project_id must equal ${EXPECTED_PRODUCTION_FIREBASE_PROJECT_ID}`,
    );
  }
}

/**
 * @param {{
 *   androidJson?: unknown,
 *   iosPlistText?: string,
 *   androidPath?: string,
 *   androidAppSigningSha1?: string,
 *   iosPath?: string,
 * }} input
 */
export function validateProductionFirebaseNativeFiles(input = {}) {
  const errors = [];
  let android = null;
  let ios = null;

  if (input.androidJson !== undefined) {
    android = inspectAndroidGoogleServices(input.androidJson);
    errors.push(...android.errors);
    assertProductionProjectId(android.projectId, "ANDROID", errors);
    const reviewedAppSigningSha1 = normalizeSha1Fingerprint(
      input.androidAppSigningSha1,
    );
    if (!validSha1Fingerprint(reviewedAppSigningSha1)) {
      errors.push("A reviewed Android app-signing SHA-1 is required");
    } else if (
      !android.androidOAuthCertificateSha1s.includes(reviewedAppSigningSha1)
    ) {
      errors.push(
        "ANDROID google-services.json must contain an Android OAuth client matching the reviewed app-signing SHA-1",
      );
    }
  } else {
    errors.push("ANDROID google-services.json is required (--android PATH)");
  }

  if (typeof input.iosPlistText === "string") {
    ios = inspectIosGoogleServiceInfo(input.iosPlistText);
    errors.push(...ios.errors);
    assertProductionProjectId(ios.projectId, "IOS", errors);
  } else {
    errors.push("IOS GoogleService-Info.plist is required (--ios PATH)");
  }

  if (
    android &&
    ios &&
    android.projectId &&
    ios.projectId &&
    android.projectId === ios.projectId &&
    android.projectId === EXPECTED_PRODUCTION_FIREBASE_PROJECT_ID &&
    android.projectNumber &&
    ios.projectNumber &&
    android.projectNumber !== ios.projectNumber
  ) {
    errors.push(
      "ANDROID project_number and IOS GCM_SENDER_ID must match the same Firebase project",
    );
  }

  return {
    ok: errors.length === 0,
    errors,
    android,
    ios,
    androidPath: input.androidPath ?? null,
    iosPath: input.iosPath ?? null,
  };
}

export function buildEasUploadCommands({
  androidPath,
  iosPath,
  androidFingerprint,
  androidAppSigningSha1,
  iosFingerprint,
  iosOAuthClientId,
}) {
  const android = path.normalize(androidPath);
  const ios = path.normalize(iosPath);
  return [
    "# Run from apps/app after `eas login` (never commit these files)",
    `eas env:create --name GOOGLE_SERVICES_JSON --type file --value ${android} --environment production --visibility secret --non-interactive`,
    `eas env:create --name GOOGLE_SERVICE_INFO_PLIST --type file --value ${ios} --environment production --visibility secret --non-interactive`,
    `eas env:create --name ANDROID_FIREBASE_API_FINGERPRINT_SHA256 --value ${androidFingerprint} --environment production --visibility sensitive --non-interactive`,
    `eas env:create --name ANDROID_APP_SIGNING_CERT_SHA1 --value ${normalizeSha1Fingerprint(androidAppSigningSha1)} --environment production --visibility plaintext --non-interactive`,
    `eas env:create --name IOS_FIREBASE_API_FINGERPRINT_SHA256 --value ${iosFingerprint} --environment production --visibility sensitive --non-interactive`,
    `eas env:create --name EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID --value ${iosOAuthClientId} --environment production --visibility plaintext --non-interactive`,
    "",
    "# Verify names (no secret values printed by this checklist):",
    "eas env:list --environment production --format short",
    "cd ../.. && npm run store-release:agent-preflight",
  ].join("\n");
}

function parseArgs(argv) {
  const out = {
    androidAppSigningSha1: null,
    androidPath: null,
    iosPath: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--android") {
      out.androidPath = argv[++i] ?? null;
    } else if (arg === "--android-app-signing-sha1") {
      out.androidAppSigningSha1 = argv[++i] ?? null;
    } else if (arg === "--ios") {
      out.iosPath = argv[++i] ?? null;
    } else if (arg === "--help" || arg === "-h") {
      out.help = true;
    }
  }
  return out;
}

function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (
    args.help ||
    !args.androidPath ||
    !args.androidAppSigningSha1 ||
    !args.iosPath
  ) {
    console.log(`Usage:
  node scripts/store-release-l0-01-firebase-files.mjs \\
    --android ./google-services.prod.json \\
    --android-app-signing-sha1 AA:BB:... \\
    --ios ./GoogleService-Info.prod.plist

Validates production Firebase native files for #1124 L0-01.
Never prints API keys. Rejects ${FORBIDDEN_STAGING_FIREBASE_PROJECT_ID}.`);
    process.exitCode = args.help ? 0 : 1;
    return;
  }

  let androidJson;
  let iosPlistText;
  try {
    androidJson = JSON.parse(
      fs.readFileSync(path.resolve(args.androidPath), "utf8"),
    );
  } catch {
    console.error(
      `Failed to read/parse ANDROID file at ${args.androidPath} (no contents printed).`,
    );
    process.exitCode = 1;
    return;
  }
  try {
    iosPlistText = fs.readFileSync(path.resolve(args.iosPath), "utf8");
  } catch {
    console.error(
      `Failed to read IOS file at ${args.iosPath} (no contents printed).`,
    );
    process.exitCode = 1;
    return;
  }

  const result = validateProductionFirebaseNativeFiles({
    androidJson,
    androidAppSigningSha1: args.androidAppSigningSha1,
    iosPlistText,
    androidPath: args.androidPath,
    iosPath: args.iosPath,
  });

  if (!result.ok) {
    console.error("L0-01 Firebase native file preflight FAILED:");
    for (const error of result.errors) {
      console.error(`- ${error}`);
    }
    console.error("No secret values were printed.");
    process.exitCode = 1;
    return;
  }

  console.log("L0-01 Firebase native file preflight PASS");
  console.log(
    `project=${EXPECTED_PRODUCTION_FIREBASE_PROJECT_ID} package=${ANDROID_PACKAGE}`,
  );
  console.log(
    `ANDROID_FIREBASE_API_FINGERPRINT_SHA256=${result.android.apiKeyFingerprintSha256}`,
  );
  console.log(
    `IOS_FIREBASE_API_FINGERPRINT_SHA256=${result.ios.apiKeyFingerprintSha256}`,
  );
  if (result.android.webOAuthClientId) {
    console.log(
      `ANDROID_WEB_OAUTH_CLIENT_ID=${result.android.webOAuthClientId}`,
    );
  }
  console.log(
    `EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID=${result.ios.iosOAuthClientId}`,
  );
  console.log("");
  console.log(
    buildEasUploadCommands({
      androidPath: args.androidPath,
      iosPath: args.iosPath,
      androidFingerprint: result.android.apiKeyFingerprintSha256,
      androidAppSigningSha1: args.androidAppSigningSha1,
      iosFingerprint: result.ios.apiKeyFingerprintSha256,
      iosOAuthClientId: result.ios.iosOAuthClientId,
    }),
  );
}

function isDirectExecution() {
  return (
    process.argv[1] &&
    path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
  );
}

if (isDirectExecution()) {
  main();
}
