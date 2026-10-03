import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  DAPP_STORE_SIGNER_ENV,
  PLAY_APP_SIGNING_SHA256,
  PLAY_UPLOAD_KEY_SHA256,
  MOBILE_WALLET_ADAPTER_MARKER,
  compareBuildToolsVersions,
  evaluateDappStoreApk,
  fingerprintsFromAssetLinks,
  formatReport,
  main,
  parseApksignerCerts,
  parseBadging,
  parseCliArgs,
  parseDexEntries,
  parseManifestMetaData,
  pickNewestBuildTools,
  pinnedSignerDrift,
  readExpoChannel,
  resolveBuildTool,
  summarize,
} from "./check-dappstore-apk.mjs";

/*
 * Fixture tool output only: no APK, no SDK and no Java are needed. Shapes
 * follow aapt2 2.20 (build-tools 37.0.0) and apksigner 37.0.0 as captured on
 * the founder's Mac on 2026-10-03.
 */

// The pinned, public Play fingerprints (#2994). The drift test below checks
// them against the committed well-known/assetlinks.*.json files.
const PLAY_APP_SIGNING = PLAY_APP_SIGNING_SHA256;
const PLAY_UPLOAD = PLAY_UPLOAD_KEY_SHA256;
const WELL_KNOWN_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../well-known");
// Obviously fake dApp Store key fingerprints.
const DAPPSTORE_SHA256 = "d5".repeat(32);
const DAPPSTORE_SHA1 = "d1".repeat(20);
const UPLOAD_SHA1 = "a1".repeat(20);

function badging({
  packageName = "co.gogocash.app",
  locales = "'--_--' 'en' 'th' 'vi'",
  nativeCode = "native-code: 'arm64-v8a'",
  debuggable = false,
  extraPermissions = [],
} = {}) {
  return [
    `package: name='${packageName}' versionCode='57' versionName='1.0.10' platformBuildVersionName='16' platformBuildVersionCode='36' compileSdkVersion='37' compileSdkVersionCodename='17'`,
    "minSdkVersion:'24'",
    "targetSdkVersion:'36'",
    "uses-permission: name='android.permission.INTERNET'",
    "uses-permission: name='android.permission.ACCESS_NETWORK_STATE'",
    "uses-permission: name='android.permission.CAMERA'",
    "uses-permission: name='android.permission.HIDE_OVERLAY_WINDOWS'",
    "uses-permission: name='android.permission.RECEIVE_BOOT_COMPLETED'",
    "uses-permission: name='com.google.android.gms.permission.AD_ID'",
    ...extraPermissions,
    "application-label:'GoGoCash'",
    "application-label-th:'GoGoCash'",
    "application: label='GoGoCash' icon='res/mipmap-mdpi-v4/ic_launcher.webp'",
    ...(debuggable ? ["application-debuggable"] : []),
    "launchable-activity: name='co.gogocash.app.MainActivity'  label='' icon=''",
    "feature-group: label=''",
    "  uses-feature: name='android.hardware.faketouch'",
    "  uses-implied-feature: name='android.hardware.faketouch' reason='default feature for all apps'",
    "supports-screens: 'small' 'normal' 'large' 'xlarge'",
    "supports-any-density: 'true'",
    ...(locales === null ? [] : [`locales: ${locales}`]),
    "densities: '160' '240' '320' '480' '640' '65534' '65535'",
    ...(nativeCode === null ? [] : [nativeCode]),
    "",
  ].join("\n");
}

/** v1/v2 shape: `Signer #N`, with the Play source stamp that must be ignored. */
function signerOutput(sha256, sha1, { verifies = true } = {}) {
  return [
    ...(verifies ? ["Verifies"] : ["DOES NOT VERIFY", "ERROR: APK Signature Scheme v2 signer #1: APK integrity check failed"]),
    "Signer #1 certificate DN: CN=GoGoCash, O=GoGoCash, C=TH",
    `Signer #1 certificate SHA-256 digest: ${sha256}`,
    `Signer #1 certificate SHA-1 digest: ${sha1}`,
    "Signer #1 certificate MD5 digest: 00112233445566778899aabbccddeeff",
    "Source Stamp Signer certificate DN: CN=Android, OU=Android, O=Google Inc., L=Mountain View, ST=California, C=US",
    "Source Stamp Signer certificate SHA-256 digest: 3257d599a49d2c961a471ca9843f59d341a405884583fc087df4237b733bbd6d",
    "Source Stamp Signer certificate SHA-1 digest: b1af3a0bf998aeede1a8716a539e5a59da1d86d6",
    "",
  ].join("\n");
}

// Verbatim `apksigner verify -v --print-certs` (build-tools 37.0.0) for a
// v3-only APK: an emulator skin overlay in the SDK, signed with the public
// AOSP test key. Newer apksigner labels v3 signers "V3.0 Signer:", not
// "Signer #1", and a run without -v prints no "Verifies" line at all.
const V3_ONLY_OUTPUT = `Verifies
Verified using v1 scheme (JAR signing): false
Verified using v2 scheme (APK Signature Scheme v2): false
Verified using v3 scheme (APK Signature Scheme v3): true
Verified using v3.1 scheme (APK Signature Scheme v3.1): false
Verified using v3.2 scheme (APK Signature Scheme v3.2): false
Verified using v4 scheme (APK Signature Scheme v4): false
Verified for SourceStamp: true
Number of signers: 1
V3.0 Signer: certificate DN: CN=Android, OU=Android, O=Google Inc., L=Mountain View, ST=California, C=US
V3.0 Signer: certificate SHA-256 digest: e116fd40d2ae76931d17f3b0d5caa3e0952ff0138a687de0c44fc3aad2118793
V3.0 Signer: certificate SHA-1 digest: 74b107c430d1efc89848c2a6a4d0b0394bd13b5c
V3.0 Signer: certificate MD5 digest: f03519c0d032bf34264cc50a09c83f7e
V3.0 Signer: key algorithm: RSA
V3.0 Signer: key size (bits): 2048
V3.0 Signer: public key SHA-256 digest: 905aeeb42f6e723cfcbb0a8b91c351556ea5c4edc8407a26148a4a946783f1cb
V3.0 Signer: public key SHA-1 digest: 0e3cd115ed926e226ddf168f3060c45bd38536cc
V3.0 Signer: public key MD5 digest: 296bcb04b875ab6e23b5ae97957314ef
Source Stamp Signer: certificate DN: CN=Android, OU=Android, O=Google Inc., L=Mountain View, ST=California, C=US
Source Stamp Signer: certificate SHA-256 digest: 3257d599a49d2c961a471ca9843f59d341a405884583fc087df4237b733bbd6d
Source Stamp Signer: certificate SHA-1 digest: b1af3a0bf998aeede1a8716a539e5a59da1d86d6
Source Stamp Signer: certificate MD5 digest: 577b8a9fbc7e308321aec6411169d2fb
Source Stamp Signer: key algorithm: RSA
Source Stamp Signer: key size (bits): 4096
Source Stamp Signer: public key SHA-256 digest: 4c53c1d28f2ecceadcb1351603f0b702615b3454b6e30070de759359f241b802
Source Stamp Signer: public key SHA-1 digest: 188b067a9ee881bde55dabe0f8f7ecb320b1a091
Source Stamp Signer: public key MD5 digest: 965afac83f033aa037a54482eb6922d5
Source Stamp Timestamp: 1763602052
`;

