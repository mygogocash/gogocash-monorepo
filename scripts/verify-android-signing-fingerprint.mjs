#!/usr/bin/env node

/**
 * Verify that the certificate which ACTUALLY signed an APK is the one the
 * build config claims.
 *
 * `validate-production-mobile-build-env.mjs` already fails a build whose
 * `google-services.json` has no type-1 Android OAuth client matching
 * `ANDROID_APP_SIGNING_CERT_SHA1`. That proves the config agrees with itself.
 * It cannot prove the fingerprint is the key Play actually signs with:
 * register the UPLOAD key, point the env var at that same upload key, and
 * every gate passes while Play re-signs with a different one.
 *
 * This closes that loop from the other end, against a real artifact: pull the
 * signing certificate out of a built or installed APK and compare.
 *
 * Scope, stated plainly so nobody over-trusts this: it checks ONE failure
 * mode. It would not have caught the DEVELOPER_ERROR outage it was written
 * during — that was a cross-project conflict, where gogocash-staging had
 * claimed (co.gogocash.app, the production Play signing key) and Google maps
 * that pair to exactly one project globally, so production could not create
 * its own Android OAuth client. A green run here means the signing key
 * matches the config, not that Google Sign-In works.
 *
 * Usage:
 *   node scripts/verify-android-signing-fingerprint.mjs --apk ./app.apk
 *   node scripts/verify-android-signing-fingerprint.mjs --device        # via adb
 *   ANDROID_APP_SIGNING_CERT_SHA1=AA:BB:.. node scripts/... --apk a.apk
 *
 * Named mode (#2995, the Solana dApp Store APK is signed with its own key):
 *   node scripts/verify-android-signing-fingerprint.mjs --apk a.apk \
 *     --expected-env ANDROID_DAPPSTORE_SIGNING_CERT_SHA1 \
 *     --expected-env ANDROID_DAPPSTORE_SIGNING_CERT_SHA256 \
 *     --forbid-env ANDROID_APP_SIGNING_CERT_SHA1
 * Each flag names an env var holding a SHA-1 or SHA-256 fingerprint (the kind
 * is taken from its length). Expected ones must equal the APK's signing cert,
 * forbidden ones must differ. Output names variables and says match or
 * mismatch only; it never prints a fingerprint.
 *
 * Run it against an APK downloaded from the Play track you actually ship, not
 * a local build — the whole point is that Play re-signs.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ANDROID_PACKAGE = "co.gogocash.app";

export function normalizeSha1(value) {
  return String(value ?? "")
    .replaceAll(":", "")
    .replaceAll(/\s/g, "")
    .toLowerCase();
}

function isSha1(value) {
  return /^[a-f0-9]{40}$/.test(normalizeSha1(value));
}

/**
 * Pull the app signing certificate's SHA-1 from `apksigner verify --print-certs`.
 *
 * Matches only `Signer #N` lines. A Play-delivered APK also carries a
 * `Source Stamp Signer` block with Google's stamping certificate; comparing
 * that one would report a mismatch on a perfectly good build.
 */
export function parseApksignerSha1(stdout) {
  const match = String(stdout ?? "").match(
    /^Signer #\d+ certificate SHA-1 digest:\s*([a-fA-F0-9]{40})\s*$/m,
  );
  return match ? match[1].toLowerCase() : null;
}

/** Same as parseApksignerSha1, for the `Signer #N` SHA-256 digest. */
export function parseApksignerSha256(stdout) {
  const match = String(stdout ?? "").match(
    /^Signer #\d+ certificate SHA-256 digest:\s*([a-fA-F0-9]{64})\s*$/m,
  );
  return match ? match[1].toLowerCase() : null;
}

/**
 * Number of distinct `Signer #N` certificates. The two parsers above read the
 * first signer only, so named mode refuses an APK with more than one: a
 * forbidden key on Signer #2 would otherwise never be compared.
 */
export function parseApksignerSignerCount(stdout) {
  const indexes = new Set();
  for (const match of String(stdout ?? "").matchAll(
    /^Signer #(\d+) certificate SHA-(?:1|256) digest:/gm,
  )) {
    indexes.add(match[1]);
  }
  return indexes.size;
}

