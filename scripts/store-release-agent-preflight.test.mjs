import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import {
  REQUIRED_CLOSED_TEST_API_ENV,
  REQUIRED_EAS_PRODUCTION_ENV_NAMES,
  evaluateLiveProbeResults,
  readPngDimensions,
  runStoreReleaseAgentPreflight,
  validateAppleAppSiteAssociation,
  validateAssetLinksDocument,
  validatePlayStoreAssets,
} from "./store-release-agent-preflight.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function writePng(filePath, width, height) {
  // Minimal valid PNG: IHDR + empty IDAT + IEND is awkward without zlib.
  // Use a tiny hand-built IHDR-only reader target: our reader only needs
  // the 8-byte signature + IHDR length/type + width/height fields.
  const signature = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  ]);
  const ihdrLen = Buffer.alloc(4);
  ihdrLen.writeUInt32BE(13, 0);
  const ihdrType = Buffer.from("IHDR");
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(width, 0);
  ihdrData.writeUInt32BE(height, 4);
  ihdrData[8] = 8; // bit depth
  ihdrData[9] = 2; // color type RGB
  const crc = Buffer.alloc(4); // reader ignores CRC
  writeFileSync(
    filePath,
    Buffer.concat([signature, ihdrLen, ihdrType, ihdrData, crc]),
  );
}

test("store-release agent preflight > given required EAS production names > then lists Firebase/PostHog gates and never Sentry DSN", () => {
  assert.ok(
    REQUIRED_EAS_PRODUCTION_ENV_NAMES.includes("GOOGLE_SERVICES_JSON"),
  );
  assert.ok(
    REQUIRED_EAS_PRODUCTION_ENV_NAMES.includes(
      "ANDROID_FIREBASE_API_FINGERPRINT_SHA256",
    ),
  );
  assert.ok(
    REQUIRED_EAS_PRODUCTION_ENV_NAMES.includes("ANDROID_APP_SIGNING_CERT_SHA1"),
  );
  assert.ok(
    REQUIRED_EAS_PRODUCTION_ENV_NAMES.includes("EXPO_PUBLIC_POSTHOG_KEY"),
  );
  assert.ok(
    !REQUIRED_EAS_PRODUCTION_ENV_NAMES.includes("EXPO_PUBLIC_SENTRY_DSN"),
  );
});

test("store-release agent preflight > given PNG bytes > then reads IHDR dimensions", () => {
  const dir = mkdtempSync(join(tmpdir(), "store-png-"));
  const filePath = join(dir, "icon.png");
  writePng(filePath, 512, 512);
  assert.deepEqual(readPngDimensions(filePath), { width: 512, height: 512 });
});

test("store-release agent preflight > given wrong play asset sizes > then reports dimension errors", () => {
  const dir = mkdtempSync(join(tmpdir(), "store-play-"));
  writePng(join(dir, "icon-512.png"), 256, 256);
  writePng(join(dir, "feature-graphic-1024x500.png"), 1024, 500);
  for (const name of [
    "screenshot-1-home.png",
    "screenshot-2-topbrands.png",
    "screenshot-3-shop.png",
    "screenshot-4-favorites.png",
    "screenshot-5-quest.png",
  ]) {
    writePng(join(dir, name), 1080, 1920);
  }
  mkdirSync(join(dir, "tablet-7in"));
  mkdirSync(join(dir, "tablet-10in"));
  for (const name of [
    "screenshot-1-home.png",
    "screenshot-2-shop.png",
    "screenshot-3-favorites.png",
  ]) {
    writePng(join(dir, "tablet-7in", name), 1620, 2880);
    writePng(join(dir, "tablet-10in", name), 2034, 3616);
  }

  const result = validatePlayStoreAssets(dir);
  assert.equal(result.ok, false);
  assert.match(result.errors.join("\n"), /icon-512\.png/);
});

test("store-release agent preflight > given empty assetlinks array > then rejects", () => {
  const result = validateAssetLinksDocument([]);
  assert.equal(result.ok, false);
  assert.match(result.errors.join("\n"), /at least one android_app statement/);
});

test("store-release agent preflight > given empty AASA details > then accepts fail-closed state", () => {
  assert.deepEqual(
    validateAppleAppSiteAssociation({
      applinks: { apps: [], details: [] },
    }),
    { ok: true, errors: [] },
  );
});

