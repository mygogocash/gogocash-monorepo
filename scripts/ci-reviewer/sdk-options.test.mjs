import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SDK_SPEC,
  TOOLS,
  buildSdkOptions,
  chooseModel,
  disallowedBuiltinTools,
  modelCaps,
  planSdkInstall,
} from './sdk-options.mjs';

test('the allow-list is Read, Grep, and Glob and nothing else', () => {
  assert.deepEqual(TOOLS, ['Read', 'Grep', 'Glob']);
  const banned = disallowedBuiltinTools();
  assert.equal(banned.includes('Read'), false);
  assert.equal(banned.includes('Grep'), false);
  assert.equal(banned.includes('Glob'), false);
  assert.equal(banned.includes('Bash'), true);
  assert.equal(banned.includes('Write'), true);
  assert.equal(banned.includes('Edit'), true);
  assert.equal(banned.includes('WebFetch'), true);
  assert.equal(banned.includes('WebSearch'), true);
  assert.equal(banned.includes('Agent'), true);
});

test('test and recorded paths use Sonnet and every other path uses Opus', () => {
  assert.equal(chooseModel([]), 'claude-opus-5-5');
  assert.equal(chooseModel(['apps/api/src/foo.test.ts']), 'claude-sonnet-5-5');
  assert.equal(chooseModel(['apps/api/src/foo.test.helper.ts']), 'claude-sonnet-5-5');
  assert.equal(chooseModel(['apps/api/test/recorded/a.json']), 'claude-sonnet-5-5');
  assert.equal(chooseModel(['apps/api/test/recorded-extra/a.json']), 'claude-opus-5-5');
  assert.equal(chooseModel(['docs/note.md', 'apps/api/src/foo.test.ts']), 'claude-opus-5-5');
  assert.deepEqual(modelCaps('claude-sonnet-5-5'), {
    maxTurns: 20,
    timeoutMs: 8 * 60 * 1000,
    maxBudgetUsd: 1.5,
    capCents: 150,
  });
  assert.equal(modelCaps('claude-opus-5-5').capCents, 500);
  assert.equal(modelCaps('claude-opus-5-5').maxBudgetUsd, 5);
});

test('SDK options disallow every other built-in and install the pinned spec without scripts', () => {
  const options = buildSdkOptions({
    cwd: '/work',
    env: { PATH: '/bin' },
    model: 'claude-opus-5-5',
    canUseTool() {},
    abortController: new AbortController(),
    maxTurns: 30,
    maxBudgetUsd: 5,
    systemPrompt: 'brief',
  });
  assert.deepEqual(options.allowedTools, ['Read', 'Grep', 'Glob']);
  assert.deepEqual(options.mcpServers, {});
  assert.deepEqual(options.settingSources, []);
  assert.deepEqual(options.agents, {});
  assert.deepEqual(options.skills, []);
  assert.deepEqual(options.plugins, []);
  assert.deepEqual(options.disallowedTools, disallowedBuiltinTools());
  const plan = planSdkInstall('/tmp/sdk');
  assert.equal(plan.command, 'npm');
  assert.deepEqual(plan.args, ['install', '--ignore-scripts', '--prefix', '/tmp/sdk', SDK_SPEC]);
  assert.equal(SDK_SPEC, '@anthropic-ai/claude-agent-sdk@0.3.325');
});

test('sdk options match the pinned ask rules and blocks', () => {
  const abortController = new AbortController();
  const options = buildSdkOptions({
    cwd: '/work/checkout',
    env: { PATH: '/usr/bin' },
    model: 'claude-opus-5-5',
    canUseTool() {},
    abortController,
    maxTurns: 30,
    maxBudgetUsd: 5,
    systemPrompt: 'brief',
  });
  assert.equal(typeof options.canUseTool, 'function');
  const { canUseTool, abortController: seenAbort, ...rest } = options;
  assert.equal(seenAbort, abortController);
  assert.equal(typeof canUseTool, 'function');
  assert.deepEqual(rest, {
    cwd: '/work/checkout',
    tools: ['Read', 'Grep', 'Glob'],
    allowedTools: ['Read', 'Grep', 'Glob'],
    settingSources: [],
    strictMcpConfig: true,
    mcpServers: {},
    skills: [],
    plugins: [],
    permissionMode: 'default',
    effort: 'medium',
    env: { PATH: '/usr/bin' },
    model: 'claude-opus-5-5',
    maxTurns: 30,
    maxBudgetUsd: 5,
    systemPrompt: 'brief',
    disallowedTools: disallowedBuiltinTools(),
    agents: {},
    settings: {
      permissions: {
        allow: ['Read', 'Grep', 'Glob'],
        ask: ['Read', 'Grep', 'Glob'],
        blockReadsOutsideWorkingDirectories: true,
        blockWritesOutsideWorkingDirectories: true,
        disableBypassPermissionsMode: 'disable',
      },
    },
  });
  for (const tool of ['Read', 'Grep', 'Glob']) {
    assert.equal(options.settings.permissions.ask.includes(tool), true);
  }
});
