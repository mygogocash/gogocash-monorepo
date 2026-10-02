import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  checkNamedFingerprints,
  compareSigningFingerprint,
  parseApksignerSha1,
  parseApksignerSha256,
  parseApksignerSignerCount,
  parseFingerprintEnvArgs,
} from "./verify-android-signing-fingerprint.mjs";

// Real shape of `apksigner verify --print-certs` output for a Play-delivered
// build. The Source Stamp block is the trap: it is Google's stamping cert, not
// the app signing cert, and reading it would compare the wrong fingerprint.
const APKSIGNER_OUTPUT = `Signer #1 certificate DN: CN=Android, OU=Android, O=Google Inc., L=Mountain View, ST=California, C=US
Signer #1 certificate SHA-256 digest: 50ede1757a7a2e3bafa2d45f8d312e12474284e58d3d69109ce66e262b0943c9
Signer #1 certificate SHA-1 digest: 8b02a1d5e1e81b7a1773456f8f91c2ed39d05148
Signer #1 certificate MD5 digest: 1f0ae0d0a5a0f0b0c0d0e0f0a0b0c0d0
Source Stamp Signer certificate DN: CN=Android, OU=Android, O=Google Inc., L=Mountain View, ST=California, C=US
Source Stamp Signer certificate SHA-256 digest: 3257d599a49d2c961a471ca9843f59d341a405884583fc087df4237b733bbd6d
Source Stamp Signer certificate SHA-1 digest: b1af3a0bf998aeede1a8716a539e5a59da1d86d6
`;

test("parseApksignerSha1 > reads the app signing cert, not the source stamp", () => {
  assert.equal(
    parseApksignerSha1(APKSIGNER_OUTPUT),
    "8b02a1d5e1e81b7a1773456f8f91c2ed39d05148",
  );
});

test("parseApksignerSha1 > returns null when no signer block is present", () => {
  assert.equal(parseApksignerSha1("DOES NOT VERIFY\n"), null);
});

test("parseApksignerSha1 > ignores a source stamp with no signer", () => {
  const stampOnly =
    "Source Stamp Signer certificate SHA-1 digest: b1af3a0bf998aeede1a8716a539e5a59da1d86d6\n";
  assert.equal(parseApksignerSha1(stampOnly), null);
});

test("compareSigningFingerprint > matches across colon and case formatting", () => {
  const result = compareSigningFingerprint({
    actualSha1: "8b02a1d5e1e81b7a1773456f8f91c2ed39d05148",
    expectedSha1: "8B:02:A1:D5:E1:E8:1B:7A:17:73:45:6F:8F:91:C2:ED:39:D0:51:48",
  });
  assert.equal(result.ok, true);
});

/*
 * The failure this script exists to catch: the build config is internally
 * consistent — the env fingerprint matches google-services.json — but names
 * the upload key rather than the Play App Signing key, so Google rejects the
 * caller at runtime with DEVELOPER_ERROR while every build gate passes.
 */
test("compareSigningFingerprint > reports a mismatch when the configured key is not the signing key", () => {
  const result = compareSigningFingerprint({
    actualSha1: "8b02a1d5e1e81b7a1773456f8f91c2ed39d05148",
    expectedSha1: "e920b13adfb0e80052187a4ebe8769d20ec09e8b",
  });
  assert.equal(result.ok, false);
  assert.match(result.message, /does not match/i);
});

test("compareSigningFingerprint > refuses to pass when nothing was configured", () => {
  const result = compareSigningFingerprint({
    actualSha1: "8b02a1d5e1e81b7a1773456f8f91c2ed39d05148",
    expectedSha1: "",
  });
  assert.equal(result.ok, false);
  assert.match(result.message, /ANDROID_APP_SIGNING_CERT_SHA1/);
});

test("compareSigningFingerprint > refuses to pass when the APK yielded no fingerprint", () => {
  const result = compareSigningFingerprint({
    actualSha1: null,
    expectedSha1: "8b02a1d5e1e81b7a1773456f8f91c2ed39d05148",
  });
  assert.equal(result.ok, false);
});

test("compareSigningFingerprint > rejects a malformed configured fingerprint", () => {
  const result = compareSigningFingerprint({
    actualSha1: "8b02a1d5e1e81b7a1773456f8f91c2ed39d05148",
    expectedSha1: "not-a-fingerprint",
  });
  assert.equal(result.ok, false);
});

