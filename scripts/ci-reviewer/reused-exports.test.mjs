import assert from 'node:assert/strict';
import test from 'node:test';
import { OPUS_CAP_CENTS, SONNET_CAP_CENTS, usdToCents } from './accounts.mjs';
import { federationConfigured, isSensitiveEnvName, oidcRequestPresent } from './credentials.mjs';

// The runner reads these six exports of the two reused modules. Until the v2
// runner is in the tree, nothing else imports them. Each one has a test of
// its own behaviour here, and keeps it when the runner arrives.

test('the per-review caps are 1.50 USD for Sonnet and 5.00 USD for Opus', () => {
  assert.equal(SONNET_CAP_CENTS, 150);
  assert.equal(OPUS_CAP_CENTS, 500);
});

test('a cost in dollars becomes whole cents, and what is not a cost becomes null', () => {
  assert.equal(usdToCents(0), 0);
  assert.equal(usdToCents(1.5), 150);
  assert.equal(usdToCents(4.99), 499);
  assert.equal(usdToCents(12.34), 1234);
  assert.equal(usdToCents(0.004), 0);
  for (const value of [-0.01, Number.NaN, Number.POSITIVE_INFINITY, 1e20, '1.50', null, undefined, {}]) {
    assert.equal(usdToCents(value), null);
  }
});

test('a variable name that says credential is sensitive, in any letter case', () => {
  const sensitive = [
    'DEPOT_TOKEN',
    'depot_cache_token',
    'ACTIONS_ID_TOKEN_REQUEST_URL',
    'CLIENT_SECRET',
    'DB_PASSWORD',
    'PGPASSWD',
    'GOOGLE_APPLICATION_CREDENTIALS',
    'ANTHROPIC_API_KEY',
    'SERVICE_APIKEY',
    'SIGNING_PRIVATE_KEY',
    'AWS_ACCESS_KEY_ID',
  ];
  for (const name of sensitive) assert.equal(isSensitiveEnvName(name), true, name);
  for (const name of ['PATH', 'HOME', 'RUNNER_TEMP', 'CI_REVIEWER_PAID', 'ANTHROPIC_WORKSPACE_ID', '']) {
    assert.equal(isSensitiveEnvName(name), false, name);
  }
  for (const value of [undefined, null, 42, ['TOKEN']]) assert.equal(isSensitiveEnvName(value), false);
});

test('federation is configured only when all four ids are set', () => {
  const account = {
    federation_rule_id: 'rule',
    organization_id: 'organization',
    service_account_id: 'service-account',
    workspace_id: 'workspace',
  };
  assert.equal(federationConfigured(account), true);
  for (const field of Object.keys(account)) {
    assert.equal(federationConfigured({ ...account, [field]: '' }), false, field);
    assert.equal(federationConfigured({ ...account, [field]: '   ' }), false, field);
    assert.equal(federationConfigured({ ...account, [field]: 7 }), false, field);
    const { [field]: _dropped, ...rest } = account;
    assert.equal(federationConfigured(rest), false, field);
  }
  assert.equal(federationConfigured(null), false);
  assert.equal(federationConfigured(undefined), false);
});

test('the token request is present only when both of its variables are set on the environment itself', () => {
  const env = { ACTIONS_ID_TOKEN_REQUEST_URL: 'https://example.invalid/token', ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'request' };
  assert.equal(oidcRequestPresent(env), true);
  assert.equal(oidcRequestPresent({ ...env, ACTIONS_ID_TOKEN_REQUEST_URL: '' }), false);
  assert.equal(oidcRequestPresent({ ...env, ACTIONS_ID_TOKEN_REQUEST_TOKEN: '' }), false);
  assert.equal(oidcRequestPresent({ ACTIONS_ID_TOKEN_REQUEST_URL: env.ACTIONS_ID_TOKEN_REQUEST_URL }), false);
  assert.equal(oidcRequestPresent({ ACTIONS_ID_TOKEN_REQUEST_TOKEN: env.ACTIONS_ID_TOKEN_REQUEST_TOKEN }), false);
  assert.equal(oidcRequestPresent({ ...env, ACTIONS_ID_TOKEN_REQUEST_TOKEN: 7 }), false);
  assert.equal(oidcRequestPresent({}), false);
  assert.equal(oidcRequestPresent(null), false);
  // A value that only a prototype holds is not the job's own.
  assert.equal(oidcRequestPresent(Object.create(env)), false);
});
