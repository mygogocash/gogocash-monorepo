import assert from 'node:assert/strict';
import test from 'node:test';
import { FILE_CAP, decideEligibility, isProtectedPath } from './eligibility.mjs';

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
    [fixture({ tier: '' }), 'eligibility unknown', 'tier-parsed'],
    [fixture({ hidden: { status: 2, stdout: '' } }), 'eligibility unknown', 'hidden-parseable'],
    [fixture({ hidden: { status: 0, stdout: 'dirty' } }), 'hidden code', 'hidden-clean'],
    [fixture({ tier: 'high' }), 'tier', 'tier-low-or-medium'],
    [fixture({ founderLocked: true }), 'founder locked', 'founder-locked-json'],
    [fixture({ founderLock: { status: 2, stdout: '' } }), 'eligibility unknown', 'founder-lock-readable'],
    [fixture({ founderLock: { status: 1, stdout: '' } }), 'founder-lock', 'founder-lock-ok'],
    [fixture({ founderLock: { status: 0, stdout: 'no' } }), 'founder-lock', 'founder-lock-ok'],
    [fixture({ paths: Array.from({ length: FILE_CAP + 1 }, () => 'docs/note.md') }), 'file cap', 'file-cap'],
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
