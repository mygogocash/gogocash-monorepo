import assert from 'node:assert/strict';
import test from 'node:test';
import {
  mapPriority,
  formatIssuePayload,
  isIssueDuplicate,
} from './sync-github-to-linear.mjs';

test('mapPriority maps labels correctly', () => {
  assert.equal(mapPriority([{ name: 'p1' }]), 1);
  assert.equal(mapPriority([{ name: 'urgent' }]), 1);
  assert.equal(mapPriority([{ name: 'critical' }]), 1);
  assert.equal(mapPriority([{ name: 'p2' }]), 2);
  assert.equal(mapPriority([{ name: 'high' }]), 2);
  assert.equal(mapPriority([{ name: 'p3' }]), 4);
  assert.equal(mapPriority([{ name: 'low' }]), 4);
  assert.equal(mapPriority([{ name: 'enhancement' }]), 3);
  assert.equal(mapPriority([]), 3);
});

test('formatIssuePayload formats Linear IssueCreateInput correctly', () => {
  const ghIssue = {
    number: 2625,
    title: 'Wallet shows mixed THB and USD cashback',
    body: 'Details about the bug.',
    labels: [{ name: 'bug' }, { name: 'p2' }],
    url: 'https://github.com/mygogocash/gogocash-monorepo/issues/2625',
  };

  const payload = formatIssuePayload(ghIssue, 'team-123');
  assert.equal(payload.teamId, 'team-123');
  assert.equal(payload.title, '[GH #2625] Wallet shows mixed THB and USD cashback');
  assert.equal(payload.priority, 2);
  assert.ok(payload.description.includes('Details about the bug.'));
  const urls = payload.description.match(/https?:\/\/[^\s)>\]"']+/gi) ?? [];
  assert.ok(
    urls.some((rawUrl) => {
      try {
        const parsed = new URL(rawUrl);
        return (
          parsed.protocol === 'https:' &&
          parsed.hostname === 'github.com' &&
          parsed.pathname === '/mygogocash/gogocash-monorepo/issues/2625'
        );
      } catch {
        return false;
      }
    }),
  );
});

test('isIssueDuplicate detects existing issues by GH tag and URL', () => {
  const ghIssue = {
    number: 2625,
    url: 'https://github.com/mygogocash/gogocash-monorepo/issues/2625',
  };

  const existingIssues = [
    { title: 'Some ticket with [GH #2625]', description: '' },
    { title: 'Different ticket', description: 'See https://github.com/mygogocash/gogocash-monorepo/issues/2625' },
    { title: 'Third ticket', description: 'GH #2625 was mentioned' },
  ];

  assert.equal(isIssueDuplicate(ghIssue, [existingIssues[0]]), true);
  assert.equal(isIssueDuplicate(ghIssue, [existingIssues[1]]), true);
  assert.equal(isIssueDuplicate(ghIssue, [existingIssues[2]]), true);
  assert.equal(isIssueDuplicate(ghIssue, [{ title: 'Unrelated ticket', description: 'Clean' }]), false);
});
