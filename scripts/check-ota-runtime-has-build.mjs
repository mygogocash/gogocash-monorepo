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
export function findRuntimeBuildGap({
  builds,
  channel = 'production',
  declaredRuntimeVersion,
  requiredPlatforms = REQUIRED_PLATFORMS,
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
          String(build?.channel ?? '') === channel &&
          String(build?.runtimeVersion ?? '') === runtime,
      )
      .map((build) => String(build.platform ?? '').toLowerCase()),
  );

  const missingPlatforms = requiredPlatforms.filter(
    (platform) => !covered.has(platform),
  );

  if (missingPlatforms.length === 0) {
    return { missingPlatforms: [], ok: true, runtime };
  }

  return {
    missingPlatforms,
    ok: false,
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

  const result = findRuntimeBuildGap({
    builds: readBuilds(readFileSync(buildJsonPath, 'utf8')),
    channel,
    declaredRuntimeVersion,
    requiredPlatforms,
  });

  if (result.ok) {
    console.log(
      `[check-ota-runtime-has-build] OK — runtime ${result.runtime} has a finished ${channel} build on ${requiredPlatforms.join(' + ')}.`,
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
