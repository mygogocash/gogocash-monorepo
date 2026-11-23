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
    assert.equal(homeFile.message, 'home');
    assert.equal(bash.behavior, 'deny');
    assert.equal(note.behavior, 'allow');
    assert.equal(note.updatedInput.file_path, fs.realpathSync(path.join(checkout, 'note.md')));
    assert.equal(empty.behavior, 'allow');
    assert.equal(empty.updatedInput.path, fs.realpathSync(checkout));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