/*
 * aapt2 compiles a meta-data android:value of "true" or "0" to a typed value
 * and prints it bare (`...=true`, like extractNativeLibs/hasCode in real
 * output); a string such as NEVER prints quoted with a Raw part. Pass a
 * boolean or number for the typed form, a string for the quoted form.
 */
function manifestXml({
  channel = "dappstore-devnet",
  checkOnLaunch = "NEVER",
  enabled = true,
  extraMeta = [],
} = {}) {
  const meta = (name, value) => [
    "      E: meta-data (line=60)",
    `        A: http://schemas.android.com/apk/res/android:name(0x01010003)="${name}" (Raw: "${name}")`,
    typeof value === "string"
      ? `        A: http://schemas.android.com/apk/res/android:value(0x01010024)="${value}" (Raw: "${value}")`
      : `        A: http://schemas.android.com/apk/res/android:value(0x01010024)=${value}`,
  ];
  const headers = channel === null ? null : `{"expo-channel-name":"${channel}"}`;
  return [
    "N: android=http://schemas.android.com/apk/res/android (line=2)",
    "  E: manifest (line=2)",
    "    A: http://schemas.android.com/apk/res/android:versionCode(0x0101021b)=57",
    '    A: package="co.gogocash.app" (Raw: "co.gogocash.app")',
    "      E: application (line=40)",
    '        A: http://schemas.android.com/apk/res/android:label(0x01010001)="GoGoCash" (Raw: "GoGoCash")',
    ...meta("expo.modules.updates.ENABLED", enabled),
    ...meta("expo.modules.updates.EXPO_UPDATES_CHECK_ON_LAUNCH", checkOnLaunch),
    ...meta("expo.modules.updates.EXPO_UPDATES_LAUNCH_WAIT_MS", 0),
    ...(headers === null
      ? []
      : meta("expo.modules.updates.UPDATES_CONFIGURATION_REQUEST_HEADERS_KEY", headers)),
    "      E: meta-data (line=70)",
    '        A: http://schemas.android.com/apk/res/android:name(0x01010003)="com.google.android.gms.version" (Raw: "com.google.android.gms.version")',
    "        A: http://schemas.android.com/apk/res/android:value(0x01010024)=@0x7f0b0003",
    ...extraMeta,
    "",
  ].join("\n");
}

function evaluate({
  profile = "dappstore-devnet",
  badgingText = badging(),
  certsText = signerOutput(PLAY_UPLOAD, UPLOAD_SHA1),
  manifestText = manifestXml(),
  env = {},
  mobileWalletAdapter = { linked: false, usedByJs: false },
} = {}) {
  return evaluateDappStoreApk({
    profile,
    badging: parseBadging(badgingText),
    certs: parseApksignerCerts(certsText),
    metaData: parseManifestMetaData(manifestText),
    env,
    mobileWalletAdapter,
  });
}

const resultOf = (rows, check) => rows.find((r) => r.check === check)?.result;

// ---- pinned Play signers ----------------------------------------------------

const assetLinks = (...fingerprints) => [
  {
    relation: ["delegate_permission/common.handle_all_urls"],
    target: {
      namespace: "android_app",
      package_name: "co.gogocash.app",
      sha256_cert_fingerprints: fingerprints.map((f) => f.toUpperCase().match(/../g).join(":")),
    },
  },
];

test("pinned signers > two distinct SHA-256 values that the committed assetlinks files still publish", () => {
  assert.match(PLAY_APP_SIGNING, /^[0-9a-f]{64}$/);
  assert.match(PLAY_UPLOAD, /^[0-9a-f]{64}$/);
  assert.notEqual(PLAY_APP_SIGNING, PLAY_UPLOAD);
  const read = (name) => JSON.parse(fs.readFileSync(path.join(WELL_KNOWN_DIR, name), "utf8"));
  assert.deepEqual(
    pinnedSignerDrift({
      production: read("assetlinks.production.json"),
      staging: read("assetlinks.staging.json"),
    }),
    [],
  );
});

test("pinned signers > publishing the dApp Store key in both assetlinks files changes no verdict", () => {
  // The founder may add the dApp Store SHA-256 to staging only, or to both
  // files (runbook 1.5). The pins must still hold and every lane still pass.
  for (const files of [
    { production: assetLinks(PLAY_APP_SIGNING), staging: assetLinks(PLAY_APP_SIGNING, PLAY_UPLOAD, DAPPSTORE_SHA256) },
    { production: assetLinks(PLAY_APP_SIGNING, DAPPSTORE_SHA256), staging: assetLinks(PLAY_APP_SIGNING, PLAY_UPLOAD, DAPPSTORE_SHA256) },
  ]) {
    assert.deepEqual(pinnedSignerDrift(files), []);
  }
  const env = { [DAPP_STORE_SIGNER_ENV]: DAPPSTORE_SHA256 };
  for (const profile of ["production-dappstore", "dappstore-pilot"]) {
    const { rows } = evaluate({
      profile,
      certsText: signerOutput(DAPPSTORE_SHA256, DAPPSTORE_SHA1),
      manifestText: manifestXml({ channel: profile }),
      env,
    });
    assert.equal(summarize(rows).ok, true, JSON.stringify(rows, null, 2));
  }
  assert.equal(summarize(evaluate().rows).ok, true);
});

test("pinnedSignerDrift > flags a missing or misplaced Play key", () => {
  assert.deepEqual(
    pinnedSignerDrift({ production: assetLinks(PLAY_UPLOAD), staging: assetLinks(PLAY_APP_SIGNING) }),
    [
      "assetlinks.production.json does not list PLAY_APP_SIGNING_SHA256",
      "assetlinks.production.json lists PLAY_UPLOAD_KEY_SHA256",
      "assetlinks.staging.json does not list PLAY_UPLOAD_KEY_SHA256",
    ],
  );
  assert.equal(pinnedSignerDrift({ production: [], staging: {} }).length, 2);
});

test("fingerprintsFromAssetLinks > keeps only co.gogocash.app SHA-256 entries", () => {
  const fingerprints = fingerprintsFromAssetLinks([
    {
      relation: ["delegate_permission/common.handle_all_urls"],
      target: {
        namespace: "android_app",
        package_name: "co.gogocash.app",
        sha256_cert_fingerprints: ["AB:".repeat(31) + "AB", "not-a-fingerprint"],
      },
    },
    {
      target: {
        namespace: "android_app",
        package_name: "com.example.other",
        sha256_cert_fingerprints: ["CD:".repeat(31) + "CD"],
      },
    },
  ]);
  assert.deepEqual(fingerprints, ["ab".repeat(32)]);
});

