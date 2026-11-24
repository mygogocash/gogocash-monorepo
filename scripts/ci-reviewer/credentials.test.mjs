import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { credentialSkip, credentials, sensitiveEnvValues, skippedEnvNames } from './credentials.mjs';

const REQUEST_URL = 'ACTIONS_ID_TOKEN_REQUEST_URL';
const REQUEST_TOKEN = 'ACTIONS_ID_TOKEN_REQUEST_TOKEN';

function account() {
  return {
    provider: 'anthropic',
    federation_rule_id: 'rule-test',
    organization_id: 'org-test',
    service_account_id: 'sa-test',
    workspace_id: 'ws-test',
  };
}

function env(temp, extra = {}) {
  return {
    [REQUEST_URL]: 'https://oidc.example.test/token',
    [REQUEST_TOKEN]: 'request-token-value',
    RUNNER_TEMP: temp,
    ...extra,
  };
}

function oidcLeft(temp) {
  return fs.readdirSync(temp).filter((name) => name.startsWith('ci-reviewer-oidc'));
}

function okFetch(token = 'minted-token') {
  return async () => ({
    ok: true,
    status: 200,
    json: async () => ({ value: token }),
  });
}

test('a mapped account refreshes every 60 seconds and returns only the federation env', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-reviewer-cred-'));
  const scheduled = [];
  const result = await credentials(account(), env(temp), {
    fetch: okFetch(),
    schedule(fn, ms) {
      scheduled.push(ms);
      assert.equal(typeof fn, 'function');
      return { unref() {} };
    },
  });
  try {
    // The refresh every 60 seconds, then the one second check for a spent token.
    assert.deepEqual(scheduled, [60000, 1000]);
    assert.deepEqual(Object.keys(result.env).sort(), [
      'ANTHROPIC_FEDERATION_RULE_ID',
      'ANTHROPIC_IDENTITY_TOKEN_FILE',
      'ANTHROPIC_ORGANIZATION_ID',
      'ANTHROPIC_SERVICE_ACCOUNT_ID',
      'ANTHROPIC_WORKSPACE_ID',
      'CLAUDE_CODE_FEDERATION_CACHE_DIR',
      'HOME',
    ]);
    const tokenPath = result.env.ANTHROPIC_IDENTITY_TOKEN_FILE;
    assert.equal(fs.readFileSync(tokenPath, 'utf8'), 'minted-token');
    assert.equal(fs.statSync(tokenPath).mode & 0o777, 0o600);
    assert.equal(result.env.HOME.startsWith(path.join(temp, 'ci-reviewer-oidc')), true);
    assert.equal(
      result.env.CLAUDE_CODE_FEDERATION_CACHE_DIR.startsWith(path.join(temp, 'ci-reviewer-oidc')),
      true,
    );
  } finally {
    await result.cleanup();
    await result.cleanup();
    assert.deepEqual(oidcLeft(temp), []);
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('HTTP 401 cancels the body and throws no access', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-reviewer-cred-'));
  let cancel = 0;
  let json = 0;
  let text = 0;
  await assert.rejects(
    () => credentials(account(), env(temp), {
      fetch: async () => ({
        ok: false,
        status: 401,
        body: { cancel: async () => { cancel += 1; } },
        json: async () => { json += 1; return {}; },
        text: async () => { text += 1; return ''; },
      }),
    }),
    (error) => error.code === 'no-access' && error.message === 'no access',
  );
  assert.equal(cancel, 1);
  assert.equal(json, 0);
  assert.equal(text, 0);
  assert.deepEqual(oidcLeft(temp), []);
  fs.rmSync(temp, { recursive: true, force: true });
});

test('a non-401 mint failure is oidc and a token inside the URL never fetches', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-reviewer-cred-'));
  let cancel = 0;
  await assert.rejects(
    () => credentials(account(), env(temp), {
      fetch: async () => ({
        ok: false,
        status: 500,
        body: { cancel: async () => { cancel += 1; } },
        json: async () => ({ value: 'nope' }),
        text: async () => 'body',
      }),
    }),
    (error) => error.code === 'oidc' && error.message === 'oidc',
  );
  assert.equal(cancel, 1);
  assert.deepEqual(oidcLeft(temp), []);
  let fetched = 0;
  await assert.rejects(
    () => credentials(account(), env(temp, { [REQUEST_TOKEN]: 'oidc.example.test' }), {
      fetch: async () => { fetched += 1; return { ok: true, json: async () => ({ value: 'x' }) }; },
    }),
    (error) => error.code === 'oidc',
  );
  assert.equal(fetched, 0);
  fs.rmSync(temp, { recursive: true, force: true });
});

