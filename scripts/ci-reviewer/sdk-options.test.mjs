import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { BRIEF_CAP, MESSAGE_CAP } from './prompt.mjs';
import {
  REVIEW_MODELS,
  SDK_SPEC,
  buildSdkOptions,
  chooseModel,
  modelCaps,
  planSdkInstall,
  sdkInstallIsPinned,
} from './sdk-options.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

function options(extra = {}) {
  return buildSdkOptions({
    cwd: '/work/empty',
    env: { PATH: '/usr/bin' },
    model: 'claude-opus-5-5',
    abortController: new AbortController(),
    maxBudgetUsd: 5,
    systemPrompt: 'brief',
    ...extra,
  });
}

test('the model gets no tool: no built-in, no allowed tool, no MCP server, no settings file, one turn', () => {
  const abortController = new AbortController();
  const built = options({ abortController });
  const { canUseTool, abortController: seenAbort, disallowedTools, ...rest } = built;
  assert.equal(seenAbort, abortController);
  assert.equal(typeof canUseTool, 'function');
  assert.equal(Array.isArray(disallowedTools), true);
  // The whole object is written out: an option that is added, or one that changes, fails here.
  assert.deepEqual(rest, {
    cwd: '/work/empty',
    tools: [],
    allowedTools: [],
    mcpServers: {},
    strictMcpConfig: true,
    settingSources: [],
    skills: [],
    plugins: [],
    agents: {},
    permissionMode: 'default',
    effort: 'medium',
    env: { PATH: '/usr/bin' },
    model: 'claude-opus-5-5',
    maxTurns: 1,
    maxBudgetUsd: 5,
    systemPrompt: 'brief',
    settings: {
      permissions: {
        blockReadsOutsideWorkingDirectories: true,
        blockWritesOutsideWorkingDirectories: true,
        disableBypassPermissionsMode: 'disable',
      },
    },
  });
});

test('the four empty settings and the one turn do not depend on the caller', () => {
  // A caller cannot hand in a tool, a server, a settings source or more turns.
  const built = buildSdkOptions({
    cwd: '/work/empty',
    env: {},
    model: 'claude-sonnet-5-5',
    abortController: new AbortController(),
    maxBudgetUsd: 1.5,
    systemPrompt: 'brief',
    tools: ['Read'],
    allowedTools: ['Read'],
    mcpServers: { files: { command: 'x' } },
    settingSources: ['project'],
    maxTurns: 30,
    canUseTool: async () => ({ behavior: 'allow' }),
  });
  assert.deepEqual(built.tools, []);
  assert.deepEqual(built.allowedTools, []);
  assert.deepEqual(built.mcpServers, {});
  assert.deepEqual(built.settingSources, []);
  assert.equal(built.maxTurns, 1);
  assert.equal(built.model, 'claude-sonnet-5-5');
});

test('every built-in tool is on the deny list, the three file tools too', () => {
  const denied = options().disallowedTools;
  // The names are written out. A list read from the code under test would shrink with it.
  const names = [
    'Read', 'Grep', 'Glob', 'Bash', 'Write', 'Edit', 'NotebookEdit', 'WebFetch', 'WebSearch',
    'Agent', 'Skill', 'TaskCreate', 'TaskUpdate', 'TodoWrite', 'ToolSearch', 'LSP', 'PowerShell',
    'ListMcpResourcesTool', 'ReadMcpResourceTool', 'ReadMcpResourceDirTool', 'SendMessage',
    'RemoteTrigger', 'CronCreate', 'Workflow', 'EnterWorktree', 'AskUserQuestion', 'Monitor',
  ];
  for (const name of names) assert.equal(denied.includes(name), true, name);
  assert.equal(denied.length, 54);
  assert.equal(new Set(denied).size, denied.length);
  // The list is a copy: a caller that edits it does not change the next run's list.
  denied.length = 0;
  assert.equal(options().disallowedTools.length, 54);
});

test('every permission request is refused, whatever asks and with whatever input', async () => {
  const { canUseTool } = options();
  const asks = [
    ['Read', { file_path: '/work/empty/a.txt' }],
    ['Grep', { pattern: 'x' }],
    ['Bash', { command: 'true' }],
    ['mcp__files__read', {}],
    ['', undefined],
  ];
  for (const [name, input] of asks) {
    assert.deepEqual(await canUseTool(name, input, { signal: new AbortController().signal }), {
      behavior: 'deny',
      message: 'This review has no tools.',
    });
  }
});

