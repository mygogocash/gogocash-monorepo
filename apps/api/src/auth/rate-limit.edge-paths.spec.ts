import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { RateLimitGuard } from './rate-limit.guard';
import { setSharedRateLimitStore } from './rate-limit.store';

// The two-IP contract (approved program P1 step 5): the headers the API receives for each way a client
// IP reaches it (mobile, web, admin BFF, admin-mcp, the Involve postback), replayed through the real
// RateLimitGuard. The fixture is generated from the real gateway and admin-mcp transport by
// infra/cloudflare/gateway/edge-client-ip.fixture.mjs. Its tests pin its shape; this spec pins the keys.

type Expect = 'per-client' | 'same-client' | 'shared-unverified' | 'collapse';

type FixtureCase = {
  id: string;
  path: string;
  shape: string;
  route: string;
  apiSecret: 'set' | 'unset' | 'rotated';
  edgeHeaderEnv?: string;
  expect: Expect;
  collapsedTo?: string;
  knownDivergence?: string;
  requests: { client: string; headers: Record<string, string> }[];
};

type Fixture = {
  schema: string;
  edgeHeader: string;
  edgeSecret: string;
  cases: FixtureCase[];
};

const fixture: Fixture = JSON.parse(
  readFileSync(join(__dirname, '__fixtures__', 'edge-client-ip.json'), 'utf8'),
);

const ROTATED_SECRET = 'synthetic-rotated-secret-not-a-real-value';

const PINNED_IDS = [
  'mobile/gateway',
  'mobile/gateway-cf-ip-dropped',
  'mobile/gateway-cf-ip-egress',
  'mobile/gateway-forged-rotation',
  'mobile/gateway-no-gateway-secret',
  'mobile/gateway-secret-rotated',
  'mobile/gateway-mixed-case-header',
  'mobile/transform-rule',
  'mobile/direct-forged',
  'mobile/direct-guessed-secret',
  'web/gateway',
  'web/transform-rule',
  'admin-bff/upstream',
  'admin-bff/upstream-secrets-unset',
  'admin-bff/forged-rotation',
  'admin-mcp/binding',
  'admin-mcp/no-binding',
  'postback/gateway',
  'postback/transform-rule',
  'postback/rule-misses-host',
];

const SAVED_ENV = {
  CF_EDGE_SECRET: process.env.CF_EDGE_SECRET,
  CF_EDGE_HEADER: process.env.CF_EDGE_HEADER,
  E2E_DISABLE_RATE_LIMIT: process.env.E2E_DISABLE_RATE_LIMIT,
};

function setEnv(name: keyof typeof SAVED_ENV, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

/** The API's environment for one case: its edge secret, and the edge header name if the case sets one. */
function applyCaseEnv(item: FixtureCase): void {
  setEnv('E2E_DISABLE_RATE_LIMIT', undefined);
  if (item.apiSecret === 'set') setEnv('CF_EDGE_SECRET', fixture.edgeSecret);
  else if (item.apiSecret === 'rotated')
    setEnv('CF_EDGE_SECRET', ROTATED_SECRET);
  else setEnv('CF_EDGE_SECRET', undefined);
  setEnv('CF_EDGE_HEADER', item.edgeHeaderEnv);
}

/** The bucket keys the guard charges, one per request, in order. */
function replay(item: FixtureCase): string[] {
  const keys: string[] = [];
  setSharedRateLimitStore({
    tryConsume: (key) => {
      keys.push(key);
      return { allowed: true, recent: [] };
    },
  });
  const reflector = {
    getAllAndOverride: jest
      .fn()
      .mockReturnValue({ windowMs: 60_000, max: 1000 }),
  } as unknown as Reflector;
  const guard = new RateLimitGuard(reflector);
  for (const request of item.requests) {
    const context = {
      switchToHttp: () => ({
        getRequest: () => ({
          route: { path: item.route },
          socket: { remoteAddress: '10.0.0.1' },
          headers: request.headers,
        }),
        getResponse: () => ({ setHeader: () => undefined }),
      }),
      getHandler: () => function fixtureHandler() {},
      getClass: () => class FixtureController {},
    } as unknown as ExecutionContext;
    expect(guard.canActivate(context)).toBe(true);
  }
  return keys;
}

/** The keys the case promises: one bucket per client, one shared bucket, or one collapsed bucket. */
function expectedKeys(item: FixtureCase): string[] {
  const [first, second] = item.requests;
  switch (item.expect) {
    case 'per-client':
    case 'same-client':
      return [
        `${item.route}::${first.client}`,
        `${item.route}::${second.client}`,
      ];
    case 'shared-unverified':
      return [
        `${item.route}::edge-unverified`,
        `${item.route}::edge-unverified`,
      ];
    case 'collapse':
      return [
        `${item.route}::${item.collapsedTo}`,
        `${item.route}::${item.collapsedTo}`,
      ];
  }
}

/**
 * The clients the expectation needs: a per-client, collapse or shared-unverified case comes from two distinct
 * client IPs, and a same-client case from one (design §2.7). The expected keys are built from the same clients,
 * so without this check a fixture whose requests share an IP would still pass.
 */
function expectDistinctClients(item: FixtureCase): void {
  const [first, second] = item.requests;
  if (item.expect === 'same-client') expect(second.client).toBe(first.client);
  else expect(second.client).not.toBe(first.client);
}

describe('RateLimitGuard replays the edge client-IP fixture', () => {
  beforeEach(() => {
    setEnv('E2E_DISABLE_RATE_LIMIT', undefined);
  });

  afterEach(() => {
    for (const name of Object.keys(SAVED_ENV) as (keyof typeof SAVED_ENV)[])
      setEnv(name, SAVED_ENV[name]);
    setSharedRateLimitStore(undefined);
  });

  it('reads the edge header the guard defaults to, and the twenty pinned ids', () => {
    expect(fixture.schema).toBe('gogocash.edge-client-ip.v1');
    expect(fixture.edgeHeader).toBe('x-edge-auth');
    expect(fixture.cases.map((item) => item.id)).toEqual(PINNED_IDS);
  });

  it.each(fixture.cases.map((item) => [item.id, item] as const))(
    '%s keeps the keys its expectation names',
    (_id, item) => {
      applyCaseEnv(item);
      expectDistinctClients(item);
      const keys = replay(item);
      expect(keys).toEqual(expectedKeys(item));
      if (item.expect === 'per-client') expect(keys[0]).not.toBe(keys[1]);
    },
  );

  it('marks exactly one known divergence: a mixed-case CF_EDGE_HEADER the guard never matches (G19, F9)', () => {
    const marked = fixture.cases
      .filter((item) => item.knownDivergence !== undefined)
      .map((item) => item.id);
    expect(marked).toEqual(['mobile/gateway-mixed-case-header']);
  });
});
