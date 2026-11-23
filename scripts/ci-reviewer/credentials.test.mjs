import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { credentialSkip, credentials } from './credentials.mjs';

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
  let scheduled = null;
  const result = await credentials(account(), env(temp), {
    fetch: okFetch(),
    schedule(fn, ms) {
      scheduled = ms;
      assert.equal(typeof fn, 'function');
      return { unref() {} };
    },
  });
  try {
    assert.equal(scheduled, 60000);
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
  let scheduled = null;
  const result = await credentials(account(), env(temp), {
    fetch: async () => {
      calls += 1;
      if (calls > 1) throw new Error('refresh down');
      return { ok: true, json: async () => ({ value: 'first-token' }) };
    },
    schedule(fn) {
      scheduled = fn;
      return { unref() {} };
    },
  });
  try {
    await scheduled();
    assert.equal(fs.readFileSync(result.env.ANTHROPIC_IDENTITY_TOKEN_FILE, 'utf8'), 'first-token');
  } finally {
    await result.cleanup();
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
