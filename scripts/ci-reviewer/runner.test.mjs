import assert from 'node:assert/strict';
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { credentials, skippedEnvNames } from './credentials.mjs';
import { childEnv, collectFromTools, parseSuitePlan, runCli, runSuites } from './runner.mjs';

const HEAD = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const NOW = new Date('2026-11-23T12:00:00Z');
const MAIN_REF = 'refs/remotes/origin/main:scripts/ci-reviewer/accounts.json';

function account(label, priority) {
  return {
    label,
    provider: 'anthropic',
    enabled: true,
    priority,
    federation_rule_id: `rule-${label}`,
    organization_id: 'org-test',
    service_account_id: 'sa-test',
    workspace_id: 'ws-test',
    daily_cap_usd: 45,
    total_cap_usd: 480,
    credits: [{
      name: 'API credit (Team)',
      allowed_usd: 480,
      use_until: '2026-12-02T17:00:00Z',
    }],
  };
}

function fundedTable() {
  return {
    ok: true,
    version: 1,
    ledger_since: '2026-11-23T00:00:00Z',
    daily_cap_usd_all: 45,
    accounts: [account('BH1', 1), account('BH2', 2)],
  };
}

function eligible() {
  return {
    eligible: true,
    reason: null,
    clause: null,
    paths: ['docs/note.md'],
    patch: '',
    stat: '',
  };
}

function layout(root, headText = HEAD) {
  const temp = path.join(root, 'temp');
  const checkout = path.join(root, 'checkout');
  const out = path.join(root, 'out');
  const context = path.join(root, 'context');
  for (const dir of [temp, checkout, out, context, path.join(checkout, 'docs')]) {
    mkdirSync(dir, { recursive: true });
  }
  writeFileSync(path.join(checkout, 'docs', 'note.md'), 'note\n');
  writeFileSync(path.join(temp, 'ci-reviewer-current-head.txt'), `${headText}\n`);
  writeFileSync(path.join(temp, 'ci-reviewer-ledger.ok'), 'ok\n');
  writeFileSync(path.join(temp, 'ci-reviewer-comments.json'), '[]\n');
  return { temp, checkout, out, context };
}

function envFor(root, extra = {}) {
  return {
    PATH: '/usr/bin',
    CI_REVIEWER_HEAD: HEAD,
    CI_REVIEWER_EVENT: 'workflow_dispatch',
    CI_REVIEWER_PAID: 'on',
    CI_REVIEWER_OUT: path.join(root, 'out'),
    CI_REVIEWER_CHECKOUT: path.join(root, 'checkout'),
    CI_REVIEWER_BASE: 'refs/remotes/origin/main',
    CI_REVIEWER_MAIN_DIR: path.join(root, 'main'),
    RUNNER_TEMP: path.join(root, 'temp'),
    CI_REVIEWER_CONTEXT: path.join(root, 'context'),
    ACTIONS_ID_TOKEN_REQUEST_URL: 'https://oidc.example.test/token',
    ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'request-token-test',
    ...extra,
  };
}

function readOut(root, name) {
  const file = path.join(root, 'out', name);
  return existsSync(file) ? readFileSync(file, 'utf8') : null;
}

function closedDeps() {
  return {
    query: () => {
      throw new Error('query');
    },
    credentials: async () => {
      throw new Error('creds');
    },
    installSdk: () => {
      throw new Error('install');
    },
  };
}

async function run(root, deps) {
  const chunks = [];
  const writes = [];
  const code = await runCli({
    env: deps.env,
    phase: deps.phase,
    stdout: { write(text) { chunks.push(text); } },
    onWrite: (name) => writes.push(name),
    collect: deps.collect,
    table: deps.table,
    now: deps.now,
    query: deps.query,
    credentials: deps.credentials,
    installSdk: deps.installSdk,
    spawn: deps.spawn,
  });
  return { code, stdout: chunks.join(''), writes };
}

function passText(extra = 'No Critical findings') {
  return `VERDICT: PASS\nHEAD: ${HEAD}\n${extra}\n`;
}

function credsFor(root, calls, cleanups) {
  return async (entry) => {
    calls.push(entry);
    const home = path.join(root, 'cred-home');
    const cache = path.join(root, 'cred-cache');
    mkdirSync(home, { recursive: true });
    mkdirSync(cache, { recursive: true });
    const token = path.join(cache, 'id-token');
    writeFileSync(token, 'not-a-key\n');
    return {
      env: {
        ANTHROPIC_API_KEY: 'should-be-stripped',
        ANTHROPIC_FEDERATION_RULE_ID: 'rule-BH1',
        ANTHROPIC_ORGANIZATION_ID: 'org-test',
        ANTHROPIC_SERVICE_ACCOUNT_ID: 'sa-test',
        ANTHROPIC_WORKSPACE_ID: 'ws-test',
        ANTHROPIC_IDENTITY_TOKEN_FILE: token,
        HOME: home,
        CLAUDE_CODE_FEDERATION_CACHE_DIR: cache,
      },
      cleanup: async () => { cleanups.count += 1; },
    };
  };
}

function queryFor(capture, result) {
  return ({ prompt, options }) => {
    capture.push({ prompt, options });
    return (async function* () {
      yield {
        type: 'result',
        subtype: 'success',
        result,
        is_error: false,
        total_cost_usd: 1.25,
      };
    })();
  };
}

