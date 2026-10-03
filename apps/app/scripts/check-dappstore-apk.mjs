#!/usr/bin/env node

/**
 * Static gate for a Solana dApp Store APK, run before it goes on a device
 * (#2999, plan step B5; runbook: evidence/dappstore/seeker-dappstore-runbook.md).
 *
 * Usage (from the repo root):
 *   node apps/app/scripts/check-dappstore-apk.mjs --apk <path> --profile <name>
 *   npm run check:dappstore-apk -w @gogocash/mobile -- --apk <path> --profile <name>
 *
 * Profiles: production-dappstore, dappstore-devnet, and dappstore-pilot (the
 * mainnet pilot lane from the contract; eas.json has no such profile yet).
 *
 * It runs `aapt2 dump badging`, `aapt2 dump xmltree --file AndroidManifest.xml`
 * and `apksigner verify -v --print-certs` from the newest Android build-tools
 * (ANDROID_HOME, then ANDROID_SDK_ROOT, then ~/Library/Android/sdk), and
 * asserts:
 *   - the package is co.gogocash.app and is not debuggable;
 *   - locales are limited to en/th/vi and the only ABI is arm64-v8a;
 *   - none of INSTALL_PACKAGES, REQUEST_INSTALL_PACKAGES, PACKAGE_USAGE_STATS
 *     or any Seed Vault permission is requested;
 *   - the signature verifies with exactly one signer, and that signer is the
 *     profile's key: ANDROID_DAPPSTORE_SIGNING_CERT_SHA256 for the dApp Store
 *     key lanes, the pinned Play upload key (PLAY_UPLOAD_KEY_SHA256, the
 *     EAS-managed keystore) for dappstore-devnet;
 *   - the dApp Store key lanes are NOT signed with the Play upload key, and no
 *     lane is signed with the Play App Signing key (PLAY_APP_SIGNING_SHA256,
 *     plus ANDROID_APP_SIGNING_CERT_SHA256 and ANDROID_APP_SIGNING_CERT_SHA1
 *     when they are set);
 *   - expo-updates stays enabled, never checks on launch, and the baked
 *     channel equals the profile;
 *   - the Mobile Wallet Adapter native module is linked exactly where it
 *     should be (#3125): never in production-dappstore, which lists with
 *     Solana off, and in dappstore-devnet and dappstore-pilot exactly when
 *     this APK's own JS uses it. `unzip` lists the APK and reads classes*.dex
 *     (linked when it contains the module's TurboModule name) and, for the
 *     two Solana lanes, assets/index.android.bundle (used when it names the
 *     module too). The expectation comes from the APK, never from the
 *     checkout running the checker.
 *
 * Output is a PASS/FAIL/SKIPPED table; the exit code is 1 on any FAIL and 2
 * on a usage error. Certificate fingerprints are public data, but environment
 * values are never echoed: rows name the variable and say match or differ.
 * The APK's own signer SHA-256 is printed once, as evidence.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ANDROID_PACKAGE = "co.gogocash.app";
export const ALLOWED_LOCALE_LANGUAGES = Object.freeze(["en", "th", "vi"]);
/** aapt2 prints the default (unqualified) configuration as this token. */
const DEFAULT_LOCALE_TOKEN = "--_--";
export const REQUIRED_ABIS = Object.freeze(["arm64-v8a"]);
export const FORBIDDEN_PERMISSIONS = Object.freeze([
  "android.permission.INSTALL_PACKAGES",
  "android.permission.REQUEST_INSTALL_PACKAGES",
  "android.permission.PACKAGE_USAGE_STATS",
]);
/** Every Seed Vault permission (ACCESS_SEED_VAULT, _PRIVILEGED, SEED_VAULT_IMPL). */
export const FORBIDDEN_PERMISSION_PREFIXES = Object.freeze([
  "com.solanamobile.seedvault.",
]);

export const DAPP_STORE_SIGNER_ENV = "ANDROID_DAPPSTORE_SIGNING_CERT_SHA256";

/*
 * The two Play certificates for co.gogocash.app, as SHA-256 (public
 * certificate data, #2994). They are pinned here on purpose and are NOT
 * derived from well-known/assetlinks.*.json: the dApp Store key's SHA-256 may
 * be published in those files (a founder decision), and that must not turn it
 * into a "Play" key for this gate. The test suite checks the pins against the
 * committed files (pinnedSignerDrift). Same values as
 * scripts/check-production-assetlinks.test.mjs and
 * src/__tests__/web-assetlinks.test.ts.
 */
