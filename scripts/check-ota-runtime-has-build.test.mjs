import assert from 'node:assert/strict';
import { describe, it, test } from 'node:test';

import {
  findRuntimeBuildGap,
  LANE_REQUIRED_PLATFORMS,
  loadProfileChannels,
  loadRuntimeVersionPolicy,
  resolveChannel,
  resolveRuntime,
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

// --- eas-cli 22.0.0 dropped `channel` and `runtimeVersion` from build:list ---

test('resolveChannel prefers the direct field when present', () => {
  assert.equal(
    resolveChannel({ channel: 'production', buildProfile: 'preview' }, { preview: 'preview' }),
    'production',
  );
});

test('resolveChannel falls back to the eas.json profile mapping', () => {
  assert.equal(
    resolveChannel({ channel: null, buildProfile: 'production' }, { production: 'production' }),
    'production',
  );
});

test('resolveChannel stays unresolved for an unmapped profile', () => {
  assert.equal(resolveChannel({ channel: null, buildProfile: 'mystery' }, { production: 'production' }), null);
  assert.equal(resolveChannel({ channel: null, buildProfile: null }, { production: 'production' }), null);
});

test('resolveRuntime falls back to appVersion only under the appVersion policy', () => {
  const build = { runtimeVersion: null, appVersion: '1.0.7' };
  assert.equal(resolveRuntime(build, 'appVersion'), '1.0.7');
  assert.equal(resolveRuntime(build, 'sdkVersion'), null);
  assert.equal(resolveRuntime(build, null), null);
});

test('resolveRuntime prefers the direct field when present', () => {
  assert.equal(resolveRuntime({ runtimeVersion: '1.0.6', appVersion: '1.0.7' }, 'appVersion'), '1.0.6');
});

test('REGRESSION: the real eas-cli 22 shape resolves instead of failing closed on everything', () => {
  // Exactly what `eas build:list --profile production --json` returned on
  // 2026-09-03: both fields null on every record.
  const rows = [
    { platform: 'IOS', status: 'FINISHED', channel: null, runtimeVersion: null, buildProfile: 'production', appVersion: '1.0.7' },
    { platform: 'ANDROID', status: 'FINISHED', channel: null, runtimeVersion: null, buildProfile: 'production', appVersion: '1.0.7' },
  ];
  const withMaps = findRuntimeBuildGap({
    builds: rows,
    channel: 'production',
    declaredRuntimeVersion: '1.0.7',
    profileChannels: { production: 'production' },
    runtimeVersionPolicy: 'appVersion',
  });
  assert.equal(withMaps.ok, true);

  // Without the maps it is the old broken behavior: nothing can ever match.
  const withoutMaps = findRuntimeBuildGap({
    builds: rows,
    channel: 'production',
    declaredRuntimeVersion: '1.0.7',
  });
  assert.deepEqual(withoutMaps.missingPlatforms, ['android', 'ios']);
});

test('a real per-platform gap is still reported, not resolved away', () => {
  // iOS 1.0.7 exists, Android does not — the live 2026-09-03 state.
  const result = findRuntimeBuildGap({
    builds: [
      { platform: 'IOS', status: 'FINISHED', channel: null, runtimeVersion: null, buildProfile: 'production', appVersion: '1.0.7' },
      { platform: 'ANDROID', status: 'FINISHED', channel: null, runtimeVersion: null, buildProfile: 'production', appVersion: '1.0.5' },
    ],
    channel: 'production',
    declaredRuntimeVersion: '1.0.7',
    profileChannels: { production: 'production' },
    runtimeVersionPolicy: 'appVersion',
  });
  assert.equal(result.ok, false);
  assert.deepEqual(result.missingPlatforms, ['android']);
});

test('an unfinished build never counts, even once resolvable', () => {
  const result = findRuntimeBuildGap({
    builds: [
      { platform: 'IOS', status: 'IN_QUEUE', channel: null, runtimeVersion: null, buildProfile: 'production', appVersion: '1.0.7' },
      { platform: 'ANDROID', status: 'ERRORED', channel: null, runtimeVersion: null, buildProfile: 'production', appVersion: '1.0.7' },
    ],
    channel: 'production',
    declaredRuntimeVersion: '1.0.7',
    profileChannels: { production: 'production' },
    runtimeVersionPolicy: 'appVersion',
  });
  assert.deepEqual(result.missingPlatforms, ['android', 'ios']);
});

test('loadProfileChannels reads the real eas.json and maps production', () => {
  const read = () => JSON.stringify({
    build: { production: { channel: 'production' }, preview: { channel: 'preview' }, local: {} },
  });
  assert.deepEqual(loadProfileChannels('eas.json', read), {
    production: 'production',
    preview: 'preview',
  });
});

test('loadProfileChannels degrades to an empty map rather than throwing', () => {
  assert.deepEqual(loadProfileChannels('missing.json', () => { throw new Error('ENOENT'); }), {});
  assert.deepEqual(loadProfileChannels('bad.json', () => 'not json'), {});
});

test('loadRuntimeVersionPolicy matches the app.config.js literal', () => {
  const read = () => 'version: "1.0.7",\n  runtimeVersion: {\n    policy: "appVersion",\n  },';
  assert.equal(loadRuntimeVersionPolicy('app.config.js', read), 'appVersion');
  assert.equal(loadRuntimeVersionPolicy('app.config.js', () => 'no policy here'), null);
  assert.equal(loadRuntimeVersionPolicy('x', () => { throw new Error('ENOENT'); }), null);
});

// --- Option C: a live store version is an additional audience source ---

const REC = (platform, appVersion) => ({
  platform,
  status: 'FINISHED',
  channel: null,
  runtimeVersion: null,
  buildProfile: 'production',
  appVersion,
});
const MAPS = { profileChannels: { production: 'production' }, runtimeVersionPolicy: 'appVersion' };

test('REGRESSION #2394: with no build records at all, a store release still proves the audience', () => {
  // This is the post-migration state: every native build is `eas build --local`,
  // so `eas build:list` is empty forever. Without a store source the guard could
  // never pass again and the hotfix lane would be gated shut.
  const result = findRuntimeBuildGap({
    builds: [],
    channel: 'production',
    declaredRuntimeVersion: '1.0.4',
    storeVersions: { ios: '1.0.4', android: '1.0.4' },
    ...MAPS,
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.provenBy, { android: 'store release', ios: 'store release' });
});

test('a store version below the declared runtime proves nothing', () => {
  const result = findRuntimeBuildGap({
    builds: [],
    channel: 'production',
    declaredRuntimeVersion: '1.0.7',
    storeVersions: { ios: '1.0.4', android: '1.0.5' },
    ...MAPS,
  });
  assert.equal(result.ok, false);
  assert.deepEqual(result.missingPlatforms, ['android', 'ios']);
});

test('store audience applies only to the production channel', () => {
  // `production-closed` maps to the Play alpha track, which the public listing
  // does not report. Crediting it there would invent an audience.
  const result = findRuntimeBuildGap({
    builds: [],
    channel: 'production-closed',
    declaredRuntimeVersion: '1.0.5',
    requiredPlatforms: ['android'],
    storeVersions: { android: '1.0.5' },
    ...MAPS,
  });
  assert.equal(result.ok, false);
  assert.deepEqual(result.missingPlatforms, ['android']);
});

test('an unreadable store contributes nothing and cannot remove build-record coverage', () => {
  const result = findRuntimeBuildGap({
    builds: [REC('IOS', '1.0.7'), REC('ANDROID', '1.0.7')],
    channel: 'production',
    declaredRuntimeVersion: '1.0.7',
    storeVersions: { ios: null, android: null },
    ...MAPS,
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.provenBy, { android: 'build record', ios: 'build record' });
});

test('the two sources combine per platform', () => {
  // The live 1.0.4 case: Android had a build record, iOS is proven by the store.
  const result = findRuntimeBuildGap({
    builds: [REC('ANDROID', '1.0.4')],
    channel: 'production',
    declaredRuntimeVersion: '1.0.4',
    storeVersions: { ios: '1.0.4', android: null },
    ...MAPS,
  });
  assert.equal(result.ok, true);
  assert.equal(result.provenBy.android, 'build record');
  assert.equal(result.provenBy.ios, 'store release');
});

test('omitting storeVersions entirely keeps the previous behavior', () => {
  const result = findRuntimeBuildGap({
    builds: [REC('ANDROID', '1.0.4')],
    channel: 'production',
    declaredRuntimeVersion: '1.0.4',
    ...MAPS,
  });
  assert.equal(result.ok, false);
  assert.deepEqual(result.missingPlatforms, ['ios']);
});

// --- eas-cli 22 renamed these fields; read them, don't infer around them ---

test('resolveChannel reads the nested updateChannel.name before inferring', () => {
  // Profile map deliberately disagrees: the recorded channel must win.
  const build = { channel: null, updateChannel: { name: 'production' }, buildProfile: 'preview' };
  assert.equal(resolveChannel(build, { preview: 'preview' }), 'production');
});

test('resolveRuntime reads the nested runtime.version before inferring', () => {
  // appVersion deliberately disagrees: the recorded runtime must win.
  const build = { runtimeVersion: null, runtime: { version: '1.0.6' }, appVersion: '1.0.7' };
  assert.equal(resolveRuntime(build, 'appVersion'), '1.0.6');
});

test('the flat legacy key still wins over the nested one', () => {
  assert.equal(
    resolveChannel({ channel: 'legacy', updateChannel: { name: 'modern' } }, {}),
    'legacy',
  );
  assert.equal(
    resolveRuntime({ runtimeVersion: '9.9.9', runtime: { version: '1.0.0' } }, 'appVersion'),
    '9.9.9',
  );
});

test('inference still applies when neither field is recorded', () => {
  assert.equal(resolveChannel({ buildProfile: 'production' }, { production: 'production' }), 'production');
  assert.equal(resolveRuntime({ appVersion: '1.0.7' }, 'appVersion'), '1.0.7');
});

test('REGRESSION: the real eas-cli 22 record shape resolves with no inference at all', () => {
  // Exactly the payload shape observed 2026-09-03, and no maps supplied.
  const record = {
    platform: 'IOS',
    status: 'FINISHED',
    updateChannel: { id: '019f9eed', name: 'production' },
    runtime: { id: '01a06595', version: '1.0.7' },
    appVersion: '1.0.7',
  };
  const result = findRuntimeBuildGap({
    builds: [record],
    channel: 'production',
    declaredRuntimeVersion: '1.0.7',
    requiredPlatforms: ['ios'],
  });
  assert.equal(result.ok, true);
  assert.equal(result.provenBy.ios, 'build record');
});