async function withRoot(fn) {
  const root = mkdtempSync(path.join(tmpdir(), 'ci-reviewer-runner-'));
  try {
    return await fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('childEnv copies string values and skips credential names before the descriptor', () => {
  const skipped = new Set(skippedEnvNames());
  const target = { PATH: '/usr/bin', CI_REVIEWER_PAID: 'on' };
  for (const name of skipped) target[name] = 'blocked';
  const env = new Proxy(target, {
    get() {
      throw new Error('get');
    },
    getOwnPropertyDescriptor(obj, prop) {
      if (skipped.has(prop)) throw new Error(`read ${String(prop)}`);
      return Reflect.getOwnPropertyDescriptor(obj, prop);
    },
  });
  assert.deepEqual(childEnv(env), { PATH: '/usr/bin', CI_REVIEWER_PAID: 'on' });
});

test('a pull_request prepare is a dry run and does not collect', async () => {
  await withRoot(async (root) => {
    mkdirSync(path.join(root, 'out'), { recursive: true });
    const result = await run(root, {
      ...closedDeps(),
      phase: 'prepare',
      env: {
        CI_REVIEWER_EVENT: 'pull_request',
        CI_REVIEWER_HEAD: 'not-a-sha',
        CI_REVIEWER_OUT: path.join(root, 'out'),
      },
      collect: () => {
        throw new Error('collect');
      },
    });
    assert.equal(result.code, 0);
    assert.equal(result.stdout, 'NO VERDICT (dry run)\n');
    assert.equal(readOut(root, 'need-suites'), 'no\n');
  });
});

test('dry-run prints no key and does not read the paid switch or the request env', async () => {
  await withRoot(async (root) => {
    const out = path.join(root, 'out');
    mkdirSync(out, { recursive: true });
    const forbidden = new Set([
      'CI_REVIEWER_PAID',
      'ACTIONS_ID_TOKEN_REQUEST_URL',
      'ACTIONS_ID_TOKEN_REQUEST_TOKEN',
    ]);
    const target = {
      PATH: '/usr/bin',
      CI_REVIEWER_HEAD: HEAD,
      CI_REVIEWER_EVENT: 'workflow_dispatch',
      CI_REVIEWER_OUT: out,
      CI_REVIEWER_CHECKOUT: path.join(root, 'absent'),
      CI_REVIEWER_PAID: 'on',
      ACTIONS_ID_TOKEN_REQUEST_URL: 'https://oidc.example.test/token',
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'request-token-test',
    };
    const env = new Proxy(target, {
      get() {
        throw new Error('get');
      },
      getOwnPropertyDescriptor(obj, prop) {
        if (forbidden.has(prop)) throw new Error(`read ${String(prop)}`);
        return Reflect.getOwnPropertyDescriptor(obj, prop);
      },
    });
    const result = await run(root, {
      ...closedDeps(),
      phase: 'dry-run',
      env,
      collect: () => eligible(),
    });
    assert.equal(result.code, 0);
    assert.equal(result.stdout, 'NO VERDICT (no key)\n');
  });
});

test('a review whose current head differs does not collect', async () => {
  await withRoot(async (root) => {
    layout(root, OTHER);
    const result = await run(root, {
      ...closedDeps(),
      phase: 'review',
      env: envFor(root),
      collect: () => {
        throw new Error('collect');
      },
    });
    assert.equal(result.code, 0);
    assert.equal(result.stdout, 'NO VERDICT (head mismatch)\n');
  });
});

test('a review without the request env stops before the account table', async () => {
  await withRoot(async (root) => {
    layout(root);
    const env = envFor(root);
    delete env.ACTIONS_ID_TOKEN_REQUEST_URL;
    delete env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
    const result = await run(root, {
      ...closedDeps(),
      phase: 'review',
      env,
      collect: () => eligible(),
      table: () => {
        throw new Error('table');
      },
    });
    assert.equal(result.code, 0);
    assert.equal(result.stdout, 'NO VERDICT (no credentials)\n');
  });
});

test('paid off pauses before install', async () => {
  await withRoot(async (root) => {
    layout(root);
    const result = await run(root, {
      ...closedDeps(),
      phase: 'review',
      env: envFor(root, { CI_REVIEWER_PAID: 'off' }),
      collect: () => eligible(),
    });
    assert.equal(result.code, 0);
    assert.equal(result.stdout, 'NO VERDICT (paused)\n');
  });
});

test('an unreadable ledger stops before install', async () => {
  await withRoot(async (root) => {
    const dirs = layout(root);
    writeFileSync(path.join(dirs.temp, 'ci-reviewer-ledger.ok'), 'broken\n');
    const result = await run(root, {
      ...closedDeps(),
      phase: 'review',
      env: envFor(root),
      collect: () => eligible(),
      table: () => {
        throw new Error('table');
      },
    });
    assert.equal(result.code, 0);
    assert.equal(result.stdout, 'NO VERDICT (error: ledger)\n');
  });
});

test('an ineligible tier wins over a paused switch', async () => {
  await withRoot(async (root) => {
    layout(root);
    const result = await run(root, {
      ...closedDeps(),
      phase: 'review',
      env: envFor(root, { CI_REVIEWER_PAID: 'off' }),
      collect: () => ({ eligible: false, reason: 'tier' }),
    });
    assert.equal(result.code, 0);
    assert.equal(result.stdout, 'NO VERDICT (tier)\n');
  });
});

test('prepare asks for suites and prints nothing when an account can spend', async () => {
  await withRoot(async (root) => {
    layout(root);
    const env = envFor(root);
    delete env.ACTIONS_ID_TOKEN_REQUEST_URL;
    delete env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
    const result = await run(root, {
      ...closedDeps(),
      phase: 'prepare',
      env,
      collect: () => eligible(),
      table: fundedTable(),
      now: NOW,
    });
    assert.equal(result.code, 0);
    assert.equal(result.stdout, '');
    assert.equal(readOut(root, 'need-suites'), 'yes\n');
    assert.equal(readOut(root, 'verdict.txt'), null);
    assert.match(readOut(root, 'summary.txt'), /prepare/);
    assert.match(readOut(root, 'summary.txt'), /account BH1/);
  });
});

test('recorded suite results do not call the model', async () => {
  await withRoot(async (root) => {
    const dirs = layout(root);
    const calls = { query: 0 };
    const base = {
      ...closedDeps(),
      phase: 'review',
      env: envFor(root),
      collect: () => eligible(),
      table: fundedTable(),
      now: NOW,
      query: () => {
        calls.query += 1;
        throw new Error('query');
      },
    };
    writeFileSync(path.join(dirs.context, 'context.json'), `${JSON.stringify({
      head: HEAD,
      suiteStatus: 'failed',
      suiteNames: [],
      suiteLog: 'boom',
    })}\n`);
    const failed = await run(root, base);
    assert.equal(calls.query, 0);
    assert.equal(failed.stdout, 'VERDICT: FAIL\n');
    assert.equal(readOut(root, 'post.txt'), 'post\n');
    assert.match(readOut(root, 'verdict.txt'), /High: the recorded suite failed/);
    assert.match(readOut(root, 'summary.txt'), /account BH1/);
    assert.match(readOut(root, 'summary.txt'), /cost_usd 0/);
    assert.ok(failed.writes.indexOf('comment.txt') < failed.writes.indexOf('post.txt'));

    writeFileSync(path.join(dirs.context, 'context.json'), `${JSON.stringify({
      suiteStatus: 'cap',
      suiteLog: '',
    })}\n`);
    const capped = await run(root, base);
    assert.equal(capped.stdout, 'NO VERDICT (cap)\n');
    assert.equal(readOut(root, 'post.txt'), 'skip\n');

    writeFileSync(path.join(dirs.context, 'context.json'), `${JSON.stringify({
      suiteStatus: 'not_run',
      suiteLog: '',
    })}\n`);
    const notRun = await run(root, base);
    assert.equal(notRun.stdout, 'NO VERDICT (suites not run)\n');
    assert.equal(readOut(root, 'post.txt'), 'skip\n');

    rmSync(path.join(dirs.context, 'context.json'));
    const missing = await run(root, base);
    assert.equal(missing.stdout, 'NO VERDICT (suites not run)\n');
    assert.equal(calls.query, 0);
  });
});

test('one passed review uses the first account once and strips a key from the SDK env', async () => {
  await withRoot(async (root) => {
    const dirs = layout(root);
    writeFileSync(path.join(dirs.context, 'context.json'), `${JSON.stringify({
      suiteStatus: 'passed',
      suiteNames: [],
      suiteLog: 'ok',
    })}\n`);
    const calls = [];
    const cleanups = { count: 0 };
    const seen = [];
    const result = await run(root, {
      phase: 'review',
      env: envFor(root),
      collect: () => eligible(),
      table: fundedTable(),
      now: NOW,
      installSdk: () => {
        throw new Error('install');
      },
      credentials: credsFor(root, calls, cleanups),
      query: queryFor(seen, passText()),
    });
    assert.equal(result.code, 0);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].label, 'BH1');
    assert.equal(seen.length, 1);
    assert.equal(Object.hasOwn(seen[0].options.env, 'ANTHROPIC_API_KEY'), false);
    assert.equal(seen[0].options.env.PATH, '/usr/bin');
    assert.match(seen[0].prompt, /untrusted data/);
    assert.equal(result.stdout, 'VERDICT: PASS\n');
    assert.match(readOut(root, 'summary.txt'), /cost_usd 1\.25, VERDICT: PASS/);
    assert.ok(result.writes.indexOf('comment.txt') < result.writes.indexOf('post.txt'));
    assert.equal(cleanups.count, 1);
  });
});