// ---- parsers ----------------------------------------------------------------

test("parseBadging > reads package, version, locales, ABI and permissions", () => {
  const parsed = parseBadging(badging());
  assert.equal(parsed.packageName, "co.gogocash.app");
  assert.equal(parsed.versionCode, "57");
  assert.equal(parsed.versionName, "1.0.10");
  assert.equal(parsed.debuggable, false);
  assert.deepEqual(parsed.locales, ["--_--", "en", "th", "vi"]);
  assert.deepEqual(parsed.abis, ["arm64-v8a"]);
  assert.ok(parsed.permissions.includes("android.permission.INTERNET"));
});

test("parseBadging > debuggable, sdk-23 permissions and alt-native-code are all seen", () => {
  const parsed = parseBadging(
    badging({
      debuggable: true,
      nativeCode: "native-code: 'arm64-v8a'\nalt-native-code: 'armeabi-v7a'",
      extraPermissions: ["uses-permission-sdk-23: name='android.permission.PACKAGE_USAGE_STATS'"],
    }),
  );
  assert.equal(parsed.debuggable, true);
  assert.deepEqual(parsed.abis, ["arm64-v8a", "armeabi-v7a"]);
  assert.ok(parsed.permissions.includes("android.permission.PACKAGE_USAGE_STATS"));
});

test("parseBadging > a missing locales or native-code line is null, not empty", () => {
  const parsed = parseBadging(badging({ locales: null, nativeCode: null }));
  assert.equal(parsed.locales, null);
  assert.equal(parsed.abis, null);
});

test("parseApksignerCerts > Signer #N form; the source stamp is ignored", () => {
  const certs = parseApksignerCerts(signerOutput(PLAY_UPLOAD, UPLOAD_SHA1));
  assert.equal(certs.verified, true);
  assert.deepEqual(certs.sha256, [PLAY_UPLOAD]);
  assert.deepEqual(certs.sha1, [UPLOAD_SHA1]);
});

test("parseApksignerCerts > V3.0 Signer form from apksigner 37; public-key digests are not certs", () => {
  const certs = parseApksignerCerts(V3_ONLY_OUTPUT);
  assert.equal(certs.verified, true);
  assert.equal(certs.declaredSigners, 1);
  assert.deepEqual(certs.schemes, ["v3"]);
  assert.deepEqual(certs.sha256, ["e116fd40d2ae76931d17f3b0d5caa3e0952ff0138a687de0c44fc3aad2118793"]);
  assert.deepEqual(certs.sha1, ["74b107c430d1efc89848c2a6a4d0b0394bd13b5c"]);
});

test("parseApksignerCerts > a run without -v has no Verifies line and is not trusted", () => {
  const withoutVerbose = V3_ONLY_OUTPUT.split("\n").filter((line) => !/^(Verif|Number of signers)/.test(line)).join("\n");
  assert.equal(parseApksignerCerts(withoutVerbose).verified, false);
});

test("single signer > apksigner declaring two signers fails even with one distinct digest", () => {
  const { rows } = evaluate({ certsText: `Number of signers: 2\n${signerOutput(PLAY_UPLOAD, UPLOAD_SHA1)}` });
  assert.equal(resultOf(rows, "single signer"), "FAIL");
});

test("parseApksignerCerts > the same cert in two schemes is one signer; two certs are two", () => {
  const same = `${signerOutput(DAPPSTORE_SHA256, DAPPSTORE_SHA1)}V3.0 Signer: certificate SHA-256 digest: ${DAPPSTORE_SHA256}\n`;
  assert.equal(parseApksignerCerts(same).sha256.length, 1);
  const two = `${signerOutput(DAPPSTORE_SHA256, DAPPSTORE_SHA1)}Signer #2 certificate SHA-256 digest: ${PLAY_UPLOAD}\n`;
  assert.equal(parseApksignerCerts(two).sha256.length, 2);
});

test("parseApksignerCerts > DOES NOT VERIFY is not verified, and a stamp alone yields no signer", () => {
  assert.equal(parseApksignerCerts(signerOutput(PLAY_UPLOAD, UPLOAD_SHA1, { verifies: false })).verified, false);
  const stampOnly = parseApksignerCerts(
    "Verifies\nSource Stamp Signer: certificate SHA-256 digest: 3257d599a49d2c961a471ca9843f59d341a405884583fc087df4237b733bbd6d\n",
  );
  assert.deepEqual(stampOnly.sha256, []);
});

test("parseManifestMetaData + readExpoChannel > JSON value with quotes, and a resource-reference value", () => {
  const metaData = parseManifestMetaData(manifestXml());
  assert.deepEqual(metaData.get("expo.modules.updates.EXPO_UPDATES_CHECK_ON_LAUNCH"), ["NEVER"]);
  assert.deepEqual(metaData.get("com.google.android.gms.version"), ["@0x7f0b0003"]);
  assert.deepEqual(readExpoChannel(metaData), { state: "ok", value: "dappstore-devnet" });
});

test("parseManifestMetaData > typed booleans and integers print bare; a quoted string form also parses", () => {
  // Real aapt2 37 output for ENABLED is `...:value(0x01010024)=true`, no Raw part.
  const bare = parseManifestMetaData(manifestXml());
  assert.deepEqual(bare.get("expo.modules.updates.ENABLED"), ["true"]);
  assert.deepEqual(bare.get("expo.modules.updates.EXPO_UPDATES_LAUNCH_WAIT_MS"), ["0"]);
  assert.match(manifestXml(), /:value\(0x01010024\)=true$/m);
  assert.equal(resultOf(evaluate().rows, "expo-updates enabled"), "PASS");
  // A string-typed value (an older toolchain, or an explicit string resource).
  const quoted = manifestXml({ enabled: "true" });
  assert.deepEqual(parseManifestMetaData(quoted).get("expo.modules.updates.ENABLED"), ["true"]);
  assert.equal(resultOf(evaluate({ manifestText: quoted }).rows, "expo-updates enabled"), "PASS");
  assert.equal(
    resultOf(evaluate({ manifestText: manifestXml({ enabled: false }) }).rows, "expo-updates enabled"),
    "FAIL",
  );
});

test("readExpoChannel > missing, duplicated with different values, and escaped quotes", () => {
  assert.equal(readExpoChannel(parseManifestMetaData(manifestXml({ channel: null }))).state, "missing");
  const duplicated = manifestXml({
    extraMeta: [
      "      E: meta-data (line=80)",
      '        A: http://schemas.android.com/apk/res/android:name(0x01010003)="expo.modules.updates.UPDATES_CONFIGURATION_REQUEST_HEADERS_KEY" (Raw: "expo.modules.updates.UPDATES_CONFIGURATION_REQUEST_HEADERS_KEY")',
      '        A: http://schemas.android.com/apk/res/android:value(0x01010024)="{"expo-channel-name":"production"}" (Raw: "{"expo-channel-name":"production"}")',
    ],
  });
  assert.equal(readExpoChannel(parseManifestMetaData(duplicated)).state, "ambiguous");
  const escaped = new Map([
    ["expo.modules.updates.UPDATES_CONFIGURATION_REQUEST_HEADERS_KEY", ['{\\"expo-channel-name\\":\\"dappstore-devnet\\"}']],
  ]);
  assert.deepEqual(readExpoChannel(escaped), { state: "ok", value: "dappstore-devnet" });
});