/** Play App Signing: Play re-signs every store install with it (50:ED:E1:…:43:C9). */
export const PLAY_APP_SIGNING_SHA256 = normalizeFingerprint(
  "50:ED:E1:75:7A:7A:2E:3B:AF:A2:D4:5F:8D:31:2E:12:47:42:84:E5:8D:3D:69:10:9C:E6:6E:26:2B:09:43:C9",
);
/** Play upload: the EAS-managed keystore that signs internal APKs (55:93:C2:…:93:C4). */
export const PLAY_UPLOAD_KEY_SHA256 = normalizeFingerprint(
  "55:93:C2:41:08:1C:EF:B1:BA:92:19:5E:BD:05:79:0F:1F:03:93:49:E0:BF:63:8D:16:66:34:53:E1:54:93:C4",
);
export const PLAY_SIGNERS = Object.freeze({
  playAppSigning: PLAY_APP_SIGNING_SHA256,
  playUpload: PLAY_UPLOAD_KEY_SHA256,
});

/** Play App Signing fingerprints from the environment, compared when set. */
export const PLAY_SIGNER_ENV = Object.freeze([
  Object.freeze({ name: "ANDROID_APP_SIGNING_CERT_SHA256", kind: "SHA-256" }),
  Object.freeze({ name: "ANDROID_APP_SIGNING_CERT_SHA1", kind: "SHA-1" }),
]);

/**
 * `signer` is "dappstore-key" (the local keystore from the dApp Store key
 * ceremony; production-dappstore and dappstore-pilot share it, #2995) or
 * "play-upload-key" (the EAS-managed keystore that signs internal APKs).
 */
export const DAPP_STORE_APK_PROFILES = Object.freeze({
  "production-dappstore": Object.freeze({
    channel: "production-dappstore",
    signer: "dappstore-key",
    mobileWalletAdapter: "never",
  }),
  "dappstore-pilot": Object.freeze({
    channel: "dappstore-pilot",
    signer: "dappstore-key",
    mobileWalletAdapter: "matches-bundle",
  }),
  "dappstore-devnet": Object.freeze({
    channel: "dappstore-devnet",
    signer: "play-upload-key",
    mobileWalletAdapter: "matches-bundle",
  }),
});

const META_UPDATES_ENABLED = "expo.modules.updates.ENABLED";
const META_CHECK_ON_LAUNCH =
  "expo.modules.updates.EXPO_UPDATES_CHECK_ON_LAUNCH";
const META_REQUEST_HEADERS =
  "expo.modules.updates.UPDATES_CONFIGURATION_REQUEST_HEADERS_KEY";

/** Lowercase hex with colons and whitespace removed. */
export function normalizeFingerprint(value) {
  return String(value ?? "")
    .replaceAll(":", "")
    .replaceAll(/\s/g, "")
    .toLowerCase();
}

export function fingerprintKind(value) {
  const normalized = normalizeFingerprint(value);
  if (/^[0-9a-f]{64}$/.test(normalized)) return "SHA-256";
  if (/^[0-9a-f]{40}$/.test(normalized)) return "SHA-1";
  return null;
}

/** Public certificate data, printed in the conventional colon form. */
export function formatFingerprint(normalized) {
  return normalized.toUpperCase().match(/../g)?.join(":") ?? "";
}

const quotedTokens = (text) =>
  [...String(text).matchAll(/'([^']*)'/g)].map((match) => match[1]);

/** Parse `aapt2 dump badging` output. */
export function parseBadging(stdout) {
  const text = String(stdout ?? "");
  const packageLine = text.match(/^package: (.*)$/m)?.[1] ?? "";
  const attribute = (name) =>
    packageLine.match(new RegExp(`(?:^|\\s)${name}='([^']*)'`))?.[1] ?? null;
  const permissions = [
    ...text.matchAll(/^uses-permission(?:-sdk-23)?: name='([^']+)'/gm),
  ].map((match) => match[1]);
  const localesLine = text.match(/^locales:(.*)$/m);
  const nativeLines = [...text.matchAll(/^(?:alt-)?native-code:(.*)$/gm)];
  return {
    packageName: attribute("name"),
    versionCode: attribute("versionCode"),
    versionName: attribute("versionName"),
    debuggable: /^application-debuggable\s*$/m.test(text),
    permissions: [...new Set(permissions)],
    locales: localesLine ? quotedTokens(localesLine[1]) : null,
    abis:
      nativeLines.length > 0
        ? [...new Set(nativeLines.flatMap((match) => quotedTokens(match[1])))]
        : null,
  };
}