test('a key prefix in the model result is redacted and a query throw stays public', async () => {
  await withRoot(async (root) => {
    const dirs = layout(root);
    writeFileSync(path.join(dirs.context, 'context.json'), `${JSON.stringify({
      suiteStatus: 'none',
      suiteLog: '',
    })}\n`);
    const marker = `${'sk-' + 'ant-'}example`;
    const calls = [];
    const cleanups = { count: 0 };
    const redacted = await run(root, {
      phase: 'review',
      env: envFor(root),
      collect: () => eligible(),
      table: fundedTable(),
      now: NOW,
      installSdk: () => {
        throw new Error('install');
      },
      credentials: credsFor(root, calls, cleanups),
      query: queryFor([], passText(marker)),
    });
    assert.equal(redacted.code, 1);
    assert.equal(redacted.stdout, 'NO VERDICT (redacted)\n');
    assert.equal(readOut(root, 'post.txt'), 'redacted\n');
    assert.equal(readOut(root, 'verdict.txt'), null);

    const thrown = await run(root, {
      phase: 'review',
      env: envFor(root),
      collect: () => eligible(),
      table: fundedTable(),
      now: NOW,
      installSdk: () => {
        throw new Error('install');
      },
      credentials: credsFor(root, calls, cleanups),
      query: () => {
        const error = new Error('secret detail');
        error.code = 'sdk-boom';
        throw error;
      },
    });
    assert.equal(thrown.code, 0);
    assert.equal(thrown.stdout, 'NO VERDICT (error: sdk-boom)\n');
    assert.equal(thrown.stdout.includes('secret detail'), false);
    assert.equal(readOut(root, 'post.txt'), 'post\n');
    assert.match(readOut(root, 'summary.txt'), /account BH1/);
  });
});

