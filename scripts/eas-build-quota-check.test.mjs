import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  EAS_LIST_LIMIT_MAX,
  FREE_MONTHLY_LIMITS,
  compareToBaseline,
  formatReconciliation,
  formatReport,
  monthStartUtc,
  pageCoversMonth,
  summarizeBuildQuota,
} from './eas-build-quota-check.mjs';

const NOW = new Date('2026-09-03T17:37:00Z');

/** n builds on the given platform, spaced an hour apart from `startIso`. */
function builds(platform, n, startIso, status = 'FINISHED') {
  const start = Date.parse(startIso);
  return Array.from({ length: n }, (_, i) => ({
    platform,
    status,
    createdAt: new Date(start + i * 3_600_000).toISOString(),
  }));
}

test('month start is the first instant of the UTC calendar month', () => {
  assert.equal(monthStartUtc(NOW), '2026-09-01T00:00:00.000Z');
  assert.equal(monthStartUtc(new Date('2026-01-31T23:59:59Z')), '2026-01-01T00:00:00.000Z');
});

test('counts only current-month builds, split by platform', () => {
  const s = summarizeBuildQuota(
    [
      ...builds('IOS', 2, '2026-09-02T00:00:00Z'),
      ...builds('ANDROID', 5, '2026-09-01T06:00:00Z'),
      ...builds('ANDROID', 9, '2026-08-20T00:00:00Z'), // previous month, must not count
    ],
    { now: NOW },
  );
  const byPlatform = Object.fromEntries(s.platforms.map((p) => [p.platform, p]));
  assert.equal(byPlatform.IOS.count, 2);
  assert.equal(byPlatform.ANDROID.count, 5);
  assert.equal(s.status, 'ok');
});

test('reproduces the real 2026-09-03 reading: iOS 2 / Android 5, ok', () => {
  const s = summarizeBuildQuota(
    [...builds('IOS', 2, '2026-09-02T00:00:00Z'), ...builds('ANDROID', 5, '2026-09-01T06:00:00Z')],
    { now: NOW },
  );
  assert.equal(s.status, 'ok');
  assert.deepEqual(
    s.platforms.map((p) => [p.platform, p.count, p.remaining]),
    [['IOS', 2, 13], ['ANDROID', 5, 10]],
  );
});

test('warns at 60% of the limit, not only when exhausted', () => {
  const s = summarizeBuildQuota(builds('IOS', 9, '2026-09-01T00:00:00Z'), { now: NOW });
  const ios = s.platforms.find((p) => p.platform === 'IOS');
  assert.equal(ios.count, 9);
  assert.equal(ios.status, 'warn');
  assert.equal(s.status, 'warn');
});

test('reports over once the platform limit is reached', () => {
  const s = summarizeBuildQuota(builds('ANDROID', FREE_MONTHLY_LIMITS.ANDROID, '2026-09-01T00:00:00Z'), {
    now: NOW,
    listLimit: 100, // keep this case about the limit, not about truncation
  });
  assert.equal(s.status, 'over');
  assert.equal(s.platforms.find((p) => p.platform === 'ANDROID').remaining, 0);
});

test('counts ERRORED and CANCELED builds — refund behavior is undocumented', () => {
  const s = summarizeBuildQuota(
    [
      ...builds('ANDROID', 5, '2026-09-01T00:00:00Z', 'ERRORED'),
      ...builds('ANDROID', 4, '2026-09-02T00:00:00Z', 'CANCELED'),
    ],
    { now: NOW },
  );
  assert.equal(s.platforms.find((p) => p.platform === 'ANDROID').count, 9);
  assert.equal(s.status, 'warn');
});

test('a full page whose oldest record is inside the month is UNKNOWN, never ok', () => {
  // 50 records all within September: older September builds may be hidden.
  const page = builds('ANDROID', EAS_LIST_LIMIT_MAX, '2026-09-01T00:00:00Z');
  const s = summarizeBuildQuota(page, { now: NOW });
  assert.equal(s.covered, false);
  assert.equal(s.status, 'unknown');
  for (const p of s.platforms) assert.equal(p.status, 'unknown');
});

