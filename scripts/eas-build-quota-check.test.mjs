import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  EAS_LIST_LIMIT_MAX,
  FREE_MONTHLY_LIMITS,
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
