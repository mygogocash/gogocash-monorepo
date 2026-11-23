import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createCanUseTool } from './path-guard.mjs';

function layout() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-reviewer-guard-'));
  const checkout = path.join(root, 'checkout');
  const home = path.join(root, 'home');
  const token = path.join(root, 'token');
  const outside = path.join(root, 'outside.txt');
  fs.mkdirSync(checkout);
  fs.mkdirSync(home);
  fs.mkdirSync(token);
  fs.writeFileSync(path.join(checkout, 'note.md'), 'note\n');
  fs.writeFileSync(outside, 'out\n');
  fs.writeFileSync(path.join(home, '.npmrc'), 'home\n');
  fs.symlinkSync('/proc/self/environ', path.join(checkout, 'proc-link'));
  fs.symlinkSync(token, path.join(checkout, 'token-link'));
  const guard = createCanUseTool({
    checkout,
    home,
    homes: [home],
    runnerTemp: path.join(root, 'runner'),
    federationCache: token,
    credentialHome: token,
  });
  return { root, checkout, home, token, outside, guard };
}

test('a symlink to /proc/self/environ is refused', () => {
  const { root, guard } = layout();
  try {
    const direct = guard('Read', { file_path: '/proc/self/environ' });
    const linked = guard('Read', { file_path: 'proc-link' });
    assert.equal(direct.behavior, 'deny');
    assert.equal(direct.message, 'system path');
    assert.equal(linked.behavior, 'deny');
    assert.equal(linked.message, 'system path');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a symlink to the token folder and a path outside the checkout are refused', () => {
  const { root, outside, guard } = layout();
  try {
    const linked = guard('Read', { file_path: 'token-link' });
    const escaped = guard('Read', { file_path: '../outside.txt' });
    const sibling = guard('Read', { file_path: outside });
    assert.equal(linked.behavior, 'deny');
    assert.equal(linked.message, 'denied root');
    assert.equal(escaped.behavior, 'deny');
    assert.equal(sibling.behavior, 'deny');
    assert.equal(sibling.message, 'outside checkout');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('HOME npmrc is refused and an allowed read is rewritten to the real path', () => {
  const { root, checkout, guard } = layout();
  try {
    const homeFile = guard('Read', { file_path: '$HOME/.npmrc' });
    const note = guard('Read', { file_path: 'note.md' });
    const empty = guard('Grep', { pattern: 'note' });
    const bash = guard('Bash', { command: 'true' });
    assert.equal(homeFile.behavior, 'deny');
    assert.equal(homeFile.message, 'outside checkout');
    assert.equal(bash.behavior, 'deny');
    assert.equal(note.behavior, 'allow');
    assert.equal(note.updatedInput.file_path, fs.realpathSync(path.join(checkout, 'note.md')));
    assert.equal(empty.behavior, 'allow');
    assert.equal(empty.updatedInput.path, fs.realpathSync(checkout));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a checkout that lives under the runner home can read its own files', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-reviewer-depot-'));
  const runnerHome = path.join(root, 'home', 'runner');
  const checkout = path.join(runnerHome, 'work', 'repo', 'repo');
  const runnerTemp = path.join(runnerHome, 'work', 'tmp');
  const credDir = path.join(runnerTemp, 'ci-reviewer-oidc-0123456789abcdef');
  const credHome = path.join(credDir, 'home');
  const cache = path.join(credDir, 'cache');
  fs.mkdirSync(path.join(checkout, 'apps', 'api'), { recursive: true });
  fs.mkdirSync(runnerTemp, { recursive: true });
  fs.mkdirSync(credHome, { recursive: true });
  fs.mkdirSync(cache, { recursive: true });
  fs.writeFileSync(path.join(checkout, 'README.md'), 'read\n');
  fs.writeFileSync(path.join(checkout, 'apps', 'api', 'a.ts'), 'export {}\n');
  fs.writeFileSync(path.join(runnerHome, '.npmrc'), 'home\n');
  fs.symlinkSync('/proc/self/environ', path.join(checkout, 'proc-link'));
  fs.symlinkSync(credDir, path.join(checkout, 'token-link'));
  const guard = createCanUseTool({
    checkout,
    home: runnerHome,
    homes: [runnerHome, credHome],
    runnerTemp,
    outDir: path.join(runnerTemp, 'out'),
    credentialHome: credHome,
    federationCache: cache,
    credentialDir: credDir,
  });
  try {
    const readme = guard('Read', { file_path: 'README.md' });
    const source = guard('Read', { file_path: 'apps/api/a.ts' });
    const grep = guard('Grep', { pattern: 'export', path: 'apps' });
    const proc = guard('Read', { file_path: 'proc-link' });
    const token = guard('Read', { file_path: 'token-link' });
    const escaped = guard('Read', { file_path: '../../../.npmrc' });
    assert.equal(readme.behavior, 'allow');
    assert.equal(source.behavior, 'allow');
    assert.equal(grep.behavior, 'allow');
    assert.equal(proc.behavior, 'deny');
    assert.equal(proc.message, 'system path');
    assert.equal(token.behavior, 'deny');
    assert.equal(escaped.behavior, 'deny');
    assert.equal(escaped.message, 'outside checkout');
    if (fs.existsSync('/dev/null')) {
      const dev = guard('Read', { file_path: '/dev/null' });
      assert.equal(dev.behavior, 'deny');
      assert.equal(dev.message, 'system path');
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// Round 4.

test('a tool that is not Read, Grep or Glob is refused even with a path inside the checkout', () => {
  const { root, guard } = layout();
  try {
    // Without the refusal these would be allowed: the path is a real file in the checkout.
    for (const tool of ['Write', 'Edit', 'Bash', 'NotebookEdit', 'WebFetch', 'Agent', 'mcp__files__read', 'read', '']) {
      for (const input of [{ path: 'note.md' }, { file_path: 'note.md', path: 'note.md' }, { path: '' }, {}]) {
        assert.deepEqual(
          guard(tool, input),
          { behavior: 'deny', message: 'tool not allowed' },
          `${tool} ${JSON.stringify(input)}`,
        );
      }
    }
    assert.equal(guard('Glob', { pattern: '*.md', path: 'note.md' }).behavior, 'allow');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
