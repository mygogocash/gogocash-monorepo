#!/usr/bin/env node
/**
 * Claude Code PreToolUse hook for Bash (#6455): refuse a command that breaks
 * one of the agent rules in rules.mjs.
 *
 * Reads the hook input (JSON on stdin: tool_name, tool_input.command, cwd).
 * Refuses with exit code 2 and one line on stderr naming the rule and the
 * reason, which Claude Code shows to the agent. Anything else, including input
 * it cannot read, passes with exit 0 and no output: a broken guard must not
 * stop all work, and the git hooks and CI still stand behind it.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { scrubGitEnv } from '../lib/scrub-git-env.mjs';
import { checkCommand } from './rules.mjs';

function currentBranch(cwd) {
  const out = spawnSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
    cwd,
    encoding: 'utf8',
    timeout: 2000,
    env: scrubGitEnv(),
  });
  const name = out.status === 0 ? out.stdout.trim() : '';
  return name && name !== 'HEAD' ? name : null;
}

/**
 * Decide on one hook input (the raw stdin text). Returns the exit code and the
 * stderr line. `branchOf(cwd)` reads the checked-out branch; tests pass their own.
 */
export function guard(rawInput, { branchOf = currentBranch } = {}) {
  let input;
  try {
    input = JSON.parse(rawInput);
  } catch {
    return { code: 0, stderr: '' };
  }
  if (!input || input.tool_name !== 'Bash') return { code: 0, stderr: '' };
  const command = input.tool_input && input.tool_input.command;
  if (typeof command !== 'string' || command.trim() === '') return { code: 0, stderr: '' };

  // The branch matters only for a lease push; skip the git call otherwise.
  const needsBranch = /\bpush\b/.test(command) && /force-with-lease|force-if-includes/.test(command);
  const cwd = typeof input.cwd === 'string' && input.cwd ? input.cwd : process.cwd();
  let result;
  try {
    result = checkCommand(command, { branch: needsBranch ? branchOf(cwd) : null });
  } catch {
    // A guard that cannot parse a command lets it through, silently: the git
    // hooks and CI still stand behind it.
    return { code: 0, stderr: '' };
  }
  if (!result) return { code: 0, stderr: '' };
  return {
    code: 2,
    stderr: `Refused by the agent guard (${result.rule}): ${result.reason}\n`,
  };
}

// Compare real paths: Node resolves import.meta.url through symlinks (on macOS
// /tmp is one), and a plain comparison would make the guard silently do nothing.
function realPath(path) {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

const invokedAsCli =
  process.argv[1] !== undefined && realPath(process.argv[1]) === realPath(fileURLToPath(import.meta.url));

if (invokedAsCli) {
  let raw = '';
  try {
    raw = readFileSync(0, 'utf8');
  } catch {
    raw = '';
  }
  const { code, stderr } = guard(raw);
  if (stderr) process.stderr.write(stderr);
  process.exitCode = code;
}