test('account selection reads origin/main and ignores the checkout copy', async () => {
  await withRoot(async (root) => {
    const dirs = layout(root);
    const checkoutTable = path.join(dirs.checkout, 'scripts', 'ci-reviewer');
    mkdirSync(checkoutTable, { recursive: true });
    writeFileSync(path.join(checkoutTable, 'accounts.json'), `${JSON.stringify({
      version: 1,
      ledger_since: '2026-11-23T00:00:00Z',
      daily_cap_usd_all: 45,
      accounts: [account('BH1', 1)],
    })}\n`);
    const mainCopy = readFileSync(new URL('./accounts.json', import.meta.url), 'utf8');
    const spawns = [];
    let queries = 0;
    const result = await run(root, {
      ...closedDeps(),
      phase: 'review',
      env: envFor(root),
      collect: () => eligible(),
      now: NOW,
      query: () => {
        queries += 1;
        throw new Error('query');
      },
      spawn: (spec) => {
        spawns.push(spec);
        const args = spec.args ?? [];
        if (args.includes(MAIN_REF)) {
          return { status: 0, signal: null, stdout: mainCopy, stderr: '' };
        }
        return { status: 2, signal: null, stdout: '', stderr: '' };
      },
    });
    assert.equal(result.stdout, 'NO VERDICT (no account)\n');
    assert.equal(queries, 0);
    assert.equal(spawns.length, 1);
    assert.ok(spawns[0].args.includes(MAIN_REF));
    const cwdReal = realpathSync(spawns[0].cwd);
    const checkoutReal = realpathSync(dirs.checkout);
    const rel = path.relative(checkoutReal, cwdReal);
    assert.ok(rel.startsWith('..') || path.isAbsolute(rel));
  });
});

test('classifier scripts are invoked by their real path', () => {
  const realMain = mkdtempSync(path.join(realpathSync(tmpdir()), 'ci-reviewer-main-'));
  const linkParent = mkdtempSync(path.join(tmpdir(), 'ci-reviewer-link-'));
  const link = path.join(linkParent, 'main');
  symlinkSync(realMain, link);
  const checkout = mkdtempSync(path.join(realpathSync(tmpdir()), 'ci-reviewer-co-'));
  const tool = mkdtempSync(path.join(realpathSync(tmpdir()), 'ci-reviewer-tool-'));
  try {
    const calls = [];
    collectFromTools({
      env: {
        PATH: '/usr/bin',
        CI_REVIEWER_CHECKOUT: checkout,
        CI_REVIEWER_MAIN_DIR: link,
        CI_REVIEWER_BASE: 'refs/remotes/origin/main',
        CI_REVIEWER_HEAD: HEAD,
        RUNNER_TEMP: tool,
      },
      spawn(spec) {
        calls.push(spec);
        const args = spec.args ?? [];
        if (spec.command === 'git' && args.includes('merge-base')) {
          return { status: 0, signal: null, stdout: `${OTHER}\n`, stderr: '' };
        }
        if (spec.command === 'git' && args.includes('--name-only')) {
          return { status: 0, signal: null, stdout: 'docs/note.md\n', stderr: '' };
        }
        return { status: 0, signal: null, stdout: '', stderr: '' };
      },
    });
    const nodeCalls = calls.filter((spec) => spec.command === 'node');
    assert.equal(nodeCalls.length, 3);
    for (const spec of nodeCalls) {
      const script = spec.args[0];
      assert.equal(script, realpathSync(script));
      assert.notEqual(script, path.join(link, 'scripts', path.basename(script)));
    }
  } finally {
    rmSync(realMain, { recursive: true, force: true });
    rmSync(linkParent, { recursive: true, force: true });
    rmSync(checkout, { recursive: true, force: true });
    rmSync(tool, { recursive: true, force: true });
  }
});

test('parseSuitePlan keeps a spec path', () => {
  const text = '[mongo-specs] apps/api/test/sample.mongo.spec.ts: shard 1\nnoise\n';
  assert.deepEqual(parseSuitePlan(text), ['apps/api/test/sample.mongo.spec.ts']);
});

test('runSuites keeps the planner outside the checkout and caps a killed npm', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'ci-reviewer-suites-'));
  const prefixes = [];
  try {
    const checkout = path.join(root, 'checkout');
    const toolCwd = path.join(root, 'tool');
    mkdirSync(checkout, { recursive: true });
    mkdirSync(toolCwd, { recursive: true });
    const seen = [];
    const spawn = (spec) => {
      seen.push(spec);
      if (spec.command === 'node') {
        return {
          status: 0,
          signal: null,
          stdout: '[mongo-specs] apps/api/test/sample.mongo.spec.ts: shard 1\n',
          stderr: '',
        };
      }
      const index = spec.args.indexOf('--prefix');
      const prefix = spec.args[index + 1];
      prefixes.push(prefix);
      const prefixReal = realpathSync(prefix);
      const rel = path.relative(realpathSync(checkout), prefixReal);
      assert.ok(rel.startsWith('..') || path.isAbsolute(rel));
      return { status: 0, signal: null, stdout: 'ok\n', stderr: '' };
    };
    const passed = runSuites({
      checkout,
      base: 'refs/remotes/origin/main',
      spawn,
      toolCwd,
      env: { PATH: '/usr/bin' },
    });
    assert.equal(passed.suiteStatus, 'passed');
    assert.deepEqual(passed.suiteNames, ['apps/api/test/sample.mongo.spec.ts']);
    assert.equal(seen[0].cwd, toolCwd);
    assert.ok(seen[0].args.includes('--base'));
    assert.ok(seen[0].args.includes('refs/remotes/origin/main'));
    assert.equal(seen[1].timeout, 1200000);
    assert.equal(existsSync(prefixes[0]), false);

    const killed = runSuites({
      checkout,
      base: 'refs/remotes/origin/main',
      toolCwd,
      env: { PATH: '/usr/bin' },
      spawn: (spec) => {
        if (spec.command === 'npm') {
          prefixes.push(spec.args[spec.args.indexOf('--prefix') + 1]);
          return { status: null, signal: 'SIGTERM', stdout: '', stderr: '' };
        }
        return {
          status: 0,
          signal: null,
          stdout: '[mongo-specs] apps/api/test/sample.e2e-spec.ts: shard 1\n',
          stderr: '',
        };
      },
    });
    assert.equal(killed.suiteStatus, 'cap');
    assert.equal(existsSync(prefixes[1]), false);

    const failed = runSuites({
      checkout,
      base: 'refs/remotes/origin/main',
      toolCwd,
      env: { PATH: '/usr/bin' },
      spawn: (spec) => {
        if (spec.command === 'npm') {
          prefixes.push(spec.args[spec.args.indexOf('--prefix') + 1]);
          return { status: 1, signal: null, stdout: '', stderr: 'fail' };
        }
        return {
          status: 0,
          signal: null,
          stdout: '[mongo-specs] apps/api/src/a.mongo.integration.spec.ts: shard 1\n',
          stderr: '',
        };
      },
    });
    assert.equal(failed.suiteStatus, 'failed');
    assert.equal(existsSync(prefixes[2]), false);
  } finally {
    for (const dir of prefixes) rmSync(dir, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
});

