import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  formatReach,
  parseAppIdentity,
  parseAppleVersion,
  parsePlayVersion,
  summarizeReach,
} from './store-live-version.mjs';

test('parseAppleVersion reads the live version from the lookup payload', () => {
  const payload = { resultCount: 1, results: [{ bundleId: 'co.gogocash.app', version: '1.0.4' }] };
  assert.equal(parseAppleVersion(payload, 'co.gogocash.app'), '1.0.4');
});

test('parseAppleVersion refuses a payload for a different bundle id', () => {
  const payload = { results: [{ bundleId: 'com.someone.else', version: '9.9.9' }] };
  assert.equal(parseAppleVersion(payload, 'co.gogocash.app'), null);
});

test('parseAppleVersion returns null rather than a malformed version', () => {
  assert.equal(parseAppleVersion({ results: [{ bundleId: 'x', version: 'Varies' }] }, 'x'), null);
  assert.equal(parseAppleVersion({ results: [] }, 'x'), null);
  assert.equal(parseAppleVersion({}, 'x'), null);
});

test('parsePlayVersion reads the version out of the listing literal', () => {
  assert.equal(parsePlayVersion('junk [[["1.0.5"]] more junk'), '1.0.5');
});

test('parsePlayVersion returns null when the page shape changes', () => {
  // A wrong version here would be worse than no version.
  assert.equal(parsePlayVersion('<div>Varies with device</div>'), null);
  assert.equal(parsePlayVersion(''), null);
  assert.equal(parsePlayVersion(null), null);
});

test('parseAppIdentity reads both identifiers from mobileAppConfig', () => {
  const source = `export const appIdentity = {
  iosBundleIdentifier: "co.gogocash.app",
  androidPackage: "co.gogocash.app",
};`;
  assert.deepEqual(parseAppIdentity(source), {
    bundleId: 'co.gogocash.app',
    androidPackage: 'co.gogocash.app',
  });
  assert.deepEqual(parseAppIdentity(''), { bundleId: null, androidPackage: null });
});

test('a runtime matching the store version reaches installed users', () => {
  const s = summarizeReach({ declaredRuntime: '1.0.4', ios: '1.0.4', android: '1.0.4' });
  assert.equal(s.anyReached, true);
  assert.ok(s.platforms.every((p) => p.reaches === 'installed users'));
});

test('REGRESSION: the live 2026-09-03 state reaches nobody on either store', () => {
  // Source at 1.0.7 while the App Store serves 1.0.4 and Play serves 1.0.5.
  const s = summarizeReach({ declaredRuntime: '1.0.7', ios: '1.0.4', android: '1.0.5' });
  assert.equal(s.anyReached, false);
  assert.deepEqual(s.platforms.map((p) => p.reaches), ['nobody', 'nobody']);
  assert.match(formatReach(s), /reaches NOBODY on either store/);
});

test('an unreadable store is unknown, never silently "reached"', () => {
  const s = summarizeReach({ declaredRuntime: '1.0.7', ios: null, android: '1.0.7' });
  assert.equal(s.anyUnknown, true);
  assert.equal(s.platforms.find((p) => p.platform === 'ios').reaches, 'unknown');
  assert.match(formatReach(s), /\(unreadable\)/);
});

test('a partial match still warns for the platform that reaches nobody', () => {
  const s = summarizeReach({ declaredRuntime: '1.0.5', ios: '1.0.4', android: '1.0.5' });
  assert.equal(s.anyReached, true);
  assert.equal(s.platforms.find((p) => p.platform === 'ios').reaches, 'nobody');
});
