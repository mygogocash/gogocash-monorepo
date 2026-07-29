#!/usr/bin/env node

/**
 * Agent-checkable store-release (#1124) preflight.
 *
 * Offline by default: Play listing asset dimensions, committed assetlinks
 * fail-closed state, LISTING privacy URL, and the EAS production env *name*
 * checklist (no secret values).
 *
 * Optional `--live` probes public legal/deletion/health URLs. Never prints
 * credentials. Does not claim store release is live.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SHA256_FINGERPRINT_PATTERN = /^[0-9A-F]{2}(?::[0-9A-F]{2}){31}$/i;

export const REQUIRED_EAS_PRODUCTION_ENV_NAMES = Object.freeze([
  "GOOGLE_SERVICES_JSON",
  "GOOGLE_SERVICE_INFO_PLIST",
  "ANDROID_FIREBASE_API_FINGERPRINT_SHA256",
  "IOS_FIREBASE_API_FINGERPRINT_SHA256",
  "EXPO_PUBLIC_FIREBASE_API_KEY",
  "EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN",
  "EXPO_PUBLIC_FIREBASE_PROJECT_ID",
  "EXPO_PUBLIC_FIREBASE_APP_ID",
  "EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID",
  "EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID",
  "EXPO_PUBLIC_POSTHOG_KEY",
  "EXPO_PUBLIC_POSTHOG_HOST",
]);

export const LIVE_PROBE_URLS = Object.freeze([
  "https://api.gogocash.co/health",
  "https://gogocash.co/privacy-policy",
  "https://gogocash.co/privacy-notice",
  "https://gogocash.co/term-of-use",
  "https://gogocash.co/terms-of-service",
  "https://app.gogocash.co/account-deletion",
  "https://app.gogocash.co/.well-known/assetlinks.json",
  "https://app.gogocash.co/privacy-notice",
  "https://app.gogocash.co/term-of-use",
  "https://app.gogocash.co/terms-of-service",
]);

const PLAY_ASSET_SPECS = Object.freeze([
  { relativePath: "icon-512.png", width: 512, height: 512 },
  { relativePath: "feature-graphic-1024x500.png", width: 1024, height: 500 },
  { relativePath: "screenshot-1-home.png", width: 1080, height: 1920 },
  { relativePath: "screenshot-2-topbrands.png", width: 1080, height: 1920 },
  { relativePath: "screenshot-3-shop.png", width: 1080, height: 1920 },
  { relativePath: "screenshot-4-favorites.png", width: 1080, height: 1920 },
  { relativePath: "screenshot-5-quest.png", width: 1080, height: 1920 },
  {
    relativePath: "tablet-7in/screenshot-1-home.png",
    width: 1620,
    height: 2880,
  },
  {
    relativePath: "tablet-7in/screenshot-2-shop.png",
    width: 1620,
    height: 2880,
  },
  {
    relativePath: "tablet-7in/screenshot-3-favorites.png",
    width: 1620,
    height: 2880,
  },
  {
    relativePath: "tablet-10in/screenshot-1-home.png",
    width: 2034,
    height: 3616,
  },
  {
    relativePath: "tablet-10in/screenshot-2-shop.png",
    width: 2034,
    height: 3616,
  },
  {
    relativePath: "tablet-10in/screenshot-3-favorites.png",
    width: 2034,
    height: 3616,
  },
]);

export function readPngDimensions(filePath) {
  const fd = fs.openSync(filePath, "r");
  try {
    const header = Buffer.alloc(24);
    const bytesRead = fs.readSync(fd, header, 0, 24, 0);
    if (bytesRead < 24) {
      throw new Error(`${filePath} is too short to be a PNG`);
    }
    if (
      header[0] !== 0x89 ||
      header[1] !== 0x50 ||
      header[2] !== 0x4e ||
      header[3] !== 0x47
    ) {
      throw new Error(`${filePath} is not a PNG`);
    }
    const chunkType = header.toString("ascii", 12, 16);
    if (chunkType !== "IHDR") {
      throw new Error(`${filePath} missing IHDR chunk`);
    }
    return {
      width: header.readUInt32BE(16),
      height: header.readUInt32BE(20),
    };
  } finally {
    fs.closeSync(fd);
  }
}

export function validatePlayStoreAssets(playDir) {
  const errors = [];
  for (const spec of PLAY_ASSET_SPECS) {
    const filePath = path.join(playDir, spec.relativePath);
    if (!fs.existsSync(filePath)) {
      errors.push(`missing ${spec.relativePath}`);
      continue;
    }
    try {
      const { width, height } = readPngDimensions(filePath);
      if (width !== spec.width || height !== spec.height) {
        errors.push(
          `${spec.relativePath} must be ${spec.width}x${spec.height}, got ${width}x${height}`,
        );
      }
    } catch (error) {
      errors.push(
        `${spec.relativePath}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  return { ok: errors.length === 0, errors };
}

export function validateAssetLinksDocument(document) {
  const errors = [];
  if (!Array.isArray(document)) {
    return { ok: false, errors: ["assetlinks.json must be a JSON array"] };
  }
  if (document.length === 0) {
    return { ok: true, errors: [] };
  }

  for (const [index, statement] of document.entries()) {
    if (!statement || typeof statement !== "object") {
      errors.push(`assetlinks[${index}] must be an object`);
      continue;
    }
    const target = statement.target;
    if (!target || typeof target !== "object") {
      errors.push(`assetlinks[${index}] must include target`);
      continue;
    }
    if (target.namespace !== "android_app") {
      errors.push(`assetlinks[${index}].target.namespace must be android_app`);
    }
    if (target.package_name !== "co.gogocash.app") {
      errors.push(
        `assetlinks[${index}].target.package_name must be co.gogocash.app`,
      );
    }
    const fingerprints = target.sha256_cert_fingerprints;
    if (!Array.isArray(fingerprints) || fingerprints.length === 0) {
      errors.push(
        `assetlinks[${index}] must contain at least one fingerprint`,
      );
      continue;
    }
    for (const [fingerprintIndex, fingerprint] of fingerprints.entries()) {
      if (
        typeof fingerprint !== "string" ||
        !SHA256_FINGERPRINT_PATTERN.test(fingerprint)
      ) {
        errors.push(
          `assetlinks[${index}].fingerprints[${fingerprintIndex}] must be a SHA-256 fingerprint`,
        );
      }
    }
  }

  return { ok: errors.length === 0, errors };
}

export function validateListingPrivacyUrl(listingMarkdown) {
  const errors = [];
  if (!listingMarkdown.includes("https://gogocash.co/privacy-notice")) {
    errors.push(
      "LISTING.md must point Privacy policy at https://gogocash.co/privacy-notice",
    );
  }
  if (/EXPO_PUBLIC_SENTRY_DSN|o0\.ingest\.sentry\.io/i.test(listingMarkdown)) {
    errors.push("LISTING.md must not reference Sentry DSN values");
  }
  return { ok: errors.length === 0, errors };
}

export function evaluateLiveProbeResults(resultsByUrl) {
  const errors = [];
  for (const url of LIVE_PROBE_URLS) {
    const result = resultsByUrl[url];
    if (!result) {
      errors.push(`missing probe result for ${url}`);
      continue;
    }
    if (!result.ok || result.status < 200 || result.status >= 400) {
      errors.push(
        `${url} failed (status=${result.status ?? "n/a"}, ok=${Boolean(result.ok)})`,
      );
      continue;
    }
  }

  const health = resultsByUrl["https://api.gogocash.co/health"];
  if (health?.ok && health.status === 200) {
    try {
      const parsed = JSON.parse(health.body ?? "");
      if (parsed?.status !== "ok") {
        errors.push(
          "https://api.gogocash.co/health body.status must equal ok",
        );
      }
    } catch {
      errors.push("https://api.gogocash.co/health must return JSON");
    }
  }

  const privacyPolicy = resultsByUrl["https://gogocash.co/privacy-policy"];
  if (
    privacyPolicy?.ok &&
    privacyPolicy.finalUrl &&
    !String(privacyPolicy.finalUrl).includes("/privacy-notice")
  ) {
    errors.push(
      "https://gogocash.co/privacy-policy must resolve to privacy-notice",
    );
  }

  const assetlinks = resultsByUrl[
    "https://app.gogocash.co/.well-known/assetlinks.json"
  ];
  if (assetlinks?.ok && assetlinks.status === 200) {
    try {
      const document = JSON.parse(assetlinks.body ?? "");
      const validated = validateAssetLinksDocument(document);
      if (!validated.ok) {
        errors.push(
          ...validated.errors.map(
            (error) => `live assetlinks.json: ${error}`,
          ),
        );
      }
    } catch {
      errors.push("live assetlinks.json must be valid JSON");
    }
  }

  return { ok: errors.length === 0, errors };
}

async function probeUrl(url, fetchImpl, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, {
      redirect: "follow",
      signal: controller.signal,
      headers: { accept: "*/*" },
    });
    const body = await response.text();
    return {
      ok: response.ok,
      status: response.status,
      finalUrl: response.url,
      body: body.slice(0, 4096),
    };
  } catch (error) {
    return {
      ok: false,
      status: 0,
      finalUrl: url,
      body: "",
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function probeLiveUrls({
  fetchImpl = globalThis.fetch,
  timeoutMs = 15_000,
  urls = LIVE_PROBE_URLS,
} = {}) {
  if (typeof fetchImpl !== "function") {
    throw new Error("fetch is required for --live probes");
  }
  const resultsByUrl = {};
  for (const url of urls) {
    resultsByUrl[url] = await probeUrl(url, fetchImpl, timeoutMs);
  }
  return resultsByUrl;
}

export function runStoreReleaseAgentPreflight({
  repoRoot = path.resolve(dirnameFromMeta(), ".."),
  live = false,
  liveResults,
} = {}) {
  const errors = [];
  const checks = {};

  const playDir = path.join(repoRoot, "apps/app/store/play");
  checks.playAssets = validatePlayStoreAssets(playDir);
  if (!checks.playAssets.ok) errors.push(...checks.playAssets.errors);

  const assetLinksPath = path.join(
    repoRoot,
    "apps/app/public/.well-known/assetlinks.json",
  );
  let assetLinksDocument;
  try {
    assetLinksDocument = JSON.parse(fs.readFileSync(assetLinksPath, "utf8"));
  } catch (error) {
    checks.assetLinks = {
      ok: false,
      errors: [
        `assetlinks.json unreadable: ${error instanceof Error ? error.message : String(error)}`,
      ],
    };
    errors.push(...checks.assetLinks.errors);
  }
  if (assetLinksDocument !== undefined) {
    checks.assetLinks = validateAssetLinksDocument(assetLinksDocument);
    if (!checks.assetLinks.ok) errors.push(...checks.assetLinks.errors);
  }

  const listingPath = path.join(playDir, "LISTING.md");
  const listingMarkdown = fs.existsSync(listingPath)
    ? fs.readFileSync(listingPath, "utf8")
    : "";
  checks.listingPrivacyUrl = validateListingPrivacyUrl(listingMarkdown);
  if (!checks.listingPrivacyUrl.ok) {
    errors.push(...checks.listingPrivacyUrl.errors);
  }

  checks.easEnvNameChecklist = {
    ok: true,
    names: [...REQUIRED_EAS_PRODUCTION_ENV_NAMES],
    note: "Founder must set these on EAS environment production; values are never read here.",
  };

  if (live) {
    if (!liveResults) {
      throw new Error(
        "live mode requires liveResults (call probeLiveUrls first in CLI)",
      );
    }
    checks.liveProbes = evaluateLiveProbeResults(liveResults);
    if (!checks.liveProbes.ok) errors.push(...checks.liveProbes.errors);
  }

  return {
    ok: errors.length === 0,
    errors,
    checks,
    live,
  };
}

function dirnameFromMeta() {
  return path.dirname(fileURLToPath(import.meta.url));
}

function parseArgs(argv) {
  const options = { live: false, json: false };
  for (const argument of argv) {
    if (argument === "--live") options.live = true;
    else if (argument === "--json") options.json = true;
    else if (argument === "-h" || argument === "--help") options.help = true;
    else throw new Error(`unknown argument '${argument}'`);
  }
  return options;
}

function usage() {
  console.log(`Usage: node scripts/store-release-agent-preflight.mjs [--live] [--json]

Offline checks (default):
  - Play Console asset dimensions under apps/app/store/play/
  - Committed assetlinks.json empty-or-valid contract
  - LISTING.md privacy URL
  - EAS production env name checklist (names only)

--live also probes public legal, account-deletion, health, and assetlinks URLs.
This does not unlock Firebase file secrets, Play Console, or Apple credentials.`);
}

async function main(argv = process.argv.slice(2)) {
  const options = parseArgs(argv);
  if (options.help) {
    usage();
    return 0;
  }

  const repoRoot = path.resolve(dirnameFromMeta(), "..");
  let liveResults;
  if (options.live) {
    liveResults = await probeLiveUrls();
  }
  const result = runStoreReleaseAgentPreflight({
    repoRoot,
    live: options.live,
    liveResults,
  });

  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(
      `[store-release-agent-preflight] ${result.ok ? "PASS" : "FAIL"} (live=${result.live})`,
    );
    console.log(
      `- play assets: ${result.checks.playAssets?.ok ? "ok" : "fail"}`,
    );
    console.log(
      `- assetlinks: ${result.checks.assetLinks?.ok ? "ok" : "fail"}`,
    );
    console.log(
      `- listing privacy URL: ${result.checks.listingPrivacyUrl?.ok ? "ok" : "fail"}`,
    );
    console.log(
      `- EAS production env names to set (${REQUIRED_EAS_PRODUCTION_ENV_NAMES.length}):`,
    );
    for (const name of REQUIRED_EAS_PRODUCTION_ENV_NAMES) {
      console.log(`  - ${name}`);
    }
    if (result.live) {
      console.log(
        `- live probes: ${result.checks.liveProbes?.ok ? "ok" : "fail"}`,
      );
    }
    if (!result.ok) {
      console.error("Errors:");
      for (const error of result.errors) console.error(`- ${error}`);
    }
  }

  return result.ok ? 0 : 1;
}

function isDirectExecution() {
  return (
    process.argv[1] &&
    path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
  );
}

if (isDirectExecution()) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    },
  );
}