test("store-release agent preflight > given shaped Team ID in AASA > then rejects", () => {
  const result = validateAppleAppSiteAssociation({
    applinks: {
      apps: [],
      details: [{ appID: "TEAM_ID.co.gogocash.app", paths: ["*"] }],
    },
  });
  assert.equal(result.ok, false);
  assert.match(result.errors.join("\n"), /appID|TeamID|placeholder/i);
});

test("store-release agent preflight > given a REAL Apple Team ID in AASA > then accepts", () => {
  /*
   * Apple Team IDs are 10-character ALPHANUMERIC (N66J8AA6TA, 4J79CNBTJZ), not
   * numeric. This validator required `\d+`, so it could never have accepted a
   * real grant — it stayed green only while `details` was empty, then went red
   * the first time the file carried the genuine value (#2344). CI missed it
   * because `delivery scripts · guards` is path-filtered and an
   * `apps/app/public/` edit does not match the filter.
   */
  assert.deepEqual(
    validateAppleAppSiteAssociation({
      applinks: {
        apps: [],
        details: [{ appID: "N66J8AA6TA.co.gogocash.app", paths: ["*"] }],
      },
    }),
    { ok: true, errors: [] },
  );
});

test("store-release agent preflight > given a malformed Team ID in AASA > then rejects", () => {
  // Loosening \d+ must not loosen it into "anything goes": a wrong bundle or a
  // wrong-length team is still a grant that silently does not open the app.
  for (const appID of [
    "n66j8aa6ta.co.gogocash.app", // lowercase — Apple's are uppercase
    "N66J8AA6TA.co.example.app", // someone else's bundle
    "ABC.co.gogocash.app", // not 10 characters
    "N66J8AA6TA1.co.gogocash.app", // 11 characters
  ]) {
    const result = validateAppleAppSiteAssociation({
      applinks: { apps: [], details: [{ appID, paths: ["*"] }] },
    });
    assert.equal(result.ok, false, `expected ${appID} to be rejected`);
  }
});

test("store-release agent preflight > given closed-test API env checklist > then pins settlement pause literals", () => {
  assert.deepEqual([...REQUIRED_CLOSED_TEST_API_ENV], [
    "PRODUCTION_CLOSED_TEST_MODE=true",
    "WITHDRAWALS_ENABLED=true",
    "WITHDRAWAL_REQUESTS_ENABLED=true",
    "WITHDRAWAL_SETTLEMENTS_ENABLED=false",
  ]);
});

test("store-release agent preflight > given malformed assetlinks fingerprint > then rejects", () => {
  const result = validateAssetLinksDocument([
    {
      relation: ["delegate_permission/common.handle_all_urls"],
      target: {
        namespace: "android_app",
        package_name: "co.gogocash.app",
        sha256_cert_fingerprints: ["AA:BB"],
      },
    },
  ]);
  assert.equal(result.ok, false);
  assert.match(result.errors.join("\n"), /fingerprint/);
});

