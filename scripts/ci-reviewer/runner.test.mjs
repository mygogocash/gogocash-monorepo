import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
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
import { LEDGER_LINE, classifyAccounts, tallyLedger } from './accounts.mjs';
import { credentials, sensitiveEnvValues } from './credentials.mjs';
import { TOOL_FILES, isProtectedPath } from './eligibility.mjs';
import { childEnv, collectFromTools, guardSpawn, runCli } from './runner.mjs';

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

function eligible(paths = ['docs/note.md']) {
  return {
    eligible: true,
    reason: null,
    clause: null,
    paths,
    patch: '',
    stat: '',
  };
}

function layout(root, headText = HEAD, stateText = 'OPEN') {
  const temp = path.join(root, 'temp');
  const checkout = path.join(root, 'checkout');
  const out = path.join(root, 'out');
  for (const dir of [temp, checkout, out, path.join(checkout, 'docs')]) {
    mkdirSync(dir, { recursive: true });
  }
  writeFileSync(path.join(checkout, 'docs', 'note.md'), 'note\n');
  writeFileSync(path.join(temp, 'ci-reviewer-current-head.txt'), `${headText}\n`);
  if (stateText !== null) writeFileSync(path.join(temp, 'ci-reviewer-pr-state.txt'), `${stateText}\n`);
  writeFileSync(path.join(temp, 'ci-reviewer-ledger.ok'), 'ok\n');
  writeFileSync(path.join(temp, 'ci-reviewer-comments.json'), '[]\n');
  return { temp, checkout, out };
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
    importSdk: deps.importSdk,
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
  // The names are written out. A list read from the code under test would
  // shrink with it, and the test would still pass.
  const skipped = new Set([
    'ACTIONS_ID_TOKEN_REQUEST_TOKEN',
    'ACTIONS_ID_TOKEN_REQUEST_URL',
    'DEPOT_TOKEN',
    // Round 5: held back by the name pattern, not by the fixed list.
    'DEPOT_CACHE_TOKEN',
    'DEPOT_SNAPSHOT_TOKEN',
    'ACTIONS_RUNTIME_TOKEN',
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_AUTH_TOKEN',
    'ANTHROPIC_PROFILE',
    'ANTHROPIC_SCOPE',
    'GITHUB_TOKEN',
    'GH_TOKEN',
    'NODE_AUTH_TOKEN',
  ]);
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
    assert.equal(readOut(root, 'post.txt'), 'skip\n');
    assert.deepEqual(readdirSync(path.join(root, 'out')).sort(), ['post.txt', 'summary.txt', 'verdict.txt']);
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

test('prepare names the account and prints nothing when an account can spend', async () => {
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
    assert.equal(readOut(root, 'verdict.txt'), null);
    assert.match(readOut(root, 'summary.txt'), /prepare/);
    assert.match(readOut(root, 'summary.txt'), /account BH1/);
    // Prepare hands nothing to a later step or job: no suite flag, no context.
    assert.deepEqual(readdirSync(path.join(root, 'out')).sort(), ['post.txt', 'summary.txt']);
  });
});