test('the runner source does not name the request env or a key prefix', () => {
  const source = readFileSync(new URL('./runner.mjs', import.meta.url), 'utf8');
  assert.equal(source.includes(`${'ACTIONS_ID_TOKEN' + '_REQUEST_'}`), false);
  assert.equal(source.includes(`${'sk-' + 'ant-'}`), false);
});

test('prepare without ledger files still asks for suites', async () => {
  await withRoot(async (root) => {
    layout(root);
    rmSync(path.join(root, 'temp', 'ci-reviewer-ledger.ok'));
    rmSync(path.join(root, 'temp', 'ci-reviewer-comments.json'));
    const env = envFor(root);
    delete env.ACTIONS_ID_TOKEN_REQUEST_URL;
    delete env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
    const result = await run(root, {
      ...closedDeps(),
      phase: 'prepare',
      env,
      collect: () => eligible(),
      table: fundedTable(),
      now: NOW,
    });
    assert.equal(result.code, 0);
    assert.equal(result.stdout, '');
    assert.equal(readOut(root, 'need-suites'), 'yes\n');
    assert.notEqual(readOut(root, 'context.json'), null);
    assert.match(readOut(root, 'summary.txt'), /prepare/);
    assert.match(readOut(root, 'summary.txt'), /account BH1/);
    assert.equal(result.stdout.includes('error: ledger'), false);
  });
});

test('a token printed from the deleted credential folder is redacted', async () => {
  await withRoot(async (root) => {
    const dirs = layout(root);
    writeFileSync(path.join(dirs.context, 'context.json'), `${JSON.stringify({
      suiteStatus: 'none',
      suiteLog: '',
    })}\n`);
    const result = await run(root, {
      phase: 'review',
      env: envFor(root),
      collect: () => eligible(),
      table: fundedTable(),
      now: NOW,
      installSdk: () => {
        throw new Error('install');
      },
      credentials: (account, env) => credentials(account, env, {
        fetch: async () => ({
          ok: true,
          status: 200,
          json: async () => ({ value: 'minted-' + 'token-value' }),
        }),
        schedule: () => ({ unref() {} }),
      }),
      query: ({ options }) => {
        const leaked = readFileSync(options.env.ANTHROPIC_IDENTITY_TOKEN_FILE, 'utf8');
        return (async function* () {
          yield {
            type: 'result',
            subtype: 'success',
            result: `VERDICT: PASS\nHEAD: ${HEAD}\nLow: ${leaked}\n`,
            is_error: false,
            total_cost_usd: 1.25,
          };
        })();
      },
    });
    assert.equal(result.code, 1);
    assert.equal(result.stdout, 'NO VERDICT (redacted)\n');
    assert.equal(readOut(root, 'comment.txt'), null);
    assert.equal(readOut(root, 'post.txt'), 'redacted\n');
  });
});

test('a federation cache secret printed in a finding is redacted', async () => {
  await withRoot(async (root) => {
    const dirs = layout(root);
    writeFileSync(path.join(dirs.context, 'context.json'), `${JSON.stringify({
      suiteStatus: 'none',
      suiteLog: '',
    })}\n`);
    const cacheSecret = 'cache-' + 'secret-value';
    const result = await run(root, {
      phase: 'review',
      env: envFor(root),
      collect: () => eligible(),
      table: fundedTable(),
      now: NOW,
      installSdk: () => {
        throw new Error('install');
      },
      credentials: (account, env) => credentials(account, env, {
        fetch: async () => ({
          ok: true,
          status: 200,
          json: async () => ({ value: 'minted-' + 'token-value' }),
        }),
        schedule: () => ({ unref() {} }),
      }),
      query: ({ options }) => {
        writeFileSync(
          path.join(options.env.CLAUDE_CODE_FEDERATION_CACHE_DIR, 'session.json'),
          JSON.stringify({
            version: 1,
            type: 'oauth_token',
            access_token: cacheSecret,
            expires_at: 1700000000,
          }),
        );
        return (async function* () {
          yield {
            type: 'result',
            subtype: 'success',
            result: `VERDICT: PASS\nHEAD: ${HEAD}\nLow: ${cacheSecret}\n`,
            is_error: false,
            total_cost_usd: 1.25,
          };
        })();
      },
    });
    assert.equal(result.code, 1);
    assert.equal(result.stdout, 'NO VERDICT (redacted)\n');
    assert.equal(readOut(root, 'comment.txt'), null);
    assert.equal(readOut(root, 'post.txt'), 'redacted\n');
  });
});