// `Signer #1 certificate SHA-256 digest: ...` (v1/v2 output) and
// `V3.0 Signer: certificate SHA-256 digest: ...` (v3-only output from newer
// apksigner). `Source Stamp Signer` lines are Google's stamping certificate on
// Play-delivered APKs and are never the app signer; the ^ anchor skips them.
const SIGNER_DIGEST_LINE =
  /^(?:Signer #\d+|V\d+(?:\.\d+)? Signer(?: \([^)\n]*\))?):? certificate (SHA-256|SHA-1) digest:\s*([0-9a-fA-F]+)\s*$/gm;

/**
 * Parse `apksigner verify -v --print-certs` output into distinct signer
 * digests. Without -v a passing run prints no "Verifies" line, so main() runs
 * it with -v and also requires exit status 0.
 */
export function parseApksignerCerts(stdout) {
  const text = String(stdout ?? "");
  const sha256 = new Set();
  const sha1 = new Set();
  for (const match of text.matchAll(SIGNER_DIGEST_LINE)) {
    const digest = match[2].toLowerCase();
    if (match[1] === "SHA-256" && digest.length === 64) sha256.add(digest);
    if (match[1] === "SHA-1" && digest.length === 40) sha1.add(digest);
  }
  const declared = text.match(/^Number of signers:\s*(\d+)\s*$/m);
  const schemes = [
    ...text.matchAll(
      /^Verified using (v[\d.]+) scheme \([^)]*\):\s*true\s*$/gm,
    ),
  ].map((match) => match[1]);
  return {
    verified: /^Verifies\s*$/m.test(text) && !/^DOES NOT VERIFY/m.test(text),
    declaredSigners: declared ? Number(declared[1]) : null,
    schemes,
    sha256: [...sha256],
    sha1: [...sha1],
  };
}

/**
 * Parse `<meta-data>` name/value pairs out of
 * `aapt2 dump xmltree --file AndroidManifest.xml`. Values are kept as an
 * array per name so a duplicated key fails closed instead of picking one.
 */
export function parseManifestMetaData(xmltree) {
  const lines = String(xmltree ?? "").split(/\r?\n/);
  const metaData = new Map();
  for (let i = 0; i < lines.length; i += 1) {
    if (!/^\s*E: meta-data\b/.test(lines[i])) continue;
    let name = null;
    let value = null;
    for (let j = i + 1; j < lines.length && /^\s*A: /.test(lines[j]); j += 1) {
      const line = lines[j];
      const nameMatch = line.match(/:name\(0x01010003\)="([^"]*)"/);
      if (nameMatch) name = nameMatch[1];
      const valueMatch = line.match(
        /:value\(0x01010024\)=(?:"(.*)" \(Raw: ".*"\)|"(.*)"|(\S+))\s*$/,
      );
      if (valueMatch) value = valueMatch[1] ?? valueMatch[2] ?? valueMatch[3];
    }
    if (name === null || value === null) continue;
    metaData.set(name, [...(metaData.get(name) ?? []), value]);
  }
  return metaData;
}

function singleMetaValue(metaData, name) {
  const values = [...new Set(metaData.get(name) ?? [])];
  if (values.length === 0) return { state: "missing" };
  if (values.length > 1) return { state: "ambiguous" };
  return { state: "ok", value: values[0] };
}