// ---- verdicts ---------------------------------------------------------------

test("dappstore-devnet > an upload-key-signed, filtered, channel-baked APK passes", () => {
  const { rows, signerSha256 } = evaluate();
  assert.equal(signerSha256, PLAY_UPLOAD);
  const summary = summarize(rows);
  assert.equal(summary.ok, true, JSON.stringify(rows, null, 2));
  assert.equal(summary.fail, 0);
  // Optional Play env fingerprints are reported, not silently dropped.
  assert.equal(summary.skipped, 2);
  assert.equal(resultOf(rows, "signer = Play upload key (EAS-managed)"), "PASS");
  assert.equal(resultOf(rows, "update channel = dappstore-devnet"), "PASS");
});

test("dappstore-devnet > a Play-App-Signing-signed APK fails both signer rows", () => {
  const { rows } = evaluate({ certsText: signerOutput(PLAY_APP_SIGNING, UPLOAD_SHA1) });
  assert.equal(resultOf(rows, "signer = Play upload key (EAS-managed)"), "FAIL");
  assert.equal(resultOf(rows, "signer is not the Play App Signing key"), "FAIL");
});

test("production-dappstore > dApp Store key, matching env, own channel: passes", () => {
  const { rows } = evaluate({
    profile: "production-dappstore",
    certsText: signerOutput(DAPPSTORE_SHA256, DAPPSTORE_SHA1),
    manifestText: manifestXml({ channel: "production-dappstore" }),
    env: {
      [DAPP_STORE_SIGNER_ENV]: DAPPSTORE_SHA256.toUpperCase().match(/../g).join(":"),
      ANDROID_APP_SIGNING_CERT_SHA256: PLAY_APP_SIGNING,
      ANDROID_APP_SIGNING_CERT_SHA1: "8b".repeat(20),
    },
  });
  assert.equal(summarize(rows).ok, true, JSON.stringify(rows, null, 2));
  assert.equal(summarize(rows).skipped, 0);
  assert.equal(resultOf(rows, "signer is not the Play upload key"), "PASS");
});

test("production-dappstore > fails closed when the expected env is unset or malformed, and never echoes it", () => {
  const unset = evaluate({
    profile: "production-dappstore",
    certsText: signerOutput(DAPPSTORE_SHA256, DAPPSTORE_SHA1),
    manifestText: manifestXml({ channel: "production-dappstore" }),
  });
  assert.equal(resultOf(unset.rows, `signer = ${DAPP_STORE_SIGNER_ENV}`), "FAIL");

  const sentinel = "SENTINEL-value-must-not-print";
  const malformed = evaluate({
    profile: "production-dappstore",
    certsText: signerOutput(DAPPSTORE_SHA256, DAPPSTORE_SHA1),
    manifestText: manifestXml({ channel: "production-dappstore" }),
    env: { [DAPP_STORE_SIGNER_ENV]: sentinel, ANDROID_APP_SIGNING_CERT_SHA1: sentinel },
  });
  assert.equal(resultOf(malformed.rows, `signer = ${DAPP_STORE_SIGNER_ENV}`), "FAIL");
  assert.equal(resultOf(malformed.rows, "signer is not ANDROID_APP_SIGNING_CERT_SHA1"), "FAIL");
  const report = formatReport({ profile: "production-dappstore", apk: "a.apk", ...malformed });
  assert.ok(!report.includes(sentinel));
});

test("production-dappstore > a different expected key, the upload key, or a Play env match all fail", () => {
  const other = "e7".repeat(32);
  const mismatch = evaluate({
    profile: "production-dappstore",
    certsText: signerOutput(other, DAPPSTORE_SHA1),
    manifestText: manifestXml({ channel: "production-dappstore" }),
    env: { [DAPP_STORE_SIGNER_ENV]: DAPPSTORE_SHA256 },
  });
  assert.equal(resultOf(mismatch.rows, `signer = ${DAPP_STORE_SIGNER_ENV}`), "FAIL");
  // The env value is a valid fingerprint that differs from the signer: the
  // report names the variable and prints only the APK's own signer.
  const report = formatReport({ profile: "production-dappstore", apk: "a.apk", ...mismatch });
  assert.ok(!report.toLowerCase().replaceAll(":", "").includes(DAPPSTORE_SHA256));

  const uploadSigned = evaluate({
    profile: "production-dappstore",
    certsText: signerOutput(PLAY_UPLOAD, UPLOAD_SHA1),
    manifestText: manifestXml({ channel: "production-dappstore" }),
    env: { [DAPP_STORE_SIGNER_ENV]: PLAY_UPLOAD },
  });
  assert.equal(resultOf(uploadSigned.rows, "signer is not the Play upload key"), "FAIL");

  const playEnv = evaluate({
    profile: "dappstore-pilot",
    certsText: signerOutput(DAPPSTORE_SHA256, DAPPSTORE_SHA1),
    manifestText: manifestXml({ channel: "dappstore-pilot" }),
    env: {
      [DAPP_STORE_SIGNER_ENV]: DAPPSTORE_SHA256,
      ANDROID_APP_SIGNING_CERT_SHA256: DAPPSTORE_SHA256,
      ANDROID_APP_SIGNING_CERT_SHA1: DAPPSTORE_SHA1,
    },
  });
  assert.equal(resultOf(playEnv.rows, "signer is not ANDROID_APP_SIGNING_CERT_SHA256"), "FAIL");
  assert.equal(resultOf(playEnv.rows, "signer is not ANDROID_APP_SIGNING_CERT_SHA1"), "FAIL");
});

test("two signers fail even when the first is the expected key", () => {
  const { rows } = evaluate({
    certsText: `${signerOutput(PLAY_UPLOAD, UPLOAD_SHA1)}Signer #2 certificate SHA-256 digest: ${PLAY_APP_SIGNING}\n`,
  });
  assert.equal(resultOf(rows, "single signer"), "FAIL");
  assert.equal(resultOf(rows, "signer = Play upload key (EAS-managed)"), "FAIL");
});

test("locales > region variants of en/th/vi pass; any other language fails and is listed", () => {
  const regional = evaluate({ badgingText: badging({ locales: "'--_--' 'en' 'en-GB' 'th' 'th-TH' 'vi'" }) });
  assert.equal(resultOf(regional.rows, "locales en/th/vi only"), "PASS");
  const leaked = evaluate({ badgingText: badging({ locales: "'--_--' 'en' 'fr' 'th' 'vi' 'zh-TW'" }) });
  const localeRow = leaked.rows.find((r) => r.check === "locales en/th/vi only");
  assert.equal(localeRow.result, "FAIL");
  assert.match(localeRow.detail, /fr zh-TW/);
  const missing = evaluate({ badgingText: badging({ locales: null }) });
  assert.equal(resultOf(missing.rows, "locales en/th/vi only"), "FAIL");
});

