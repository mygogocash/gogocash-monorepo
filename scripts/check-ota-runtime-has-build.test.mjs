import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  findRuntimeBuildGap,
  LANE_REQUIRED_PLATFORMS,
} from './check-ota-runtime-has-build.mjs';

/**
 * The failure this guard exists to catch, observed 2026-08-11.
 *
 * `apps/app/app.config.js` declared `version: "0.5.0"` on 2026-08-10 (RevenueCat,
 * PR #1662) and `runtimeVersion` follows `appVersion`. No 0.5.0 binary was ever
 * built. Every `eas update --channel production` published after that date
 * therefore targeted a runtime with ZERO installs: the publish reported
 * "Published!", exited 0, and reached nobody. Nothing in CI or CD said a word —
 * it was caught only by hand-comparing `eas build:list` against a device.
 */
const finished = (platform, runtimeVersion, extra = {}) => ({
  platform,
  runtimeVersion,
  status: 'FINISHED',
  channel: 'production',
  ...extra,
});

describe('findRuntimeBuildGap', () => {
  it('given a finished build on every platform at the declared runtime > then reports no gap', () => {
    const result = findRuntimeBuildGap({
      builds: [finished('ANDROID', '0.5.0'), finished('IOS', '0.5.0')],
      declaredRuntimeVersion: '0.5.0',
    });

    assert.equal(result.ok, true);
    assert.deepEqual(result.missingPlatforms, []);
  });

  it('given no build at all at the declared runtime > then reports both platforms missing', () => {
    // The exact 2026-08-11 state: latest builds are 0.4.0, source says 0.5.0.
    const result = findRuntimeBuildGap({
      builds: [finished('ANDROID', '0.4.0'), finished('IOS', '0.4.0')],
      declaredRuntimeVersion: '0.5.0',
    });

    assert.equal(result.ok, false);
    assert.deepEqual(result.missingPlatforms, ['android', 'ios']);
    assert.match(result.reason, /0\.5\.0/);
  });

  it('given only android built at the declared runtime > then reports ios missing', () => {
    // Also a real 2026-08-11 state, one build later.
    const result = findRuntimeBuildGap({
      builds: [finished('ANDROID', '0.5.0'), finished('IOS', '0.4.0')],
      declaredRuntimeVersion: '0.5.0',
    });

    assert.equal(result.ok, false);
    assert.deepEqual(result.missingPlatforms, ['ios']);
  });

  it('given the only matching build is still in progress or errored > then it does not count', () => {
    // An unfinished build cannot receive an update. Counting it as coverage would
    // reopen the same silent gap for as long as the build runs — or forever, if
    // it fails.
    const result = findRuntimeBuildGap({
      builds: [
        finished('ANDROID', '0.5.0', { status: 'IN_PROGRESS' }),
        finished('IOS', '0.5.0', { status: 'ERRORED' }),
      ],
      declaredRuntimeVersion: '0.5.0',
    });

    assert.equal(result.ok, false);
    assert.deepEqual(result.missingPlatforms, ['android', 'ios']);
  });

  it('given a matching build on a different channel > then it does not count', () => {
    // A staging binary cannot receive a production-channel update.
    const result = findRuntimeBuildGap({
      builds: [
        finished('ANDROID', '0.5.0', { channel: 'staging' }),
        finished('IOS', '0.5.0', { channel: 'beta' }),
      ],
      declaredRuntimeVersion: '0.5.0',
    });

    assert.equal(result.ok, false);
    assert.deepEqual(result.missingPlatforms, ['android', 'ios']);
  });

  it('given an empty build list > then reports a gap rather than passing vacuously', () => {
    // A failed or empty `eas build:list` must never read as "all good".
    const result = findRuntimeBuildGap({
      builds: [],
      declaredRuntimeVersion: '0.5.0',
    });

    assert.equal(result.ok, false);
    assert.deepEqual(result.missingPlatforms, ['android', 'ios']);
  });

  it('given a missing declared runtime version > then it throws instead of passing', () => {
    // Fail loud: a guard that silently no-ops when it cannot read the version is
    // worse than no guard, because the dashboard still shows green.
    assert.throws(
      () => findRuntimeBuildGap({ builds: [], declaredRuntimeVersion: '' }),
      /declaredRuntimeVersion/,
    );
  });

  it('given the android-only closed lane > then an absent iOS binary is not a gap', () => {
    // production-closed publishes --platform android. Requiring iOS there would
    // block the lane over a platform it never ships to.
    const result = findRuntimeBuildGap({
      builds: [finished('ANDROID', '0.6.0', { channel: 'production-closed' })],
      channel: 'production-closed',
      declaredRuntimeVersion: '0.6.0',
      requiredPlatforms: LANE_REQUIRED_PLATFORMS['production-closed'],
    });

    assert.equal(result.ok, true);
  });

  it('given a production-channel binary only > then the closed lane still reports a gap', () => {
    // Channel is part of deliverability: a production binary cannot receive a
    // production-closed update, so counting it would recreate the silent gap.
    const result = findRuntimeBuildGap({
      builds: [finished('ANDROID', '0.6.0')],
      channel: 'production-closed',
      declaredRuntimeVersion: '0.6.0',
      requiredPlatforms: LANE_REQUIRED_PLATFORMS['production-closed'],
    });

    assert.equal(result.ok, false);
    assert.deepEqual(result.missingPlatforms, ['android']);
  });
});

describe('LANE_REQUIRED_PLATFORMS', () => {
  it('given the production lane > then both platforms must have a binary', () => {
    assert.deepEqual(LANE_REQUIRED_PLATFORMS.production, ['android', 'ios']);
  });

  it('given an unknown lane > then no platform list exists to check against', () => {
    // The CLI turns this absence into a thrown error rather than defaulting to
    // production, so an unrecognised channel cannot report OK unexamined.
    assert.equal(LANE_REQUIRED_PLATFORMS.staging, undefined);
  });
});

describe('ota-update-production.sh wiring', () => {
  it('given the production OTA wrapper > then it runs this guard before publishing', async () => {
    // The guard shipped 2026-08-11 and was called from nowhere; on 2026-08-13 a
    // publish into empty runtime 0.6.0 was caught only by running it by hand.
    const { readFileSync } = await import('node:fs');
    const source = readFileSync(
      new URL('./ota-update-production.sh', import.meta.url),
      'utf8',
    );

    const guardIndex = source.indexOf('check-ota-runtime-has-build.mjs');
    const publishIndex = source.indexOf('eas update');

    assert.ok(guardIndex > -1, 'wrapper must invoke the runtime-audience guard');
    assert.ok(
      guardIndex < publishIndex,
      'guard must run before the publish, not after it',
    );
    assert.match(source, /OTA_CHANNEL="\$LANE"/);
    assert.match(source, /DECLARED_RUNTIME_VERSION="\$\(/);
  });
});