test('the path guard is gone: no file of the reviewer lets the model read one', () => {
  const names = fs.readdirSync(here);
  assert.equal(names.includes('path-guard.mjs'), false);
  assert.equal(names.includes('path-guard.test.mjs'), false);
  // No source file of the reviewer asks the SDK for a tool by name.
  for (const name of names) {
    if (!name.endsWith('.mjs') || name.endsWith('.test.mjs')) continue;
    const text = fs.readFileSync(path.join(here, name), 'utf8');
    assert.equal(/createCanUseTool|path-guard/.test(text), false, name);
  }
});

test('test and recorded paths use Sonnet and every other path uses Opus', () => {
  assert.equal(chooseModel([]), 'claude-opus-5-5');
  assert.equal(chooseModel(['apps/api/src/foo.test.ts']), 'claude-sonnet-5-5');
  assert.equal(chooseModel(['apps/api/src/foo.test.helper.ts']), 'claude-sonnet-5-5');
  assert.equal(chooseModel(['apps/api/test/recorded/a.json']), 'claude-sonnet-5-5');
  assert.equal(chooseModel(['apps/api/test/recorded-extra/a.json']), 'claude-opus-5-5');
  assert.equal(chooseModel(['docs/note.md', 'apps/api/src/foo.test.ts']), 'claude-opus-5-5');
  // A renamed file is two paths. A test file that was something else is not a test-only change.
  assert.equal(chooseModel(['apps/api/src/foo.test.ts', 'apps/api/src/foo.ts']), 'claude-opus-5-5');
  assert.equal(chooseModel(undefined), 'claude-opus-5-5');
  assert.deepEqual(REVIEW_MODELS, ['claude-opus-5-5', 'claude-sonnet-5-5']);
});

test('the per-review caps: 1.50 USD and 8 minutes for Sonnet, 5.00 USD and 12 minutes for Opus', () => {
  // The whole of what a model is given: the three numbers of version 1, and the bounds of one call.
  assert.deepEqual(modelCaps('claude-sonnet-5-5'), {
    timeoutMs: 480000,
    maxBudgetUsd: 1.5,
    capCents: 150,
    maxInputTokens: 798720,
    maxOutputTokens: 32000,
    worstCaseCents: 192,
    holdCents: 192,
  });
  assert.deepEqual(modelCaps('claude-opus-5-5'), {
    timeoutMs: 720000,
    maxBudgetUsd: 5,
    capCents: 500,
    maxInputTokens: 798720,
    maxOutputTokens: 32000,
    worstCaseCents: 384,
    holdCents: 500,
  });
  // A model that is not Sonnet gets the larger cap billed, never the smaller one.
  assert.equal(modelCaps('claude-other').capCents, 500);
});