/** The channel EAS bakes into expo-updates' request headers. */
export function readExpoChannel(metaData) {
  const headers = singleMetaValue(metaData, META_REQUEST_HEADERS);
  if (headers.state !== "ok") return headers;
  try {
    const parsed = JSON.parse(headers.value);
    const channel = parsed?.["expo-channel-name"];
    return typeof channel === "string" && channel
      ? { state: "ok", value: channel }
      : { state: "missing" };
  } catch {
    // aapt2 builds that escape quotes inside attribute values.
    const channel = headers.value.match(
      /expo-channel-name\\?"\s*:\s*\\?"([^"\\]+)/,
    )?.[1];
    return channel ? { state: "ok", value: channel } : { state: "missing" };
  }
}

/** SHA-256 fingerprints a Digital Asset Links file grants to co.gogocash.app. */
export function fingerprintsFromAssetLinks(json) {
  const statements = Array.isArray(json) ? json : [];
  return [
    ...new Set(
      statements
        .filter(
          (statement) =>
            statement?.target?.namespace === "android_app" &&
            statement?.target?.package_name === ANDROID_PACKAGE,
        )
        .flatMap((statement) => statement.target.sha256_cert_fingerprints ?? [])
        .map(normalizeFingerprint)
        .filter((fingerprint) => fingerprintKind(fingerprint) === "SHA-256"),
    ),
  ];
}

/**
 * Drift guard for the pinned Play keys, over the parsed assetlinks files: the
 * production file must list the Play App Signing key and never the upload
 * key, and the staging/preview file must list the upload key. Any other
 * fingerprint (the dApp Store key, once published) is allowed. Returns the
 * problems; an empty array means the pins still match.
 */
export function pinnedSignerDrift({ production, staging }) {
  const productionFingerprints = fingerprintsFromAssetLinks(production);
  const stagingFingerprints = fingerprintsFromAssetLinks(staging);
  const problems = [];
  if (!productionFingerprints.includes(PLAY_APP_SIGNING_SHA256)) {
    problems.push(
      "assetlinks.production.json does not list PLAY_APP_SIGNING_SHA256",
    );
  }
  if (productionFingerprints.includes(PLAY_UPLOAD_KEY_SHA256)) {
    problems.push("assetlinks.production.json lists PLAY_UPLOAD_KEY_SHA256");
  }
  if (!stagingFingerprints.includes(PLAY_UPLOAD_KEY_SHA256)) {
    problems.push(
      "assetlinks.staging.json does not list PLAY_UPLOAD_KEY_SHA256",
    );
  }
  return problems;
}

const row = (check, result, detail) => ({ check, result, detail });

function readEnvFingerprint(env, name, kind) {
  const raw = String(env?.[name] ?? "");
  if (!raw.trim()) return { state: "unset" };
  const normalized = normalizeFingerprint(raw);
  if (fingerprintKind(normalized) !== kind) return { state: "malformed" };
  return { state: "ok", value: normalized };
}

/**
 * The module's TurboModule name (SolanaMobileWalletAdapterModule.NAME). R8
 * keeps it in classes*.dex because getName() returns it. JS that uses the
 * module names it too (TurboModuleRegistry.get in
 * src/withdraw/solana/mwaNativeModule.android.ts, and the MWA JS package), and
 * Hermes keeps string literals as raw bytes in index.android.bundle. The dex
 * says whether the module is linked, the bundle whether this build's JS uses
 * it; the bundle is never part of the dex search.
 */
export const MOBILE_WALLET_ADAPTER_MARKER = "SolanaMobileWalletAdapter";
const JS_BUNDLE_ENTRY = "assets/index.android.bundle";

/** classes.dex, classes2.dex, ... from an `unzip -Z1` listing. */
export function parseDexEntries(stdout) {
  return String(stdout ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^classes\d*\.dex$/.test(line));
}

function mobileWalletAdapterRow(rule, mobileWalletAdapter) {
  const check = "Mobile Wallet Adapter module";
  if (!mobileWalletAdapter) {
    return row(check, "SKIPPED", "the APK was not inspected");
  }
  const { linked, usedByJs, error } = mobileWalletAdapter;
  if (linked === null) {
    return row(
      check,
      "FAIL",
      `could not inspect the APK: ${error ?? "unknown error"}`,
    );
  }
  if (rule === "never") {
    return linked
      ? row(
          check,
          "FAIL",
          "linked; this lane lists with Solana off, so apps/app/react-native.config.js must leave it out (#3125)",
        )
      : row(check, "PASS", "not linked (Solana off on this lane, #3125)");
  }
  if (typeof usedByJs !== "boolean") {
    return row(
      check,
      "FAIL",
      `the JS bundle was not read (${JS_BUNDLE_ENTRY})`,
    );
  }
  if (usedByJs) {
    return linked
      ? row(check, "PASS", "linked (the JS bundle uses it)")
      : row(
          check,
          "FAIL",
          "the JS uses it but the native module is not linked: add the profile to apps/app/react-native.config.js (#3125)",
        );
  }
  return linked
    ? row(check, "FAIL", "linked but this build's JS never uses it")
    : row(check, "PASS", "not linked (this build's JS does not use it)");
}

/**
 * Pure verdict over parsed tool output. Every detail string is built from
 * public APK data and variable names only, never from an environment value.
 */
export function evaluateDappStoreApk({
  profile,
  badging,
  certs,
  metaData,
  env = {},
  playSigners = PLAY_SIGNERS,
  mobileWalletAdapter,
}) {
  const spec = DAPP_STORE_APK_PROFILES[profile];
  if (!spec) {
    throw new Error(
      `unknown profile; expected one of ${Object.keys(DAPP_STORE_APK_PROFILES).join(", ")}`,
    );
  }
  const rows = [];

  rows.push(
    badging.packageName === ANDROID_PACKAGE
      ? row(
          "package",
          "PASS",
          `${ANDROID_PACKAGE} versionCode=${badging.versionCode ?? "?"} versionName=${badging.versionName ?? "?"}`,
        )
      : row(
          "package",
          "FAIL",
          `expected ${ANDROID_PACKAGE}, got ${badging.packageName ?? "no package line"}`,
        ),
  );

  rows.push(
    badging.debuggable
      ? row("not debuggable", "FAIL", "application-debuggable is set")
      : row("not debuggable", "PASS", "no application-debuggable"),
  );

  if (badging.locales === null) {
    rows.push(
      row("locales en/th/vi only", "FAIL", "no locales line in badging"),
    );
  } else {
    const locales = badging.locales.filter(
      (locale) => locale && locale !== DEFAULT_LOCALE_TOKEN,
    );
    const outside = locales.filter(
      (locale) =>
        !ALLOWED_LOCALE_LANGUAGES.includes(
          locale.split(/[-_]/)[0].toLowerCase(),
        ),
    );
    rows.push(
      outside.length > 0
        ? row(
            "locales en/th/vi only",
            "FAIL",
            `${outside.length} locale(s) outside en/th/vi: ${outside.slice(0, 12).join(" ")}${outside.length > 12 ? " ..." : ""}`,
          )
        : row(
            "locales en/th/vi only",
            "PASS",
            locales.length > 0 ? locales.join(" ") : "default resources only",
          ),
    );
  }

  const abis = badging.abis ?? [];
  rows.push(
    abis.length === REQUIRED_ABIS.length &&
      REQUIRED_ABIS.every((abi) => abis.includes(abi))
      ? row("ABI arm64-v8a only", "PASS", abis.join(" "))
      : row(
          "ABI arm64-v8a only",
          "FAIL",
          abis.length > 0
            ? `native-code: ${abis.join(" ")}`
            : "no native-code line",
        ),
  );

  const forbidden = badging.permissions.filter(
    (permission) =>
      FORBIDDEN_PERMISSIONS.includes(permission) ||
      FORBIDDEN_PERMISSION_PREFIXES.some((prefix) =>
        permission.startsWith(prefix),
      ),
  );
  rows.push(
    forbidden.length > 0
      ? row("forbidden permissions absent", "FAIL", forbidden.join(" "))
      : row(
          "forbidden permissions absent",
          "PASS",
          "no INSTALL_PACKAGES, REQUEST_INSTALL_PACKAGES, PACKAGE_USAGE_STATS or Seed Vault permission",
        ),
  );

  const schemes = certs.schemes?.length ? ` (${certs.schemes.join(" ")})` : "";
  rows.push(
    certs.verified
      ? row("signature verifies", "PASS", `apksigner: Verifies${schemes}`)
      : row("signature verifies", "FAIL", "apksigner did not report Verifies"),
  );

  const declaredSigners = certs.declaredSigners ?? null;
  const signer =
    certs.sha256.length === 1 &&
    (declaredSigners === null || declaredSigners === 1)
      ? certs.sha256[0]
      : null;
  rows.push(
    signer
      ? row("single signer", "PASS", "one signing certificate")
      : row(
          "single signer",
          "FAIL",
          certs.sha256.length === 0
            ? "no signer SHA-256 digest in apksigner output"
            : certs.sha256.length > 1
              ? `${certs.sha256.length} distinct signer certificates`
              : `apksigner reports ${declaredSigners} signers`,
        ),
  );

  if (spec.signer === "dappstore-key") {
    const expected = readEnvFingerprint(env, DAPP_STORE_SIGNER_ENV, "SHA-256");
    const check = `signer = ${DAPP_STORE_SIGNER_ENV}`;
    if (expected.state === "unset") {
      rows.push(row(check, "FAIL", `${DAPP_STORE_SIGNER_ENV} is not set`));
    } else if (expected.state === "malformed") {
      rows.push(
        row(
          check,
          "FAIL",
          `${DAPP_STORE_SIGNER_ENV} is not a SHA-256 fingerprint`,
        ),
      );
    } else if (!signer) {
      rows.push(row(check, "FAIL", "no single APK signer to compare"));
    } else {
      rows.push(
        signer === expected.value
          ? row(check, "PASS", `APK signer matches ${DAPP_STORE_SIGNER_ENV}`)
          : row(
              check,
              "FAIL",
              `APK signer differs from ${DAPP_STORE_SIGNER_ENV}`,
            ),
      );
    }
    const check2 = "signer is not the Play upload key";
    rows.push(
      !signer
        ? row(check2, "FAIL", "no single APK signer to compare")
        : signer === playSigners.playUpload
          ? row(
              check2,
              "FAIL",
              "signed with the EAS-managed Play upload key, not the dApp Store key",
            )
          : row(check2, "PASS", "differs from PLAY_UPLOAD_KEY_SHA256"),
    );
  } else {
    const check = "signer = Play upload key (EAS-managed)";
    rows.push(
      !signer
        ? row(check, "FAIL", "no single APK signer to compare")
        : signer === playSigners.playUpload
          ? row(check, "PASS", "matches PLAY_UPLOAD_KEY_SHA256")
          : row(check, "FAIL", "differs from PLAY_UPLOAD_KEY_SHA256"),
    );
  }

  const playCheck = "signer is not the Play App Signing key";
  rows.push(
    !signer
      ? row(playCheck, "FAIL", "no single APK signer to compare")
      : signer === playSigners.playAppSigning
        ? row(
            playCheck,
            "FAIL",
            "signed with the Play App Signing key (PLAY_APP_SIGNING_SHA256)",
          )
        : row(playCheck, "PASS", "differs from PLAY_APP_SIGNING_SHA256"),
  );

  for (const { name, kind } of PLAY_SIGNER_ENV) {
    const check = `signer is not ${name}`;
    const forbiddenValue = readEnvFingerprint(env, name, kind);
    const actual =
      kind === "SHA-256"
        ? signer
        : certs.sha1.length === 1
          ? certs.sha1[0]
          : null;
    if (forbiddenValue.state === "unset") {
      rows.push(
        row(
          check,
          "SKIPPED",
          `${name} is not set; the pinned Play App Signing key is checked above`,
        ),
      );
    } else if (forbiddenValue.state === "malformed") {
      rows.push(row(check, "FAIL", `${name} is not a ${kind} fingerprint`));
    } else if (!actual) {
      rows.push(row(check, "FAIL", `no single APK signer ${kind} to compare`));
    } else {
      rows.push(
        actual === forbiddenValue.value
          ? row(check, "FAIL", `APK signer matches ${name}, which is forbidden`)
          : row(check, "PASS", `APK signer differs from ${name}`),
      );
    }
  }

  const enabled = singleMetaValue(metaData, META_UPDATES_ENABLED);
  rows.push(
    enabled.state === "ok" && enabled.value === "true"
      ? row(
          "expo-updates enabled",
          "PASS",
          "ENABLED=true, so the channel is reported",
        )
      : row(
          "expo-updates enabled",
          "FAIL",
          enabled.state === "ok"
            ? `ENABLED=${enabled.value}`
            : `ENABLED meta-data ${enabled.state}`,
        ),
  );

  const checkOnLaunch = singleMetaValue(metaData, META_CHECK_ON_LAUNCH);
  rows.push(
    checkOnLaunch.state === "ok" && checkOnLaunch.value === "NEVER"
      ? row(
          "OTA check on launch = NEVER",
          "PASS",
          "EXPO_UPDATES_CHECK_ON_LAUNCH=NEVER",
        )
      : row(
          "OTA check on launch = NEVER",
          "FAIL",
          checkOnLaunch.state === "ok"
            ? `EXPO_UPDATES_CHECK_ON_LAUNCH=${checkOnLaunch.value}`
            : `EXPO_UPDATES_CHECK_ON_LAUNCH meta-data ${checkOnLaunch.state}`,
        ),
  );

  const channel = readExpoChannel(metaData);
  rows.push(
    channel.state === "ok" && channel.value === spec.channel
      ? row(
          `update channel = ${spec.channel}`,
          "PASS",
          `expo-channel-name=${channel.value}`,
        )
      : row(
          `update channel = ${spec.channel}`,
          "FAIL",
          channel.state === "ok"
            ? `expo-channel-name=${channel.value}`
            : `expo-channel-name ${channel.state}`,
        ),
  );

  rows.push(
    mobileWalletAdapterRow(spec.mobileWalletAdapter, mobileWalletAdapter),
  );

  return { rows, signerSha256: signer };
}

export function summarize(rows) {
  const count = (result) => rows.filter((r) => r.result === result).length;
  const fail = count("FAIL");
  return {
    ok: fail === 0,
    pass: count("PASS"),
    fail,
    skipped: count("SKIPPED"),
  };
}

const cell = (value) =>
  String(value).replaceAll("|", "\\|").replaceAll(/\r?\n/g, " ");

/** Markdown table, ready to paste into the runbook's evidence. */
export function formatReport({ profile, apk, rows, signerSha256 }) {
  const summary = summarize(rows);
  const lines = [
    `dApp Store APK check: profile=${profile} apk=${apk}`,
    "",
    "| Check | Result | Detail |",
    "| --- | --- | --- |",
    ...rows.map(
      (r) => `| ${cell(r.check)} | ${r.result} | ${cell(r.detail)} |`,
    ),
    "",
    `APK signer SHA-256 (public certificate data): ${signerSha256 ? formatFingerprint(signerSha256) : "unreadable"}`,
    `Overall: ${summary.ok ? "PASS" : "FAIL"} (${summary.pass} PASS, ${summary.fail} FAIL, ${summary.skipped} SKIPPED)`,
  ];
  return `${lines.join("\n")}\n`;
}

const KNOWN_FLAGS = new Set(["--apk", "--profile", "--help", "-h"]);

/** Parse CLI flags. Unknown flags are refused without echoing any `=value`. */
export function parseCliArgs(argv) {
  const parsed = { apk: null, profile: null, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (!KNOWN_FLAGS.has(flag)) {
      const [option] = String(flag).split("=");
      throw new Error(
        flag.startsWith("-")
          ? `${option}${flag.includes("=") ? "=..." : ""} is not a recognised option; use --apk <path> --profile <name>`
          : "unexpected argument; use --apk <path> --profile <name>",
      );
    }
    if (flag === "--help" || flag === "-h") {
      parsed.help = true;
      continue;
    }
    const value = argv[i + 1];
    if (!value || value.startsWith("--")) {
      throw new Error(`${flag} needs a value`);
    }
    parsed[flag.slice(2)] = value;
    i += 1;
  }
  if (!parsed.help) {
    if (!parsed.apk) throw new Error("--apk <path> is required");
    if (!parsed.profile) throw new Error("--profile <name> is required");
    if (!DAPP_STORE_APK_PROFILES[parsed.profile]) {
      throw new Error(
        `--profile must be one of ${Object.keys(DAPP_STORE_APK_PROFILES).join(", ")}`,
      );
    }
  }
  return parsed;
}

/** Numeric compare of build-tools directory names; a pre-release sorts first. */
export function compareBuildToolsVersions(a, b) {
  const split = (version) => {
    const [core, pre = null] = String(version).split("-", 2);
    return {
      parts: core.split(".").map((n) => Number.parseInt(n, 10) || 0),
      pre,
    };
  };
  const left = split(a);
  const right = split(b);
  for (let i = 0; i < Math.max(left.parts.length, right.parts.length); i += 1) {
    const diff = (left.parts[i] ?? 0) - (right.parts[i] ?? 0);
    if (diff !== 0) return diff;
  }
  if (left.pre === right.pre) return 0;
  if (left.pre === null) return 1;
  if (right.pre === null) return -1;
  return left.pre < right.pre ? -1 : 1;
}

export function pickNewestBuildTools(versions) {
  const valid = versions.filter((version) =>
    /^\d+(\.\d+)*(-[\w.]+)?$/.test(version),
  );
  return valid.sort(compareBuildToolsVersions).at(-1) ?? null;
}

/**
 * Newest build-tools copy of `tool` under the first SDK root that has one:
 * ANDROID_HOME, then ANDROID_SDK_ROOT, then ~/Library/Android/sdk.
 */
export function resolveBuildTool(
  tool,
  {
    env = process.env,
    homedir = os.homedir(),
    existsSync = fs.existsSync,
    readdirSync = fs.readdirSync,
  } = {},
) {
  const roots = [
    env.ANDROID_HOME,
    env.ANDROID_SDK_ROOT,
    path.join(homedir, "Library/Android/sdk"),
  ].filter((root, index, all) => root && all.indexOf(root) === index);
  for (const root of roots) {
    const buildTools = path.join(root, "build-tools");
    if (!existsSync(buildTools)) continue;
    const versions = readdirSync(buildTools).filter((version) =>
      existsSync(path.join(buildTools, version, tool)),
    );
    const newest = pickNewestBuildTools(versions);
    if (newest) return path.join(buildTools, newest, tool);
  }
  return null;
}

/**
 * Lists the APK with unzip and reads classes*.dex, plus the JS bundle when
 * `readBundle` is set; linked is null, with the reason, if it cannot.
 */
export function inspectMobileWalletAdapter({
  apk,
  run,
  unzipTool,
  env,
  readBundle,
}) {
  const failed = (error) => ({ linked: null, error });
  const listing = run(unzipTool, ["-Z1", apk], env);
  if (listing.status !== 0) {
    return failed(`unzip -Z1 failed: ${firstLine(listing.stderr)}`);
  }
  const dexEntries = parseDexEntries(listing.stdout);
  if (dexEntries.length === 0) return failed("no classes*.dex in the APK");
  const hasBundle = String(listing.stdout)
    .split(/\r?\n/)
    .some((line) => line.trim() === JS_BUNDLE_ENTRY);
  if (readBundle && !hasBundle) {
    return failed(`no ${JS_BUNDLE_ENTRY} in the APK`);
  }
  const namesModule = (entry) => {
    const read = run(unzipTool, ["-p", apk, entry], env);
    return read.status === 0
      ? { found: read.stdout.includes(MOBILE_WALLET_ADAPTER_MARKER) }
      : { error: `unzip -p ${entry} failed: ${firstLine(read.stderr)}` };
  };
  let linked = false;
  for (const entry of dexEntries) {
    const dex = namesModule(entry);
    if (dex.error) return failed(dex.error);
    if (dex.found) {
      linked = true;
      break;
    }
  }
  if (!readBundle) return { linked };
  const bundle = namesModule(JS_BUNDLE_ENTRY);
  if (bundle.error) return failed(bundle.error);
  return { linked, usedByJs: bundle.found };
}

function defaultRun(command, args, env) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    env,
    maxBuffer: 64 * 1024 * 1024,
  });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? (result.error ? String(result.error.message) : ""),
    error: result.error ?? null,
  };
}

