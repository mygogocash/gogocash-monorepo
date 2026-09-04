#!/usr/bin/env node
/**
 * Guard: refuse to treat an OTA channel as deliverable when the runtime it
 * targets has no released binary.
 *
 * WHY THIS EXISTS (2026-08-11). `apps/app/app.config.js` sets
 * `runtimeVersion: { policy: "appVersion" }`, so bumping `version` mints a NEW
 * runtime. `version` went to "0.5.0" on 2026-08-10 (RevenueCat, PR #1662) and no
 * 0.5.0 binary was ever built. Expo delivers an update only to binaries whose
 * runtime matches, so every `eas update --channel production` published after
 * that date went to a runtime with ZERO installs. The publish printed
 * "Published!", exited 0, and reached nobody — for a day and a half, silently.
 * It surfaced only because someone hand-compared `eas build:list` against a
 * physical device.
 *
 * That is the whole failure class this closes: a green deploy with an empty
 * audience. The check is deliberately about RELEASED BINARIES, not about whether
 * the publish succeeded — `scripts/deployment/eas-update-proof.mjs` already
 * covers the latter, and it was green throughout the incident.
 *
 * Usage (fail-closed; both inputs required):
 *   DECLARED_RUNTIME_VERSION=0.5.0 \
 *   EAS_BUILD_JSON=/tmp/builds.json \
 *   node scripts/check-ota-runtime-has-build.mjs
 *
 * Produce the input with:
 *   eas build:list --profile production --limit 50 --json --non-interactive > /tmp/builds.json
 */

const REQUIRED_PLATFORMS = Object.freeze(['android', 'ios']);
const DELIVERABLE_STATUS = 'FINISHED';

/**
 * A build only proves an audience exists when it is finished, on the channel the
 * update targets, and on the runtime the update targets. Anything weaker — a
 * build still running, one that errored, or a staging binary — cannot receive a
 * production-channel update, so counting it would recreate the exact silent gap
 * this guard closes.
 */
/**
 * `eas build:list --json` RENAMED `channel` and `runtimeVersion` — it did not
 * drop them.
 *
 * The first fix here was written on the belief the data was gone, because the
 * flat `channel` and `runtimeVersion` keys read `null` on all 50 records under
 * eas-cli 22.0.0. They were relocated and nested:
 *
 *   channel: "production"     ->  updateChannel: { id, name: "production" }
 *   runtimeVersion: "1.0.7"   ->  runtime:       { id, version: "1.0.7" }
 *
 * That mattered because this guard matched the flat keys, so `covered` was
 * always empty and the reported gap was always [android, ios] — it could never
 * pass, while sitting immediately before `eas update` in
 * `scripts/ota-update-production.sh`. A fail-closed audience check that cannot
 * pass does not protect the hotfix lane, it removes it.
 *
 * Resolution order, most authoritative first:
 *
 *   1. the flat legacy key, for older payloads
 *   2. the nested modern field — what EAS actually recorded for that build
 *   3. inference: `eas.json` build[profile].channel, and `appVersion` when
 *      `runtimeVersion.policy = "appVersion"`
 *
 * Step 3 is a fallback, not the primary path. It agrees with step 2 today, but
 * it would diverge for a build whose channel was overridden at build time or a
 * project on a different runtime policy, and inferring a value that EAS already
 * recorded is how a guard silently drifts from the thing it is guarding.
 *
 * Unresolved stays unresolved. `null` never equals the target, so a build we
 * cannot place still fails to count — the fail-closed posture is unchanged.
 */
export function resolveChannel(build, profileChannels = {}) {
  const direct = build?.channel;
  if (typeof direct === 'string' && direct !== '') return direct;
  const nested = build?.updateChannel?.name;
  if (typeof nested === 'string' && nested !== '') return nested;
  const profile = build?.buildProfile;
  if (typeof profile !== 'string' || profile === '') return null;
  const mapped = profileChannels[profile];
  return typeof mapped === 'string' && mapped !== '' ? mapped : null;
}