test("ABI > armeabi-v7a alongside arm64-v8a fails, and so does no native code", () => {
  const twoAbis = evaluate({ badgingText: badging({ nativeCode: "native-code: 'arm64-v8a' 'armeabi-v7a'" }) });
  assert.equal(resultOf(twoAbis.rows, "ABI arm64-v8a only"), "FAIL");
  const none = evaluate({ badgingText: badging({ nativeCode: null }) });
  assert.equal(resultOf(none.rows, "ABI arm64-v8a only"), "FAIL");
});

test("permissions > install, usage-stats and every Seed Vault permission fail", () => {
  const { rows } = evaluate({
    badgingText: badging({
      extraPermissions: [
        "uses-permission: name='android.permission.REQUEST_INSTALL_PACKAGES'",
        "uses-permission: name='android.permission.INSTALL_PACKAGES'",
        "uses-permission-sdk-23: name='android.permission.PACKAGE_USAGE_STATS'",
        "uses-permission: name='com.solanamobile.seedvault.ACCESS_SEED_VAULT'",
        "uses-permission: name='com.solanamobile.seedvault.ACCESS_SEED_VAULT_PRIVILEGED'",
      ],
    }),
  });
  const permissionRow = rows.find((r) => r.check === "forbidden permissions absent");
  assert.equal(permissionRow.result, "FAIL");
  for (const name of [
    "REQUEST_INSTALL_PACKAGES",
    "android.permission.INSTALL_PACKAGES",
    "PACKAGE_USAGE_STATS",
    "ACCESS_SEED_VAULT",
    "ACCESS_SEED_VAULT_PRIVILEGED",
  ]) {
    assert.ok(permissionRow.detail.includes(name), name);
  }
});

test("debuggable, wrong package, unverified signature: each fails its row", () => {
  assert.equal(resultOf(evaluate({ badgingText: badging({ debuggable: true }) }).rows, "not debuggable"), "FAIL");
  assert.equal(resultOf(evaluate({ badgingText: badging({ packageName: "co.gogocash.app.dev" }) }).rows, "package"), "FAIL");
  assert.equal(
    resultOf(evaluate({ certsText: signerOutput(PLAY_UPLOAD, UPLOAD_SHA1, { verifies: false }) }).rows, "signature verifies"),
    "FAIL",
  );
});

test("expo-updates > wrong channel, ON_LOAD check and disabled updates each fail", () => {
  const wrongLane = evaluate({ manifestText: manifestXml({ channel: "staging" }) });
  assert.equal(resultOf(wrongLane.rows, "update channel = dappstore-devnet"), "FAIL");
  // A devnet APK checked as the store lane fails on its channel.
  const crossed = evaluate({
    profile: "production-dappstore",
    certsText: signerOutput(DAPPSTORE_SHA256, DAPPSTORE_SHA1),
    env: { [DAPP_STORE_SIGNER_ENV]: DAPPSTORE_SHA256 },
  });
  assert.equal(resultOf(crossed.rows, "update channel = production-dappstore"), "FAIL");
  assert.equal(
    resultOf(evaluate({ manifestText: manifestXml({ checkOnLaunch: "ALWAYS" }) }).rows, "OTA check on launch = NEVER"),
    "FAIL",
  );
  assert.equal(
    resultOf(evaluate({ manifestText: manifestXml({ enabled: false }) }).rows, "expo-updates enabled"),
    "FAIL",
  );
});

test("evaluateDappStoreApk > an unknown profile throws", () => {
  assert.throws(() => evaluate({ profile: "production" }), /unknown profile/);
});

test("formatReport > markdown table with an overall verdict and escaped pipes", () => {
  const report = formatReport({
    profile: "dappstore-devnet",
    apk: "a.apk",
    rows: [
      { check: "x", result: "PASS", detail: "a|b" },
      { check: "y", result: "SKIPPED", detail: "n/a" },
    ],
    signerSha256: "ab".repeat(32),
  });
  assert.match(report, /^\| Check \| Result \| Detail \|$/m);
  assert.match(report, /\| x \| PASS \| a\\\|b \|/);
  assert.match(report, /APK signer SHA-256 \(public certificate data\): AB:AB:/);
  assert.match(report, /Overall: PASS \(1 PASS, 0 FAIL, 1 SKIPPED\)/);
});

// ---- CLI and tool resolution ----------------------------------------------

test("parseCliArgs > flags, help, and refusals that never echo a value", () => {
  assert.deepEqual(parseCliArgs(["--apk", "a.apk", "--profile", "dappstore-devnet"]), {
    apk: "a.apk",
    profile: "dappstore-devnet",
    help: false,
  });
  assert.equal(parseCliArgs(["--help"]).help, true);
  assert.throws(() => parseCliArgs(["--profile", "dappstore-devnet"]), /--apk <path> is required/);
  assert.throws(() => parseCliArgs(["--apk", "a.apk"]), /--profile <name> is required/);
  assert.throws(() => parseCliArgs(["--apk", "a.apk", "--profile", "production"]), /--profile must be one of/);
  assert.throws(() => parseCliArgs(["--apk", "--profile"]), /--apk needs a value/);
  try {
    parseCliArgs(["--expected=SECRET-LOOKING-VALUE"]);
    assert.fail("should throw");
  } catch (error) {
    assert.match(error.message, /--expected=\.\.\. is not a recognised option/);
    assert.ok(!error.message.includes("SECRET-LOOKING-VALUE"));
  }
  assert.throws(() => parseCliArgs(["a.apk"]), /unexpected argument/);
});

test("pickNewestBuildTools > numeric, not lexicographic; a release beats its rc", () => {
  assert.equal(pickNewestBuildTools(["9.0.0", "10.0.0", "36.1.0", "37.0.0-rc1", "37.0.0", "notes"]), "37.0.0");
  assert.equal(pickNewestBuildTools(["37.0.0-rc1", "36.0.0"]), "37.0.0-rc1");
  assert.equal(pickNewestBuildTools([]), null);
  assert.ok(compareBuildToolsVersions("10.0.0", "9.0.0") > 0);
});