test('a missing request env or empty federation ids create no directory', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-reviewer-cred-'));
  const missing = await credentials(account(), { RUNNER_TEMP: temp }, { fetch: okFetch() });
  assert.deepEqual(missing.env, {});
  await missing.cleanup();
  const empty = await credentials(
    { ...account(), federation_rule_id: '' },
    env(temp),
    { fetch: okFetch() },
  );
  assert.deepEqual(empty.env, {});
  assert.deepEqual(oidcLeft(temp), []);
  assert.equal(credentialSkip({ provider: 'cursor', enabled: false }), 'not wired yet');
  assert.equal(credentialSkip({ provider: 'anthropic', federation_rule_id: '' }), 'unmapped');
  fs.rmSync(temp, { recursive: true, force: true });
});

test('the credential directory is a 16 hex suffix and the audience is the api host', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-reviewer-cred-'));
  let audience = null;
  const result = await credentials(account(), env(temp), {
    fetch: async (url) => {
      audience = new URL(url).searchParams.get('audience');
      return { ok: true, status: 200, json: async () => ({ value: 'minted-token' }) };
    },
    schedule: () => ({ unref() {} }),
  });
  try {
    const dir = path.dirname(result.env.HOME);
    assert.match(path.basename(dir), /^ci-reviewer-oidc-[0-9a-f]{16}$/);
    assert.equal((fs.statSync(dir).mode & 0o777), 0o700);
    assert.equal((fs.statSync(result.env.ANTHROPIC_IDENTITY_TOKEN_FILE).mode & 0o777), 0o600);
    assert.equal(audience, 'https://api.anthropic.com');
  } finally {
    await result.cleanup();
    fs.rmSync(temp, { recursive: true, force: true });
  }

  let bareAudience = null;
  const bare = await credentials(account(), {
    [REQUEST_URL]: 'https://oidc.example.test/token',
    [REQUEST_TOKEN]: 'request-token-value',
  }, {
    fetch: async (url) => {
      bareAudience = new URL(url).searchParams.get('audience');
      return { ok: true, status: 200, json: async () => ({ value: 'minted-token' }) };
    },
    schedule: () => ({ unref() {} }),
  });
  try {
    const dir = path.dirname(bare.env.HOME);
    assert.match(path.basename(dir), /^ci-reviewer-oidc-[0-9a-f]{16}$/);
    assert.equal((fs.statSync(dir).mode & 0o777), 0o700);
    assert.equal(bareAudience, 'https://api.anthropic.com');
  } finally {
    await bare.cleanup();
  }
});

