import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { BRIEF_CAP } from './prompt.mjs';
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
    // The user message is sent as written: the CLI does not read it for mentions or commands.
    verbatimPrompts: true,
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
    verbatimPrompts: false,
  });
  // The user message holds text of the pull request. A caller cannot make the CLI read it as typed text.
  assert.equal(built.verbatimPrompts, true);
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
    // The tool that asks MCP servers for their tools again. No server is configured, and it is named all the same.
    'RefreshMcpTools',
  ];
  for (const name of names) assert.equal(denied.includes(name), true, name);
  assert.equal(denied.length, 55);
  assert.equal(new Set(denied).size, denied.length);
  // The list is a copy: a caller that edits it does not change the next run's list.
  denied.length = 0;
  assert.equal(options().disallowedTools.length, 55);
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

test('the limits of one review: 1.50 USD and 8 minutes for Sonnet, 5.00 USD and 12 minutes for Opus, and what bounds the cost', () => {
  // The whole of what a model is given, written out: a number that changes fails here.
  assert.deepEqual(modelCaps('claude-sonnet-5-5'), {
    timeoutMs: 480000,
    capCents: 150,
    maxMessageBytes: 159744,
    maxInputTokens: 172032,
    maxOutputTokens: 32000,
    maxRetries: 2,
    firstRequestCents: 67,
    laterInputTokens: 243128,
    laterRequestCents: 81,
    budgetCents: 67,
    maxBudgetUsd: 0.67,
    worstCaseCents: 148,
    holdCents: 150,
  });
  assert.deepEqual(modelCaps('claude-opus-5-5'), {
    timeoutMs: 720000,
    capCents: 500,
    maxMessageBytes: 389120,
    maxInputTokens: 401408,
    maxOutputTokens: 32000,
    maxRetries: 2,
    firstRequestCents: 225,
    laterInputTokens: 518004,
    laterRequestCents: 272,
    budgetCents: 225,
    maxBudgetUsd: 2.25,
    worstCaseCents: 497,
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

/**
 * The sha512 the registry names for each tarball of version 0.3.325, read on
 * 24 Nov 2026 and written out here: a list read from the code under test
 * would change with it.
 */
const SHA512 = {
  '@anthropic-ai/claude-agent-sdk': 'sha512-MhSm2Fhk3DA/hhjdCKXDZWlnykpPWJjX42SogllAHMplY9ZKT+Ltb8QPtQxpe225Imfs4A8IKaNE4biivA+fHg==',
  '@anthropic-ai/claude-agent-sdk-linux-x64': 'sha512-wXEWbDmNYiorY5EKASYjvQct8zHShUPmAS9N/IAsgPA/cx2vsOFqPQw8jRQKeaW6AmFgx7k/Wf7THalNXbMEkQ==',
  '@anthropic-ai/claude-agent-sdk-linux-arm64': 'sha512-28oVrCEN6M6MJP8Od4SK/scal1QdLbn5Sci+qL8j55l6csHtPeUYF9zdjWLniFKph43pejfZf5te/Vf/bwehkw==',
  '@anthropic-ai/claude-agent-sdk-linux-x64-musl': 'sha512-BHewYUTd7mDLR5iHTVt6Q28gJKLC5C24b1H3NM0qGt9dxnjVUh1Lza52GzHY2Rb9hAPQymLSXWuVh1OFoFQatA==',
  '@anthropic-ai/claude-agent-sdk-linux-arm64-musl': 'sha512-72y6QNRZC4eMCxne/wNsuwNHsViSkgFKlYMCUVXxmiR9gpIMd3rf++oJMIsSuEAQqzqT7jwCrdtibv6R4bx5PA==',
  '@anthropic-ai/claude-agent-sdk-darwin-arm64': 'sha512-0u8bTug2zH+zWE8CMiFrm/ldmH20uA9B/zhXpI7ATHFJnpPMdwTqE56CFM0m3LOwnNum0jpRn7XV1dn6Pf2pqA==',
  '@anthropic-ai/claude-agent-sdk-darwin-x64': 'sha512-HD3YRFyM5H5QH2usS/WD6gobk3BEp2jq9dKyrkhAVdQIqFMlrcSrRhGA0i3R1IOLxtPAYkmDGepZ62k1kMOW9Q==',
  '@anthropic-ai/claude-agent-sdk-win32-x64': 'sha512-pjqVL++V/2oMJ6u1HdB608bcTUvzts1e8hX93Q8khasy2JB+R823bnvpQapcOurOWB3+v1X2JXIjXyWcGPJCQQ==',
  '@anthropic-ai/claude-agent-sdk-win32-arm64': 'sha512-NH3I2o105oKK8lfJ5RlzCp+YTZn3qncwQ1xSzQ4jqn7LUddThIidpFU7B+TKQxh1X9eayAp7EtrBQ36mXflQwQ==',
};

/**
 * An install folder as npm leaves it: one folder for each package, and npm's
 * own record of them, `node_modules/.package-lock.json`, which names the
 * sha512 of the tarball each one was unpacked from. `lock` may change that
 * record, or return null to leave none.
 */
function plant(root, packages, extra = () => {}, lock = (record) => record) {
  const dir = fs.mkdtempSync(path.join(root, 'sdk-'));
  const record = { name: 'sdk', lockfileVersion: 3, requires: true, packages: {} };
  fs.mkdirSync(path.join(dir, 'node_modules'), { recursive: true });
  for (const [name, manifest] of packages) {
    const folder = path.join(dir, 'node_modules', ...name.split('/'));
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'package.json'), JSON.stringify(manifest));
    record.packages[`node_modules/${name}`] = { version: manifest.version, integrity: SHA512[name] };
  }
  const written = lock(record);
  if (written !== null) fs.writeFileSync(path.join(dir, 'node_modules', '.package-lock.json'), typeof written === 'string' ? written : JSON.stringify(written));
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
    // npm's own bookkeeping entries do not count as packages.
    const withBin = plant(root, [at(sdk), at(`${sdk}-linux-x64`)], (dir) => {
      fs.mkdirSync(path.join(dir, 'node_modules', '.bin'));
    });
    assert.equal(sdkInstallIsPinned(withBin), true);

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

test('the SDK is pinned by content: each package must be the tarball whose sha512 was read from the registry', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-reviewer-sdk-content-'));
  const sdk = '@anthropic-ai/claude-agent-sdk';
  const platform = `${sdk}-linux-x64`;
  const at = (name, version = '0.3.325') => [name, { name, version }];
  const top = [at(sdk), at(platform)];
  const key = (name) => `node_modules/${name}`;
  const withLock = (lock, packages = top) => sdkInstallIsPinned(plant(root, packages, () => {}, lock));
  try {
    // The control: npm's record names the pinned content of both packages.
    assert.equal(withLock((record) => record), true);
    // Every platform package has its own pinned content, and each is accepted under its own name only.
    for (const name of Object.keys(SHA512)) {
      if (name === sdk) continue;
      assert.equal(withLock((record) => record, [at(sdk), at(name)]), true, name);
    }
    const other = SHA512[`${sdk}-linux-arm64`];
    const refused = {
      // The same name and version from another tarball: a release that was replaced, or another registry.
      'another content for the SDK': (record) => ({ ...record, packages: { ...record.packages, [key(sdk)]: { ...record.packages[key(sdk)], integrity: other } } }),
      'another content for the platform package': (record) => ({ ...record, packages: { ...record.packages, [key(platform)]: { ...record.packages[key(platform)], integrity: other } } }),
      'one character of the value changed': (record) => ({ ...record, packages: { ...record.packages, [key(sdk)]: { integrity: SHA512[sdk].replace('MhSm', 'MhSn') } } }),
      'a weaker hash of the right tarball': (record) => ({ ...record, packages: { ...record.packages, [key(sdk)]: { integrity: 'sha1-3214a6d85864dc303f8618dd08a5c3656967ca4a' } } }),
      'no value for the SDK': (record) => ({ ...record, packages: { ...record.packages, [key(sdk)]: { version: '0.3.325' } } }),
      'no value for the platform package': (record) => ({ ...record, packages: { ...record.packages, [key(platform)]: { version: '0.3.325' } } }),
      'no entry for the platform package': (record) => ({ ...record, packages: { [key(sdk)]: record.packages[key(sdk)] } }),
      'no packages in the record': (record) => ({ ...record, packages: undefined }),
      'a value that is not a text': (record) => ({ ...record, packages: { ...record.packages, [key(sdk)]: { integrity: [SHA512[sdk]] } } }),
      'an empty record': () => ({}),
      'a record that is not JSON': () => '{',
      'a record that is a list': () => [],
      'no record at all': () => null,
    };
    for (const [label, lock] of Object.entries(refused)) {
      assert.equal(withLock(lock), false, label);
    }
    // A value inherited from somewhere else is not the record's own value.
    const inherited = plant(root, top, () => {}, (record) => record);
    const lockFile = path.join(inherited, 'node_modules', '.package-lock.json');
    fs.writeFileSync(lockFile, JSON.stringify({ packages: { [key(sdk)]: { integrity: SHA512[sdk] }, __proto__: null } }).replace('"packages"', '"packages"'));
    assert.equal(sdkInstallIsPinned(inherited), false, 'the platform package has no entry');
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

test('the worst case of a whole review is inside the cap of its model: 4.97 USD on Opus and 1.48 USD on Sonnet', () => {
  // The numbers of the two models, written out here and computed again below.
  // US cents for a million tokens: Opus 5.5 at 4 and 20 USD, Sonnet 5.5 at 2 and 10 USD.
  const models = [
    { name: 'claude-opus-5-5', messageKb: 380, inPrice: 400, outPrice: 2000, cap: 500, first: 225, later: 272, worst: 497 },
    { name: 'claude-sonnet-5-5', messageKb: 156, inPrice: 200, outPrice: 1000, cap: 150, first: 67, later: 81, worst: 148 },
  ];
  // The output of one request, thinking included.
  const maxOutput = 32000;
  for (const m of models) {
    const caps = modelCaps(m.name);
    // The first request: the user message and the brief at their caps, at most
    // a token for each byte, and 4,096 tokens for what the CLI itself adds.
    const input = m.messageKb * 1024 + BRIEF_CAP + 4096;
    assert.equal(caps.maxMessageBytes, m.messageKb * 1024, m.name);
    assert.equal(caps.maxInputTokens, input, m.name);
    assert.equal(caps.maxOutputTokens, maxOutput, m.name);
    // A failed request is sent again at most twice. One that broke off with no
    // answer is outside the sum below, and the runner bills each at one later request.
    assert.equal(caps.maxRetries, 2, m.name);
    // A worst case is rounded up to a whole cent, never down.
    const first = Math.ceil((input * m.inPrice + maxOutput * m.outPrice) / 1000000);
    assert.equal(first, m.first, m.name);
    assert.equal(caps.firstRequestCents, first, m.name);
    // The budget is the worst case of the first request: an answer that is whole is never over it.
    assert.equal(caps.budgetCents, first, m.name);
    assert.equal(caps.maxBudgetUsd, first / 100, m.name);
    // A later request sends the earlier answers again. They were billed as
    // output before, and everything before the last request is under the budget.
    const resent = Math.floor((first * 1000000) / m.outPrice);
    const laterInput = input + resent + 4096;
    assert.equal(caps.laterInputTokens, laterInput, m.name);
    const later = Math.ceil((laterInput * m.inPrice + maxOutput * m.outPrice) / 1000000);
    assert.equal(later, m.later, m.name);
    assert.equal(caps.laterRequestCents, later, m.name);
    // A review costs less than the budget plus one later request.
    assert.equal(caps.worstCaseCents, first + later, m.name);
    assert.equal(caps.worstCaseCents, m.worst, m.name);
    // That sum is inside the cap of the model, so the cap is the most a review can cost.
    assert.equal(caps.capCents, m.cap, m.name);
    assert.ok(caps.worstCaseCents <= caps.capCents, `${m.name}: a review can cost ${caps.worstCaseCents}, over its cap of ${caps.capCents}`);
    // Any one request is inside the cap too.
    assert.ok(caps.firstRequestCents <= caps.capCents, m.name);
    assert.ok(caps.laterRequestCents <= caps.capCents, m.name);
    // What a review holds before it starts, and is billed when no cost can be read: the cap.
    assert.equal(caps.holdCents, m.cap, m.name);
    // Every request fits in a context of a million tokens, so none is refused for its size.
    assert.ok(caps.laterInputTokens + caps.maxOutputTokens < 1000000, m.name);
    // The ledger counts a review it cannot read at 5.00 USD, and holds 5.00
    // USD for the review before this one. No review can cost more.
    assert.ok(caps.worstCaseCents <= 500, m.name);
  }
  // A model that is not Sonnet is held at the Opus price, never the lower one.
  assert.equal(modelCaps('claude-other').worstCaseCents, 497);
});
