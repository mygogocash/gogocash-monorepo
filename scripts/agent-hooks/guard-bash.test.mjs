/**
 * Table tests for the agent Bash guard (#6455). Written before rules.mjs.
 *
 * Each row is a command an agent might run. `rule` is the rule that must refuse
 * it, or null when it must pass. `branch` is the branch checked out where the
 * command runs (used only for a bare `git push`).
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { guard } from './guard-bash.mjs';
import { checkCommand, RULES } from './rules.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

const TABLE = [
  // Hook bypass
  { cmd: 'git commit --no-verify -m "x"', rule: 'no-hook-bypass' },
  { cmd: 'git commit -n -m "x"', rule: 'no-hook-bypass' },
  { cmd: 'git commit -anm "x"', rule: 'no-hook-bypass' },
  { cmd: 'git push --no-verify', rule: 'no-hook-bypass' },
  { cmd: 'git push origin feat/x --no-verify', rule: 'no-hook-bypass' },
  { cmd: 'git -c core.hooksPath=/dev/null push', rule: 'no-hook-bypass' },
  { cmd: 'git config --unset core.hooksPath', rule: 'no-hook-bypass' },
  { cmd: 'git config core.hooksPath /tmp/none', rule: 'no-hook-bypass' },
  { cmd: 'cd apps/api && git commit --no-verify -m x', rule: 'no-hook-bypass' },
  { cmd: 'bash -c "git push --no-verify"', rule: 'no-hook-bypass' },
  { cmd: 'rtk git push --no-verify', rule: 'no-hook-bypass' },
  { cmd: 'HUSKY=0 git commit -m x', rule: null },
  { cmd: 'git commit -m "explain --no-verify in the message"', rule: null },
  { cmd: 'git commit -mn', rule: null },
  { cmd: 'git commit -m "-n"', rule: null },
  { cmd: 'git commit --message -n', rule: null },
  { cmd: 'git commit -am x -n', rule: 'no-hook-bypass' },
  { cmd: 'git rebase --no-verify main', rule: 'no-hook-bypass' },
  { cmd: 'echo $(git push --no-verify)', rule: 'no-hook-bypass' },
  { cmd: 'echo "$(git push --no-verify)"', rule: 'no-hook-bypass' },
  { cmd: 'git commit -m "$(cat msg.txt)"', rule: null },
  { cmd: 'git push -n origin feat/x', rule: null },
  { cmd: 'git config --get core.hooksPath', rule: null },

  // Force push
  { cmd: 'git push --force', rule: 'no-plain-force-push' },
  { cmd: 'git push -f origin feat/x', rule: 'no-plain-force-push' },
  { cmd: 'git push origin +feat/x', rule: 'no-plain-force-push' },
  { cmd: 'git push --force origin main', rule: 'no-plain-force-push' },
  { cmd: 'git push --mirror', rule: 'no-plain-force-push' },
  { cmd: 'git push --force-with-lease origin main', rule: 'no-force-push-protected' },
  { cmd: 'git push --force-with-lease origin HEAD:preview', rule: 'no-force-push-protected' },
  { cmd: 'git push --force-with-lease=production origin production', rule: 'no-force-push-protected' },
  { cmd: 'git push --force-with-lease origin feat/x:refs/heads/production', rule: 'no-force-push-protected' },
  { cmd: 'git push --force-with-lease', branch: 'main', rule: 'no-force-push-protected' },
  { cmd: 'git push --force-with-lease origin', branch: 'preview', rule: 'no-force-push-protected' },
  { cmd: 'git push --force-with-lease', branch: null, rule: 'no-force-push-protected' },
  { cmd: 'git push origin --delete main', rule: 'no-force-push-protected' },
  { cmd: 'git push origin :production', rule: 'no-force-push-protected' },
  { cmd: 'git push --force-with-lease origin feat/s1.5-part2', rule: null },
  { cmd: 'git push --force-with-lease origin HEAD', branch: 'feat/s1.5-part3', rule: null },
  { cmd: 'git push --force-with-lease origin HEAD', branch: 'main', rule: 'no-force-push-protected' },
  { cmd: 'git push --force-with-lease origin HEAD', branch: null, rule: 'no-force-push-protected' },
  { cmd: 'git push --force-with-lease', branch: 'feat/s1.5-part1', rule: null },
  { cmd: 'git -C /repo push --force-with-lease origin feat/a feat/b', rule: null },
  { cmd: 'gh stack submit --auto', rule: null },
  { cmd: 'git push -u origin feat/x', rule: null },
  { cmd: 'git push origin main', rule: null },

  // Printing secrets
  { cmd: 'cat .env.local', rule: 'no-secret-print' },
  { cmd: 'cat apps/api/.env', rule: 'no-secret-print' },
  { cmd: 'head -5 .env.production', rule: 'no-secret-print' },
  { cmd: 'less ./.env', rule: 'no-secret-print' },
  { cmd: 'printenv', rule: 'no-secret-print' },
  { cmd: 'env', rule: 'no-secret-print' },
  { cmd: 'env | sort', rule: 'no-secret-print' },
  { cmd: 'set', rule: 'no-secret-print' },
  { cmd: 'export -p', rule: 'no-secret-print' },
  { cmd: 'cat .env.example', rule: null },
  { cmd: 'cat apps/api/.env.example', rule: null },
  { cmd: 'printenv HOME', rule: null },
  { cmd: 'env NODE_ENV=test npm test', rule: null },
  { cmd: 'set -euo pipefail', rule: null },
  { cmd: 'git check-ignore .env.local', rule: null },
  { cmd: 'ls -la .env.local', rule: null },

  // Ordinary work
  { cmd: 'git status', rule: null },
  { cmd: 'npm test', rule: null },
  { cmd: 'npm run test:delivery-scripts && git push -u origin feat/x', rule: null },
  { cmd: 'echo "--no-verify" > notes.txt', rule: null },
  { cmd: '', rule: null },
];

for (const row of TABLE) {
  test(`${row.rule ?? 'passes'}: ${row.cmd || '(empty)'}${row.branch !== undefined ? ` on ${row.branch}` : ''}`, () => {
    const result = checkCommand(row.cmd, { branch: row.branch === undefined ? 'feat/x' : row.branch });
    assert.equal(result ? result.rule : null, row.rule);
    if (result) {
      assert.ok(RULES[result.rule], `unknown rule ${result.rule}`);
      assert.equal(typeof result.reason, 'string');
      assert.ok(!result.reason.includes('\n'), 'a reason is one line');
    }
  });
}

function runGuard(command, extra = {}) {
  return spawnSync(process.execPath, [path.join(here, 'guard-bash.mjs')], {
    input: JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: here, ...extra }),
    encoding: 'utf8',
  });
}

test('the guard refuses with exit 2 and exactly one line naming the rule', () => {
  const run = runGuard('git push --no-verify');
  assert.equal(run.status, 2);
  assert.equal(run.stdout, '');
  const lines = run.stderr.trimEnd().split('\n');
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^Refused by the agent guard \(no-hook-bypass\): .+/);
});

test('the guard passes an allowed command silently with exit 0', () => {
  const run = runGuard('git status');
  assert.equal(run.status, 0);
  assert.equal(run.stdout, '');
  assert.equal(run.stderr, '');
});

test('the guard ignores tools other than Bash and malformed input', () => {
  assert.equal(runGuard('git push --no-verify', { tool_name: 'Read' }).status, 0);
  const bad = spawnSync(process.execPath, [path.join(here, 'guard-bash.mjs')], { input: 'not json', encoding: 'utf8' });
  assert.equal(bad.status, 0);
});

test('every rule has a one-line reason', () => {
  for (const [name, reason] of Object.entries(RULES)) {
    assert.match(name, /^[a-z-]+$/);
    assert.ok(reason.length > 10 && !reason.includes('\n'), name);
  }
});

test('guard(): a bare lease push asks for the branch where it runs', () => {
  const input = (command) => JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: '/repo' });
  const seen = [];
  const onMain = guard(input('git push --force-with-lease'), { branchOf: (cwd) => (seen.push(cwd), 'main') });
  assert.equal(onMain.code, 2);
  assert.deepEqual(seen, ['/repo']);
  assert.equal(guard(input('git push --force-with-lease'), { branchOf: () => 'feat/x' }).code, 0);
  // No git call for a command that is not a lease push.
  let called = false;
  assert.equal(guard(input('git status'), { branchOf: () => ((called = true), 'main') }).code, 0);
  assert.equal(called, false);
});
