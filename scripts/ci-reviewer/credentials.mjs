/** Federation credentials for one selected account. No API key is read or returned. */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const AUDIENCE = 'https://api.anthropic.com';
const REFRESH_MS = 60000;
/** One mint request may take this long. After that it is an oidc error. */
const MINT_TIMEOUT_MS = 10000;
/** Cleanup waits this long for a mint in flight, then removes the folder anyway. */
const CLEANUP_WAIT_MS = 5000;
/** How often the cache folder is checked for a new Claude token. */
const SPENT_POLL_MS = 1000;
/** No on-demand mint starts sooner than this after the mint before it. */
const SPENT_FLOOR_MS = 5000;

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
  'GITHUB_TOKEN',
  'GH_TOKEN',
  'NODE_AUTH_TOKEN',
  'DEPOT_TOKEN',
  'ACTIONS_RUNTIME_TOKEN',
  ...REQUEST_NAMES,
];

/** A name that holds a credential, whoever set it: Depot adds token names of its own. */
const SENSITIVE_NAME = /TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|API_?KEY|PRIVATE_?KEY|ACCESS_?KEY/i;
const SENSITIVE_MIN = 8;

export function skippedEnvNames() {
  return [...SKIP_ALSO];
}

function descriptorValue(env, name) {
  if (!env || typeof name !== 'string') return undefined;
  const desc = Object.getOwnPropertyDescriptor(env, name);
  if (!desc || !Object.prototype.hasOwnProperty.call(desc, 'value')) return undefined;
  return desc.value;
}

/**
 * True when a variable's name says it holds a credential. The verdict scan and
 * the environment of git and the two tools both ask here, so a name the scan
 * holds is a name no child is given.
 */
export function isSensitiveEnvName(name) {
  return typeof name === 'string' && SENSITIVE_NAME.test(name);
}

/**
 * The values the verdict scan must never let out: every variable whose name
 * says it holds a credential. Both token request names match. Values only.
 */
export function sensitiveEnvValues(env) {
  const values = [];
  for (const name of Object.getOwnPropertyNames(env ?? {})) {
    if (!isSensitiveEnvName(name)) continue;
    const value = descriptorValue(env, name);
    if (typeof value === 'string' && value.length >= SENSITIVE_MIN) values.push(value);
  }
  return values;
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

async function mintToken(requestUrl, requestToken, fetchImpl, timeoutMs) {
  const url = audienceUrl(requestUrl);
  if (url.includes(requestToken)) throw oidcError();
  let response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${requestToken}` },
      signal: AbortSignal.timeout(timeoutMs),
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

/** The cache folder's files as one string: it changes when the CLI stores a Claude token. */
function cacheStamp(dir, depth = 0) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return '';
  }
  const parts = [];
  for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory() && depth < 2) {
      parts.push(`${entry.name}/{${cacheStamp(full, depth + 1)}}`);
    } else if (entry.isFile()) {
      try {
        const stat = fs.statSync(full);
        parts.push(`${entry.name}:${stat.size}:${stat.mtimeMs}`);
      } catch {
        /* removed between the two calls */
      }
    }
  }
  return parts.join('|');
}

export async function credentials(account, env, deps = {}) {
  const noop = async () => {};
  if (!federationConfigured(account) || !oidcRequestPresent(env)) {
    return { env: {}, cleanup: noop };
  }
  const requestUrl = descriptorValue(env, REQUEST_NAMES[0]);
  const requestToken = descriptorValue(env, REQUEST_NAMES[1]);
  const fetchImpl = deps.fetch ?? globalThis.fetch;
  const clock = deps.now ?? Date.now;
  const mintTimeoutMs = deps.mintTimeoutMs ?? MINT_TIMEOUT_MS;
  const cleanupWaitMs = deps.cleanupWaitMs ?? CLEANUP_WAIT_MS;
  const runnerTemp = descriptorValue(env, 'RUNNER_TEMP');
  const suffix = crypto.randomBytes(8).toString('hex');
  const base = typeof runnerTemp === 'string' && runnerTemp.length > 0 ? runnerTemp : os.tmpdir();
  const dir = path.join(base, `ci-reviewer-oidc-${suffix}`);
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
  let closing = null;
  let pending = Promise.resolve();
  let lastMintAt = 0;
  const timers = [];
  const removeFolder = async () => {
    closed = true;
    for (const handle of timers) clearInterval(handle);
    // A mint in flight gets a bounded wait. It writes nothing once closed is set.
    let waitTimer;
    const bound = new Promise((resolve) => {
      waitTimer = setTimeout(resolve, cleanupWaitMs);
    });
    try {
      await Promise.race([pending, bound]);
    } catch {
      /* already reported to the caller on the first mint */
    }
    clearTimeout(waitTimer);
    fs.rmSync(dir, { recursive: true, force: true });
  };
  const cleanup = () => {
    closing ??= removeFolder();
    return closing;
  };
  const quiet = () => {
    /* keep the previous token; never print the request or the token */
  };
  const refresh = () => {
    // One mint at a time. A mint that failed must not stop the next one: a
    // rejected promise would skip every later step chained on it.
    pending = pending.catch(quiet).then(async () => {
      if (closed) return;
      lastMintAt = clock();
      const token = await mintToken(requestUrl, requestToken, fetchImpl, mintTimeoutMs);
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
  timers.push(schedule(() => refresh().catch(quiet), deps.intervalMs ?? REFRESH_MS));
  // An identity token can be exchanged once. The CLI stores each Claude token
  // it gets in the cache folder, so a change there means the token in the file
  // is spent. Mint the next one now: a forced refresh after a 401 then finds
  // a token it can still exchange, without waiting for the 60 second tick.
  let seen = cacheStamp(cacheDir);
  let asking = false;
  timers.push(schedule(() => {
    const stamp = cacheStamp(cacheDir);
    if (asking || stamp === seen || clock() - lastMintAt < SPENT_FLOOR_MS) return undefined;
    // The new state is recorded only once its token is in the file. A mint
    // that failed leaves it unrecorded, so the next check after the floor
    // asks again. One such mint at a time: until this one ends, a later
    // check starts no second one behind it.
    asking = true;
    const recorded = () => {
      seen = stamp;
    };
    const done = () => {
      asking = false;
    };
    return refresh().then(recorded, quiet).then(done);
  }, SPENT_POLL_MS));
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