test("store-release agent preflight > given live probe responses > then requires legal + deletion + health", () => {
  const result = evaluateLiveProbeResults({
    "https://api.gogocash.co/health": {
      ok: true,
      status: 200,
      finalUrl: "https://api.gogocash.co/health",
      body: '{"status":"ok"}',
    },
    "https://gogocash.co/privacy-policy": {
      ok: true,
      status: 200,
      finalUrl: "https://gogocash.co/privacy-notice",
      body: "<html>privacy</html>",
    },
    "https://gogocash.co/privacy-notice": {
      ok: true,
      status: 200,
      finalUrl: "https://gogocash.co/privacy-notice",
      body: "<html>privacy</html>",
    },
    "https://gogocash.co/term-of-use": {
      ok: true,
      status: 200,
      finalUrl: "https://gogocash.co/term-of-use",
      body: "<html>terms</html>",
    },
    "https://gogocash.co/terms-of-service": {
      ok: true,
      status: 200,
      finalUrl: "https://gogocash.co/terms-of-service",
      body: "<html>tos</html>",
    },
    "https://app.gogocash.co/account-deletion": {
      ok: true,
      status: 200,
      finalUrl: "https://app.gogocash.co/account-deletion",
      body: "<html>delete</html>",
    },
    "https://app.gogocash.co/.well-known/assetlinks.json": {
      ok: true,
      status: 200,
      finalUrl: "https://app.gogocash.co/.well-known/assetlinks.json",
      body: JSON.stringify([
        {
          relation: ["delegate_permission/common.handle_all_urls"],
          target: {
            namespace: "android_app",
            package_name: "co.gogocash.app",
            sha256_cert_fingerprints: [
              Array.from({ length: 32 }, () => "AA").join(":"),
            ],
          },
        },
      ]),
    },
    "https://app.gogocash.co/.well-known/apple-app-site-association": {
      ok: true,
      status: 200,
      finalUrl:
        "https://app.gogocash.co/.well-known/apple-app-site-association",
      body: '{"applinks":{"apps":[],"details":[]}}',
    },
    "https://app.gogocash.co/privacy-notice": {
      ok: true,
      status: 200,
      finalUrl: "https://app.gogocash.co/privacy-notice",
      body: "<html>privacy</html>",
    },
    "https://app.gogocash.co/term-of-use": {
      ok: true,
      status: 200,
      finalUrl: "https://app.gogocash.co/term-of-use",
      body: "<html>terms</html>",
    },
    "https://app.gogocash.co/terms-of-service": {
      ok: true,
      status: 200,
      finalUrl: "https://app.gogocash.co/terms-of-service",
      body: "<html>tos</html>",
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.errors.length, 0);
});

test("store-release agent preflight > given live AASA HTML shell > then fails closed", () => {
  const result = evaluateLiveProbeResults({
    "https://api.gogocash.co/health": {
      ok: true,
      status: 200,
      finalUrl: "https://api.gogocash.co/health",
      body: '{"status":"ok"}',
    },
    "https://gogocash.co/privacy-policy": {
      ok: true,
      status: 200,
      finalUrl: "https://gogocash.co/privacy-notice",
      body: "<html>privacy</html>",
    },
    "https://gogocash.co/privacy-notice": {
      ok: true,
      status: 200,
      finalUrl: "https://gogocash.co/privacy-notice",
      body: "<html>privacy</html>",
    },
    "https://gogocash.co/term-of-use": {
      ok: true,
      status: 200,
      finalUrl: "https://gogocash.co/term-of-use",
      body: "<html>terms</html>",
    },
    "https://gogocash.co/terms-of-service": {
      ok: true,
      status: 200,
      finalUrl: "https://gogocash.co/terms-of-service",
      body: "<html>tos</html>",
    },
    "https://app.gogocash.co/account-deletion": {
      ok: true,
      status: 200,
      finalUrl: "https://app.gogocash.co/account-deletion",
      body: "<html>delete</html>",
    },
    "https://app.gogocash.co/.well-known/assetlinks.json": {
      ok: true,
      status: 200,
      finalUrl: "https://app.gogocash.co/.well-known/assetlinks.json",
      body: JSON.stringify([
        {
          relation: ["delegate_permission/common.handle_all_urls"],
          target: {
            namespace: "android_app",
            package_name: "co.gogocash.app",
            sha256_cert_fingerprints: [
              Array.from({ length: 32 }, () => "AA").join(":"),
            ],
          },
        },
      ]),
    },
    "https://app.gogocash.co/.well-known/apple-app-site-association": {
      ok: true,
      status: 200,
      finalUrl:
        "https://app.gogocash.co/.well-known/apple-app-site-association",
      body: "<!DOCTYPE html><html><body>spa</body></html>",
    },
    "https://app.gogocash.co/privacy-notice": {
      ok: true,
      status: 200,
      finalUrl: "https://app.gogocash.co/privacy-notice",
      body: "<html>privacy</html>",
    },
    "https://app.gogocash.co/term-of-use": {
      ok: true,
      status: 200,
      finalUrl: "https://app.gogocash.co/term-of-use",
      body: "<html>terms</html>",
    },
    "https://app.gogocash.co/terms-of-service": {
      ok: true,
      status: 200,
      finalUrl: "https://app.gogocash.co/terms-of-service",
      body: "<html>tos</html>",
    },
  });
  assert.equal(result.ok, false);
  assert.match(result.errors.join("\n"), /SPA HTML/);
});

test("store-release agent preflight > given repo tree offline > then play assets and assetlinks pass", () => {
  const result = runStoreReleaseAgentPreflight({
    repoRoot,
    live: false,
  });
  assert.equal(result.ok, true, result.errors.join("\n"));
  assert.ok(result.checks.playAssets.ok);
  assert.ok(result.checks.assetLinks.ok);
  assert.ok(result.checks.appleAppSiteAssociation.ok);
  assert.ok(result.checks.listingPrivacyUrl.ok);
  assert.ok(result.checks.closedTestApiEnvChecklist.ok);
});