test("resolveBuildTool > ANDROID_HOME first, newest version that has the tool, then ~/Library/Android/sdk", () => {
  const tree = new Set([
    "/sdk-a/build-tools",
    "/sdk-a/build-tools/36.0.0/aapt2",
    "/sdk-a/build-tools/37.0.0/apksigner",
    "/home/Library/Android/sdk/build-tools",
    "/home/Library/Android/sdk/build-tools/37.0.0/aapt2",
  ]);
  const deps = (env) => ({
    env,
    homedir: "/home",
    existsSync: (p) => tree.has(p),
    readdirSync: (p) =>
      [...new Set([...tree].filter((e) => e.startsWith(`${p}/`)).map((e) => e.slice(p.length + 1).split("/")[0]))],
  });
  assert.equal(resolveBuildTool("aapt2", deps({ ANDROID_HOME: "/sdk-a" })), "/sdk-a/build-tools/36.0.0/aapt2");
  assert.equal(resolveBuildTool("apksigner", deps({ ANDROID_HOME: "/sdk-a" })), "/sdk-a/build-tools/37.0.0/apksigner");
  assert.equal(resolveBuildTool("aapt2", deps({})), "/home/Library/Android/sdk/build-tools/37.0.0/aapt2");
  assert.equal(resolveBuildTool("zipalign", deps({})), null);
});

function fakeDeps({ env = {}, outputs = {}, calls = [] } = {}) {
  let stdout = "";
  let stderr = "";
  return {
    deps: {
      env,
      resolveTool: (tool) => `/bt/${tool}`,
      apkExists: () => true,
      run: (command, args, childEnv) => {
        calls.push({ command, args, childEnv });
        const key =
          path.basename(command) === "unzip"
            ? `unzip ${args[0]}${args[2] ? ` ${args[2]}` : ""}`
            : `${path.basename(command)} ${args[1]}`;
        return outputs[key] ?? { status: 0, stdout: "", stderr: "" };
      },
      stdout: (text) => {
        stdout += text;
      },
      stderr: (text) => {
        stderr += text;
      },
    },
    out: () => stdout,
    err: () => stderr,
  };
}

const GOOD_DEVNET_OUTPUTS = {
  "aapt2 badging": { status: 0, stdout: badging(), stderr: "" },
  "aapt2 xmltree": { status: 0, stdout: manifestXml(), stderr: "" },
  "apksigner -v": { status: 0, stdout: signerOutput(PLAY_UPLOAD, UPLOAD_SHA1), stderr: "" },
  "unzip -Z1": {
    status: 0,
    stdout: "AndroidManifest.xml\nclasses.dex\nclasses2.dex\nassets/index.android.bundle\n",
    stderr: "",
  },
  "unzip -p classes.dex": { status: 0, stdout: "dex\n035 Lco/gogocash/app/MainActivity;", stderr: "" },
  "unzip -p classes2.dex": { status: 0, stdout: "dex\n035 Lexpo/modules/updates/UpdatesModule;", stderr: "" },
  // A Hermes bundle from a build whose JS never touches the module.
  "unzip -p assets/index.android.bundle": { status: 0, stdout: "\u00c6\u001f\u00bc\u0003 PlatformConstants ExpoUpdates", stderr: "" },
};

test("main > exit 0 on a good devnet APK; JAVA_HOME/bin leads PATH for the tools", () => {
  const calls = [];
  const fake = fakeDeps({
    env: { JAVA_HOME: "/jdk17", PATH: "/usr/bin" },
    outputs: GOOD_DEVNET_OUTPUTS,
    calls,
  });
  assert.equal(main(["--apk", "a.apk", "--profile", "dappstore-devnet"], fake.deps), 0);
  assert.match(fake.out(), /Overall: PASS/);
  // aapt2 twice, apksigner, then unzip: the listing, each classes*.dex and the JS bundle.
  assert.equal(calls.length, 7);
  for (const call of calls) {
    assert.equal(call.childEnv.PATH.split(path.delimiter)[0], "/jdk17/bin");
  }
  assert.deepEqual(calls[2].args, ["verify", "-v", "--print-certs", "a.apk"]);
});

test("main > a non-zero apksigner exit fails verification even if stdout says Verifies", () => {
  const fake = fakeDeps({
    outputs: {
      ...GOOD_DEVNET_OUTPUTS,
      "apksigner -v": { status: 1, stdout: signerOutput(PLAY_UPLOAD, UPLOAD_SHA1), stderr: "" },
    },
  });
  assert.equal(main(["--apk", "a.apk", "--profile", "dappstore-devnet"], fake.deps), 1);
  assert.match(fake.out(), /\| signature verifies \| FAIL \|/);
});

test("main > exit 1 with a tooling row when apksigner cannot run", () => {
  const fake = fakeDeps({
    outputs: {
      ...GOOD_DEVNET_OUTPUTS,
      "apksigner -v": { status: 1, stdout: "", stderr: "Unable to locate a Java Runtime.\nmore" },
    },
  });
  assert.equal(main(["--apk", "a.apk", "--profile", "dappstore-devnet"], fake.deps), 1);
  assert.match(fake.out(), /\| tooling \| FAIL \| apksigner failed: Unable to locate a Java Runtime\./);
  assert.match(fake.out(), /Overall: FAIL/);
});

test("main > exit 2 on usage errors, a missing APK, or missing build-tools", () => {
  assert.equal(main(["--apk", "a.apk"], fakeDeps().deps), 2);
  const missingApk = fakeDeps();
  missingApk.deps.apkExists = () => false;
  assert.equal(main(["--apk", "a.apk", "--profile", "dappstore-devnet"], missingApk.deps), 2);
  const noTools = fakeDeps();
  noTools.deps.resolveTool = () => null;
  assert.equal(main(["--apk", "a.apk", "--profile", "dappstore-devnet"], noTools.deps), 2);
});

test("main > production-dappstore output never contains an environment value", () => {
  const sentinel = "SENTINEL-not-a-fingerprint-0042";
  const fake = fakeDeps({
    env: { [DAPP_STORE_SIGNER_ENV]: sentinel, ANDROID_APP_SIGNING_CERT_SHA256: sentinel },
    outputs: {
      "aapt2 badging": { status: 0, stdout: badging(), stderr: "" },
      "aapt2 xmltree": { status: 0, stdout: manifestXml({ channel: "production-dappstore" }), stderr: "" },
      "apksigner -v": { status: 0, stdout: signerOutput(DAPPSTORE_SHA256, DAPPSTORE_SHA1), stderr: "" },
    },
  });
  assert.equal(main(["--apk", "a.apk", "--profile", "production-dappstore"], fake.deps), 1);
  assert.ok(!fake.out().includes(sentinel));
  assert.ok(!fake.err().includes(sentinel));
  assert.match(fake.out(), new RegExp(`${DAPP_STORE_SIGNER_ENV} is not a SHA-256 fingerprint`));
});

// ---- Mobile Wallet Adapter linkage (#3125) ------------------------------------

test("parseDexEntries > keeps classes*.dex only, never the JS bundle or nested dex", () => {
  assert.deepEqual(
    parseDexEntries("AndroidManifest.xml\nclasses.dex\nclasses2.dex\r\nclasses10.dex\nassets/index.android.bundle\nlib/x/classes3.dex\n"),
    ["classes.dex", "classes2.dex", "classes10.dex"],
  );
  assert.deepEqual(parseDexEntries(""), []);
});