test('a verdict that quotes oauth_token is posted', async () => {
  await withRoot(async (root) => {
    const dirs = layout(root);
    writeFileSync(path.join(dirs.context, 'context.json'), `${JSON.stringify({
      suiteStatus: 'none',
      suiteLog: '',
    })}\n`);
    const cache = {
      version: '1.0',
      type: 'oauth_token',
      access_token: 'cache-' + 'secret-value',
      refresh_token: 'refresh-' + 'secret-value',
      id_token: 'idtok-' + 'secret-value',
      expires_at: 1700000000,
    };
    const review = (finding) => run(root, {
      phase: 'review',
      env: envFor(root),
      collect: () => eligible(),
      table: fundedTable(),
      now: NOW,
      installSdk: () => {
        throw new Error('install');
      },
      credentials: (account, env) => credentials(account, env, {
        fetch: async () => ({
          ok: true,
          status: 200,
          json: async () => ({ value: 'minted-' + 'token-value' }),
        }),
        schedule: () => ({ unref() {} }),
      }),
      query: ({ options }) => {
        writeFileSync(
          path.join(options.env.CLAUDE_CODE_FEDERATION_CACHE_DIR, 'session.json'),
          JSON.stringify(cache),
        );
        return (async function* () {
          yield {
            type: 'result',
            subtype: 'success',
            result: passText(finding),
            is_error: false,
            total_cost_usd: 1.25,
          };
        })();
      },
    });
    const named = await review('The oauth_token field is read here.');
    assert.equal(named.code, 0);
    assert.equal(named.stdout, 'VERDICT: PASS\n');
    assert.equal(readOut(root, 'post.txt'), 'post\n');
    assert.match(readOut(root, 'verdict.txt'), /oauth_token/);
    const access = await review(cache.access_token);
    assert.equal(access.code, 1);
    assert.equal(access.stdout, 'NO VERDICT (redacted)\n');
    assert.equal(readOut(root, 'post.txt'), 'redacted\n');
    assert.equal(readOut(root, 'verdict.txt'), null);
    const refresh = await review(cache.refresh_token);
    assert.equal(refresh.code, 1);
    assert.equal(refresh.stdout, 'NO VERDICT (redacted)\n');
    const idToken = await review(cache.id_token);
    assert.equal(idToken.code, 1);
    assert.equal(idToken.stdout, 'NO VERDICT (redacted)\n');
  });
});

test('a thrown review and a missing result count the opus cap', async () => {
  await withRoot(async (root) => {
    const dirs = layout(root);
    writeFileSync(path.join(dirs.context, 'context.json'), `${JSON.stringify({
      suiteStatus: 'none',
      suiteLog: '',
    })}\n`);
    const calls = [];
    const cleanups = { count: 0 };
    const thrown = await run(root, {
      phase: 'review',
      env: envFor(root),
      collect: () => eligible(),
      table: fundedTable(),
      now: NOW,
      installSdk: () => {
        throw new Error('install');
      },
      credentials: credsFor(root, calls, cleanups),
      query: () => {
        const error = new Error('secret detail');
        error.name = 'AbortError';
        throw error;
      },
    });
    assert.equal(thrown.stdout, 'NO VERDICT (error: AbortError)\n');
    assert.match(readOut(root, 'summary.txt'), /cost_usd 5,/);
    assert.match(readOut(root, 'summary.txt'), /account BH1/);

    const missing = await run(root, {
      phase: 'review',
      env: envFor(root),
      collect: () => eligible(),
      table: fundedTable(),
      now: NOW,
      installSdk: () => {
        throw new Error('install');
      },
      credentials: credsFor(root, calls, cleanups),
      query: () => (async function* () {
        yield { type: 'assistant' };
      })(),
    });
    assert.equal(missing.stdout, 'NO VERDICT (error: result)\n');
    assert.match(readOut(root, 'summary.txt'), /cost_usd 5,/);

    const unreadable = await run(root, {
      phase: 'review',
      env: envFor(root),
      collect: () => eligible(),
      table: fundedTable(),
      now: NOW,
      installSdk: () => {
        throw new Error('install');
      },
      credentials: credsFor(root, calls, cleanups),
      query: () => (async function* () {
        yield { type: 'result', subtype: 'success', is_error: false, total_cost_usd: 'nope', result: passText() };
      })(),
    });
    assert.equal(unreadable.stdout, 'VERDICT: PASS\n');
    assert.match(readOut(root, 'summary.txt'), /cost_usd 5,/);
  });
});