test('the install plan names the pinned spec, runs no script and installs no peer', () => {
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

test('a package nested inside the SDK or a platform package is refused, at any depth', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-reviewer-sdk-nested-'));
  const sdk = '@anthropic-ai/claude-agent-sdk';
  const platform = `${sdk}-linux-x64`;
  const at = (name, version = '0.3.325') => [name, { name, version }];
  const top = [at(sdk), at(platform)];
  const inside = (dir, name, ...rest) => path.join(dir, 'node_modules', ...name.split('/'), ...rest);
  const nest = (folder, name, version) => {
    const target = path.join(folder, 'node_modules', ...name.split('/'));
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(target, 'package.json'), JSON.stringify({ name, version }));
  };
  try {
    // The control: ordinary folders and files inside the two packages are fine.
    const plain = plant(root, top, (dir) => {
      fs.mkdirSync(inside(dir, sdk, 'vendor', 'ripgrep', 'bin'), { recursive: true });
      fs.writeFileSync(inside(dir, sdk, 'vendor', 'ripgrep', 'bin', 'rg'), 'x');
      fs.writeFileSync(inside(dir, sdk, 'sdk.mjs'), 'export {};\n');
      fs.mkdirSync(inside(dir, platform, 'node_modules_notes'));
      fs.writeFileSync(inside(dir, platform, 'claude'), 'x');
    });
    assert.equal(sdkInstallIsPinned(plain), true);

    const refused = {
      // where npm puts a peer it resolved when the top level holds another version
      'a peer under the SDK': (dir) => nest(inside(dir, sdk), 'zod', '4.6.7'),
      'a scoped peer under the SDK': (dir) => nest(inside(dir, sdk), '@anthropic-ai/sdk', '1.13.0'),
      'a package under the platform package': (dir) => nest(inside(dir, platform), 'zod', '4.6.7'),
      // even one named and versioned like the pinned SDK is a second copy
      'the SDK again, nested': (dir) => nest(inside(dir, sdk), sdk, '0.3.325'),
      'two folders down': (dir) => nest(inside(dir, sdk, 'vendor', 'tools'), 'zod', '4.6.7'),
      'five folders down': (dir) => nest(inside(dir, platform, 'a', 'b', 'c', 'd', 'e'), 'zod', '4.6.7'),
      'an empty nested node_modules': (dir) => fs.mkdirSync(inside(dir, sdk, 'node_modules')),
      'a link named node_modules': (dir) => fs.symlinkSync(os.tmpdir(), inside(dir, sdk, 'node_modules')),
      'a file named node_modules': (dir) => fs.writeFileSync(inside(dir, platform, 'node_modules'), 'x'),
      'a link named node_modules, two folders down': (dir) => {
        fs.mkdirSync(inside(dir, sdk, 'vendor', 'tools'), { recursive: true });
        fs.symlinkSync(os.tmpdir(), inside(dir, sdk, 'vendor', 'tools', 'node_modules'));
      },
      // npm writes no link into a package. One could lead to a folder this check never reads.
      'a link with another name': (dir) => fs.symlinkSync(os.tmpdir(), inside(dir, sdk, 'vendor')),
      'a link to a file, in the platform package': (dir) => {
        fs.symlinkSync(inside(dir, sdk, 'package.json'), inside(dir, platform, 'claude'));
      },
      // npm's own dot entries are skipped at the top of node_modules only. In
      // the scope folder a dot name is a package name like any other.
      'a dot folder in the scope folder': (dir) => nest(dir, '@anthropic-ai/.staging', '0.3.325'),
    };
    for (const [label, add] of Object.entries(refused)) {
      assert.equal(sdkInstallIsPinned(plant(root, top, add)), false, label);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('the worst case of one call: 3.84 USD on Opus and 1.92 USD on Sonnet, from the caps and the list prices', () => {
  // The input. The whole user message and the brief at their caps, at most a
  // token for each byte, and 4,096 tokens for what the SDK itself adds.
  const maxInput = MESSAGE_CAP + BRIEF_CAP + 4096;
  assert.equal(maxInput, 768 * 1024 + 8 * 1024 + 4096);
  // The output of one request, thinking included.
  const maxOutput = 32000;
  // US cents for a million tokens: Opus 5.5 at 4 and 20 USD, Sonnet 5.5 at 2 and 10 USD.
  const dollars = (input, output) => (maxInput * input + maxOutput * output) / 1000000;
  const opus = modelCaps('claude-opus-5-5');
  const sonnet = modelCaps('claude-sonnet-5-5');
  for (const caps of [opus, sonnet]) {
    assert.equal(caps.maxInputTokens, maxInput);
    assert.equal(caps.maxOutputTokens, maxOutput);
    // Both fit in a context of a million tokens, so the request is not refused for its size.
    assert.ok(caps.maxInputTokens + caps.maxOutputTokens < 1000000);
  }
  // 383.488 and 191.744 cents: a worst case is rounded up to a whole cent, never down.
  assert.equal(dollars(400, 2000), 383.488);
  assert.equal(dollars(200, 1000), 191.744);
  assert.equal(opus.worstCaseCents, 384);
  assert.equal(sonnet.worstCaseCents, 192);
  // What a review holds before it starts, and is billed when no cost can be
  // read: the per-review cap, or the worst case of one call when that is more.
  assert.equal(opus.holdCents, 500);
  assert.equal(sonnet.holdCents, 192);
  for (const caps of [opus, sonnet, modelCaps('claude-other')]) {
    assert.ok(caps.holdCents >= caps.capCents);
    assert.ok(caps.holdCents >= caps.worstCaseCents);
    // The ledger counts a review whose cost it cannot read at 5.00 USD. No one call can cost more.
    assert.ok(caps.worstCaseCents <= 500);
  }
  // A model that is not Sonnet is held at the Opus price, never the lower one.
  assert.equal(modelCaps('claude-other').worstCaseCents, 384);
});