test('a truncated page reporting few in-month builds still refuses to say ok', () => {
  // Full page, but only 1 September build visible — the rest of the page is
  // also September. Naive counting would report a comfortable 1/15.
  const page = builds('IOS', EAS_LIST_LIMIT_MAX, '2026-09-01T00:00:00Z');
  const s = summarizeBuildQuota(page, { now: NOW });
  assert.notEqual(s.status, 'ok');
  assert.match(formatReport(s), /UNKNOWN/);
});

test('a full page reaching back past the month start is trusted', () => {
  const page = [
    ...builds('IOS', 2, '2026-09-02T00:00:00Z'),
    ...builds('ANDROID', 48, '2026-08-01T00:00:00Z'),
  ];
  assert.equal(page.length, EAS_LIST_LIMIT_MAX);
  const s = summarizeBuildQuota(page, { now: NOW });
  assert.equal(s.covered, true);
  assert.equal(s.status, 'ok');
});

test('a short page is always trusted', () => {
  assert.equal(
    pageCoversMonth(builds('IOS', 3, '2026-09-01T00:00:00Z'), {
      limit: EAS_LIST_LIMIT_MAX,
      monthStart: '2026-09-01T00:00:00.000Z',
    }),
    true,
  );
});

test('an empty list is covered and ok', () => {
  const s = summarizeBuildQuota([], { now: NOW });
  assert.equal(s.covered, true);
  assert.equal(s.status, 'ok');
});

const BASELINE = {
  capturedAt: '2026-09-03T19:03:00Z',
  monthStart: '2026-09-01T00:00:00.000Z',
  platforms: { IOS: 2, ANDROID: 5 },
};

function liveWith(ios, android) {
  return summarizeBuildQuota(
    [
      ...builds('IOS', ios, '2026-09-02T00:00:00Z'),
      ...builds('ANDROID', android, '2026-09-01T06:00:00Z'),
    ],
    { now: NOW },
  );
}

test('a quiet interval reports zero drift on every platform', () => {
  const c = compareToBaseline(liveWith(2, 5), BASELINE);
  assert.equal(c.comparable, true);
  assert.equal(c.quiet, true);
  assert.deepEqual(c.drift.map((d) => d.delta), [0, 0]);
  assert.deepEqual(c.recordCount, { IOS: 2, ANDROID: 5 });
});

test('new cloud builds show as drift and are explicitly NOT blamed on local builds', () => {
  const c = compareToBaseline(liveWith(4, 5), BASELINE);
  assert.equal(c.quiet, false);
  assert.equal(c.drift.find((d) => d.platform === 'IOS').delta, 2);
  const text = formatReconciliation(liveWith(4, 5), c, BASELINE);
  assert.match(text, /does NOT/);
  assert.match(text, /local builds never appear here/);
});

test('reconciliation states the discriminator against the dashboard', () => {
  const summary = liveWith(2, 5);
  const text = formatReconciliation(summary, compareToBaseline(summary, BASELINE), BASELINE);
  // The whole point: the comparison is dashboard-vs-record-count, not before-vs-after.
  assert.match(text, /dashboard >  record count  → the excess IS local builds drawing quota/);
  assert.match(text, /dashboard == record count  → local builds do NOT draw quota/);
  assert.match(text, /IOS      record count = 2/);
  assert.match(text, /ANDROID  record count = 5/);
});

test('a baseline from a different month refuses to compare', () => {
  const c = compareToBaseline(liveWith(2, 5), { ...BASELINE, monthStart: '2026-08-01T00:00:00.000Z' });
  assert.equal(c.comparable, false);
  assert.match(c.reason, /2026-08-01/);
  assert.match(formatReconciliation(liveWith(2, 5), c, BASELINE), /Cannot reconcile/);
});

test('the committed baseline matches what the checked-in file claims', async () => {
  const { readFileSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const dir = fileURLToPath(new URL('.', import.meta.url));
  const onDisk = JSON.parse(readFileSync(`${dir}eas-build-quota-baseline.json`, 'utf8'));
  assert.equal(onDisk.monthStart, '2026-09-01T00:00:00.000Z');
  assert.deepEqual(onDisk.platforms, { IOS: 2, ANDROID: 5 });
  // The experiment this baseline exists to settle produced no build record.
  assert.equal(onDisk.localBuildUnderTest.producedBuildRecord, false);
});
