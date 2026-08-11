import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { findRuntimeBuildGap } from './check-ota-runtime-has-build.mjs';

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
});