test('a later refresh failure stays on the first token', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-reviewer-cred-'));
  let calls = 0;
  const scheduled = new Map();
  const result = await credentials(account(), env(temp), {
    fetch: async () => {
      calls += 1;
      if (calls > 1) throw new Error('refresh down');
      return { ok: true, json: async () => ({ value: 'first-token' }) };
    },
    schedule(fn, ms) {
      scheduled.set(ms, fn);
      return { unref() {} };
    },
  });
  try {
    await scheduled.get(60000)();
    assert.equal(calls, 2);
    assert.equal(fs.readFileSync(result.env.ANTHROPIC_IDENTITY_TOKEN_FILE, 'utf8'), 'first-token');
  } finally {
    await result.cleanup();
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

// Round 4.

function serialFetch(log) {
  return async (url, options) => {
    log.push(options);
    return { ok: true, status: 200, json: async () => ({ value: `token-${log.length}` }) };
  };
}

test('a new Claude token in the cache folder means the identity token is spent, so the next one is minted', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-reviewer-cred-'));
  const mints = [];
  const scheduled = new Map();
  let clock = 1000000;
  const result = await credentials(account(), env(temp), {
    fetch: serialFetch(mints),
    now: () => clock,
    schedule(fn, ms) {
      scheduled.set(ms, fn);
      return { unref() {} };
    },
  });
  const tokenFile = result.env.ANTHROPIC_IDENTITY_TOKEN_FILE;
  const cacheFile = path.join(result.env.CLAUDE_CODE_FEDERATION_CACHE_DIR, 'session.json');
  const spent = scheduled.get(1000);
  try {
    assert.equal(fs.readFileSync(tokenFile, 'utf8'), 'token-1');
    // Nothing changed in the cache folder: no mint, however late the check runs.
    clock += 60000;
    await spent();
    assert.equal(mints.length, 1);
    // The CLI stores the Claude token it got for token-1.
    fs.writeFileSync(cacheFile, '{"access_token":"claude-token-a"}');
    // Inside the floor the mint waits. It is not dropped.
    clock = 1000000 + 4999;
    await spent();
    assert.equal(mints.length, 1);
    clock = 1000000 + 5000;
    await spent();
    assert.equal(mints.length, 2);
    assert.equal(fs.readFileSync(tokenFile, 'utf8'), 'token-2');
    assert.equal(fs.statSync(tokenFile).mode & 0o777, 0o600);
    // The same cache content again: no further mint.
    clock += 60000;
    await spent();
    assert.equal(mints.length, 2);
    // A forced refresh stored another Claude token: mint again.
    fs.writeFileSync(cacheFile, '{"access_token":"claude-token-bb"}');
    await spent();
    assert.equal(mints.length, 3);
    assert.equal(fs.readFileSync(tokenFile, 'utf8'), 'token-3');
    // The 60 second refresh is still there.
    await scheduled.get(60000)();
    assert.equal(fs.readFileSync(tokenFile, 'utf8'), 'token-4');
    // A later exchange stores a token of the same length: only the file's
    // time changes. That is still a spent identity token.
    clock += 60000;
    fs.writeFileSync(cacheFile, '{"access_token":"claude-token-cc"}');
    fs.utimesSync(cacheFile, new Date('2026-11-24T00:10:00Z'), new Date('2026-11-24T00:10:00Z'));
    await spent();
    assert.equal(mints.length, 5);
    clock += 60000;
    fs.utimesSync(cacheFile, new Date('2026-11-24T00:20:00Z'), new Date('2026-11-24T00:20:00Z'));
    await spent();
    assert.equal(mints.length, 6);
    // A cache the CLI keeps one or two folders down is seen as well.
    clock += 60000;
    fs.mkdirSync(path.join(path.dirname(cacheFile), 'a', 'b'), { recursive: true });
    fs.writeFileSync(path.join(path.dirname(cacheFile), 'a', 'first.json'), '{}');
    await spent();
    assert.equal(mints.length, 7);
    clock += 60000;
    fs.writeFileSync(path.join(path.dirname(cacheFile), 'a', 'b', 'second.json'), '{}');
    await spent();
    assert.equal(mints.length, 8);
    assert.equal(fs.readFileSync(tokenFile, 'utf8'), 'token-8');
  } finally {
    await result.cleanup();
    // After cleanup the check does nothing.
    fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
    fs.writeFileSync(cacheFile, 'late');
    clock += 60000;
    await spent();
    assert.equal(mints.length, 8);
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('with nothing passed in, a mint times out after 10 seconds and cleanup waits 5', async (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-reviewer-cred-'));
  // Both spies call through. They record the wait each caller asked for.
  const signalSpy = t.mock.method(AbortSignal, 'timeout');
  const timerSpy = t.mock.method(globalThis, 'setTimeout');
  const result = await credentials(account(), env(temp), {
    fetch: okFetch(),
    schedule: () => ({ unref() {} }),
  });
  try {
    assert.deepEqual(signalSpy.mock.calls.map((call) => call.arguments[0]), [10000]);
  } finally {
    const before = timerSpy.mock.calls.length;
    await result.cleanup();
    assert.deepEqual(timerSpy.mock.calls.slice(before).map((call) => call.arguments[1]), [5000]);
    assert.deepEqual(oidcLeft(temp), []);
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('a mint request carries a timeout signal, and a request that hangs is an oidc error', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-reviewer-cred-'));
  const seen = [];
  const hanging = (url, options) => new Promise((resolve, reject) => {
    seen.push(options);
    // Like fetch: it settles only when its signal aborts.
    options.signal?.addEventListener('abort', () => reject(options.signal.reason));
  });
  let guard;
  const outcome = await Promise.race([
    credentials(account(), env(temp), { fetch: hanging, mintTimeoutMs: 30 }).then(
      () => 'resolved',
      (error) => error,
    ),
    new Promise((resolve) => {
      guard = setTimeout(() => resolve('hung'), 2000);
    }),
  ]);
  clearTimeout(guard);
  assert.notEqual(outcome, 'hung', 'the mint request has no timeout');
  assert.equal(outcome.code, 'oidc');
  assert.equal(outcome.message, 'oidc');
  assert.equal(seen.length, 1);
  assert.equal(seen[0].signal instanceof AbortSignal, true);
  assert.deepEqual(oidcLeft(temp), []);
  fs.rmSync(temp, { recursive: true, force: true });
});

test('cleanup waits a bounded time for a refresh in flight, then removes the folder', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-reviewer-cred-'));
  const scheduled = new Map();
  let calls = 0;
  let release;
  const result = await credentials(account(), env(temp), {
    fetch: (url, options) => {
      calls += 1;
      if (calls === 1) return Promise.resolve({ ok: true, json: async () => ({ value: 'first-token' }) });
      // A refresh that ignores its signal and answers only when released.
      return new Promise((resolve) => {
        release = () => resolve({ ok: true, json: async () => ({ value: 'late-token' }) });
      });
    },
    cleanupWaitMs: 40,
    mintTimeoutMs: 60000,
    schedule(fn, ms) {
      scheduled.set(ms, fn);
      return { unref() {} };
    },
  });
  const dir = path.dirname(result.env.ANTHROPIC_IDENTITY_TOKEN_FILE);
  const inFlight = scheduled.get(60000)();
  // Let the refresh reach its request before cleanup starts.
  await new Promise((resolve) => {
    setImmediate(resolve);
  });
  assert.equal(calls, 2);
  let guard;
  const outcome = await Promise.race([
    result.cleanup().then(() => 'cleaned'),
    new Promise((resolve) => {
      guard = setTimeout(() => resolve('hung'), 2000);
    }),
  ]);
  clearTimeout(guard);
  assert.equal(outcome, 'cleaned', 'cleanup waited for the refresh without a bound');
  assert.equal(fs.existsSync(dir), false);
  // The late answer writes nothing: the folder stays gone.
  release();
  await inFlight;
  assert.deepEqual(oidcLeft(temp), []);
  fs.rmSync(temp, { recursive: true, force: true });
});

test('the scan list holds the request pair and every value whose name says credential', () => {
  const held = {
    ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'request-credential-value',
    ACTIONS_ID_TOKEN_REQUEST_URL: 'https://oidc.example.test/token?run=opaque',
    DEPOT_TOKEN: 'depot-job-value-0001',
    DEPOT_CACHE_TOKEN: 'depot-cache-value-0002',
    ACTIONS_RUNTIME_TOKEN: 'runtime-value-0003',
    TURBO_TOKEN: 'turbo-value-0004',
    GITHUB_TOKEN: 'github-value-0005',
    NODE_AUTH_TOKEN: 'npm-value-0006',
    ANTHROPIC_API_KEY: 'api-key-value-0007',
    SOME_CLIENT_SECRET: 'secret-value-0008',
    DB_PASSWORD: 'password-value-0009',
  };
  const plain = {
    PATH: '/usr/local/bin:/usr/bin',
    HOME: '/home/runner',
    RUNNER_TEMP: '/home/runner/work/_temp',
    CI_REVIEWER_HEAD: 'a'.repeat(40),
    GITHUB_REPOSITORY: 'mygogocash/gogocash-monorepo',
    // Too short to scan for without false alarms.
    GH_TOKEN: 'short',
    EMPTY_TOKEN: '',
  };
  assert.deepEqual(sensitiveEnvValues({ ...plain, ...held }).sort(), Object.values(held).sort());
  assert.deepEqual(sensitiveEnvValues({}), []);
  assert.deepEqual(sensitiveEnvValues(undefined), []);
});

test('the strip list names the request pair, the Depot token and the runtime token', () => {
  // Written out, so a name dropped from the module fails here.
  assert.deepEqual(skippedEnvNames().sort(), [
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
  ]);
});

test('a refresh that fails does not stop the refreshes after it', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-reviewer-cred-'));
  const scheduled = new Map();
  let calls = 0;
  const result = await credentials(account(), env(temp), {
    fetch: async () => {
      calls += 1;
      // The second and third mint fail: one throws, one answers 500.
      if (calls === 2) throw new Error('network down');
      if (calls === 3) return { ok: false, status: 500, body: { cancel: async () => {} } };
      return { ok: true, status: 200, json: async () => ({ value: `token-${calls}` }) };
    },
    schedule(fn, ms) {
      scheduled.set(ms, fn);
      return { unref() {} };
    },
  });
  const tokenFile = result.env.ANTHROPIC_IDENTITY_TOKEN_FILE;
  const tick = scheduled.get(60000);
  try {
    await tick();
    await tick();
    assert.equal(fs.readFileSync(tokenFile, 'utf8'), 'token-1');
    // The next tick mints again. Chained on the failed one, it would never start.
    await tick();
    assert.equal(calls, 4);
    assert.equal(fs.readFileSync(tokenFile, 'utf8'), 'token-4');
  } finally {
    await result.cleanup();
    assert.deepEqual(oidcLeft(temp), []);
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

// Round 5 (N6 and N4 of the review at cdb2d42).

test('a mint on demand that fails is tried again, and the spent token is replaced', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-reviewer-cred-'));
  const scheduled = new Map();
  let clock = 1000000;
  let calls = 0;
  // The second mint throws, the third answers 500, the fourth hangs until its
  // signal aborts. Every other mint answers with a token named by its number.
  const result = await credentials(account(), env(temp), {
    fetch: (url, options) => {
      calls += 1;
      if (calls === 2) return Promise.reject(new Error('network down'));
      if (calls === 3) return Promise.resolve({ ok: false, status: 500, body: { cancel: async () => {} } });
      if (calls === 4) {
        return new Promise((resolve, reject) => {
          // A timer of the test's own keeps the event loop alive: the signal's timer does not.
          const alive = setTimeout(() => reject(new Error('the mint request has no timeout')), 2000);
          options.signal.addEventListener('abort', () => {
            clearTimeout(alive);
            reject(options.signal.reason);
          });
        });
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ value: `token-${calls}` }) });
    },
    now: () => clock,
    mintTimeoutMs: 30,
    schedule(fn, ms) {
      scheduled.set(ms, fn);
      return { unref() {} };
    },
  });
  const tokenFile = result.env.ANTHROPIC_IDENTITY_TOKEN_FILE;
  const cacheFile = path.join(result.env.CLAUDE_CODE_FEDERATION_CACHE_DIR, 'session.json');
  const spent = scheduled.get(1000);
  try {
    assert.equal(fs.readFileSync(tokenFile, 'utf8'), 'token-1');
    // The CLI exchanged token-1 and stored its Claude token: token-1 is spent.
    fs.writeFileSync(cacheFile, '{"access_token":"claude-token-a"}');
    for (const attempt of [2, 3, 4]) {
      clock += 5000;
      await spent();
      assert.equal(calls, attempt);
      // A failed mint leaves the token file as it was, and the cache state unrecorded.
      assert.equal(fs.readFileSync(tokenFile, 'utf8'), 'token-1');
      // Inside the floor the retry waits. It is not dropped.
      clock += 4999;
      await spent();
      assert.equal(calls, attempt, 'a retry started inside the floor');
      clock += 1;
    }
    // The next check asks again, although the cache folder did not change again.
    await spent();
    assert.equal(calls, 5);
    assert.equal(fs.readFileSync(tokenFile, 'utf8'), 'token-5');
    assert.equal(fs.statSync(tokenFile).mode & 0o777, 0o600);
    // Now the state is recorded: the same cache content asks for nothing more.
    clock += 60000;
    await spent();
    await spent();
    assert.equal(calls, 5);
    // The next exchange is seen as before.
    fs.writeFileSync(cacheFile, '{"access_token":"claude-token-bb"}');
    await spent();
    assert.equal(calls, 6);
    assert.equal(fs.readFileSync(tokenFile, 'utf8'), 'token-6');
  } finally {
    await result.cleanup();
    assert.deepEqual(oidcLeft(temp), []);
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('an exchange during a mint on demand is still seen when that mint ends', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-reviewer-cred-'));
  const scheduled = new Map();
  let clock = 1000000;
  let calls = 0;
  let cacheFile;
  const result = await credentials(account(), env(temp), {
    fetch: async () => {
      calls += 1;
      // While the second mint is on its way, the CLI stores another Claude
      // token: the cache folder changes again before the mint ends.
      if (calls === 2) fs.writeFileSync(cacheFile, '{"access_token":"claude-token-bb"}');
      return { ok: true, status: 200, json: async () => ({ value: `token-${calls}` }) };
    },
    now: () => clock,
    schedule(fn, ms) {
      scheduled.set(ms, fn);
      return { unref() {} };
    },
  });
  const tokenFile = result.env.ANTHROPIC_IDENTITY_TOKEN_FILE;
  cacheFile = path.join(result.env.CLAUDE_CODE_FEDERATION_CACHE_DIR, 'session.json');
  const spent = scheduled.get(1000);
  try {
    fs.writeFileSync(cacheFile, '{"access_token":"claude-token-a"}');
    clock += 5000;
    await spent();
    assert.equal(calls, 2);
    assert.equal(fs.readFileSync(tokenFile, 'utf8'), 'token-2');
    // The state recorded is the one read before the mint. The folder as it is
    // now differs from it, so the next check mints again. Recording the folder
    // as it is after the mint would miss that exchange until the 60 second tick.
    clock += 5000;
    await spent();
    assert.equal(calls, 3);
    assert.equal(fs.readFileSync(tokenFile, 'utf8'), 'token-3');
    clock += 5000;
    await spent();
    assert.equal(calls, 3);
  } finally {
    await result.cleanup();
    assert.deepEqual(oidcLeft(temp), []);
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('while a mint on demand is in flight, the check starts no second one', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-reviewer-cred-'));
  const scheduled = new Map();
  let clock = 1000000;
  let calls = 0;
  let release;
  const result = await credentials(account(), env(temp), {
    fetch: () => {
      calls += 1;
      if (calls !== 2) return Promise.resolve({ ok: true, status: 200, json: async () => ({ value: `token-${calls}` }) });
      // The second mint answers only when released.
      return new Promise((resolve) => {
        release = () => resolve({ ok: true, status: 200, json: async () => ({ value: 'token-2' }) });
      });
    },
    now: () => clock,
    mintTimeoutMs: 60000,
    cleanupWaitMs: 40,
    schedule(fn, ms) {
      scheduled.set(ms, fn);
      return { unref() {} };
    },
  });
  const tokenFile = result.env.ANTHROPIC_IDENTITY_TOKEN_FILE;
  const cacheFile = path.join(result.env.CLAUDE_CODE_FEDERATION_CACHE_DIR, 'session.json');
  const spent = scheduled.get(1000);
  try {
    fs.writeFileSync(cacheFile, '{"access_token":"claude-token-a"}');
    clock += 5000;
    const first = spent();
    await new Promise((resolve) => {
      setImmediate(resolve);
    });
    assert.equal(calls, 2);
    // The state is not recorded yet and the floor has passed: without a guard
    // every check from here on would queue one more mint behind the slow one.
    // A check that starts nothing returns nothing, so this needs no waiting.
    for (let check = 0; check < 5; check += 1) {
      clock += 5000;
      assert.equal(spent(), undefined, `check ${check} started a mint`);
    }
    await new Promise((resolve) => {
      setImmediate(resolve);
    });
    assert.equal(calls, 2);
    release();
    await first;
    assert.equal(fs.readFileSync(tokenFile, 'utf8'), 'token-2');
    // Nothing was queued behind it, and its state is recorded.
    clock += 60000;
    await spent();
    assert.equal(calls, 2);
    // The guard is lifted: the next exchange is minted for.
    fs.writeFileSync(cacheFile, '{"access_token":"claude-token-bb"}');
    await spent();
    assert.equal(calls, 3);
    assert.equal(fs.readFileSync(tokenFile, 'utf8'), 'token-3');
  } finally {
    await result.cleanup();
    assert.deepEqual(oidcLeft(temp), []);
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