// #2995 — the dApp Store APK is signed with its own key. Its check names env
// vars (--expected-env / --forbid-env) and reports match or mismatch only, so
// a fingerprint never lands in a CI or terminal log.
const APK_SHA1 = "8b02a1d5e1e81b7a1773456f8f91c2ed39d05148";
const APK_SHA256 =
  "50ede1757a7a2e3bafa2d45f8d312e12474284e58d3d69109ce66e262b0943c9";
const OTHER_SHA1 = "0011223344556677889900112233445566778899";
const OTHER_SHA256 =
  "00112233445566778899001122334455667788990011223344556677889900aa";
const colonSha1 = (hex) => hex.toUpperCase().match(/../g).join(":");

function assertNoFingerprints(result) {
  const text = JSON.stringify(result);
  for (const value of [APK_SHA1, APK_SHA256, OTHER_SHA1, OTHER_SHA256]) {
    assert.ok(!text.toLowerCase().includes(value), "a fingerprint leaked");
  }
  assert.ok(!text.includes(colonSha1(APK_SHA1)), "a fingerprint leaked");
}

test("parseApksignerSha256 > reads the app signing cert, not the source stamp", () => {
  assert.equal(parseApksignerSha256(APKSIGNER_OUTPUT), APK_SHA256);
  assert.equal(parseApksignerSha256("DOES NOT VERIFY\n"), null);
});

test("parseFingerprintEnvArgs > collects repeatable --expected-env and --forbid-env names", () => {
  assert.deepEqual(
    parseFingerprintEnvArgs([
      "--apk",
      "a.apk",
      "--expected-env",
      "ANDROID_DAPPSTORE_SIGNING_CERT_SHA1",
      "--expected-env",
      "ANDROID_DAPPSTORE_SIGNING_CERT_SHA256",
      "--forbid-env",
      "ANDROID_APP_SIGNING_CERT_SHA1",
    ]),
    {
      expected: [
        "ANDROID_DAPPSTORE_SIGNING_CERT_SHA1",
        "ANDROID_DAPPSTORE_SIGNING_CERT_SHA256",
      ],
      forbidden: ["ANDROID_APP_SIGNING_CERT_SHA1"],
    },
  );
  assert.deepEqual(parseFingerprintEnvArgs(["--apk", "a.apk"]), {
    expected: [],
    forbidden: [],
  });
  assert.throws(() => parseFingerprintEnvArgs(["--expected-env"]), /needs/);
  assert.throws(
    () => parseFingerprintEnvArgs(["--forbid-env", "--apk"]),
    /needs/,
  );
});