const KNOWN_FLAGS = new Set([
  "--apk",
  "--device",
  "--expected-env",
  "--forbid-env",
]);

/**
 * Collect the repeatable `--expected-env NAME` and `--forbid-env NAME` flags.
 * Any other `--` flag, including the `--expected-env=NAME` form, is refused:
 * ignoring it would leave named mode empty and silently run the legacy check,
 * which prints raw fingerprints.
 */
export function parseFingerprintEnvArgs(argv) {
  const expected = [];
  const forbidden = [];
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag.startsWith("--") && !KNOWN_FLAGS.has(flag)) {
      // Never echo what follows `=`: it could be a pasted fingerprint.
      const [option] = flag.split("=");
      throw new Error(
        flag.includes("=")
          ? `${option}=... is not a recognised option; pass the value as the next argument`
          : `${option} is not a recognised option`,
      );
    }
    if (flag === "--apk") {
      const apk = argv[i + 1];
      if (!apk || apk.startsWith("--")) {
        throw new Error("--apk needs a path");
      }
      i += 1;
      continue;
    }
    if (flag !== "--expected-env" && flag !== "--forbid-env") continue;
    const name = argv[i + 1];
    if (!name || name.startsWith("--")) {
      throw new Error(`${flag} needs an environment variable name`);
    }
    (flag === "--expected-env" ? expected : forbidden).push(name);
    i += 1;
  }
  return { expected, forbidden };
}

function fingerprintKind(normalized) {
  if (/^[a-f0-9]{40}$/.test(normalized)) return "SHA-1";
  if (/^[a-f0-9]{64}$/.test(normalized)) return "SHA-256";
  return null;
}

/**
 * Compare named fingerprints against the APK's signing certificate. `expected`
 * and `forbidden` are `{ name, value }` pairs read from the environment. Every
 * message names the variable only, so the result is safe to log or serialize.
 * Fails closed on an unset or malformed variable, on an unreadable APK digest,
 * on an APK with more than one signer, and when no name is given at all.
 */
export function checkNamedFingerprints({
  sha1,
  sha256,
  signerCount = 1,
  expected,
  forbidden,
}) {
  const actual = {
    "SHA-1": sha1 ? normalizeSha1(sha1) : null,
    "SHA-256": sha256 ? normalizeSha1(sha256) : null,
  };
  const messages = [];
  let ok = expected.length + forbidden.length > 0;
  if (!ok) {
    messages.push("No --expected-env or --forbid-env name was given.");
  }
  if (signerCount > 1) {
    ok = false;
    messages.push(`The APK has ${signerCount} signers; expected exactly one.`);
  }
  for (const [entries, mustMatch] of [
    [expected, true],
    [forbidden, false],
  ]) {
    for (const { name, value } of entries) {
      const normalized = normalizeSha1(value);
      if (!normalized) {
        ok = false;
        messages.push(`${name} is not set.`);
        continue;
      }
      const kind = fingerprintKind(normalized);
      if (!kind) {
        ok = false;
        messages.push(`${name} is not a SHA-1 or SHA-256 fingerprint.`);
        continue;
      }
      if (!actual[kind]) {
        ok = false;
        messages.push(
          `Could not read the APK ${kind} signing certificate to compare ${name}.`,
        );
        continue;
      }
      const matches = actual[kind] === normalized;
      if (mustMatch && matches) {
        messages.push(`${name} matches the APK signing certificate (${kind}).`);
      } else if (mustMatch) {
        ok = false;
        messages.push(
          `${name} does not match the APK signing certificate (${kind}).`,
        );
      } else if (matches) {
        ok = false;
        messages.push(
          `${name} matches the APK signing certificate (${kind}), which is forbidden.`,
        );
      } else {
        messages.push(
          `${name} differs from the APK signing certificate (${kind}), as required.`,
        );
      }
    }
  }
  return { ok, messages };
}