export function resolveRuntime(build, runtimeVersionPolicy = null) {
  const direct = build?.runtimeVersion;
  if (typeof direct === 'string' && direct !== '') return direct;
  const nested = build?.runtime?.version;
  if (typeof nested === 'string' && nested !== '') return nested;
  if (runtimeVersionPolicy !== 'appVersion') return null;
  const appVersion = build?.appVersion;
  return typeof appVersion === 'string' && appVersion !== '' ? appVersion : null;
}

export function findRuntimeBuildGap({
  builds,
  channel = 'production',
  declaredRuntimeVersion,
  requiredPlatforms = REQUIRED_PLATFORMS,
  profileChannels = {},
  runtimeVersionPolicy = null,
  storeVersions = {},
}) {
  if (
    typeof declaredRuntimeVersion !== 'string' ||
    declaredRuntimeVersion.trim() === ''
  ) {
    // Loud, not lenient: a guard that no-ops when it cannot read the version
    // leaves the dashboard green and the audience empty, which is the state it
    // was written to end.
    throw new Error(
      'declaredRuntimeVersion is required — refusing to report on an unknown runtime.',
    );
  }

  const runtime = declaredRuntimeVersion.trim();
  const rows = Array.isArray(builds) ? builds : [];
  const covered = new Set(
    rows
      .filter(
        (build) =>
          String(build?.status ?? '').toUpperCase() === DELIVERABLE_STATUS &&
          resolveChannel(build, profileChannels) === channel &&
          resolveRuntime(build, runtimeVersionPolicy) === runtime,
      )
      .map((build) => String(build.platform ?? '').toLowerCase()),
  );

  // A live store version is a STRONGER audience proof than a build record: it
  // means users can install that runtime, not merely that a binary was made.
  // Only the `production` channel maps to a public store listing -- the alpha
  // and internal tracks behind the other channels are not what these reads see,
  // so crediting them there would invent an audience.
  const storeCovered = new Set(
    channel === 'production'
      ? Object.entries(storeVersions)
          .filter(([, version]) => typeof version === 'string' && version === runtime)
          .map(([platform]) => platform.toLowerCase())
      : [],
  );

  const missingPlatforms = requiredPlatforms.filter(
    (platform) => !covered.has(platform) && !storeCovered.has(platform),
  );

  const provenBy = Object.fromEntries(
    requiredPlatforms
      .filter((platform) => covered.has(platform) || storeCovered.has(platform))
      .map((platform) => [
        platform,
        storeCovered.has(platform) ? 'store release' : 'build record',
      ]),
  );

  if (missingPlatforms.length === 0) {
    return { missingPlatforms: [], ok: true, runtime, provenBy };
  }

  return {
    missingPlatforms,
    ok: false,
    provenBy,
    reason:
      `No finished ${channel} build exists at runtime ${runtime} for: ` +
      `${missingPlatforms.join(', ')}. An OTA published to ${channel} would ` +
      `reach zero installs on those platforms. Build and release ${runtime} ` +
      `before relying on an update reaching users.`,
    runtime,
  };
}

function readBuilds(rawJson) {
  const parsed = JSON.parse(rawJson);
  // `eas build:list --json` returns a bare array; tolerate a wrapper so a CLI
  // shape change degrades to a clear error rather than a vacuous pass.
  if (Array.isArray(parsed)) return parsed;
  if (Array.isArray(parsed?.builds)) return parsed.builds;
  throw new Error(
    'EAS_BUILD_JSON did not contain a build array — refusing to pass on an unreadable list.',
  );
}

/**
 * Platforms an update must find a binary on, per lane. `production` publishes
 * `--platform all`, so a missing iOS binary there is a real empty audience;
 * `production-closed` is android-only by design, and demanding iOS would block
 * that lane over a platform it never ships to.
 */
export const LANE_REQUIRED_PLATFORMS = Object.freeze({
  production: REQUIRED_PLATFORMS,
  'production-closed': Object.freeze(['android']),
});

/**
 * Read `eas.json`'s buildProfile -> channel map. Missing or unreadable yields
 * an empty map, which resolves nothing and therefore weakens nothing.
 */