const MWA = "Mobile Wallet Adapter module";
const BUNDLE = "assets/index.android.bundle";
const prodDappstore = (mobileWalletAdapter) =>
  evaluate({
    profile: "production-dappstore",
    certsText: signerOutput(DAPPSTORE_SHA256, DAPPSTORE_SHA1),
    manifestText: manifestXml({ channel: "production-dappstore" }),
    env: { [DAPP_STORE_SIGNER_ENV]: DAPPSTORE_SHA256 },
    mobileWalletAdapter,
  }).rows.find((r) => r.check === MWA);
const pilot = (mobileWalletAdapter) =>
  evaluate({
    profile: "dappstore-pilot",
    certsText: signerOutput(DAPPSTORE_SHA256, DAPPSTORE_SHA1),
    manifestText: manifestXml({ channel: "dappstore-pilot" }),
    env: { [DAPP_STORE_SIGNER_ENV]: DAPPSTORE_SHA256 },
    mobileWalletAdapter,
  }).rows.find((r) => r.check === MWA);
const devnet = (mobileWalletAdapter) => evaluate({ mobileWalletAdapter }).rows.find((r) => r.check === MWA);

test("Mobile Wallet Adapter > production-dappstore never carries it, whatever the JS bundle says", () => {
  for (const usedByJs of [true, false, undefined]) {
    const linked = prodDappstore({ linked: true, usedByJs });
    assert.equal(linked.result, "FAIL");
    assert.match(linked.detail, /react-native\.config\.js/);
    assert.equal(prodDappstore({ linked: false, usedByJs }).result, "PASS");
  }
});

test("Mobile Wallet Adapter > dappstore-devnet and dappstore-pilot link it exactly when the APK's JS bundle uses it", () => {
  const verdicts = [
    { linked: true, usedByJs: true, result: "PASS", detail: "linked (the JS bundle uses it)" },
    { linked: false, usedByJs: false, result: "PASS", detail: "not linked (this build's JS does not use it)" },
    {
      linked: false,
      usedByJs: true,
      result: "FAIL",
      detail: "the JS uses it but the native module is not linked: add the profile to apps/app/react-native.config.js (#3125)",
    },
    { linked: true, usedByJs: false, result: "FAIL", detail: "linked but this build's JS never uses it" },
  ];
  for (const [profile, laneRow] of [["dappstore-devnet", devnet], ["dappstore-pilot", pilot]]) {
    for (const { linked, usedByJs, result, detail } of verdicts) {
      assert.deepEqual(laneRow({ linked, usedByJs }), { check: MWA, result, detail }, `${profile} linked=${linked} usedByJs=${usedByJs}`);
    }
  }
});

test("Mobile Wallet Adapter > an unreadable APK or an unread bundle fails closed; no inspection is SKIPPED", () => {
  const unreadable = devnet({ linked: null, error: "unzip -Z1 failed: x" });
  assert.equal(unreadable.result, "FAIL");
  assert.equal(unreadable.detail, "could not inspect the APK: unzip -Z1 failed: x");
  assert.equal(prodDappstore({ linked: null, error: "unzip -p classes.dex failed: y" }).result, "FAIL");
  // A devnet or pilot verdict needs the bundle; a dex result alone is not a pass.
  for (const laneRow of [devnet, pilot]) {
    const noBundle = laneRow({ linked: false });
    assert.equal(noBundle.result, "FAIL");
    assert.match(noBundle.detail, /JS bundle was not read/);
  }
  const skipped = evaluateDappStoreApk({
    profile: "dappstore-devnet",
    badging: parseBadging(badging()),
    certs: parseApksignerCerts(signerOutput(PLAY_UPLOAD, UPLOAD_SHA1)),
    metaData: parseManifestMetaData(manifestXml()),
  }).rows.find((r) => r.check === MWA);
  assert.equal(skipped.result, "SKIPPED");
});

const unzipped = (calls) => calls.filter((c) => c.command === "unzip").map((c) => c.args.join(" "));
const mwaLine = (out) => out.split("\n").find((line) => line.startsWith(`| ${MWA} |`));
const named = (stdout) => ({ status: 0, stdout: `${stdout} ${MOBILE_WALLET_ADAPTER_MARKER}`, stderr: "" });
const LISTING_WITHOUT_BUNDLE = { status: 0, stdout: "AndroidManifest.xml\nclasses.dex\nclasses2.dex\n", stderr: "" };

test("main > devnet: neither the dex nor the JS bundle names it, so it passes as not linked", () => {
  const calls = [];
  const fake = fakeDeps({ outputs: GOOD_DEVNET_OUTPUTS, calls });
  assert.equal(main(["--apk", "a.apk", "--profile", "dappstore-devnet"], fake.deps), 0);
  assert.equal(mwaLine(fake.out()), `| ${MWA} | PASS | not linked (this build's JS does not use it) |`);
  assert.deepEqual(unzipped(calls), ["-Z1 a.apk", "-p a.apk classes.dex", "-p a.apk classes2.dex", `-p a.apk ${BUNDLE}`]);
});

test("main > devnet: linked in any classes*.dex and used by the JS bundle passes; the dex search stops at the first hit", () => {
  const calls = [];
  const fake = fakeDeps({
    outputs: {
      ...GOOD_DEVNET_OUTPUTS,
      "unzip -p classes2.dex": named("dex\n035"),
      [`unzip -p ${BUNDLE}`]: named("Æ\u001f¼\u0003 PlatformConstants"),
    },
    calls,
  });
  assert.equal(main(["--apk", "a.apk", "--profile", "dappstore-devnet"], fake.deps), 0);
  assert.equal(mwaLine(fake.out()), `| ${MWA} | PASS | linked (the JS bundle uses it) |`);
  assert.deepEqual(unzipped(calls), ["-Z1 a.apk", "-p a.apk classes.dex", "-p a.apk classes2.dex", `-p a.apk ${BUNDLE}`]);

  const firstDex = [];
  const early = fakeDeps({
    outputs: {
      ...GOOD_DEVNET_OUTPUTS,
      "unzip -p classes.dex": named("dex\n035"),
      [`unzip -p ${BUNDLE}`]: named("Æ\u001f¼\u0003"),
    },
    calls: firstDex,
  });
  assert.equal(main(["--apk", "a.apk", "--profile", "dappstore-devnet"], early.deps), 0);
  assert.deepEqual(unzipped(firstDex), ["-Z1 a.apk", "-p a.apk classes.dex", `-p a.apk ${BUNDLE}`]);
});

test("main > devnet: the JS bundle uses it but no dex links it, so the run fails at react-native.config.js", () => {
  const fake = fakeDeps({
    outputs: { ...GOOD_DEVNET_OUTPUTS, [`unzip -p ${BUNDLE}`]: named("Æ\u001f¼\u0003") },
  });
  assert.equal(main(["--apk", "a.apk", "--profile", "dappstore-devnet"], fake.deps), 1);
  assert.equal(
    mwaLine(fake.out()),
    `| ${MWA} | FAIL | the JS uses it but the native module is not linked: add the profile to apps/app/react-native.config.js (#3125) |`,
  );
});

