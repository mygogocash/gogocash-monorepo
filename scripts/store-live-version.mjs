#!/usr/bin/env node
/**
 * Report the version each store is actually serving, and who an OTA published
 * at the current source runtime would reach.
 *
 * WHY THIS IS SEPARATE FROM THE GUARD. `check-ota-runtime-has-build.mjs` proves
 * an audience from `eas build:list` — a BUILD RECORD. That is a proxy, and on
 * 2026-09-03 the proxy and the truth disagreed: the guard passed iOS at runtime
 * 1.0.7 on the strength of a TestFlight build, while the App Store was serving
 * **1.0.4**. A build record says a binary was produced. It does not say anyone
 * can install it.
 *
 * This reads the stores instead, and needs no credential:
 *
 * - iOS: Apple's public lookup endpoint, which returns the live `version` as
 *   JSON. Official and stable.
 * - Android: the public Play listing. Google publishes no equivalent API, so
 *   this matches a version string out of the page. Treat it as BRITTLE — a
 *   layout change breaks it, and it returns null rather than guessing.
 *
 * DELIBERATELY NOT A GATE. Replacing the guard's audience source is an open
 * decision (see Task 7 Step 3 of the EAS cost plan): a store read is the ground
 * truth, but it is network-dependent and, for Android, scraped. Wiring a
 * brittle reader into the lane that blocks hotfixes trades one failure mode for
 * another. Until that is decided this reports and always exits 0.
 *
 * Usage:
 *   node scripts/store-live-version.mjs
 *   node scripts/store-live-version.mjs --json
 *   npm run store:live-version
 */

const APPLE_LOOKUP = 'https://itunes.apple.com/lookup';
const PLAY_LISTING = 'https://play.google.com/store/apps/details';
const VERSION_PATTERN = /^\d+\.\d+\.\d+$/;

/** Pull the live version out of an Apple lookup payload. */
export function parseAppleVersion(payload, expectedBundleId) {
  const result = payload?.results?.[0];
  if (!result) return null;
  if (expectedBundleId && result.bundleId !== expectedBundleId) return null;
  const version = result.version;
  return typeof version === 'string' && VERSION_PATTERN.test(version) ? version : null;
}

/**
 * Pull the live version out of a Play listing page. Google embeds it in a
 * nested array literal. Returns null when the shape changes — a wrong version
 * here would be worse than no version.
 */
export function parsePlayVersion(html) {
  const match = String(html ?? '').match(/\[\[\["(\d+\.\d+\.\d+)"\]\]/);
  return match ? match[1] : null;
}

/**
 * Read the store identifiers out of `mobileAppConfig.ts`. `app.config.js`
 * refers to them through `appIdentity.*`, so matching there finds a property
 * access rather than a value.
 */
export function parseAppIdentity(source) {
  const text = String(source ?? '');
  return {
    bundleId: text.match(/iosBundleIdentifier:\s*["']([^"']+)["']/)?.[1] ?? null,
    androidPackage: text.match(/androidPackage:\s*["']([^"']+)["']/)?.[1] ?? null,
  };
}

/**
 * Who an OTA at `declaredRuntime` reaches, per platform, given what the stores
 * serve. `runtimeVersion` follows `appVersion`, so a store version IS the
 * runtime installed users are on.
 */
export function summarizeReach({ declaredRuntime, ios, android }) {
  const rows = [
    { platform: 'ios', live: ios },
    { platform: 'android', live: android },
  ].map(({ platform, live }) => ({
    platform,
    live,
    reaches:
      live === null ? 'unknown' : live === declaredRuntime ? 'installed users' : 'nobody',
  }));
  return {
    declaredRuntime,
    platforms: rows,
    anyReached: rows.some((r) => r.reaches === 'installed users'),
    anyUnknown: rows.some((r) => r.reaches === 'unknown'),
  };
}

export function formatReach(summary) {
  const lines = [`Source runtime: ${summary.declaredRuntime}`, ''];
  for (const r of summary.platforms) {
    lines.push(
      `  ${r.platform.padEnd(8)} store serves ${String(r.live ?? '(unreadable)').padEnd(10)} → OTA reaches ${r.reaches}`,
    );
  }
  if (!summary.anyReached) {
    lines.push(
      '',
      '  An OTA published at this runtime reaches NOBODY on either store.',
      '  Ship a native release at this version first, or publish from the',
      '  version the stores actually serve.',
    );
  }
  return lines.join('\n');
}

async function fetchJson(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`${url} -> HTTP ${response.status}`);
  return response.json();
}

async function fetchText(url) {
  const response = await fetch(url, {
    headers: { 'user-agent': 'Mozilla/5.0' },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`${url} -> HTTP ${response.status}`);
  return response.text();
}

/**
 * Read both live store versions. Never throws: a platform that cannot be read
 * comes back `null`, because callers use this to ADD audience coverage and a
 * failed read must not be able to remove any.
 */
export async function readStoreVersions({ ascAppId, bundleId, androidPackage }) {
  const out = { ios: null, android: null };
  try {
    out.ios = parseAppleVersion(await fetchJson(`${APPLE_LOOKUP}?id=${ascAppId}`), bundleId);
  } catch {
    /* unreadable stays null */
  }
  try {
    out.android = parsePlayVersion(
      await fetchText(`${PLAY_LISTING}?id=${androidPackage}&hl=en&gl=US`),
    );
  } catch {
    /* unreadable stays null */
  }
  return out;
}

async function main(argv) {
  const { readFileSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const appDir = fileURLToPath(new URL('../apps/app/', import.meta.url));

  const easJson = JSON.parse(readFileSync(`${appDir}eas.json`, 'utf8'));
  const ascAppId = easJson?.submit?.production?.ios?.ascAppId;
  const appConfig = readFileSync(`${appDir}app.config.js`, 'utf8');
  const declaredRuntime = appConfig.match(/^\s*version:\s*"(\d+\.\d+\.\d+)"/m)?.[1] ?? null;
  // app.config.js references these indirectly (appIdentity.*), so read the
  // literals from where they are actually declared.
  const identity = readFileSync(`${appDir}src/config/mobileAppConfig.ts`, 'utf8');
  const { bundleId, androidPackage } = parseAppIdentity(identity);

  if (!declaredRuntime) {
    console.error('[store-live-version] could not read version from app.config.js');
    return 2;
  }

  let ios = null;
  let android = null;
  try {
    ios = parseAppleVersion(await fetchJson(`${APPLE_LOOKUP}?id=${ascAppId}`), bundleId);
  } catch (error) {
    console.error(`[store-live-version] App Store read failed: ${error.message}`);
  }
  try {
    android = parsePlayVersion(await fetchText(`${PLAY_LISTING}?id=${androidPackage}&hl=en&gl=US`));
  } catch (error) {
    console.error(`[store-live-version] Play read failed: ${error.message}`);
  }

  const summary = summarizeReach({ declaredRuntime, ios, android });
  console.log(argv.includes('--json') ? JSON.stringify(summary, null, 2) : formatReach(summary));
  return 0; // reporter, never a gate — see the header
}

if (process.argv[1] && process.argv[1].endsWith('store-live-version.mjs')) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
