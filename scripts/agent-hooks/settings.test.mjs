/**
 * The agent hooks as wired in .claude/settings.json (#6455 Part 2). Each hook
 * command is run the way Claude Code runs it: through a shell, with
 * CLAUDE_PROJECT_DIR set to the repository, the hook input on stdin.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { REMINDER } from './session-reminder.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../..');
const settings = JSON.parse(readFileSync(path.join(repo, '.claude/settings.json'), 'utf8'));

/** The single hook command registered for an event (and matcher). */
function hookCommand(event, matcher) {
  const entries = settings.hooks?.[event] ?? [];
  const entry = entries.find((e) => matcher === undefined || e.matcher === matcher);
  assert.ok(entry, `no ${event} hook${matcher ? ` for ${matcher}` : ''} in .claude/settings.json`);
  assert.equal(entry.hooks.length, 1);
  const [hook] = entry.hooks;
  assert.equal(hook.type, 'command');
  assert.ok(hook.timeout > 0 && hook.timeout <= 30, 'a short timeout');
  return hook.command;
}

const hookEnv = { ...process.env, CLAUDE_PROJECT_DIR: repo };

function runHook(command, input) {
  return spawnSync('/bin/sh', ['-c', command], {
    input: typeof input === 'string' ? input : JSON.stringify(input),
    env: hookEnv,
    encoding: 'utf8',
  });
}

const bash = (command) => ({ tool_name: 'Bash', tool_input: { command }, cwd: repo });

test('a PreToolUse hook for Bash runs the guard from the project folder', () => {
  const command = hookCommand('PreToolUse', 'Bash');
  assert.match(command, /"\$CLAUDE_PROJECT_DIR"\/scripts\/agent-hooks\/guard-bash\.mjs/);
  assert.ok(existsSync(path.join(repo, 'scripts/agent-hooks/guard-bash.mjs')));
});

test('the wired guard refuses a hook bypass with exit 2 and one line, and lets work through', () => {
  const command = hookCommand('PreToolUse', 'Bash');
  const refused = runHook(command, bash('git push --no-verify'));
  assert.equal(refused.status, 2);
  assert.equal(refused.stderr.trimEnd().split('\n').length, 1);
  assert.match(refused.stderr, /^Refused by the agent guard \(no-hook-bypass\)/);
  for (const ok of ['git status', 'npm test', 'git push -u origin feat/x']) {
    const run = runHook(command, bash(ok));
    assert.equal(run.status, 0, ok);
    assert.equal(run.stderr, '', ok);
  }
});

test('the wired guard runs from another working folder too', () => {
  const command = hookCommand('PreToolUse', 'Bash');
  const run = spawnSync('/bin/sh', ['-c', command], {
    input: JSON.stringify(bash('git commit -n -m x')),
    env: { ...process.env, CLAUDE_PROJECT_DIR: repo },
    cwd: '/',
    encoding: 'utf8',
  });
  assert.equal(run.status, 2);
});

test('the guard is fast: its own cost over a bare Node start, median of 20 runs, under 200 ms', () => {
  // Measured on the Mac Studio, 15 Nov 2026: median 65 to 72 ms in all, most of
  // it Node's own start-up, and a median own cost of 3 to 5 ms. The limit is
  // on the guard's own cost: each run is paired with a bare Node start through
  // the same shell, so a loaded machine, where every process starts slowly
  // (over 1 s at load 28), does not fail it. The bare start uses the `node` the
  // hook command runs, found on PATH by the same shell with the same
  // environment, so a version manager's shim costs both sides alike (#6503).
  const command = hookCommand('PreToolUse', 'Bash');
  assert.match(command, /^node /, 'the hook runs `node` from PATH');
  const found = spawnSync('/bin/sh', ['-c', 'command -v node'], { env: hookEnv, encoding: 'utf8' });
  const node = found.stdout.trim();
  assert.ok(found.status === 0 && path.isAbsolute(node), `/bin/sh finds node on PATH (got ${JSON.stringify(node)})`);
  const bareNode = `${JSON.stringify(node)} -e 0`;
  const own = [];
  for (let i = 0; i < 20; i += 1) {
    let started = performance.now();
    spawnSync('/bin/sh', ['-c', bareNode], { env: hookEnv, encoding: 'utf8' });
    const bare = performance.now() - started;
    started = performance.now();
    runHook(command, bash('npm run test:delivery-scripts && git push -u origin feat/x'));
    own.push(performance.now() - started - bare);
  }
  own.sort((a, b) => a - b);
  assert.ok(own[10] < 200, `median own cost ${own[10].toFixed(1)} ms (node: ${node})`);
});

test('a SessionStart hook adds the reminder to the session', () => {
  const [entry] = settings.hooks?.SessionStart ?? [];
  const sources = (entry?.matcher ?? '').split('|');
  for (const source of ['startup', 'resume', 'clear', 'compact', 'fork'])
    assert.ok(sources.includes(source), `the SessionStart matcher covers ${source}`);
  const command = hookCommand('SessionStart');
  const out = execFileSync('/bin/sh', ['-c', command], {
    env: { ...process.env, CLAUDE_PROJECT_DIR: repo },
    encoding: 'utf8',
  });
  assert.equal(out.trim(), REMINDER);
  assert.match(REMINDER, /#6306/);
  assert.match(REMINDER, /guard-bash\.mjs/);
});

test('the mandate points to the guard', () => {
  const mandate = readFileSync(path.join(repo, 'knowledge/practice/claude-mandate.md'), 'utf8');
  assert.match(mandate, /scripts\/agent-hooks\/guard-bash\.mjs/);
  assert.match(mandate, /\.claude\/settings\.json/);
});
