import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  SDK_SPEC,
  TOOLS,
  buildSdkOptions,
  chooseModel,
  disallowedBuiltinTools,
  modelCaps,
  planSdkInstall,
  sdkInstallIsPinned,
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
  // No install script, and no peer: the SDK's three peers are open ranges it never loads.
  assert.deepEqual(plan.args, [
    'install',
    '--ignore-scripts',
    '--omit=peer',
    '--legacy-peer-deps',
    '--no-audit',
    '--no-fund',
    '--prefix',
    '/tmp/sdk',
    SDK_SPEC,
  ]);
  assert.equal(plan.cwd, '/tmp/sdk');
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

// Round 4.

function plant(root, packages, extra = () => {}) {
  const dir = fs.mkdtempSync(path.join(root, 'sdk-'));
  for (const [name, manifest] of packages) {
    const folder = path.join(dir, 'node_modules', ...name.split('/'));
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'package.json'), JSON.stringify(manifest));
  }
  extra(dir);
  return dir;
}

test('an install is accepted only when it holds the pinned SDK and its platform packages', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-reviewer-sdk-pin-'));
  const sdk = '@anthropic-ai/claude-agent-sdk';
  const at = (name, version = '0.3.325') => [name, { name, version }];
  try {
    const accepted = [
      [at(sdk), at(`${sdk}-linux-x64`)],
      [at(sdk), at(`${sdk}-linux-arm64-musl`)],
      [at(sdk), at(`${sdk}-darwin-arm64`), at(`${sdk}-linux-x64`)],
      [at(sdk)],
    ];
    for (const packages of accepted) {
      assert.equal(sdkInstallIsPinned(plant(root, packages)), true, JSON.stringify(packages));
    }
    // npm's own bookkeeping files do not count as packages.
    const withLock = plant(root, [at(sdk), at(`${sdk}-linux-x64`)], (dir) => {
      fs.writeFileSync(path.join(dir, 'node_modules', '.package-lock.json'), '{}');
      fs.mkdirSync(path.join(dir, 'node_modules', '.bin'));
    });
    assert.equal(sdkInstallIsPinned(withLock), true);

    const refused = [
      // a peer, as the install without --omit=peer leaves them
      [at(sdk), at('zod', '4.1.0')],
      [at(sdk), at('@anthropic-ai/sdk', '1.13.0')],
      [at(sdk), at('@modelcontextprotocol/sdk', '1.29.0')],
      // another version of the SDK or of a platform package
      [at(sdk, '0.3.326')],
      [at(sdk), at(`${sdk}-linux-x64`, '0.3.326')],
      // a folder whose manifest says another name
      [at(sdk), [`${sdk}-linux-x64`, { name: 'other', version: '0.3.325' }]],
      // a name that only starts like the SDK
      [at(sdk), at(`${sdk}x`)],
      [at(sdk), at(`${sdk}-`)],
      [at(sdk), at('@anthropic-ai/claude-agent-sdk-Linux')],
      // the SDK itself missing
      [at(`${sdk}-linux-x64`)],
      [],
    ];
    for (const packages of refused) {
      assert.equal(sdkInstallIsPinned(plant(root, packages)), false, JSON.stringify(packages));
    }
    // A file or a link where a package folder should be, and a missing folder.
    const stray = plant(root, [at(sdk)], (dir) => {
      fs.writeFileSync(path.join(dir, 'node_modules', 'stray'), 'x');
    });
    assert.equal(sdkInstallIsPinned(stray), false);
    const linked = plant(root, [at(sdk)], (dir) => {
      fs.symlinkSync(os.tmpdir(), path.join(dir, 'node_modules', '@anthropic-ai', 'claude-agent-sdk-linux-x64'));
    });
    assert.equal(sdkInstallIsPinned(linked), false);
    const unreadable = plant(root, [[sdk, { name: sdk, version: '0.3.325' }]], (dir) => {
      fs.writeFileSync(path.join(dir, 'node_modules', '@anthropic-ai', 'claude-agent-sdk', 'package.json'), '{');
    });
    assert.equal(sdkInstallIsPinned(unreadable), false);
    assert.equal(sdkInstallIsPinned(path.join(root, 'absent')), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