export function loadProfileChannels(easJsonPath, readFile) {
  try {
    const parsed = JSON.parse(readFile(easJsonPath, 'utf8'));
    const profiles = parsed?.build ?? {};
    return Object.fromEntries(
      Object.entries(profiles)
        .filter(([, cfg]) => typeof cfg?.channel === 'string' && cfg.channel !== '')
        .map(([name, cfg]) => [name, cfg.channel]),
    );
  } catch {
    return {};
  }
}

/**
 * Read the `runtimeVersion.policy` string out of `app.config.js` textually.
 * Evaluating the config would execute plugin code and read the environment for
 * a single string, so this matches the literal instead and returns null when it
 * cannot -- which leaves runtimes unresolved rather than guessed.
 */
export function loadRuntimeVersionPolicy(appConfigPath, readFile) {
  try {
    const source = readFile(appConfigPath, 'utf8');
    const match = source.match(/runtimeVersion:\s*\{\s*policy:\s*["']([^"']+)["']/);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

async function main() {
  const { readFileSync } = await import('node:fs');
  const declaredRuntimeVersion = process.env.DECLARED_RUNTIME_VERSION ?? '';
  const buildJsonPath = process.env.EAS_BUILD_JSON ?? '';
  const channel = process.env.OTA_CHANNEL ?? 'production';
  if (!buildJsonPath) {
    throw new Error(
      'EAS_BUILD_JSON must point at `eas build:list --json` output.',
    );
  }
  const requiredPlatforms = LANE_REQUIRED_PLATFORMS[channel];
  if (!requiredPlatforms) {
    // Fail closed on an unknown lane rather than quietly checking production
    // and printing OK for a channel nobody examined.
    throw new Error(
      `OTA_CHANNEL must be one of: ${Object.keys(LANE_REQUIRED_PLATFORMS).join(', ')}.`,
    );
  }

  const { fileURLToPath } = await import('node:url');
  const appDir = fileURLToPath(new URL('../apps/app/', import.meta.url));
  const easJsonRaw = (() => {
    try {
      return JSON.parse(readFileSync(`${appDir}eas.json`, 'utf8'));
    } catch {
      return null;
    }
  })();
  const profileChannels = loadProfileChannels(`${appDir}eas.json`, readFileSync);
  const runtimeVersionPolicy = loadRuntimeVersionPolicy(
    `${appDir}app.config.js`,
    readFileSync,
  );

  // Store audience (Option C). Additive only: an unreadable store contributes
  // nothing and the build-record path is unchanged, so this can raise coverage
  // but never lower it. Skipped entirely with OTA_SKIP_STORE_AUDIENCE=1.
  let storeVersions = {};
  if (process.env.OTA_SKIP_STORE_AUDIENCE !== '1') {
    try {
      const identityFile = readFileSync(`${appDir}src/config/mobileAppConfig.ts`, 'utf8');
      const { parseAppIdentity, readStoreVersions } = await import('./store-live-version.mjs');
      const { bundleId, androidPackage } = parseAppIdentity(identityFile);
      const ascAppId = easJsonRaw?.submit?.production?.ios?.ascAppId;
      storeVersions = await readStoreVersions({ ascAppId, bundleId, androidPackage });
    } catch (error) {
      console.warn(`[check-ota-runtime-has-build] store audience unavailable: ${error.message}`);
    }
  }

  const result = findRuntimeBuildGap({
    builds: readBuilds(readFileSync(buildJsonPath, 'utf8')),
    channel,
    declaredRuntimeVersion,
    requiredPlatforms,
    profileChannels,
    runtimeVersionPolicy,
    storeVersions,
  });

  if (result.ok) {
    const how = Object.entries(result.provenBy ?? {})
      .map(([platform, source]) => `${platform} via ${source}`)
      .join(', ');
    console.log(
      `[check-ota-runtime-has-build] OK — runtime ${result.runtime} has an audience on ${channel}: ${how}.`,
    );
    return;
  }

  console.error(`[check-ota-runtime-has-build] ${result.reason}`);
  process.exitCode = 1;
}

const isDirectRun =
  process.argv[1] && process.argv[1].endsWith('check-ota-runtime-has-build.mjs');
if (isDirectRun) {
  main().catch((error) => {
    console.error(`[check-ota-runtime-has-build] ${error.message}`);
    process.exitCode = 1;
  });
}
