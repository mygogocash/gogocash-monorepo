import test from "node:test";
import assert from "node:assert/strict";

import {
  compareSigningFingerprint,
  parseApksignerSha1,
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