export function compareSigningFingerprint({ actualSha1, expectedSha1 }) {
  if (!expectedSha1) {
    return {
      ok: false,
      message:
        "ANDROID_APP_SIGNING_CERT_SHA1 is not set — nothing to verify against. " +
        "Take it from Play Console → App signing → App signing key certificate.",
    };
  }
  if (!isSha1(expectedSha1)) {
    return {
      ok: false,
      message: `Configured fingerprint is not a SHA-1: ${expectedSha1}`,
    };
  }
  if (!actualSha1) {
    return {
      ok: false,
      message:
        "Could not read a signing certificate from the APK. Is it a signed release build?",
    };
  }
  const actual = normalizeSha1(actualSha1);
  const expected = normalizeSha1(expectedSha1);
  if (actual !== expected) {
    return {
      ok: false,
      actual,
      expected,
      message:
        `The certificate that signed this APK does not match the configured one.\n` +
        `  signed with : ${actual}\n` +
        `  configured  : ${expected}\n` +
        `If the signed-with value is unfamiliar, it is almost certainly the Play App Signing key ` +
        `and the configured one is the upload key. Register the signed-with value on the Firebase ` +
        `Android app, re-download google-services.json, and update the EAS secret.`,
    };
  }
  return { ok: true, actual, expected, message: "Signing certificate matches." };
}

function resolveApksigner() {
  const home = os.homedir();
  const buildTools = path.join(home, "Library/Android/sdk/build-tools");
  const candidates = fs.existsSync(buildTools)
    ? fs
        .readdirSync(buildTools)
        .map((v) => path.join(buildTools, v, "apksigner"))
        .filter((p) => fs.existsSync(p))
        .sort()
    : [];
  return candidates.at(-1) ?? "apksigner";
}

function apkFromDevice() {
  const paths = execFileSync("adb", ["shell", "pm", "path", ANDROID_PACKAGE], {
    encoding: "utf8",
  });
  const base = paths
    .split("\n")
    .map((line) => line.replace("package:", "").trim())
    .find((line) => line.endsWith("base.apk"));
  if (!base) throw new Error(`${ANDROID_PACKAGE} is not installed on the device`);
  const dest = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "apk-")), "base.apk");
  execFileSync("adb", ["pull", base, dest], { stdio: "ignore" });
  return dest;
}

function main(argv) {
  const apkFlag = argv.indexOf("--apk");
  const useDevice = argv.includes("--device");
  if (apkFlag === -1 && !useDevice) {
    console.error("usage: verify-android-signing-fingerprint.mjs --apk <path> | --device");
    return 2;
  }
  let named;
  try {
    named = parseFingerprintEnvArgs(argv);
  } catch (error) {
    console.error(`[verify-android-signing-fingerprint] ${error.message}`);
    return 2;
  }
  const apk = useDevice ? apkFromDevice() : argv[apkFlag + 1];
  const stdout = execFileSync(
    resolveApksigner(),
    ["verify", "--print-certs", apk],
    { encoding: "utf8" },
  );
  if (named.expected.length > 0 || named.forbidden.length > 0) {
    const fromEnv = (name) => ({ name, value: process.env[name] ?? "" });
    const namedResult = checkNamedFingerprints({
      sha1: parseApksignerSha1(stdout),
      sha256: parseApksignerSha256(stdout),
      signerCount: parseApksignerSignerCount(stdout),
      expected: named.expected.map(fromEnv),
      forbidden: named.forbidden.map(fromEnv),
    });
    for (const message of namedResult.messages) {
      console[namedResult.ok ? "log" : "error"](
        `[verify-android-signing-fingerprint] ${message}`,
      );
    }
    return namedResult.ok ? 0 : 1;
  }
  const result = compareSigningFingerprint({
    actualSha1: parseApksignerSha1(stdout),
    expectedSha1: process.env.ANDROID_APP_SIGNING_CERT_SHA1 ?? "",
  });
  console[result.ok ? "log" : "error"](
    `[verify-android-signing-fingerprint] ${result.message}`,
  );
  return result.ok ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