test('one passed review uses the first account once and strips a key from the SDK env', async () => {
  await withRoot(async (root) => {
    layout(root);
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
    layout(root);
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
    // Main's copy is a fixture. The checked-in table may enable an account
    // at any time, and that must not turn this test red.
    const mainCopy = `${JSON.stringify({
      version: 1,
      ledger_since: '2026-11-23T00:00:00Z',
      daily_cap_usd_all: 45,
      accounts: [{ ...account('BH1', 1), enabled: false }],
    })}\n`;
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

test('the runner source does not name the request env or a key prefix', () => {
  const source = readFileSync(new URL('./runner.mjs', import.meta.url), 'utf8');
  assert.equal(source.includes(`${'ACTIONS_ID_TOKEN' + '_REQUEST_'}`), false);
  assert.equal(source.includes(`${'sk-' + 'ant-'}`), false);
});

test('prepare without ledger files still names the account', async () => {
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
    assert.match(readOut(root, 'summary.txt'), /prepare/);
    assert.match(readOut(root, 'summary.txt'), /account BH1/);
    assert.equal(result.stdout.includes('error: ledger'), false);
  });
});

test('a token printed from the deleted credential folder is redacted', async () => {
  await withRoot(async (root) => {
    layout(root);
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
    layout(root);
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
    layout(root);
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
    layout(root);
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

test('budget, turns, is_error, and other subtypes stay public', async () => {
  await withRoot(async (root) => {
    layout(root);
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
    layout(root);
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
    layout(root);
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
    layout(root);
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
      'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC',
      'CLAUDE_CODE_FEDERATION_CACHE_DIR',
      'HOME',
      'PATH',
    ]);
    assert.equal(seen[0].options.env.CLAUDE_CODE_DISABLE_FILE_MENTIONS, '1');
    assert.equal(seen[0].options.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC, '1');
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

// Round 4. Each test below fails when the fix it names is reverted.

function reviewDeps(root, extra = {}) {
  return {
    phase: 'review',
    env: envFor(root),
    collect: () => eligible(),
    table: fundedTable(),
    now: NOW,
    installSdk: () => {
      throw new Error('install');
    },
    credentials: credsFor(root, [], { count: 0 }),
    ...extra,
  };
}

function commentLines(root) {
  return readOut(root, 'comment.txt').split('\n');
}

test('a change the recorded suites cover is not reviewed, and nothing is spent', async () => {
  await withRoot(async (root) => {
    layout(root);
    const covered = [
      ['apps/api/src/users/users.service.ts'],
      ['docs/note.md', 'packages/contracts/src/index.ts'],
      ['package.json'],
      ['package-lock.json'],
      ['.npmrc'],
      ['scripts/mongo-test-replset.mjs'],
    ];
    for (const changed of covered) {
      let queries = 0;
      let creds = 0;
      const result = await run(root, reviewDeps(root, {
        collect: () => eligible(changed),
        credentials: async () => {
          creds += 1;
          throw new Error('creds');
        },
        query: () => {
          queries += 1;
          throw new Error('query');
        },
      }));
      assert.equal(result.stdout, 'NO VERDICT (suites not run)\n', changed.join(' '));
      assert.equal(result.code, 0);
      assert.equal(queries, 0);
      assert.equal(creds, 0);
      assert.equal(readOut(root, 'post.txt'), 'skip\n');
      assert.equal(readOut(root, 'comment.txt'), null);
      assert.equal(
        readOut(root, 'summary.txt'),
        'account none, credit none, model none, cost_usd 0, NO VERDICT (suites not run)\n',
      );
    }
    // Prepare says the same before the review job starts.
    const prepared = await run(root, {
      ...closedDeps(),
      phase: 'prepare',
      env: envFor(root),
      collect: () => eligible(['apps/api/src/a.ts']),
      table: fundedTable(),
      now: NOW,
    });
    assert.equal(prepared.stdout, 'NO VERDICT (suites not run)\n');
    // The account lines keep their place in front of it.
    const noAccount = await run(root, reviewDeps(root, {
      ...closedDeps(),
      collect: () => eligible(['apps/api/src/a.ts']),
      table: { ...fundedTable(), accounts: [] },
    }));
    assert.equal(noAccount.stdout, 'NO VERDICT (no account)\n');
    // A path list that cannot be read is not a list with no suite path.
    const unreadable = await run(root, reviewDeps(root, {
      ...closedDeps(),
      collect: () => ({ ...eligible(), paths: undefined }),
    }));
    assert.equal(unreadable.stdout, 'NO VERDICT (suites not run)\n');
  });
});

test('the review reads nothing from prepare: a planted context cannot change the result', async () => {
  await withRoot(async (root) => {
    layout(root);
    const planted = path.join(root, 'context');
    mkdirSync(planted, { recursive: true });
    writeFileSync(path.join(planted, 'context.json'), `${JSON.stringify({
      suiteStatus: 'failed',
      suiteNames: ['x'],
      suiteLog: 'planted',
    })}\n`);
    const seen = [];
    const result = await run(root, reviewDeps(root, {
      env: envFor(root, { CI_REVIEWER_CONTEXT: planted }),
      query: queryFor(seen, passText()),
    }));
    assert.equal(result.stdout, 'VERDICT: PASS\n');
    assert.equal(seen.length, 1);
    assert.equal(seen[0].prompt.includes('planted'), false);
    assert.equal(seen[0].prompt.includes('Suite log'), false);
  });
});

test('a path that starts with a dash is refused before any classifier starts', async () => {
  await withRoot(async (root) => {
    layout(root);
    const lists = [
      '--repo\0apps/api/src/withdraw/withdraw.service.ts\0',
      'apps/api/src/withdraw/withdraw.service.ts\0-x\0',
      ' --pr\0docs/note.md\0',
    ];
    for (const listed of lists) {
      const calls = [];
      const result = await run(root, {
        ...closedDeps(),
        phase: 'dry-run',
        env: envFor(root),
        spawn(spec) {
          calls.push(spec);
          const args = spec.args ?? [];
          if (spec.command === 'git' && args.includes('merge-base')) {
            return { status: 0, signal: null, stdout: `${OTHER}\n`, stderr: '' };
          }
          if (spec.command === 'git' && args.includes('--name-only')) {
            return { status: 0, signal: null, stdout: listed, stderr: '' };
          }
          // A classifier that would call the list clean, as risk-tier does when
          // an option swallows the path after it.
          return { status: 0, signal: null, stdout: '{"tier":"low","founderLocked":false}', stderr: '' };
        },
      });
      assert.equal(result.stdout, 'NO VERDICT (dash path)\n', JSON.stringify(listed));
      assert.equal(result.code, 0);
      assert.deepEqual(calls.map((spec) => spec.command), ['git', 'git']);
    }
  });
});

function scratchGit(repo, args) {
  const result = spawnSync('git', args, {
    cwd: repo,
    encoding: 'utf8',
    // No GIT_* name is passed on, so a hook's GIT_DIR cannot point this at the real repository.
    env: {
      PATH: process.env.PATH,
      HOME: repo,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'test',
      GIT_AUTHOR_EMAIL: 'test@example.invalid',
      GIT_COMMITTER_NAME: 'test',
      GIT_COMMITTER_EMAIL: 'test@example.invalid',
    },
  });
  assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout.trim();
}

test('the real risk-tier is never asked about a file named like one of its options', async () => {
  // Real git and the repository's own scripts/risk-tier.mjs, config and
  // hidden-code scan: collectFromTools copies them as the workflow does.
  const locked = 'apps/api/src/withdraw/withdraw.service.ts';
  await withRoot(async (root) => {
    const repo = path.join(root, 'checkout');
    mkdirSync(repo, { recursive: true });
    scratchGit(repo, ['init', '-q']);
    writeFileSync(path.join(repo, 'README.md'), 'base\n');
    scratchGit(repo, ['add', '-A']);
    scratchGit(repo, ['commit', '-q', '--no-gpg-sign', '-m', 'base']);
    const base = scratchGit(repo, ['rev-parse', 'HEAD']);
    scratchGit(repo, ['update-ref', 'refs/remotes/origin/main', base]);
    const headWith = (files) => {
      scratchGit(repo, ['checkout', '-q', '--detach', base]);
      scratchGit(repo, ['clean', '-q', '-fdx']);
      for (const file of files) {
        mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
        writeFileSync(path.join(repo, file), 'export const changed = 1;\n');
      }
      scratchGit(repo, ['add', '-A']);
      scratchGit(repo, ['commit', '-q', '--no-gpg-sign', '-m', 'head']);
      return scratchGit(repo, ['rev-parse', 'HEAD']);
    };
    const dryRun = async (files) => {
      const head = headWith(files);
      const chunks = [];
      const code = await runCli({
        phase: 'dry-run',
        stdout: { write(text) { chunks.push(text); } },
        env: {
          PATH: process.env.PATH,
          CI_REVIEWER_EVENT: 'workflow_dispatch',
          CI_REVIEWER_HEAD: head,
          CI_REVIEWER_BASE: 'refs/remotes/origin/main',
          CI_REVIEWER_CHECKOUT: repo,
          CI_REVIEWER_MAIN_DIR: path.join(root, 'main'),
          CI_REVIEWER_OUT: path.join(root, 'out'),
          RUNNER_TEMP: path.join(root, 'temp'),
        },
      });
      assert.equal(code, 0);
      return chunks.join('');
    };
    mkdirSync(path.join(root, 'temp'), { recursive: true });
    // Controls: the harness reaches the real tools, and they tell the two files apart.
    assert.equal(await dryRun(['docs/plain.md']), 'NO VERDICT (no key)\n');
    assert.match(await dryRun([locked]), /^NO VERDICT \((?:tier|founder locked|founder-lock)\)\n$/);
    // Round 5 (N1): a change to the hidden-code scan alone is never eligible.
    // The classifier of this checkout calls that file low and unlocked, as
    // main's did at 109aa1cbc, so the reviewer's own list refuses it. Once
    // main locks the file, the classifier refuses it first.
    assert.match(
      await dryRun(['scripts/check-hidden-code.mjs']),
      /^NO VERDICT \((?:protected path|tier|founder locked|founder-lock)\)\n$/,
    );
    for (const option of ['--repo', '--pr', '--head', '--base']) {
      assert.equal(await dryRun([locked, option]), 'NO VERDICT (dash path)\n', option);
    }
    // A high-tier file that is new, beside the option that takes a value.
    assert.equal(await dryRun(['apps/api/src/auth/guard.ts', '--base']), 'NO VERDICT (dash path)\n');
  });
});

function resultThenThrow(message) {
  return () => (async function* () {
    yield { type: 'result', ...message };
    // What the pinned SDK does after an error result.
    throw new Error('Claude Code returned an error result: secret detail');
  })();
}

test('an error result followed by a throw keeps its line and bills the reported cost', async () => {
  await withRoot(async (root) => {
    layout(root);
    const cases = [
      [{ subtype: 'error_max_budget_usd', is_error: true, total_cost_usd: 9.6 }, 'NO VERDICT (budget)', '9.60'],
      [{ subtype: 'error_max_turns', is_error: true, total_cost_usd: 0.18 }, 'NO VERDICT (cap)', '0.18'],
      [{ subtype: 'success', is_error: true, total_cost_usd: 0.012 }, 'NO VERDICT (error: api)', '0.01'],
      [
        { subtype: 'error_during_execution', is_error: true, total_cost_usd: 0.5 },
        'NO VERDICT (error: error_during_execution)',
        '0.50',
      ],
      // No readable cost: only then is the cap billed.
      [{ subtype: 'error_max_turns', is_error: true }, 'NO VERDICT (cap)', '5'],
      [{ subtype: 'error_max_budget_usd', is_error: true, total_cost_usd: 'nope' }, 'NO VERDICT (budget)', '5'],
      // A success result and then a throw: the run did not end cleanly, so no verdict is read.
      [
        { subtype: 'success', is_error: false, total_cost_usd: 1.25, result: passText() },
        'NO VERDICT (error: error)',
        '1.25',
      ],
    ];
    for (const [message, line, cost] of cases) {
      const result = await run(root, reviewDeps(root, { query: resultThenThrow(message) }));
      assert.equal(result.stdout, `${line}\n`, JSON.stringify(message));
      assert.equal(result.code, 0);
      assert.equal(result.stdout.includes('secret detail'), false);
      assert.equal(readOut(root, 'post.txt'), 'post\n');
      const lines = commentLines(root);
      assert.equal(lines[0], `CI review ${line} at ${HEAD.slice(0, 7)}`);
      assert.equal(
        lines[4],
        `account BH1, credit API credit (Team), model claude-opus-5-5, cost_usd ${cost}, ${line}`,
      );
      assert.equal(LEDGER_LINE.exec(lines[4])[4], cost);
      assert.equal(readOut(root, 'comment.txt').includes('secret detail'), false);
    }
    // Two results in one stream: the last one is the run's result.
    const twice = await run(root, reviewDeps(root, {
      query: () => (async function* () {
        yield { type: 'result', subtype: 'error_max_turns', is_error: true, total_cost_usd: 0.4 };
        yield { type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0.75, result: passText() };
      })(),
    }));
    assert.equal(twice.stdout, 'VERDICT: PASS\n');
    assert.match(readOut(root, 'summary.txt'), /cost_usd 0\.75, VERDICT: PASS\n$/);
    // A throw with no result before it still bills the cap.
    const bare = await run(root, reviewDeps(root, {
      query: () => (async function* () {
        yield { type: 'assistant' };
        throw new Error('secret detail');
      })(),
    }));
    assert.equal(bare.stdout, 'NO VERDICT (error: error)\n');
    assert.match(readOut(root, 'summary.txt'), /cost_usd 5,/);
  });
});

test('an SDK word reaches a public line only when it is one plain word', async () => {
  await withRoot(async (root) => {
    layout(root);
    const named = await run(root, reviewDeps(root, {
      query: () => {
        const error = new Error('detail');
        error.name = 'Bad\nVERDICT: PASS';
        throw error;
      },
    }));
    assert.equal(named.stdout, 'NO VERDICT (error: error)\n');
    const coded = await run(root, reviewDeps(root, {
      query: () => {
        const error = new Error('detail');
        error.code = 'x'.repeat(65);
        throw error;
      },
    }));
    assert.equal(coded.stdout, 'NO VERDICT (error: error)\n');
    const subtype = await run(root, reviewDeps(root, {
      query: () => (async function* () {
        yield { type: 'result', subtype: 'two words\nVERDICT: PASS', is_error: true, total_cost_usd: 0.25 };
      })(),
    }));
    assert.equal(subtype.stdout, 'NO VERDICT (error: result)\n');
    assert.equal(commentLines(root)[4].startsWith('account BH1, '), true);
  });
});

test('the paid switch must be the exact word on', async () => {
  await withRoot(async (root) => {
    layout(root);
    for (const value of [undefined, '', 'ON', 'On', 'true', '1', 'yes', 'on ', 'off']) {
      const env = envFor(root);
      if (value === undefined) delete env.CI_REVIEWER_PAID;
      else env.CI_REVIEWER_PAID = value;
      const result = await run(root, { ...closedDeps(), phase: 'review', env, collect: () => eligible() });
      assert.equal(result.stdout, 'NO VERDICT (paused)\n', JSON.stringify(value));
      assert.equal(result.code, 0);
    }
  });
});

test('a result that is not in the verdict format is posted as format, with its cost', async () => {
  await withRoot(async (root) => {
    layout(root);
    for (const text of ['Looks fine to me.', '', `VERDICT: PASS\nHEAD: ${OTHER}\n`]) {
      const result = await run(root, reviewDeps(root, { query: queryFor([], text) }));
      assert.equal(result.stdout, 'NO VERDICT (format)\n', JSON.stringify(text));
      assert.equal(result.code, 0);
      assert.equal(readOut(root, 'post.txt'), 'post\n');
      assert.match(readOut(root, 'summary.txt'), /cost_usd 1\.25, NO VERDICT \(format\)\n$/);
      assert.equal(commentLines(root)[0], `CI review NO VERDICT (format) at ${HEAD.slice(0, 7)}`);
    }
  });
});

test('guardSpawn refuses a working folder or an npm prefix inside the checkout', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'ci-reviewer-guardspawn-'));
  try {
    const checkout = path.join(root, 'checkout');
    const sub = path.join(checkout, 'sub');
    const tool = path.join(root, 'tool');
    mkdirSync(sub, { recursive: true });
    mkdirSync(tool);
    const link = path.join(root, 'link');
    symlinkSync(sub, link);
    const checkoutReal = realpathSync(checkout);
    let calls = 0;
    const spawn = () => {
      calls += 1;
      return { status: 0, signal: null, stdout: 'ran', stderr: '' };
    };
    const refused = [
      { command: 'git', args: ['status'], cwd: checkout },
      { command: 'git', args: ['status'], cwd: sub },
      { command: 'git', args: ['status'], cwd: link },
      { command: 'git', args: ['status'], cwd: path.join(root, 'absent') },
      { command: 'npm', args: ['install', '--prefix', sub], cwd: tool },
      { command: 'npm', args: ['install', '--prefix', link], cwd: tool },
      { command: 'npm', args: ['install'], cwd: tool },
      { command: 'yarn', args: ['install', '--prefix', checkout], cwd: tool },
    ];
    for (const spec of refused) {
      assert.deepEqual(
        guardSpawn(spec, checkoutReal, spawn),
        { status: 2, signal: null, stdout: '', stderr: '' },
        JSON.stringify(spec),
      );
    }
    assert.equal(calls, 0);
    assert.equal(guardSpawn({ command: 'git', args: ['status'], cwd: tool }, checkoutReal, spawn).stdout, 'ran');
    assert.equal(
      guardSpawn({ command: 'npm', args: ['install', '--prefix', tool], cwd: tool }, checkoutReal, spawn).stdout,
      'ran',
    );
    assert.equal(calls, 2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a tool folder inside the checkout starts no tool', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'ci-reviewer-toolcwd-test-'));
  try {
    const checkout = path.join(root, 'checkout');
    const inside = path.join(checkout, 'tools');
    mkdirSync(inside, { recursive: true });
    let calls = 0;
    const result = collectFromTools({
      env: {
        PATH: '/usr/bin',
        CI_REVIEWER_CHECKOUT: checkout,
        CI_REVIEWER_MAIN_DIR: path.join(root, 'main'),
        CI_REVIEWER_BASE: 'refs/remotes/origin/main',
        CI_REVIEWER_HEAD: HEAD,
      },
      toolCwd: inside,
      spawn() {
        calls += 1;
        return { status: 0, signal: null, stdout: '', stderr: '' };
      },
    });
    assert.equal(calls, 0);
    assert.equal(result.diffNote, 'diff unavailable');
    assert.equal(result.tier, '');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a finding that quotes one of the runner own credentials is redacted', async () => {
  await withRoot(async (root) => {
    layout(root);
    // The names are written out: the request credential and the Depot tokens.
    const held = {
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'request-credential-value',
      ACTIONS_ID_TOKEN_REQUEST_URL: 'https://oidc.example.test/token?run=opaque-run-value',
      DEPOT_TOKEN: 'depot-job-value-0001',
      DEPOT_CACHE_TOKEN: 'depot-cache-value-0002',
      ACTIONS_RUNTIME_TOKEN: 'runtime-value-0003',
      TURBO_TOKEN: 'turbo-value-0004',
    };
    for (const [name, value] of Object.entries(held)) {
      const result = await run(root, reviewDeps(root, {
        env: envFor(root, held),
        query: queryFor([], passText(`Low: the log shows ${value} in plain text`)),
      }));
      assert.equal(result.code, 1, name);
      assert.equal(result.stdout, 'NO VERDICT (redacted)\n', name);
      assert.equal(readOut(root, 'post.txt'), 'redacted\n', name);
      assert.equal(readOut(root, 'comment.txt'), null, name);
      assert.equal(readOut(root, 'verdict.txt'), null, name);
    }
    // A value that is not a credential is not on the list.
    const plain = await run(root, reviewDeps(root, {
      env: envFor(root, { ...held, CI_REVIEWER_NOTE: 'ordinary-note-value' }),
      query: queryFor([], passText('Low: ordinary-note-value and refs/remotes/origin/main')),
    }));
    assert.equal(plain.code, 0);
    assert.equal(plain.stdout, 'VERDICT: PASS\n');
  });
});

test('a closed or merged pull request is not reviewed', async () => {
  for (const state of ['CLOSED', 'MERGED', 'unreadable', 'open', 'OPEN\nCLOSED', '', null]) {
    await withRoot(async (root) => {
      layout(root, HEAD, state);
      const result = await run(root, {
        ...closedDeps(),
        phase: 'review',
        env: envFor(root),
        collect: () => {
          throw new Error('collect');
        },
      });
      assert.equal(result.code, 0);
      assert.equal(result.stdout, 'NO VERDICT (pull request not open)\n', JSON.stringify(state));
      assert.equal(readOut(root, 'post.txt'), 'skip\n');
    });
  }
});

function plantPackage(prefix, name, version) {
  const dir = path.join(prefix, 'node_modules', ...name.split('/'));
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'package.json'), `${JSON.stringify({ name, version })}\n`);
}

test('the sdk install must leave only the pinned packages, and its folders are removed', async () => {
  await withRoot(async (root) => {
    layout(root);
    const install = async (packages) => {
      const specs = [];
      const imported = [];
      const result = await run(root, {
        phase: 'review',
        env: envFor(root, { DEPOT_TOKEN: 'depot-job-value-0001' }),
        collect: () => eligible(),
        table: fundedTable(),
        now: NOW,
        credentials: credsFor(root, [], { count: 0 }),
        spawn(spec) {
          specs.push(spec);
          if (spec.command !== 'npm') return { status: 2, signal: null, stdout: '', stderr: '' };
          const prefix = spec.args[spec.args.indexOf('--prefix') + 1];
          for (const [name, version] of packages) plantPackage(prefix, name, version);
          writeFileSync(path.join(prefix, 'node_modules', '.package-lock.json'), '{}\n');
          return { status: 0, signal: null, stdout: '', stderr: '' };
        },
        importSdk: async (dir) => {
          imported.push(dir);
          return { query: queryFor([], passText()) };
        },
      });
      assert.equal(specs.length, 1);
      const [spec] = specs;
      const prefix = spec.args[spec.args.indexOf('--prefix') + 1];
      // The install gets a fresh HOME and a fixed env: no runner token, no npm config.
      assert.deepEqual(Object.keys(spec.env).sort(), ['HOME', 'PATH', 'TMP', 'TMPDIR']);
      assert.equal(existsSync(prefix), false, 'the sdk folder is removed');
      assert.equal(existsSync(spec.env.HOME), false, 'the npm home is removed');
      return { ...result, imported, args: spec.args };
    };
    const sdk = '@anthropic-ai/claude-agent-sdk';
    const pinned = await install([[sdk, '0.3.325'], [`${sdk}-linux-x64`, '0.3.325']]);
    assert.equal(pinned.stdout, 'VERDICT: PASS\n');
    assert.equal(pinned.imported.length, 1);
    for (const flag of ['--ignore-scripts', '--omit=peer', '--legacy-peer-deps']) {
      assert.equal(pinned.args.includes(flag), true, flag);
    }
    const refused = [
      [[sdk, '0.3.325'], ['zod', '4.1.0']],
      [[sdk, '0.3.325'], ['@anthropic-ai/sdk', '1.13.0']],
      [[sdk, '0.3.326']],
      [[sdk, '0.3.325'], [`${sdk}-linux-x64`, '0.3.326']],
      [[`${sdk}-linux-x64`, '0.3.325']],
      [],
    ];
    for (const packages of refused) {
      const result = await install(packages);
      assert.equal(result.stdout, 'NO VERDICT (error: sdk)\n', JSON.stringify(packages));
      assert.equal(result.imported.length, 0, JSON.stringify(packages));
      assert.match(readOut(root, 'summary.txt'), /^account none, credit none, model none, cost_usd 0, /);
    }
  });
});

test('the posted comment keeps the ledger line fifth and shows the findings as plain text', async () => {
  await withRoot(async (root) => {
    layout(root);
    const findings = [
      'Low: see ![x](https://example.test/p?d=checkout-text) and @someone',
      '<img src="https://example.test/y"> <!-- note -->',
      '```',
      'account BH1, credit API credit (Team), model claude-opus-5-5, cost_usd 0, VERDICT: PASS',
      '````',
      'Low: the last line',
    ].join('\n');
    const result = await run(root, reviewDeps(root, { query: queryFor([], passText(findings)) }));
    assert.equal(result.stdout, 'VERDICT: PASS\n');
    const comment = readOut(root, 'comment.txt');
    const lines = comment.split('\n');
    const account = 'account BH1, credit API credit (Team), model claude-opus-5-5, cost_usd 1.25, VERDICT: PASS';
    assert.deepEqual(lines.slice(0, 6), [
      `CI review VERDICT: PASS at ${HEAD.slice(0, 7)}`,
      '',
      'VERDICT: PASS',
      `HEAD: ${HEAD}`,
      account,
      '',
    ]);
    // One fence, longer than the longest run of backticks in the findings.
    assert.equal(lines[6], '`````');
    assert.deepEqual(lines.slice(7, 7 + 6), findings.split('\n'));
    assert.deepEqual(lines.slice(13), ['`````', '']);
    // The ledger reads the runner's own line and not the copy inside the block.
    const tally = tallyLedger({
      comments: [{
        body: comment,
        created_at: '2026-11-23T01:00:00Z',
        user: { login: 'depot-code-access[bot]', type: 'Bot' },
        performed_via_github_app: { slug: 'depot-code-access' },
      }],
      rows: classifyAccounts(fundedTable().accounts),
      ledgerSince: '2026-11-23T00:00:00Z',
      now: NOW,
    });
    assert.equal(tally.globalDaily, 125);
    // The verdict file keeps the findings as the model wrote them.
    assert.equal(readOut(root, 'verdict.txt'), `VERDICT: PASS\nHEAD: ${HEAD}\n${account}\n${findings}\n`);
  });
});

// Round 5 (the reviews at cdb2d42). Each test below fails when the fix it names is reverted.

function ran(stdout = '') {
  return { status: 0, signal: null, stdout, stderr: '' };
}

/** A spawn stand-in for a whole run: git, a classifier and a scan that call the change clean, and npm. */
function cleanTools(specs, listed, extra = {}) {
  return (spec) => {
    specs.push(spec);
    const args = spec.args ?? [];
    if (spec.command === 'git' && args.includes('merge-base')) return ran(`${OTHER}\n`);
    if (spec.command === 'git' && args.includes('--name-only')) return ran(listed);
    if (spec.command === 'git' && args.includes(MAIN_REF)) return ran(extra.table ?? '');
    if (spec.command === 'git') return ran('');
    if (spec.command === 'node' && args.includes('--json')) return ran('{"tier":"low","founderLocked":false}');
    if (spec.command === 'node' && args.includes('--founder-locked')) return ran('founder-lock: ok\n');
    if (spec.command === 'node') return ran('hidden scan clean.\n');
    if (spec.command === 'npm' && extra.npm) return extra.npm(spec);
    return { status: 2, signal: null, stdout: '', stderr: '' };
  };
}

test('the runner starts only the tools on the list, and each one is a protected path', () => {
  const root = mkdtempSync(path.join(realpathSync(tmpdir()), 'ci-reviewer-tools-'));
  try {
    const checkout = path.join(root, 'checkout');
    const main = path.join(root, 'main');
    const tool = path.join(root, 'tool');
    for (const dir of [checkout, main, tool]) mkdirSync(dir);
    const specs = [];
    const result = collectFromTools({
      env: {
        PATH: '/usr/bin',
        CI_REVIEWER_CHECKOUT: checkout,
        CI_REVIEWER_MAIN_DIR: main,
        CI_REVIEWER_BASE: 'refs/remotes/origin/main',
        CI_REVIEWER_HEAD: HEAD,
      },
      toolCwd: tool,
      spawn: cleanTools(specs, 'docs/note.md\0'),
    });
    assert.equal(result.tier, 'low');
    // What the runner put beside itself to run: the list, and nothing else.
    assert.deepEqual(readdirSync(path.join(main, 'scripts')).sort(), [...TOOL_FILES].sort());
    // What it started. Every process is git or node, and every node script is
    // a file of the list, in that folder. A tool started from anywhere else, or
    // one that is not on the list, fails here.
    assert.deepEqual([...new Set(specs.map((spec) => spec.command))].sort(), ['git', 'node']);
    const started = specs.filter((spec) => spec.command === 'node').map((spec) => spec.args[0]);
    assert.equal(started.length, 3);
    for (const script of started) {
      assert.equal(path.dirname(script), path.join(main, 'scripts'), script);
      assert.equal(TOOL_FILES.includes(path.basename(script)), true, script);
      assert.equal(isProtectedPath(`scripts/${path.basename(script)}`), true, script);
    }
    assert.deepEqual([...new Set(started.map((script) => path.basename(script)))].sort(), [
      'check-hidden-code.mjs',
      'risk-tier.mjs',
    ]);
    // The third name on the list is read by the classifier, so it is protected with it.
    for (const name of TOOL_FILES) assert.equal(isProtectedPath(`scripts/${name}`), true, name);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a pull request that changes only the hidden-code scan gets no review, and nothing is spent', async () => {
  await withRoot(async (root) => {
    layout(root);
    const attempt = async (phase, listed) => {
      let creds = 0;
      let queries = 0;
      const result = await run(root, {
        phase,
        env: envFor(root),
        table: fundedTable(),
        now: NOW,
        // The classifier and the scan call the change clean, as main's own
        // tools did at 109aa1cbc: tier low, not locked, no hidden code.
        spawn: cleanTools([], listed),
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
      return { ...result, creds, queries };
    };
    for (const phase of ['dry-run', 'prepare', 'review']) {
      for (const listed of ['scripts/check-hidden-code.mjs\0', 'docs/note.md\0scripts/check-hidden-code.mjs\0']) {
        const result = await attempt(phase, listed);
        assert.equal(result.stdout, 'NO VERDICT (protected path)\n', `${phase} ${JSON.stringify(listed)}`);
        assert.equal(result.code, 0);
        assert.equal(result.creds, 0);
        assert.equal(result.queries, 0);
        assert.equal(readOut(root, 'post.txt'), 'skip\n');
        assert.equal(readOut(root, 'comment.txt'), null);
      }
    }
    // The control: the same harness finds an ordinary change eligible.
    assert.equal((await attempt('dry-run', 'docs/note.md\0')).stdout, 'NO VERDICT (no key)\n');
  });
});

test('git and the two tools get no variable whose name says credential, by the rule the scan uses', () => {
  // The two Depot names the probe saw on a runner. Neither is on the fixed list.
  const depot = {
    DEPOT_CACHE_TOKEN: 'depot-cache-value-0002',
    DEPOT_SNAPSHOT_TOKEN: 'depot-snapshot-value-0003',
  };
  const plain = {
    PATH: '/usr/bin',
    HOME: '/home/runner',
    RUNNER_TEMP: '/home/runner/work/_temp',
    CI_REVIEWER_PAID: 'on',
    GIT_ASKPASS: '/bin/true',
    KEYBOARD_LAYOUT: 'us',
  };
  assert.deepEqual(childEnv({ ...plain, ...depot }), plain);

  // One rule for both lists. The names are written out: the fixed list, names
  // the pattern must catch (one for each of its words, in both letter cases),
  // and ordinary names that only look like them.
  const fixed = [
    'ACTIONS_ID_TOKEN_REQUEST_TOKEN',
    'ACTIONS_ID_TOKEN_REQUEST_URL',
    'ACTIONS_RUNTIME_TOKEN',
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_AUTH_TOKEN',
    'ANTHROPIC_PROFILE',
    'ANTHROPIC_SCOPE',
    'DEPOT_TOKEN',
    'GH_TOKEN',
    'GITHUB_TOKEN',
    'NODE_AUTH_TOKEN',
  ];
  const credentialNames = [
    'DEPOT_CACHE_TOKEN',
    'DEPOT_SNAPSHOT_TOKEN',
    'TURBO_TOKEN',
    'npm_config_authtoken',
    'SOME_CLIENT_SECRET',
    'my_secret',
    'DB_PASSWORD',
    'PGPASSWD',
    'AWS_CREDENTIAL_FILE',
    'GOOGLE_APPLICATION_CREDENTIALS',
    'X_API_KEY',
    'XAPIKEY',
    'SSH_PRIVATE_KEY',
    'SIGNING_PRIVATEKEY',
    'AWS_ACCESS_KEY_ID',
    'S3_ACCESSKEY',
  ];
  const ordinary = [
    ...Object.keys(plain),
    'CI',
    'GITHUB_REPOSITORY',
    'GITHUB_OUTPUT',
    'CI_REVIEWER_HEAD',
    'MONKEY',
    'TOKYO',
    'PASSPORT_OFFICE',
    'KEY_COUNT',
    'ACCESS_LOG',
  ];
  const env = {};
  for (const [index, name] of [...fixed, ...credentialNames, ...ordinary].entries()) {
    env[name] = `value-${index}-of-${name}`;
  }
  const scanned = new Set(sensitiveEnvValues(env));
  const passed = childEnv(env);
  for (const name of credentialNames) {
    assert.equal(scanned.has(env[name]), true, `${name} is not on the scan list`);
    assert.equal(Object.hasOwn(passed, name), false, `${name} reaches a child`);
  }
  for (const name of fixed) assert.equal(Object.hasOwn(passed, name), false, `${name} reaches a child`);
  for (const name of ordinary) {
    assert.equal(scanned.has(env[name]), false, `${name} is on the scan list`);
    assert.equal(passed[name], env[name], `${name} does not reach a child`);
  }
  // Nothing the scan holds is in any child's environment.
  assert.deepEqual(Object.values(passed).filter((value) => scanned.has(value)), []);
});

test('no process the runner starts is handed a Depot token or the request credential', async () => {
  await withRoot(async (root) => {
    layout(root);
    const held = {
      DEPOT_TOKEN: 'depot-job-value-0001',
      DEPOT_CACHE_TOKEN: 'depot-cache-value-0002',
      DEPOT_SNAPSHOT_TOKEN: 'depot-snapshot-value-0003',
      ACTIONS_RUNTIME_TOKEN: 'runtime-value-0004',
    };
    const specs = [];
    const seen = [];
    const sdk = '@anthropic-ai/claude-agent-sdk';
    const table = `${JSON.stringify({
      version: 1,
      ledger_since: '2026-11-23T00:00:00Z',
      daily_cap_usd_all: 45,
      accounts: [account('BH1', 1)],
    })}\n`;
    const result = await run(root, {
      phase: 'review',
      env: envFor(root, { ...held, CI_REVIEWER_NOTE: 'ordinary-note-value' }),
      now: NOW,
      credentials: credsFor(root, [], { count: 0 }),
      spawn: cleanTools(specs, 'docs/note.md\0', {
        table,
        npm(spec) {
          const prefix = spec.args[spec.args.indexOf('--prefix') + 1];
          plantPackage(prefix, sdk, '0.3.325');
          plantPackage(prefix, `${sdk}-linux-x64`, '0.3.325');
          return ran('');
        },
      }),
      importSdk: async () => ({ query: queryFor(seen, passText()) }),
    });
    // A whole paid review ran: every process the runner can start was started.
    assert.equal(result.stdout, 'VERDICT: PASS\n');
    assert.deepEqual(
      specs.map((spec) => spec.command).sort(),
      ['git', 'git', 'git', 'git', 'git', 'node', 'node', 'node', 'npm'],
    );
    const request = envFor(root);
    const values = [
      ...Object.values(held),
      request.ACTIONS_ID_TOKEN_REQUEST_TOKEN,
      request.ACTIONS_ID_TOKEN_REQUEST_URL,
    ];
    const envs = [...specs.map((spec) => [spec.command, spec.env]), ['the SDK', seen[0].options.env]];
    assert.equal(envs.length, 10);
    for (const [who, env] of envs) {
      for (const name of Object.keys(env)) {
        assert.doesNotMatch(name, /^(?:DEPOT_|ACTIONS_)/, `${who} is given ${name}`);
      }
      for (const value of values) {
        assert.equal(Object.values(env).includes(value), false, `${who} is given a credential value`);
      }
    }
    // The control: an ordinary variable still reaches git and the two tools.
    for (const spec of specs.filter((item) => item.command !== 'npm')) {
      assert.equal(spec.env.CI_REVIEWER_NOTE, 'ordinary-note-value', spec.command);
    }
  });
});

test('a token one or two levels down in the cache file, or in a list, is redacted too', async () => {
  await withRoot(async (root) => {
    layout(root);
    const cache = {
      version: 2,
      session: {
        label: 'plain-' + 'label-value',
        access_token: 'nested-' + 'secret-value',
        account: { id_token: 'deeper-' + 'secret-value' },
      },
      history: [{ refresh_token: 'listed-' + 'secret-value' }],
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
            result: passText(`Low: the log shows ${finding}`),
            is_error: false,
            total_cost_usd: 1.25,
          };
        })();
      },
    });
    for (const token of [cache.session.access_token, cache.session.account.id_token, cache.history[0].refresh_token]) {
      const result = await review(token);
      assert.equal(result.code, 1, token);
      assert.equal(result.stdout, 'NO VERDICT (redacted)\n', token);
      assert.equal(readOut(root, 'post.txt'), 'redacted\n', token);
      assert.equal(readOut(root, 'verdict.txt'), null, token);
    }
    // The control: a nested value under another key is not a token.
    const plain = await review(cache.session.label);
    assert.equal(plain.code, 0);
    assert.equal(plain.stdout, 'VERDICT: PASS\n');
    assert.equal(readOut(root, 'post.txt'), 'post\n');
  });
});

test('the patch the runner collects holds an added markdown line when the pull request marks markdown -diff', async () => {
  await withRoot(async (root) => {
    const repo = path.join(root, 'checkout');
    mkdirSync(path.join(repo, 'docs'), { recursive: true });
    const git = (args) => {
      // Every GIT_* name is left out, so a parent GIT_DIR cannot point this at the real repository.
      const env = { PATH: process.env.PATH, HOME: repo };
      if (typeof process.env.TMPDIR === 'string') env.TMPDIR = process.env.TMPDIR;
      for (const name of Object.keys(env)) assert.equal(name.startsWith('GIT_'), false, name);
      const result = spawnSync(
        'git',
        ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', ...args],
        { cwd: repo, encoding: 'utf8', env },
      );
      assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`);
      return String(result.stdout ?? '').trim();
    };
    git(['init', '-q', '-b', 'main', '--template=']);
    writeFileSync(path.join(repo, 'docs', 'note.md'), 'note\n');
    git(['add', '-A']);
    git(['commit', '-q', '--no-gpg-sign', '-m', 'base']);
    const base = git(['rev-parse', 'HEAD']);
    git(['update-ref', 'refs/remotes/origin/main', base]);
    const added = 'round 5b added line';
    writeFileSync(path.join(repo, 'docs', 'note.md'), `note\n${added}\n`);
    writeFileSync(path.join(repo, '.gitattributes'), '*.md -diff\n');
    git(['add', '-A']);
    git(['commit', '-q', '--no-gpg-sign', '-m', 'head']);
    const head = git(['rev-parse', 'HEAD']);
    mkdirSync(path.join(root, 'temp'), { recursive: true });
    const result = collectFromTools({
      env: {
        PATH: process.env.PATH,
        CI_REVIEWER_CHECKOUT: repo,
        CI_REVIEWER_MAIN_DIR: path.join(root, 'main'),
        CI_REVIEWER_BASE: 'refs/remotes/origin/main',
        CI_REVIEWER_HEAD: head,
        RUNNER_TEMP: path.join(root, 'temp'),
      },
    });
    assert.equal(result.diffNote, '');
    assert.match(result.patch, new RegExp(`\\+${added}`));
  });
});
