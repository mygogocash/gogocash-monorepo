#!/usr/bin/env node
/**
 * Claude Code SessionStart hook (#6455 Part 2). Its stdout is added to the
 * session as context: one reminder of the rules a session most often misses.
 * It reads nothing and always exits 0.
 */
export const REMINDER = [
  'Before you claim or merge a ticket, read the latest comments on #6306 (the coordination inbox) and on the ticket itself.',
  'The agent guard (scripts/agent-hooks/guard-bash.mjs) refuses hook bypasses, plain force pushes, force pushes to main, preview or production, and printing env files; fix the cause instead.',
].join('\n');

process.stdout.write(`${REMINDER}\n`);
