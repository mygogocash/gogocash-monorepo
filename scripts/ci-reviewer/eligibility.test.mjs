import assert from 'node:assert/strict';
import test from 'node:test';
import { FILE_CAP, decideEligibility, hasDashPath, isProtectedPath, needsRecordedSuites } from './eligibility.mjs';

function fixture(overrides = {}) {
  return {
    tier: 'low',
    hidden: { status: 0, stdout: 'hidden scan clean.' },
    founderLocked: false,
    founderLock: { status: 0, stdout: 'founder-lock: ok' },
    paths: ['docs/note.md'],
    ...overrides,
  };
}

test('the default fixture is eligible', () => {
  assert.deepEqual(decideEligibility(fixture()), {
    eligible: true,
    reason: null,
    clause: null,
  });
});

test('each eligibility clause fails closed on its own', () => {
  const cases = [
    [fixture({ paths: ['--repo', 'docs/note.md'] }), 'dash path', 'no-dash-path'],
    [fixture({ tier: '' }), 'eligibility unknown', 'tier-parsed'],
    [fixture({ hidden: { status: 2, stdout: '' } }), 'eligibility unknown', 'hidden-parseable'],
    [fixture({ hidden: { status: 0, stdout: 'dirty' } }), 'hidden code', 'hidden-clean'],
    [fixture({ tier: 'high' }), 'tier', 'tier-low-or-medium'],
    [fixture({ founderLocked: true }), 'founder locked', 'founder-locked-json'],
    [fixture({ founderLock: { status: 2, stdout: '' } }), 'eligibility unknown', 'founder-lock-readable'],
    [fixture({ founderLock: { status: 1, stdout: '' } }), 'founder-lock', 'founder-lock-ok'],
    [fixture({ founderLock: { status: 0, stdout: 'no' } }), 'founder-lock', 'founder-lock-ok'],
    [fixture({ paths: Array.from({ length: 101 }, () => 'docs/note.md') }), 'file cap', 'file-cap'],
    [fixture({ paths: ['scripts/ci/foo.mjs'] }), 'protected path', 'protected-path'],
  ];
  for (const [input, reason, clause] of cases) {
    assert.deepEqual(decideEligibility(input), { eligible: false, reason, clause });
  }
});

test('protected paths stop at the directory boundary', () => {
  assert.equal(isProtectedPath('scripts/ci/foo.mjs'), true);
  assert.equal(isProtectedPath('scripts/ci-reviewer/runner.mjs'), true);
  assert.equal(isProtectedPath('scripts/risk-tier.mjs'), true);
  assert.equal(isProtectedPath('.depot/workflows/ci.yml'), true);
  assert.equal(isProtectedPath('scripts/city'), false);
  assert.equal(decideEligibility(fixture({ paths: ['scripts/city'] })).eligible, true);
});

test('medium tier and the other protected roots stay pinned', () => {
  assert.equal(decideEligibility(fixture({ tier: 'medium' })).eligible, true);
  assert.equal(FILE_CAP, 100);
  assert.equal(decideEligibility(fixture({
    paths: Array.from({ length: 100 }, () => 'docs/note.md'),
  })).eligible, true);
  assert.equal(isProtectedPath('.github/workflows/ci.yml'), true);
  assert.equal(isProtectedPath('.claude/settings.json'), true);
  assert.equal(isProtectedPath('scripts/agent-hooks/guard.mjs'), true);
  assert.equal(isProtectedPath('scripts/risk-tier.config.json'), true);
  assert.equal(decideEligibility(fixture({ paths: ['.github/workflows/ci.yml'] })).reason, 'protected path');
  assert.equal(decideEligibility(fixture({ tier: 'high' })).eligible, false);
});

// Round 4.

test('a path that starts with a dash is refused first, whatever the classifier said', () => {
  // The classifier's answer for such a list cannot be trusted, so the clause
  // comes before every clause that reads it.
  const clean = { tier: 'low', founderLocked: false };
  for (const name of ['--repo', '--pr', '--base', '--head', '--files', '--config', '--', '-x', '-']) {
    for (const paths of [[name], [name, 'apps/api/src/withdraw/withdraw.service.ts'], ['docs/note.md', name]]) {
      assert.deepEqual(
        decideEligibility(fixture({ ...clean, paths })),
        { eligible: false, reason: 'dash path', clause: 'no-dash-path' },
        JSON.stringify(paths),
      );
    }
  }
  // It wins over an unreadable tier and over a protected path.
  assert.equal(decideEligibility(fixture({ tier: '', paths: ['--repo'] })).clause, 'no-dash-path');
  assert.equal(decideEligibility(fixture({ paths: ['--repo', '.depot/workflows/ci.yml'] })).clause, 'no-dash-path');
  // A name that is not text is refused the same way.
  assert.equal(decideEligibility(fixture({ paths: ['docs/note.md', 7] })).clause, 'no-dash-path');
  // A dash later in a path is an ordinary name.
  for (const name of ['docs/--repo', 'docs/-x.md', 'a-b.md', 'docs/note--draft.md']) {
    assert.equal(decideEligibility(fixture({ paths: [name] })).eligible, true, name);
    assert.equal(hasDashPath([name]), false, name);
  }
  assert.equal(hasDashPath(undefined), false);
  assert.equal(hasDashPath([]), false);
});

test('the recorded suites cover the API, the workspace packages, the install files and the suite runner', () => {
  const covered = [
    'apps/api/src/users/users.service.ts',
    'apps/api/test/app.e2e-spec.ts',
    'apps/api/package.json',
    'apps/api',
    'packages/contracts/src/index.ts',
    'packages/analytics-schema/package.json',
    'package.json',
    'package-lock.json',
    '.npmrc',
    'scripts/mongo-test-replset.mjs',
    './apps/api/src/a.ts',
  ];
  for (const item of covered) {
    assert.equal(needsRecordedSuites([item]), true, item);
    assert.equal(needsRecordedSuites(['docs/note.md', item]), true, item);
  }
  const outside = [
    'docs/note.md',
    'apps/app/src/screens/Home.tsx',
    'apps/admin/src/app/page.tsx',
    'apps/apiary/readme.md',
    'apps/api-docs/readme.md',
    'packages-old/readme.md',
    'docs/package.json',
    'apps/app/package-lock.json',
    'scripts/mongo-test-replset.test.mjs',
    'knowledge/practice/agent-lessons.md',
  ];
  for (const item of outside) assert.equal(needsRecordedSuites([item]), false, item);
  assert.equal(needsRecordedSuites(outside), false);
  assert.equal(needsRecordedSuites([]), false);
  // A list that cannot be read is not a list without suite paths.
  assert.equal(needsRecordedSuites(undefined), true);
  assert.equal(needsRecordedSuites(null), true);
  assert.equal(needsRecordedSuites(['docs/note.md', 7]), true);
});