test("checkNamedFingerprints > expected SHA-1 and SHA-256 both match", () => {
  const result = checkNamedFingerprints({
    sha1: APK_SHA1,
    sha256: APK_SHA256,
    expected: [
      { name: "DAPP_SHA1", value: colonSha1(APK_SHA1) },
      { name: "DAPP_SHA256", value: APK_SHA256.toUpperCase() },
    ],
    forbidden: [{ name: "PLAY_SHA1", value: OTHER_SHA1 }],
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.messages, [
    "DAPP_SHA1 matches the APK signing certificate (SHA-1).",
    "DAPP_SHA256 matches the APK signing certificate (SHA-256).",
    "PLAY_SHA1 differs from the APK signing certificate (SHA-1), as required.",
  ]);
  assertNoFingerprints(result);
});

test("checkNamedFingerprints > an expected fingerprint that mismatches fails", () => {
  const result = checkNamedFingerprints({
    sha1: APK_SHA1,
    sha256: APK_SHA256,
    expected: [{ name: "DAPP_SHA256", value: OTHER_SHA256 }],
    forbidden: [],
  });
  assert.equal(result.ok, false);
  assert.deepEqual(result.messages, [
    "DAPP_SHA256 does not match the APK signing certificate (SHA-256).",
  ]);
  assertNoFingerprints(result);
});

test("checkNamedFingerprints > a forbidden fingerprint that matches fails", () => {
  const result = checkNamedFingerprints({
    sha1: APK_SHA1,
    sha256: APK_SHA256,
    expected: [{ name: "DAPP_SHA1", value: APK_SHA1 }],
    forbidden: [{ name: "PLAY_SHA1", value: APK_SHA1.toUpperCase() }],
  });
  assert.equal(result.ok, false);
  assert.ok(
    result.messages.includes(
      "PLAY_SHA1 matches the APK signing certificate (SHA-1), which is forbidden.",
    ),
  );
  assertNoFingerprints(result);
});

for (const side of ["expected", "forbidden"]) {
  test(`checkNamedFingerprints > an unset ${side} name fails closed`, () => {
    const result = checkNamedFingerprints({
      sha1: APK_SHA1,
      sha256: APK_SHA256,
      expected: side === "expected" ? [{ name: "MISSING", value: "" }] : [],
      forbidden: side === "forbidden" ? [{ name: "MISSING", value: "  " }] : [],
    });
    assert.equal(result.ok, false);
    assert.deepEqual(result.messages, ["MISSING is not set."]);
  });
}

test("checkNamedFingerprints > a value that is neither SHA-1 nor SHA-256 fails without echoing it", () => {
  const result = checkNamedFingerprints({
    sha1: APK_SHA1,
    sha256: APK_SHA256,
    expected: [{ name: "BAD", value: APK_SHA1.slice(0, 32) }],
    forbidden: [],
  });
  assert.equal(result.ok, false);
  assert.deepEqual(result.messages, [
    "BAD is not a SHA-1 or SHA-256 fingerprint.",
  ]);
  assertNoFingerprints(result);
});

test("checkNamedFingerprints > fails closed when the APK digest of that kind is unreadable", () => {
  const result = checkNamedFingerprints({
    sha1: APK_SHA1,
    sha256: null,
    expected: [{ name: "DAPP_SHA256", value: APK_SHA256 }],
    forbidden: [{ name: "PLAY_SHA256", value: OTHER_SHA256 }],
  });
  assert.equal(result.ok, false);
  assert.deepEqual(result.messages, [
    "Could not read the APK SHA-256 signing certificate to compare DAPP_SHA256.",
    "Could not read the APK SHA-256 signing certificate to compare PLAY_SHA256.",
  ]);
});

test("checkNamedFingerprints > fails closed when no name is given at all", () => {
  const result = checkNamedFingerprints({
    sha1: APK_SHA1,
    sha256: APK_SHA256,
    expected: [],
    forbidden: [],
  });
  assert.equal(result.ok, false);
  assert.deepEqual(result.messages, [
    "No --expected-env or --forbid-env name was given.",
  ]);
});

// #2995 review: a typo or the `=` form must not drop the run into legacy
// mode, which prints raw fingerprints and ignores the forbid check.
test("parseFingerprintEnvArgs > rejects the = form and unknown flags", () => {
  for (const argv of [
    ["--apk", "a.apk", "--expected-env=ANDROID_DAPPSTORE_SIGNING_CERT_SHA1"],
    ["--apk", "a.apk", "--forbid-env=ANDROID_APP_SIGNING_CERT_SHA1"],
    ["--apk", "a.apk", "--forbid_env", "ANDROID_APP_SIGNING_CERT_SHA1"],
    ["--apk", "a.apk", "--expect-env", "ANDROID_DAPPSTORE_SIGNING_CERT_SHA1"],
  ]) {
    assert.throws(
      () => parseFingerprintEnvArgs(argv),
      /is not a recognised option/,
      argv.join(" "),
    );
  }
  // A fingerprint pasted after `=` is not echoed back.
  assert.throws(
    () => parseFingerprintEnvArgs([`--expected-env=${APK_SHA1}`]),
    (error) => !error.message.includes(APK_SHA1),
  );
  assert.deepEqual(parseFingerprintEnvArgs(["--device"]), {
    expected: [],
    forbidden: [],
  });
});

const TWO_SIGNER_OUTPUT = `Signer #1 certificate SHA-256 digest: ${APK_SHA256}
Signer #1 certificate SHA-1 digest: ${APK_SHA1}
Signer #2 certificate SHA-256 digest: ${OTHER_SHA256}
Signer #2 certificate SHA-1 digest: ${OTHER_SHA1}
`;

test("parseApksignerSignerCount > counts Signer #N blocks, not the source stamp", () => {
  assert.equal(parseApksignerSignerCount(APKSIGNER_OUTPUT), 1);
  assert.equal(parseApksignerSignerCount(TWO_SIGNER_OUTPUT), 2);
  assert.equal(parseApksignerSignerCount("DOES NOT VERIFY\n"), 0);
});

test("checkNamedFingerprints > an APK with more than one signer fails closed", () => {
  // Signer #2 carries the forbidden key; the first-signer parsers never see it.
  const result = checkNamedFingerprints({
    sha1: parseApksignerSha1(TWO_SIGNER_OUTPUT),
    sha256: parseApksignerSha256(TWO_SIGNER_OUTPUT),
    signerCount: parseApksignerSignerCount(TWO_SIGNER_OUTPUT),
    expected: [{ name: "DAPP_SHA1", value: APK_SHA1 }],
    forbidden: [{ name: "PLAY_SHA1", value: OTHER_SHA1 }],
  });
  assert.equal(result.ok, false);
  assert.ok(
    result.messages.includes("The APK has 2 signers; expected exactly one."),
    JSON.stringify(result.messages),
  );
  assertNoFingerprints(result);
});

// main() end to end, against a fake apksigner. resolveApksigner looks under
// $HOME/Library/Android/sdk/build-tools, so HOME points at a temp dir.
const SCRIPT = fileURLToPath(
  new URL("./verify-android-signing-fingerprint.mjs", import.meta.url),
);

function withFakeApksigner(output, run) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "b1-apksigner-"));
  try {
    const dir = path.join(home, "Library/Android/sdk/build-tools/99.0.0");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(home, "out.txt"), output);
    fs.writeFileSync(
      path.join(dir, "apksigner"),
      `#!/bin/sh\ncat "${path.join(home, "out.txt")}"\n`,
      { mode: 0o755 },
    );
    return run(home);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

