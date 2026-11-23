/** Federation credentials for one selected account. No API key is read or returned. */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const AUDIENCE = 'https://api.anthropic.com';
const REFRESH_MS = 60000;

const FEDERATION_FIELDS = [
  'federation_rule_id',
  'organization_id',
  'service_account_id',
  'workspace_id',
];

const REQUEST_NAMES = ['ACTIONS_ID_TOKEN_REQUEST_URL', 'ACTIONS_ID_TOKEN_REQUEST_TOKEN'];

const SKIP_ALSO = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_PROFILE',
  'ANTHROPIC_SCOPE',
  'ANTHROPIC_API_KEY_CI_REVIEW_BH1',
  'ANTHROPIC_API_KEY_CI_REVIEW_BH2',
  'ANTHROPIC_API_KEY_CI_REVIEW_GOGOCASH',
  'ANTHROPIC_API_KEY_CI_REVIEW_EXTRA1',
  'ANTHROPIC_API_KEY_CI_REVIEW_EXTRA2',
  'GITHUB_TOKEN',
  'GH_TOKEN',
  'NODE_AUTH_TOKEN',
  'DEPOT_TOKEN',
  'ACTIONS_RUNTIME_TOKEN',
  ...REQUEST_NAMES,
];

export function skippedEnvNames() {
  return [...SKIP_ALSO];
}

function descriptorValue(env, name) {
  if (!env || typeof name !== 'string') return undefined;
  const desc = Object.getOwnPropertyDescriptor(env, name);
  if (!desc || !Object.prototype.hasOwnProperty.call(desc, 'value')) return undefined;
  return desc.value;
}

export function federationConfigured(account) {
  return FEDERATION_FIELDS.every((field) => {
    const value = account?.[field];
    return typeof value === 'string' && value.trim().length > 0;
  });
}

export function credentialSkip(account) {
  if (!account || account.provider !== 'anthropic') return 'not wired yet';
  if (!federationConfigured(account)) return 'unmapped';
  return null;
}

export function oidcRequestPresent(env) {
  return REQUEST_NAMES.every((name) => {
    const value = descriptorValue(env, name);
    return typeof value === 'string' && value.length > 0;
  });
}

function audienceUrl(requestUrl) {
  const url = new URL(requestUrl);
  url.searchParams.set('audience', AUDIENCE);
  return url.toString();
}

function oidcError() {
  const error = new Error('oidc');
  error.code = 'oidc';
  return error;
}

async function mintToken(requestUrl, requestToken, fetchImpl) {
  const url = audienceUrl(requestUrl);
  if (url.includes(requestToken)) throw oidcError();
  let response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${requestToken}` },
    });
  } catch {
    throw oidcError();
  }
  if (!response || response.ok !== true) {
    const status = response?.status;
    try {
      await response?.body?.cancel?.();
    } catch {
      /* discard */
    }
    if (status === 401) {
      const denied = new Error('no access');
      denied.code = 'no-access';
      throw denied;
    }
    throw oidcError();
  }
  let body;
  try {
    body = await response.json();
  } catch {
    throw oidcError();
  }
  if (!body || typeof body.value !== 'string' || body.value.length === 0) throw oidcError();
  return body.value;
}

function writeToken(dir, dest, token) {
  const tmp = path.join(dir, `.part-${process.pid}-${Date.now()}`);
  fs.writeFileSync(tmp, token, { mode: 0o600, flag: 'wx' });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, dest);
  fs.chmodSync(dest, 0o600);
}

export async function credentials(account, env, deps = {}) {
  const noop = async () => {};
  if (!federationConfigured(account) || !oidcRequestPresent(env)) {
    return { env: {}, cleanup: noop };
  }
  const requestUrl = descriptorValue(env, REQUEST_NAMES[0]);
  const requestToken = descriptorValue(env, REQUEST_NAMES[1]);
  const fetchImpl = deps.fetch ?? globalThis.fetch;
  const runnerTemp = descriptorValue(env, 'RUNNER_TEMP');
  const dir =
    typeof runnerTemp === 'string' && runnerTemp.length > 0
      ? path.join(runnerTemp, 'ci-reviewer-oidc')
      : fs.mkdtempSync(path.join(os.tmpdir(), 'ci-reviewer-oidc-'));
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
  const dest = path.join(dir, 'token');
  const homeDir = path.join(dir, 'home');
  const cacheDir = path.join(dir, 'cache');
  fs.mkdirSync(homeDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(homeDir, 0o700);
  fs.chmodSync(cacheDir, 0o700);
  let closed = false;
  let pending = Promise.resolve();
  let timer = null;
  const cleanup = async () => {
    if (closed) return;
    closed = true;
    if (timer) clearInterval(timer);
    try {
      await pending;
    } catch {
      /* already reported to the caller on the first mint */
    }
    fs.rmSync(dir, { recursive: true, force: true });
  };
  const refresh = () => {
    pending = pending.then(async () => {
      if (closed) return;
      const token = await mintToken(requestUrl, requestToken, fetchImpl);
      if (closed) return;
      writeToken(dir, dest, token);
    });
    return pending;
  };
  try {
    await refresh();
  } catch (error) {
    await cleanup();
    throw error;
  }
  const schedule = deps.schedule ?? ((fn, ms) => {
    const handle = setInterval(fn, ms);
    if (typeof handle.unref === 'function') handle.unref();
    return handle;
  });
  timer = schedule(() => {
    refresh().catch(() => {
      /* keep the previous token; never print the request or the token */
    });
  }, deps.intervalMs ?? REFRESH_MS);
  return {
    env: {
      ANTHROPIC_FEDERATION_RULE_ID: account.federation_rule_id,
      ANTHROPIC_ORGANIZATION_ID: account.organization_id,
      ANTHROPIC_SERVICE_ACCOUNT_ID: account.service_account_id,
      ANTHROPIC_WORKSPACE_ID: account.workspace_id,
      ANTHROPIC_IDENTITY_TOKEN_FILE: dest,
      HOME: homeDir,
      CLAUDE_CODE_FEDERATION_CACHE_DIR: cacheDir,
    },
    cleanup,
  };
}