test("main > devnet: a dex links it but the JS bundle never uses it, so the run fails", () => {
  const fake = fakeDeps({ outputs: { ...GOOD_DEVNET_OUTPUTS, "unzip -p classes.dex": named("dex\n035") } });
  assert.equal(main(["--apk", "a.apk", "--profile", "dappstore-devnet"], fake.deps), 1);
  assert.equal(mwaLine(fake.out()), `| ${MWA} | FAIL | linked but this build's JS never uses it |`);
});

const PILOT_OUTPUTS = {
  ...GOOD_DEVNET_OUTPUTS,
  "aapt2 xmltree": { status: 0, stdout: manifestXml({ channel: "dappstore-pilot" }), stderr: "" },
  "apksigner -v": { status: 0, stdout: signerOutput(DAPPSTORE_SHA256, DAPPSTORE_SHA1), stderr: "" },
};

test("main > dappstore-pilot reads the JS bundle too and fails when the JS uses an unlinked module", () => {
  const calls = [];
  const fake = fakeDeps({
    env: { [DAPP_STORE_SIGNER_ENV]: DAPPSTORE_SHA256 },
    outputs: { ...PILOT_OUTPUTS, [`unzip -p ${BUNDLE}`]: named("Æ\u001f¼\u0003") },
    calls,
  });
  assert.equal(main(["--apk", "a.apk", "--profile", "dappstore-pilot"], fake.deps), 1);
  assert.match(mwaLine(fake.out()), /\| FAIL \| the JS uses it but the native module is not linked/);
  assert.deepEqual(unzipped(calls), ["-Z1 a.apk", "-p a.apk classes.dex", "-p a.apk classes2.dex", `-p a.apk ${BUNDLE}`]);
});

test("main > production-dappstore never reads the JS bundle: only the dex decides", () => {
  const prodOutputs = {
    ...PILOT_OUTPUTS,
    "aapt2 xmltree": { status: 0, stdout: manifestXml({ channel: "production-dappstore" }), stderr: "" },
    // Even a bundle that names the module (or no bundle at all) changes nothing.
    [`unzip -p ${BUNDLE}`]: named("Æ\u001f¼\u0003"),
  };
  const env = { [DAPP_STORE_SIGNER_ENV]: DAPPSTORE_SHA256 };
  for (const outputs of [prodOutputs, { ...prodOutputs, "unzip -Z1": LISTING_WITHOUT_BUNDLE }]) {
    const calls = [];
    const fake = fakeDeps({ env, outputs, calls });
    assert.equal(main(["--apk", "a.apk", "--profile", "production-dappstore"], fake.deps), 0, fake.out());
    assert.equal(mwaLine(fake.out()), `| ${MWA} | PASS | not linked (Solana off on this lane, #3125) |`);
    assert.deepEqual(unzipped(calls), ["-Z1 a.apk", "-p a.apk classes.dex", "-p a.apk classes2.dex"]);
  }
  const linked = fakeDeps({ env, outputs: { ...prodOutputs, "unzip -p classes2.dex": named("dex\n035") } });
  assert.equal(main(["--apk", "a.apk", "--profile", "production-dappstore"], linked.deps), 1);
  assert.match(mwaLine(linked.out()), /\| FAIL \| linked; this lane lists with Solana off/);
});

test("main > fail closed: an unzip -Z1 failure is a FAIL row and no entry is read", () => {
  const calls = [];
  const fake = fakeDeps({
    outputs: { ...GOOD_DEVNET_OUTPUTS, "unzip -Z1": { status: 9, stdout: "", stderr: "cannot find zipfile directory" } },
    calls,
  });
  assert.equal(main(["--apk", "a.apk", "--profile", "dappstore-devnet"], fake.deps), 1);
  assert.equal(mwaLine(fake.out()), `| ${MWA} | FAIL | could not inspect the APK: unzip -Z1 failed: cannot find zipfile directory |`);
  assert.deepEqual(unzipped(calls), ["-Z1 a.apk"]);
});

test("main > fail closed: an unzip -p failure on a dex stops before the JS bundle", () => {
  const calls = [];
  const fake = fakeDeps({
    outputs: {
      ...GOOD_DEVNET_OUTPUTS,
      "unzip -p classes2.dex": { status: 11, stdout: "", stderr: "caution: filename not matched:  classes2.dex" },
    },
    calls,
  });
  assert.equal(main(["--apk", "a.apk", "--profile", "dappstore-devnet"], fake.deps), 1);
  assert.equal(
    mwaLine(fake.out()),
    `| ${MWA} | FAIL | could not inspect the APK: unzip -p classes2.dex failed: caution: filename not matched:  classes2.dex |`,
  );
  assert.deepEqual(unzipped(calls), ["-Z1 a.apk", "-p a.apk classes.dex", "-p a.apk classes2.dex"]);
});

test("main > fail closed: an unzip -p failure on the JS bundle", () => {
  const calls = [];
  const fake = fakeDeps({
    outputs: { ...GOOD_DEVNET_OUTPUTS, [`unzip -p ${BUNDLE}`]: { status: 2, stdout: "", stderr: "error: invalid compressed data to inflate" } },
    calls,
  });
  assert.equal(main(["--apk", "a.apk", "--profile", "dappstore-devnet"], fake.deps), 1);
  assert.equal(
    mwaLine(fake.out()),
    `| ${MWA} | FAIL | could not inspect the APK: unzip -p ${BUNDLE} failed: error: invalid compressed data to inflate |`,
  );
  assert.deepEqual(unzipped(calls), ["-Z1 a.apk", "-p a.apk classes.dex", "-p a.apk classes2.dex", `-p a.apk ${BUNDLE}`]);
});

test("main > fail closed: a devnet APK without a JS bundle or without classes*.dex reads nothing", () => {
  const noBundleCalls = [];
  const noBundle = fakeDeps({ outputs: { ...GOOD_DEVNET_OUTPUTS, "unzip -Z1": LISTING_WITHOUT_BUNDLE }, calls: noBundleCalls });
  assert.equal(main(["--apk", "a.apk", "--profile", "dappstore-devnet"], noBundle.deps), 1);
  assert.equal(mwaLine(noBundle.out()), `| ${MWA} | FAIL | could not inspect the APK: no ${BUNDLE} in the APK |`);
  assert.deepEqual(unzipped(noBundleCalls), ["-Z1 a.apk"]);

  const noDexCalls = [];
  const noDex = fakeDeps({
    outputs: { ...GOOD_DEVNET_OUTPUTS, "unzip -Z1": { status: 0, stdout: `AndroidManifest.xml\n${BUNDLE}\n`, stderr: "" } },
    calls: noDexCalls,
  });
  assert.equal(main(["--apk", "a.apk", "--profile", "dappstore-devnet"], noDex.deps), 1);
  assert.equal(mwaLine(noDex.out()), `| ${MWA} | FAIL | could not inspect the APK: no classes*.dex in the APK |`);
  assert.deepEqual(unzipped(noDexCalls), ["-Z1 a.apk"]);
});