function runCli(home, args, extraEnv = {}) {
  const result = spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: home, ...extraEnv },
  });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

function assertNoFingerprintInOutput(output) {
  const lower = output.toLowerCase();
  for (const value of [APK_SHA1, APK_SHA256, OTHER_SHA1, OTHER_SHA256]) {
    assert.ok(!lower.includes(value), `a fingerprint leaked: ${output}`);
  }
}

const NAMED_ARGS = [
  "--apk",
  "app.apk",
  "--expected-env",
  "DAPP_SHA1",
  "--expected-env",
  "DAPP_SHA256",
  "--forbid-env",
  "ANDROID_APP_SIGNING_CERT_SHA1",
];

test("main > named mode passes when expected match and forbidden differ, printing no fingerprint", () => {
  withFakeApksigner(APKSIGNER_OUTPUT, (home) => {
    const { status, output } = runCli(home, NAMED_ARGS, {
      DAPP_SHA1: colonSha1(APK_SHA1),
      DAPP_SHA256: APK_SHA256,
      ANDROID_APP_SIGNING_CERT_SHA1: OTHER_SHA1,
    });
    assert.equal(status, 0, output);
    assert.match(
      output,
      /differs from the APK signing certificate \(SHA-1\), as required/,
    );
    assertNoFingerprintInOutput(output);
  });
});

test("main > named mode fails when the forbidden key signed the APK, printing no fingerprint", () => {
  withFakeApksigner(APKSIGNER_OUTPUT, (home) => {
    const { status, output } = runCli(home, NAMED_ARGS, {
      DAPP_SHA1: APK_SHA1,
      DAPP_SHA256: APK_SHA256,
      ANDROID_APP_SIGNING_CERT_SHA1: APK_SHA1,
    });
    assert.equal(status, 1, output);
    assert.match(
      output,
      /ANDROID_APP_SIGNING_CERT_SHA1 matches .*which is forbidden/,
    );
    assertNoFingerprintInOutput(output);
  });
});

test("main > named mode fails on a two-signer APK", () => {
  withFakeApksigner(TWO_SIGNER_OUTPUT, (home) => {
    const { status, output } = runCli(home, NAMED_ARGS, {
      DAPP_SHA1: APK_SHA1,
      DAPP_SHA256: APK_SHA256,
      ANDROID_APP_SIGNING_CERT_SHA1: OTHER_SHA1,
    });
    assert.equal(status, 1, output);
    assert.match(output, /The APK has 2 signers; expected exactly one/);
    assertNoFingerprintInOutput(output);
  });
});

for (const [label, args] of [
  [
    "the = form",
    ["--apk", "app.apk", "--forbid-env=ANDROID_APP_SIGNING_CERT_SHA1"],
  ],
  [
    "an unknown flag",
    ["--apk", "app.apk", "--forbid_env", "ANDROID_APP_SIGNING_CERT_SHA1"],
  ],
  ["--apk followed by a flag", ["--apk", "--expected-env", "DAPP_SHA1"]],
  ["--apk with no value", ["--apk"]],
]) {
  test(`main > exits 2 on ${label} without falling back to legacy mode`, () => {
    withFakeApksigner(APKSIGNER_OUTPUT, (home) => {
      const { status, output } = runCli(home, args, {
        DAPP_SHA1: APK_SHA1,
        ANDROID_APP_SIGNING_CERT_SHA1: OTHER_SHA1,
      });
      assert.equal(status, 2, output);
      assertNoFingerprintInOutput(output);
    });
  });
}