test('diff names use nul and no-renames so a move stays protected', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'ci-reviewer-diff-'));
  try {
    const checkout = path.join(root, 'checkout');
    const main = path.join(root, 'main');
    const tool = path.join(root, 'tool');
    mkdirSync(checkout);
    mkdirSync(main);
    mkdirSync(tool);
    const seen = [];
    const listed = '.depot/workflows/ci.yml\0docs/old-ci.yml\0.depot/workflows/é.yml\0';
    const result = collectFromTools({
      env: {
        CI_REVIEWER_CHECKOUT: checkout,
        CI_REVIEWER_MAIN_DIR: main,
        CI_REVIEWER_BASE: 'refs/remotes/origin/main',
        CI_REVIEWER_HEAD: HEAD,
        PATH: '/usr/bin',
      },
      toolCwd: tool,
      spawn(spec) {
        seen.push(spec.args);
        if (spec.args.includes('merge-base')) {
          return { status: 0, signal: null, stdout: `${HEAD}\n`, stderr: '' };
        }
        if (spec.args.includes('--name-only')) {
          return { status: 0, signal: null, stdout: listed, stderr: '' };
        }
        return { status: 0, signal: null, stdout: '', stderr: '' };
      },
    });
    const nameArgs = seen.find((args) => args.includes('--name-only'));
    assert.ok(nameArgs.includes('-z'));
    assert.ok(nameArgs.includes('--no-renames'));
    assert.deepEqual(result.paths, [
      '.depot/workflows/ci.yml',
      'docs/old-ci.yml',
      '.depot/workflows/é.yml',
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a suite that cannot run is not_run', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'ci-reviewer-suite-gap-'));
  const checkout = path.join(root, 'checkout');
  const toolCwd = path.join(root, 'tool');
  const tempRoot = path.join(root, 'tmp');
  mkdirSync(checkout);
  mkdirSync(toolCwd);
  mkdirSync(tempRoot);
  const plan = {
    status: 0,
    signal: null,
    stdout: '[mongo-specs] apps/api/src/a.mongo.integration.spec.ts: shard 1\n',
    stderr: '',
  };
  try {
    const missingWorkspace = runSuites({
      checkout,
      base: 'refs/remotes/origin/main',
      toolCwd,
      env: { PATH: '/usr/bin' },
      tempRoot,
      spawn: (spec) => {
        if (spec.command === 'npm') {
          return {
            status: 1,
            signal: null,
            stdout: '',
            stderr: 'npm error No workspaces found: --workspace=gogocash-api',
          };
        }
        return plan;
      },
    });
    assert.equal(missingWorkspace.suiteStatus, 'not_run');

    const missingPackage = runSuites({
      checkout,
      base: 'refs/remotes/origin/main',
      toolCwd,
      env: { PATH: '/usr/bin' },
      tempRoot,
      spawn: (spec) => {
        if (spec.command === 'npm') {
          return { status: 1, signal: null, stdout: '', stderr: 'Could not read package.json' };
        }
        return plan;
      },
    });
    assert.equal(missingPackage.suiteStatus, 'not_run');

    const spawnFailed = runSuites({
      checkout,
      base: 'refs/remotes/origin/main',
      toolCwd,
      env: { PATH: '/usr/bin' },
      tempRoot,
      spawn: (spec) => {
        if (spec.command === 'npm') return { status: null, signal: null, stdout: '', stderr: '' };
        return plan;
      },
    });
    assert.equal(spawnFailed.suiteStatus, 'not_run');
    const left = readdirSync(tempRoot).filter((name) => name.startsWith('ci-reviewer-suite-'));
    assert.deepEqual(left, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a suite prefix inside the checkout is removed and not run', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'ci-reviewer-prefix-err-'));
  const checkout = path.join(root, 'checkout');
  const toolCwd = path.join(root, 'tool');
  const tempRoot = path.join(checkout, 'tmp');
  mkdirSync(checkout);
  mkdirSync(toolCwd);
  mkdirSync(tempRoot);
  const plan = {
    status: 0,
    signal: null,
    stdout: '[mongo-specs] apps/api/src/a.mongo.integration.spec.ts: shard 1\n',
    stderr: '',
  };
  let npmCalls = 0;
  try {
    const result = runSuites({
      checkout,
      base: 'refs/remotes/origin/main',
      toolCwd,
      env: { PATH: '/usr/bin' },
      tempRoot,
      spawn: (spec) => {
        if (spec.command === 'npm') {
          npmCalls += 1;
          return { status: 0, signal: null, stdout: '', stderr: '' };
        }
        return plan;
      },
    });
    assert.equal(result.suiteStatus, 'not_run');
    assert.equal(npmCalls, 0);
    const left = readdirSync(tempRoot).filter((name) => name.startsWith('ci-reviewer-suite-'));
    assert.deepEqual(left, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('budget, turns, is_error, and other subtypes stay public', async () => {
  await withRoot(async (root) => {
    const dirs = layout(root);
    writeFileSync(path.join(dirs.context, 'context.json'), `${JSON.stringify({
      suiteStatus: 'passed',
      suiteNames: [],
      suiteLog: 'ok',
    })}\n`);
    const calls = [];
    const cleanups = { count: 0 };
    const review = (message) => run(root, {
      phase: 'review',
      env: envFor(root),
      collect: () => eligible(),
      table: fundedTable(),
      now: NOW,
      installSdk: () => {
        throw new Error('install');
      },
      credentials: credsFor(root, calls, cleanups),
      query: () => (async function* () {
        yield { type: 'result', is_error: false, total_cost_usd: 1.25, ...message };
      })(),
    });
    const budget = await review({ subtype: 'error_max_budget_usd' });
    assert.equal(budget.stdout, 'NO VERDICT (budget)\n');
    const turns = await review({ subtype: 'error_max_turns' });
    assert.equal(turns.stdout, 'NO VERDICT (cap)\n');
    const api = await review({ subtype: 'success', is_error: true });
    assert.equal(api.stdout, 'NO VERDICT (error: api)\n');
    const other = await review({ subtype: 'error_max_structured_output_retries' });
    assert.equal(other.stdout, 'NO VERDICT (error: error_max_structured_output_retries)\n');
  });
});

test('a token shape in the patch or the stat is refused before any spend', async () => {
  const jwt = 'ey' + 'JhbGciOiJIUzI1NiJ9.ey' + 'JzdWIiOiIxIn0.signatureX';
  const pem = '-----' + 'BEGIN PUBLIC KEY-----';
  await withRoot(async (root) => {
    const dirs = layout(root);
    writeFileSync(path.join(dirs.context, 'context.json'), `${JSON.stringify({
      suiteStatus: 'none',
      suiteLog: '',
    })}\n`);
    const review = async (patch, stat) => {
      let queries = 0;
      let creds = 0;
      const result = await run(root, {
        phase: 'review',
        env: envFor(root),
        collect: () => ({ ...eligible(), patch, stat }),
        table: fundedTable(),
        now: NOW,
        installSdk: () => {
          throw new Error('install');
        },
        credentials: async () => {
          creds += 1;
          throw new Error('creds');
        },
        query: () => {
          queries += 1;
          throw new Error('query');
        },
      });
      return { ...result, queries, creds };
    };
    const jwtHit = await review(`diff --git a/docs/note.md\n+${jwt}\n`, 'docs/note.md | 1 +\n');
    assert.equal(jwtHit.queries, 0);
    assert.equal(jwtHit.creds, 0);
    assert.equal(jwtHit.code, 0);
    assert.equal(jwtHit.stdout, 'NO VERDICT (secret shape in diff)\n');
    assert.equal(readOut(root, 'post.txt'), 'skip\n');
    assert.equal(readOut(root, 'comment.txt'), null);
    assert.match(readOut(root, 'summary.txt'), /cost_usd 0,/);
    const pemHit = await review('diff --git a/docs/note.md\n+plain\n', pem);
    assert.equal(pemHit.queries, 0);
    assert.equal(pemHit.creds, 0);
    assert.equal(pemHit.code, 0);
    assert.equal(pemHit.stdout, 'NO VERDICT (secret shape in diff)\n');
    assert.equal(readOut(root, 'post.txt'), 'skip\n');
    assert.equal(readOut(root, 'comment.txt'), null);
    assert.match(readOut(root, 'summary.txt'), /cost_usd 0,/);
  });
});

test('a plain diff is reviewed and a patch-only secret stays in the verdict', async () => {
  await withRoot(async (root) => {
    const dirs = layout(root);
    writeFileSync(path.join(dirs.context, 'context.json'), `${JSON.stringify({
      suiteStatus: 'none',
      suiteLog: '',
    })}\n`);
    const calls = [];
    const seen = [];
    const plain = await run(root, {
      phase: 'review',
      env: envFor(root),
      collect: () => ({
        ...eligible(),
        patch: 'diff --git a/docs/note.md\n+hello\n',
        stat: 'docs/note.md | 1 +\n',
      }),
      table: fundedTable(),
      now: NOW,
      installSdk: () => {
        throw new Error('install');
      },
      credentials: credsFor(root, calls, { count: 0 }),
      query: queryFor(seen, passText()),
    });
    assert.equal(plain.stdout, 'VERDICT: PASS\n');
    assert.equal(plain.code, 0);
    assert.equal(calls.length, 1);
    assert.equal(seen.length, 1);
    assert.equal(readOut(root, 'post.txt'), 'post\n');
    const only = 'patch-' + 'only-secret-value';
    const planted = [];
    const kept = await run(root, {
      phase: 'review',
      env: envFor(root),
      collect: () => ({
        ...eligible(),
        patch: `diff --git a/docs/note.md\n+${only}\n`,
        stat: 'docs/note.md | 1 +\n',
      }),
      table: fundedTable(),
      now: NOW,
      installSdk: () => {
        throw new Error('install');
      },
      credentials: credsFor(root, calls, { count: 0 }),
      query: ({ options }) => {
        writeFileSync(
          path.join(options.env.CLAUDE_CODE_FEDERATION_CACHE_DIR, 'session.json'),
          JSON.stringify({
            version: 1,
            type: 'oauth_token',
            access_token: only,
            expires_at: 1700000000,
          }),
        );
        planted.push(1);
        return (async function* () {
          yield {
            type: 'result',
            subtype: 'success',
            is_error: false,
            total_cost_usd: 1.25,
            result: passText(),
          };
        })();
      },
    });
    assert.equal(planted.length, 1);
    assert.equal(kept.code, 0);
    assert.equal(kept.stdout, 'VERDICT: PASS\n');
    assert.equal(readOut(root, 'post.txt'), 'post\n');
    assert.match(readOut(root, 'summary.txt'), /cost_usd 1\.25,/);
    assert.equal(readOut(root, 'verdict.txt').includes(only), false);
  });
});

test('the sdk env is only path plus the federation names', async () => {
  await withRoot(async (root) => {
    const dirs = layout(root);
    writeFileSync(path.join(dirs.context, 'context.json'), `${JSON.stringify({
      suiteStatus: 'none',
      suiteLog: '',
    })}\n`);
    const seen = [];
    const result = await run(root, {
      phase: 'review',
      env: envFor(root, { HOME: path.join(root, 'runner-home') }),
      collect: () => eligible(),
      table: fundedTable(),
      now: NOW,
      installSdk: () => {
        throw new Error('install');
      },
      credentials: credsFor(root, [], { count: 0 }),
      query: queryFor(seen, passText()),
    });
    assert.equal(result.stdout, 'VERDICT: PASS\n');
    assert.deepEqual(Object.keys(seen[0].options.env).sort(), [
      'ANTHROPIC_FEDERATION_RULE_ID',
      'ANTHROPIC_IDENTITY_TOKEN_FILE',
      'ANTHROPIC_ORGANIZATION_ID',
      'ANTHROPIC_SERVICE_ACCOUNT_ID',
      'ANTHROPIC_WORKSPACE_ID',
      'CLAUDE_CODE_DISABLE_FILE_MENTIONS',
      'CLAUDE_CODE_FEDERATION_CACHE_DIR',
      'HOME',
      'PATH',
    ]);
    assert.equal(seen[0].options.env.CLAUDE_CODE_DISABLE_FILE_MENTIONS, '1');
    assert.equal(seen[0].options.env.HOME, path.join(root, 'cred-home'));
    assert.equal(Object.hasOwn(seen[0].options.env, 'CI_REVIEWER_PAID'), false);
    assert.equal(Object.hasOwn(seen[0].options.env, 'RUNNER_TEMP'), false);
    assert.equal(typeof seen[0].options.canUseTool, 'function');
    assert.equal(seen[0].options.cwd, path.join(root, 'checkout'));
    assert.equal(seen[0].options.maxTurns, 30);
    assert.equal(seen[0].options.maxBudgetUsd, 5);
    assert.deepEqual(seen[0].options.tools, ['Read', 'Grep', 'Glob']);
    assert.equal(seen[0].options.strictMcpConfig, true);
    assert.equal(seen[0].options.permissionMode, 'default');
    assert.deepEqual(seen[0].options.settings.permissions.ask, ['Read', 'Grep', 'Glob']);
    assert.equal(seen[0].options.settings.permissions.blockReadsOutsideWorkingDirectories, true);
  });
});