const USAGE = `usage: check-dappstore-apk.mjs --apk <path> --profile <${Object.keys(DAPP_STORE_APK_PROFILES).join("|")}>
  production-dappstore and dappstore-pilot need ${DAPP_STORE_SIGNER_ENV} (a public fingerprint).
  apksigner needs Java: export JAVA_HOME=/opt/homebrew/opt/openjdk@17
`;

const firstLine = (text) =>
  String(text ?? "")
    .trim()
    .split(/\r?\n/)[0] ?? "";

export function main(
  argv,
  {
    env = process.env,
    run = defaultRun,
    resolveTool = (tool) => resolveBuildTool(tool, { env }),
    apkExists = (file) => fs.existsSync(file),
    playSigners = PLAY_SIGNERS,
    unzipTool = "unzip",
    stdout = (text) => process.stdout.write(text),
    stderr = (text) => process.stderr.write(text),
  } = {},
) {
  let args;
  try {
    args = parseCliArgs(argv);
  } catch (error) {
    stderr(`[check-dappstore-apk] ${error.message}\n${USAGE}`);
    return 2;
  }
  if (args.help) {
    stdout(USAGE);
    return 0;
  }
  if (!apkExists(args.apk)) {
    stderr(`[check-dappstore-apk] APK not found: ${args.apk}\n`);
    return 2;
  }
  const aapt2 = resolveTool("aapt2");
  const apksigner = resolveTool("apksigner");
  if (!aapt2 || !apksigner) {
    stderr(
      "[check-dappstore-apk] aapt2/apksigner not found under ANDROID_HOME, ANDROID_SDK_ROOT or ~/Library/Android/sdk/build-tools\n",
    );
    return 2;
  }
  // apksigner is a shell wrapper that runs `java` from PATH.
  const childEnv = env.JAVA_HOME
    ? {
        ...env,
        PATH: `${path.join(env.JAVA_HOME, "bin")}${path.delimiter}${env.PATH ?? ""}`,
      }
    : env;

  const badgingRun = run(aapt2, ["dump", "badging", args.apk], childEnv);
  const manifestRun = run(
    aapt2,
    ["dump", "xmltree", "--file", "AndroidManifest.xml", args.apk],
    childEnv,
  );
  const certsRun = run(
    apksigner,
    ["verify", "-v", "--print-certs", args.apk],
    childEnv,
  );

  const toolErrors = [];
  if (badgingRun.status !== 0) {
    toolErrors.push(
      `aapt2 dump badging failed: ${firstLine(badgingRun.stderr)}`,
    );
  }
  if (manifestRun.status !== 0) {
    toolErrors.push(
      `aapt2 dump xmltree failed: ${firstLine(manifestRun.stderr)}`,
    );
  }
  if (certsRun.status !== 0 && !certsRun.stdout.trim()) {
    toolErrors.push(
      `apksigner failed: ${firstLine(certsRun.stderr)} (is JAVA_HOME set to a JDK 17+?)`,
    );
  }

  const mobileWalletAdapter = inspectMobileWalletAdapter({
    apk: args.apk,
    run,
    unzipTool,
    env: childEnv,
    readBundle:
      DAPP_STORE_APK_PROFILES[args.profile].mobileWalletAdapter ===
      "matches-bundle",
  });

  const certs = parseApksignerCerts(certsRun.stdout);
  // apksigner exits non-zero on DOES NOT VERIFY; never trust stdout alone.
  certs.verified = certs.verified && certsRun.status === 0;
  const { rows, signerSha256 } = evaluateDappStoreApk({
    profile: args.profile,
    badging: parseBadging(badgingRun.stdout),
    certs,
    metaData: parseManifestMetaData(manifestRun.stdout),
    env,
    playSigners,
    mobileWalletAdapter,
  });
  const allRows = [
    ...toolErrors.map((detail) => row("tooling", "FAIL", detail)),
    ...rows,
  ];
  stdout(
    formatReport({
      profile: args.profile,
      apk: args.apk,
      rows: allRows,
      signerSha256,
    }),
  );
  return summarize(allRows).ok ? 0 : 1;
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  process.exitCode = main(process.argv.slice(2));
}
