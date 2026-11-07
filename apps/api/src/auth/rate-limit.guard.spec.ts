import 'reflect-metadata';
import { ExecutionContext, HttpException, Logger } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import {
  fakeMongoRateLimitStore,
  laterTickMemoryStore,
} from 'src/test-support/async-rate-limit-stores';
import { RateLimit } from './rate-limit.decorator';
import {
  RATE_LIMIT_KEY,
  RateLimitGuard,
  RateLimitOptions,
  rateLimitClientKey,
} from './rate-limit.guard';
import {
  isThenable,
  type RateLimitHitStore,
  setSharedRateLimitStore,
} from './rate-limit.store';

/**
 * The guard's bucket key is `${routeKey}::${clientKey}` — two independent
 * dimensions, one suite each below:
 *   - WHICH CLIENT owns the budget (`resolveClientKey`, edge-trust)
 *   - WHAT the budget covers (`opts.key` route grouping)
 */

// prod-readiness F10: an attacker who bypasses Cloudflare and hits the origin
// directly can forge CF-Connecting-IP per request to rotate the rate-limit
// bucket. The guard must only trust client-IP headers when the request carries
// the Cloudflare-edge shared secret; otherwise all such traffic is pinned to a
// single bucket so it cannot be spread out.
afterEach(() => {
  setSharedRateLimitStore(undefined);
});

describe('RateLimitGuard edge-trust bucketing', () => {
  const ORIGINAL_SECRET = process.env.CF_EDGE_SECRET;
  const ORIGINAL_ENV = process.env.NODE_ENV;

  afterEach(() => {
    if (ORIGINAL_SECRET === undefined) delete process.env.CF_EDGE_SECRET;
    else process.env.CF_EDGE_SECRET = ORIGINAL_SECRET;
    process.env.NODE_ENV = ORIGINAL_ENV;
    jest.restoreAllMocks();
  });

  const makeGuard = (opts: RateLimitOptions) => {
    const reflector = {
      getAllAndOverride: jest.fn().mockReturnValue(opts),
    } as unknown as Reflector;
    return new RateLimitGuard(reflector);
  };

  const ctxWithHeaders = (headers: Record<string, string>): ExecutionContext =>
    ({
      switchToHttp: () => ({
        getRequest: () => ({
          route: { path: '/admin/login' },
          socket: { remoteAddress: '10.0.0.1' }, // our edge, constant
          headers,
        }),
      }),
      getHandler: () => function adminLogin() {},
      getClass: () => class {},
    }) as unknown as ExecutionContext;

  it('secret unset > preserves header-derived bucketing (backward compatible)', () => {
    delete process.env.CF_EDGE_SECRET;
    process.env.NODE_ENV = 'test';
    const guard = makeGuard({ windowMs: 60_000, max: 1 });

    expect(
      guard.canActivate(ctxWithHeaders({ 'cf-connecting-ip': '1.1.1.1' })),
    ).toBe(true);
    // Different header IP => different bucket => still allowed at max 1.
    expect(
      guard.canActivate(ctxWithHeaders({ 'cf-connecting-ip': '2.2.2.2' })),
    ).toBe(true);
  });

  it('secret set + valid edge header > buckets per real client IP', () => {
    process.env.CF_EDGE_SECRET = 'edge-secret';
    const guard = makeGuard({ windowMs: 60_000, max: 1 });
    const trusted = (ip: string) =>
      ctxWithHeaders({ 'x-edge-auth': 'edge-secret', 'cf-connecting-ip': ip });

    expect(guard.canActivate(trusted('1.1.1.1'))).toBe(true);
    expect(guard.canActivate(trusted('2.2.2.2'))).toBe(true); // distinct real client
    // Same real client a second time trips the max-1 limit.
    expect(() => guard.canActivate(trusted('1.1.1.1'))).toThrow(HttpException);
  });

  it('secret set + forged/absent edge header > all bypass traffic shares one bucket', () => {
    process.env.CF_EDGE_SECRET = 'edge-secret';
    const guard = makeGuard({ windowMs: 60_000, max: 1 });
    // Attacker rotates the forged CF-Connecting-IP but has no valid edge secret.
    const forged = (ip: string) => ctxWithHeaders({ 'cf-connecting-ip': ip });

    expect(guard.canActivate(forged('1.1.1.1'))).toBe(true);
    // Rotating the forged IP does NOT escape the shared "edge-unverified" bucket.
    expect(() => guard.canActivate(forged('9.9.9.9'))).toThrow(HttpException);
  });

  it('secret set + wrong edge secret > treated as unverified (single bucket)', () => {
    process.env.CF_EDGE_SECRET = 'edge-secret';
    const guard = makeGuard({ windowMs: 60_000, max: 1 });
    const wrong = (ip: string) =>
      ctxWithHeaders({ 'x-edge-auth': 'nope', 'cf-connecting-ip': ip });

    expect(wrong('1.1.1.1') && guard.canActivate(wrong('1.1.1.1'))).toBe(true);
    expect(() => guard.canActivate(wrong('2.2.2.2'))).toThrow(HttpException);
  });
});

/**
 * `RateLimitGuard` keys its per-IP bucket on `req.route.path` by default, so
 * two different Express routes always get independent budgets even when
 * `@RateLimit` on each points at the same options object (see
 * gototrack-rate-limit.ts). Finding 4 of the final branch review: the
 * "shared budget" comments on `ACTIVATE_RATE_LIMIT` were false until the
 * guard was taught to prefer an explicit `key` over the route path. This
 * suite pins both: the new shared-key behavior, and that omitting `key`
 * keeps every other `@RateLimit` caller's existing per-route behavior
 * unchanged.
 */
describe('RateLimitGuard explicit-key bucketing', () => {
  // Deliberately env-agnostic: these cases isolate the ROUTE dimension and hold
  // the client constant WITHIN each case, so whichever branch `resolveClientKey`
  // takes (real IP when CF_EDGE_SECRET is unset, the shared 'edge-unverified'
  // bucket when it is set without a valid edge header) the client half of the
  // key is the same string for every call here. Verified by running this suite
  // with CF_EDGE_SECRET both set and unset. Nothing below writes process.env,
  // so no cleanup hook is needed.
  const makeContext = (
    handler: (...args: unknown[]) => unknown,
    routePath: string,
    ip: string,
  ): ExecutionContext =>
    ({
      switchToHttp: () => ({
        getRequest: () => ({
          ip,
          route: { path: routePath },
          headers: {},
        }),
      }),
      getHandler: () => handler,
      getClass: () => class {},
    }) as unknown as ExecutionContext;

  it('given no explicit key > buckets two different route paths independently (default/backward-compatible behavior)', () => {
    const guard = new RateLimitGuard(new Reflector());
    const handler = () => undefined;
    Reflect.defineMetadata(
      RATE_LIMIT_KEY,
      { windowMs: 60_000, max: 1 },
      handler,
    );

    // Same handler function object stands in for "same options, no key" —
    // what matters is that req.route.path differs between the two calls.
    expect(guard.canActivate(makeContext(handler, '/route-a', '1.2.3.4'))).toBe(
      true,
    );
    expect(guard.canActivate(makeContext(handler, '/route-b', '1.2.3.4'))).toBe(
      true,
    );
  });

  it('given an explicit key shared by two options objects > enforces one combined bucket across different route paths', () => {
    const guard = new RateLimitGuard(new Reflector());
    const sharedOptions = {
      windowMs: 60_000,
      max: 2,
      key: 'shared-bucket-under-test',
    };
    const handlerA = () => undefined;
    const handlerB = () => undefined;
    Reflect.defineMetadata(RATE_LIMIT_KEY, sharedOptions, handlerA);
    Reflect.defineMetadata(RATE_LIMIT_KEY, sharedOptions, handlerB);

    // Two hits split across the two distinct route paths still count
    // against the same bucket because both declare the same `key`.
    expect(
      guard.canActivate(makeContext(handlerA, '/route-a', '5.6.7.8')),
    ).toBe(true);
    expect(
      guard.canActivate(makeContext(handlerB, '/route-b', '5.6.7.8')),
    ).toBe(true);

    // Third hit, on either route, exceeds the combined max=2.
    expect(() =>
      guard.canActivate(makeContext(handlerA, '/route-a', '5.6.7.8')),
    ).toThrow(HttpException);
  });

  it('shares an explicit-key budget across guard instances in one Nest application', () => {
    const reflector = new Reflector();
    const guardFromAffiliateModule = new RateLimitGuard(reflector);
    const guardFromInvolveModule = new RateLimitGuard(reflector);
    const options = {
      windowMs: 60_000,
      max: 1,
      key: 'affiliate:tracking-link:cross-module-test',
    };
    const affiliateHandler = () => undefined;
    const involveHandler = () => undefined;
    Reflect.defineMetadata(RATE_LIMIT_KEY, options, affiliateHandler);
    Reflect.defineMetadata(RATE_LIMIT_KEY, options, involveHandler);

    expect(
      guardFromAffiliateModule.canActivate(
        makeContext(affiliateHandler, '/affiliate/tracking-link', '10.1.2.3'),
      ),
    ).toBe(true);
    expect(() =>
      guardFromInvolveModule.canActivate(
        makeContext(involveHandler, '/involve/create-affiliate', '10.1.2.3'),
      ),
    ).toThrow(HttpException);
  });
});

/**
 * `@RateLimit` is plain `SetMetadata`, so it also sits on a controller class.
 * A class-level budget governs each handler that declares no budget of its
 * own, and a handler-level budget overrides it. The guard resolves both with
 * `getAllAndOverride(RATE_LIMIT_KEY, [handler, class])`.
 */
describe('RateLimitGuard class-level bucketing', () => {
  // Env-agnostic like the explicit-key suite above: each case holds the client
  // constant, so the outcome does not depend on CF_EDGE_SECRET.
  const contextFor = (
    controller: abstract new (...args: never[]) => unknown,
    handler: (...args: unknown[]) => unknown,
    ip: string,
  ): ExecutionContext =>
    ({
      switchToHttp: () => ({
        getRequest: () => ({
          ip,
          route: { path: '/class-scoped' },
          headers: {},
        }),
      }),
      getHandler: () => handler,
      getClass: () => controller,
    }) as unknown as ExecutionContext;

  it('given a class-level budget and an undecorated handler > the class budget governs that handler', () => {
    @RateLimit({ windowMs: 60_000, max: 2 })
    class ThrottledController {
      list(): void {}
    }
    const guard = new RateLimitGuard(new Reflector());
    const request = () =>
      contextFor(
        ThrottledController,
        ThrottledController.prototype.list,
        '5.6.7.8',
      );

    expect(guard.canActivate(request())).toBe(true);
    expect(guard.canActivate(request())).toBe(true);
    expect(() => guard.canActivate(request())).toThrow(HttpException);
  });

  it('given a handler-level budget under a class-level one > the handler budget governs, not the class budget', () => {
    @RateLimit({ windowMs: 60_000, max: 2 })
    class OverriddenController {
      @RateLimit({ windowMs: 60_000, max: 5 })
      list(): void {}
    }
    const guard = new RateLimitGuard(new Reflector());
    const request = () =>
      contextFor(
        OverriddenController,
        OverriddenController.prototype.list,
        '5.6.7.8',
      );

    // The class budget (max 2) would refuse request 3; the handler's max 5
    // lets requests 1 to 5 through and refuses request 6.
    for (let hit = 0; hit < 5; hit += 1) {
      expect(guard.canActivate(request())).toBe(true);
    }
    expect(() => guard.canActivate(request())).toThrow(HttpException);
  });
});

describe('RateLimitGuard authenticated-principal bucketing', () => {
  const originalSecret = process.env.CF_EDGE_SECRET;

  afterEach(() => {
    if (originalSecret === undefined) delete process.env.CF_EDGE_SECRET;
    else process.env.CF_EDGE_SECRET = originalSecret;
    jest.restoreAllMocks();
  });

  const makeContext = (userId?: string): ExecutionContext =>
    ({
      switchToHttp: () => ({
        getRequest: () => ({
          route: { path: '/involve/create-affiliate' },
          headers: {},
          socket: { remoteAddress: '10.0.0.1' },
          user: userId ? { sub: userId } : undefined,
        }),
      }),
      getHandler: () => function createAffiliate() {},
      getClass: () => class {},
    }) as unknown as ExecutionContext;

  it('separates authenticated members behind the same unverified edge client', () => {
    process.env.CF_EDGE_SECRET = 'edge-secret';
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const guard = new RateLimitGuard({
      getAllAndOverride: jest.fn().mockReturnValue({
        windowMs: 60_000,
        max: 1,
        authenticatedPrincipal: { maxPerClient: 3 },
      }),
    } as unknown as Reflector);

    expect(guard.canActivate(makeContext('user-a'))).toBe(true);
    expect(guard.canActivate(makeContext('user-b'))).toBe(true);
    expect(() => guard.canActivate(makeContext('user-a'))).toThrow(
      HttpException,
    );
    expect(JSON.stringify(warn.mock.calls)).not.toContain('user-a');
  });

  it('retains a bounded client ceiling across authenticated principals', () => {
    process.env.CF_EDGE_SECRET = 'edge-secret';
    const guard = new RateLimitGuard({
      getAllAndOverride: jest.fn().mockReturnValue({
        windowMs: 60_000,
        max: 2,
        authenticatedPrincipal: { maxPerClient: 2 },
      }),
    } as unknown as Reflector);

    expect(guard.canActivate(makeContext('user-a'))).toBe(true);
    expect(guard.canActivate(makeContext('user-b'))).toBe(true);
    expect(() => guard.canActivate(makeContext('user-c'))).toThrow(
      HttpException,
    );
  });

  it('fails safe to the client bucket when the authenticated principal is absent', () => {
    process.env.CF_EDGE_SECRET = 'edge-secret';
    const guard = new RateLimitGuard({
      getAllAndOverride: jest.fn().mockReturnValue({
        windowMs: 60_000,
        max: 1,
        authenticatedPrincipal: { maxPerClient: 10 },
      }),
    } as unknown as Reflector);

    expect(guard.canActivate(makeContext())).toBe(true);
    expect(() => guard.canActivate(makeContext())).toThrow(HttpException);
  });

  it('returns a stable code and bounded retry metadata on 429', () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-07-28T00:00:00Z'));
    const guard = new RateLimitGuard({
      getAllAndOverride: jest
        .fn()
        .mockReturnValue({ windowMs: 60_000, max: 1 }),
    } as unknown as Reflector);

    expect(guard.canActivate(makeContext())).toBe(true);
    try {
      guard.canActivate(makeContext());
      throw new Error('expected limiter to reject');
    } catch (error) {
      expect(error).toBeInstanceOf(HttpException);
      expect((error as HttpException).getResponse()).toMatchObject({
        code: 'RATE_LIMITED',
        retry_after_seconds: 60,
      });
    } finally {
      jest.useRealTimers();
    }
  });

  // #1243: the 429 must say WHICH bucket rejected, or a shared-budget defect
  // (all members collapsed into one bucket) is indistinguishable from a genuine
  // per-member cap. These pin each bucket kind onto the response body + header.
  const responseSpy = () => {
    const setHeader = jest.fn();
    return {
      spy: setHeader,
      ctx: (userId?: string): ExecutionContext =>
        ({
          switchToHttp: () => ({
            getRequest: () => ({
              route: { path: '/involve/create-affiliate' },
              headers: {},
              socket: { remoteAddress: '10.0.0.1' },
              user: userId ? { sub: userId } : undefined,
            }),
            getResponse: () => ({ setHeader }),
          }),
          getHandler: () => function createAffiliate() {},
          getClass: () => class {},
        }) as unknown as ExecutionContext,
    };
  };

  it('names the principal bucket when a member trips their own per-member cap', () => {
    const { spy, ctx } = responseSpy();
    const guard = new RateLimitGuard({
      getAllAndOverride: jest.fn().mockReturnValue({
        windowMs: 60_000,
        max: 1,
        authenticatedPrincipal: { maxPerClient: 100 },
      }),
    } as unknown as Reflector);

    expect(guard.canActivate(ctx('member-a'))).toBe(true);
    try {
      guard.canActivate(ctx('member-a'));
      throw new Error('expected limiter to reject');
    } catch (error) {
      expect((error as HttpException).getResponse()).toMatchObject({
        code: 'RATE_LIMITED',
        bucket: 'principal',
      });
    }
    expect(spy).toHaveBeenCalledWith('Retry-After', expect.any(Number));
  });

  it('does not consume the client ceiling when the principal budget rejects', () => {
    process.env.CF_EDGE_SECRET = 'edge-secret';
    const guard = new RateLimitGuard({
      getAllAndOverride: jest.fn().mockReturnValue({
        windowMs: 60_000,
        max: 1,
        authenticatedPrincipal: { maxPerClient: 2 },
      }),
    } as unknown as Reflector);

    expect(guard.canActivate(makeContext('user-a'))).toBe(true);
    expect(() => guard.canActivate(makeContext('user-a'))).toThrow(
      HttpException,
    );
    // Principal reject must not have incremented the client ceiling, or
    // user-b's first call would already sit at client=2 and trip maxPerClient.
    expect(guard.canActivate(makeContext('user-b'))).toBe(true);
  });

  it('names client-fallback when the principal is absent so all members share one bucket', () => {
    process.env.CF_EDGE_SECRET = 'edge-secret';
    const { ctx } = responseSpy();
    const guard = new RateLimitGuard({
      getAllAndOverride: jest.fn().mockReturnValue({
        windowMs: 60_000,
        max: 1,
        authenticatedPrincipal: { maxPerClient: 100 },
      }),
    } as unknown as Reflector);

    // No `user.sub` and CF_EDGE_SECRET set without a valid edge header: the
    // shared-budget failure mode. The name must call it out.
    expect(guard.canActivate(ctx())).toBe(true);
    try {
      guard.canActivate(ctx());
      throw new Error('expected limiter to reject');
    } catch (error) {
      expect((error as HttpException).getResponse()).toMatchObject({
        code: 'RATE_LIMITED',
        bucket: 'client-fallback:edge-unverified',
      });
    }
  });
});

/**
 * FE-1: the admin panel calls POST /admin/login from its own server over
 * Railway's private network, so the request never carries the Cloudflare edge
 * secret and every admin used to land in the one `edge-unverified` bucket. A
 * script sending five bad logins a minute (to the admin's public Railway
 * origin, or straight at the API origin) locked every operator out.
 *
 * The admin server now proves itself with ADMIN_FORWARDER_SECRET and forwards
 * the client IP Railway observed. Only that secret makes the forwarded IP
 * trustworthy; everything else keeps the existing edge rules, fail-closed.
 */
describe('RateLimitGuard trusted admin forwarder', () => {
  const ORIGINAL = {
    edge: process.env.CF_EDGE_SECRET,
    forwarder: process.env.ADMIN_FORWARDER_SECRET,
  };

  beforeEach(() => {
    process.env.CF_EDGE_SECRET = 'edge-secret';
    process.env.ADMIN_FORWARDER_SECRET = 'forwarder-secret';
  });

  afterEach(() => {
    if (ORIGINAL.edge === undefined) delete process.env.CF_EDGE_SECRET;
    else process.env.CF_EDGE_SECRET = ORIGINAL.edge;
    if (ORIGINAL.forwarder === undefined) {
      delete process.env.ADMIN_FORWARDER_SECRET;
    } else {
      process.env.ADMIN_FORWARDER_SECRET = ORIGINAL.forwarder;
    }
    jest.restoreAllMocks();
  });

  const guardWith = (opts: RateLimitOptions) =>
    new RateLimitGuard({
      getAllAndOverride: jest.fn().mockReturnValue(opts),
    } as unknown as Reflector);

  const ctx = (
    headers: Record<string, string>,
    body?: unknown,
  ): ExecutionContext =>
    ({
      switchToHttp: () => ({
        getRequest: () => ({
          route: { path: '/admin/login' },
          socket: { remoteAddress: '10.0.0.1' },
          headers,
          body,
        }),
        getResponse: () => ({ setHeader: jest.fn() }),
      }),
      getHandler: () => function login() {},
      getClass: () => class {},
    }) as unknown as ExecutionContext;

  const forwarded = (ip: string, body?: unknown) =>
    ctx(
      { 'x-admin-forwarder': 'forwarder-secret', 'x-admin-client-ip': ip },
      body,
    );
  const direct = (ip: string, body?: unknown) =>
    ctx({ 'cf-connecting-ip': ip }, body);

  const rejectionOf = (run: () => unknown): Record<string, unknown> => {
    try {
      run();
    } catch (error) {
      expect(error).toBeInstanceOf(HttpException);
      return (error as HttpException).getResponse() as Record<string, unknown>;
    }
    throw new Error('expected the limiter to reject');
  };

  it('buckets per forwarded client IP when the forwarder secret matches', () => {
    const guard = guardWith({ windowMs: 60_000, max: 1 });

    expect(guard.canActivate(forwarded('203.0.113.7'))).toBe(true);
    expect(guard.canActivate(forwarded('198.51.100.9'))).toBe(true);
    expect(() => guard.canActivate(forwarded('203.0.113.7'))).toThrow(
      HttpException,
    );
  });

  it('a direct-origin flood cannot exhaust the budget of forwarded clients', () => {
    const guard = guardWith({ windowMs: 60_000, max: 1 });

    expect(guard.canActivate(direct('6.6.6.6'))).toBe(true);
    expect(() => guard.canActivate(direct('7.7.7.7'))).toThrow(HttpException);
    // The flood filled `edge-unverified`; the admin's own traffic is elsewhere.
    expect(guard.canActivate(forwarded('203.0.113.7'))).toBe(true);
  });

  it('a wrong forwarder secret gets no trust: rotating the client IP stays in one bucket', () => {
    const guard = guardWith({ windowMs: 60_000, max: 1 });
    const wrong = (ip: string) =>
      ctx({ 'x-admin-forwarder': 'guess', 'x-admin-client-ip': ip });

    expect(guard.canActivate(wrong('1.1.1.1'))).toBe(true);
    const response = rejectionOf(() => guard.canActivate(wrong('2.2.2.2')));
    expect(response.bucket).toBe('client:edge-unverified');
  });

  it('ignores forwarder headers entirely when ADMIN_FORWARDER_SECRET is unset', () => {
    delete process.env.ADMIN_FORWARDER_SECRET;
    const guard = guardWith({ windowMs: 60_000, max: 1 });
    const unconfigured = (ip: string) =>
      ctx({ 'x-admin-forwarder': '', 'x-admin-client-ip': ip });

    expect(guard.canActivate(unconfigured('1.1.1.1'))).toBe(true);
    expect(() => guard.canActivate(unconfigured('2.2.2.2'))).toThrow(
      HttpException,
    );
  });

  it('pins a verified forwarder with no usable client IP to one shared bucket, apart from edge-unverified', () => {
    const guard = guardWith({ windowMs: 60_000, max: 1 });
    const noIp = (value?: string) =>
      ctx({
        'x-admin-forwarder': 'forwarder-secret',
        ...(value === undefined ? {} : { 'x-admin-client-ip': value }),
      });

    expect(guard.canActivate(direct('6.6.6.6'))).toBe(true);
    expect(guard.canActivate(noIp())).toBe(true);
    // Garbage in the IP header cannot mint a fresh bucket either.
    const response = rejectionOf(() => guard.canActivate(noIp('not-an-ip')));
    expect(response.bucket).toBe('client:forwarded-unknown');
  });

  it('groups forwarded IPv6 clients by /64 so one allocation cannot mint endless buckets', () => {
    const guard = guardWith({ windowMs: 60_000, max: 1 });

    expect(guard.canActivate(forwarded('2001:db8:abcd:12:1::1'))).toBe(true);
    expect(() =>
      guard.canActivate(forwarded('2001:0DB8:abcd:0012:ffff:0:0:2')),
    ).toThrow(HttpException);
    expect(guard.canActivate(forwarded('2001:db8:abcd:13::1'))).toBe(true);
  });

  it('exports the same client identity for the login backoff to key on', () => {
    expect(
      rateLimitClientKey({
        headers: {
          'x-admin-forwarder': 'forwarder-secret',
          'x-admin-client-ip': '203.0.113.7',
        },
      }),
    ).toBe('fwd:203.0.113.7');
    expect(
      rateLimitClientKey({
        headers: {
          'x-admin-forwarder': 'forwarder-secret',
          'x-admin-client-ip': '::ffff:203.0.113.7',
        },
      }),
    ).toBe('fwd:203.0.113.7');
    expect(
      rateLimitClientKey({
        headers: {
          'x-admin-forwarder': 'forwarder-secret',
          'x-admin-client-ip': '2001:db8::1',
        },
      }),
    ).toBe('fwd:2001:db8:0:0::/64');
    expect(
      rateLimitClientKey({ headers: { 'cf-connecting-ip': '1.1.1.1' } }),
    ).toBe('edge-unverified');
    expect(rateLimitClientKey(undefined)).toBe('edge-unverified');
  });

  describe('login subject (normalized email + client)', () => {
    const LOGIN = {
      windowMs: 60_000,
      max: 2,
      bodySubject: { field: 'email', maxPerClient: 4 },
    } satisfies RateLimitOptions;

    it('a flood from one client cannot lock a different client out of the same account', () => {
      const guard = guardWith(LOGIN);
      const victim = { email: 'owner@gogocash.co', password: 'x' };

      expect(guard.canActivate(forwarded('6.6.6.6', victim))).toBe(true);
      expect(guard.canActivate(forwarded('6.6.6.6', victim))).toBe(true);
      expect(() => guard.canActivate(forwarded('6.6.6.6', victim))).toThrow(
        HttpException,
      );

      expect(guard.canActivate(forwarded('203.0.113.7', victim))).toBe(true);
    });

    it('a flood of random emails from one client cannot lock out another client', () => {
      const guard = guardWith(LOGIN);

      for (let i = 0; i < 4; i += 1) {
        expect(
          guard.canActivate(forwarded('6.6.6.6', { email: `x${i}@spam.io` })),
        ).toBe(true);
      }
      const response = rejectionOf(() =>
        guard.canActivate(forwarded('6.6.6.6', { email: 'x9@spam.io' })),
      );
      expect(response.bucket).toBe('client');

      expect(
        guard.canActivate(
          forwarded('203.0.113.7', { email: 'owner@gogocash.co' }),
        ),
      ).toBe(true);
    });

    it('normalizes the email so case and whitespace cannot mint new buckets', () => {
      const guard = guardWith(LOGIN);

      expect(
        guard.canActivate(forwarded('6.6.6.6', { email: 'Owner@GoGoCash.co' })),
      ).toBe(true);
      expect(
        guard.canActivate(
          forwarded('6.6.6.6', { email: '  owner@gogocash.co ' }),
        ),
      ).toBe(true);
      const response = rejectionOf(() =>
        guard.canActivate(forwarded('6.6.6.6', { email: 'OWNER@gogocash.co' })),
      );
      expect(response.bucket).toBe('subject');
    });

    it('never writes the email into the rate-limit log line', () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      const guard = guardWith(LOGIN);
      const body = { email: 'owner@gogocash.co' };

      guard.canActivate(forwarded('6.6.6.6', body));
      guard.canActivate(forwarded('6.6.6.6', body));
      expect(() => guard.canActivate(forwarded('6.6.6.6', body))).toThrow(
        HttpException,
      );
      expect(warn).toHaveBeenCalled();
      expect(JSON.stringify(warn.mock.calls)).not.toContain('owner@');
    });

    it('falls back to the plain client bucket when the body has no usable email', () => {
      const guard = guardWith(LOGIN);

      expect(guard.canActivate(forwarded('6.6.6.6', { email: 42 }))).toBe(true);
      expect(guard.canActivate(forwarded('6.6.6.6', {}))).toBe(true);
      expect(() => guard.canActivate(forwarded('6.6.6.6'))).toThrow(
        HttpException,
      );
    });

    it('names the shared client on a subject 429 from unverified edge traffic', () => {
      const guard = guardWith(LOGIN);
      const body = { email: 'owner@gogocash.co' };

      expect(guard.canActivate(direct('9.9.9.1', body))).toBe(true);
      expect(guard.canActivate(direct('9.9.9.2', body))).toBe(true);
      const response = rejectionOf(() =>
        guard.canActivate(direct('9.9.9.3', body)),
      );
      expect(response.bucket).toBe('subject:edge-unverified');
    });

    it('keeps unverified edge traffic fail-closed: rotating emails still hits one shared ceiling', () => {
      const guard = guardWith(LOGIN);

      for (let i = 0; i < 4; i += 1) {
        expect(
          guard.canActivate(direct(`9.9.9.${i}`, { email: `x${i}@spam.io` })),
        ).toBe(true);
      }
      const response = rejectionOf(() =>
        guard.canActivate(direct('9.9.9.99', { email: 'owner@gogocash.co' })),
      );
      expect(response.bucket).toBe('client:edge-unverified');
    });
  });
});

/**
 * #5706 review r1 M1, the same hole next door: production's Mongo store
 * answers with a Promise, so RateLimitGuard's async branches are the ones
 * that refuse in production: one bucket, and a principal or login-subject
 * bucket followed by the client ceiling. Every case above meets the
 * in-memory store, which answers at once, and `rate-limit.store.spec.ts`
 * runs one bucket only.
 */
describe.each<[string, () => RateLimitHitStore]>([
  ['the in-memory budget answered on a later tick', laterTickMemoryStore],
  [
    'the production MongoRateLimitHitStore over a fake collection',
    fakeMongoRateLimitStore,
  ],
])('RateLimitGuard on an async store: %s', (_name, makeStore) => {
  const ORIGINAL = {
    edge: process.env.CF_EDGE_SECRET,
    e2e: process.env.E2E_DISABLE_RATE_LIMIT,
  };

  beforeEach(() => {
    process.env.CF_EDGE_SECRET = 'edge-secret';
    delete process.env.E2E_DISABLE_RATE_LIMIT;
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    setSharedRateLimitStore(makeStore());
  });

  afterEach(() => {
    if (ORIGINAL.edge === undefined) delete process.env.CF_EDGE_SECRET;
    else process.env.CF_EDGE_SECRET = ORIGINAL.edge;
    if (ORIGINAL.e2e === undefined) delete process.env.E2E_DISABLE_RATE_LIMIT;
    else process.env.E2E_DISABLE_RATE_LIMIT = ORIGINAL.e2e;
    jest.restoreAllMocks();
  });

  const guardWith = (opts: RateLimitOptions) =>
    new RateLimitGuard({
      getAllAndOverride: jest.fn().mockReturnValue(opts),
    } as unknown as Reflector);

  const ctx = (userId?: string, body?: unknown): ExecutionContext =>
    ({
      switchToHttp: () => ({
        getRequest: () => ({
          route: { path: '/involve/create-affiliate' },
          headers: {},
          socket: { remoteAddress: '10.0.0.1' },
          user: userId ? { sub: userId } : undefined,
          body,
        }),
        getResponse: () => ({ setHeader: jest.fn() }),
      }),
      getHandler: () => function createAffiliate() {},
      getClass: () => class {},
    }) as unknown as ExecutionContext;

  const allowed = async (answer: boolean | Promise<boolean>) => {
    expect(isThenable(answer)).toBe(true);
    await expect(answer).resolves.toBe(true);
  };

  const bucketOf = async (
    answer: boolean | Promise<boolean>,
  ): Promise<unknown> => {
    try {
      await answer;
    } catch (error) {
      expect(error).toBeInstanceOf(HttpException);
      expect((error as HttpException).getStatus()).toBe(429);
      return ((error as HttpException).getResponse() as { bucket?: unknown })
        .bucket;
    }
    throw new Error('expected the limiter to reject');
  };

  it('refuses past a plain client budget', async () => {
    const guard = guardWith({ windowMs: 60_000, max: 2 });

    await allowed(guard.canActivate(ctx()));
    await allowed(guard.canActivate(ctx()));
    expect(await bucketOf(guard.canActivate(ctx()))).toBe(
      'client:edge-unverified',
    );
  });

  it("refuses a member past their own budget, and leaves another member's alone", async () => {
    const guard = guardWith({
      windowMs: 60_000,
      max: 1,
      authenticatedPrincipal: { maxPerClient: 10 },
    });

    await allowed(guard.canActivate(ctx('user-a')));
    expect(await bucketOf(guard.canActivate(ctx('user-a')))).toBe('principal');
    await allowed(guard.canActivate(ctx('user-b')));
  });

  it('refuses past the client ceiling across members: the second bucket refuses too', async () => {
    const guard = guardWith({
      windowMs: 60_000,
      max: 5,
      authenticatedPrincipal: { maxPerClient: 2 },
    });

    await allowed(guard.canActivate(ctx('user-a')));
    await allowed(guard.canActivate(ctx('user-b')));
    expect(await bucketOf(guard.canActivate(ctx('user-c')))).toBe(
      'client:edge-unverified',
    );
  });

  it('does not spend the client ceiling when the principal budget refuses', async () => {
    const guard = guardWith({
      windowMs: 60_000,
      max: 1,
      authenticatedPrincipal: { maxPerClient: 2 },
    });

    await allowed(guard.canActivate(ctx('user-a')));
    expect(await bucketOf(guard.canActivate(ctx('user-a')))).toBe('principal');
    await allowed(guard.canActivate(ctx('user-b')));
  });

  it('refuses one email past its subject budget, and a flood of emails at the client ceiling', async () => {
    const guard = guardWith({
      windowMs: 60_000,
      max: 2,
      bodySubject: { field: 'email', maxPerClient: 4 },
    });
    const owner = { email: 'owner@gogocash.co' };

    await allowed(guard.canActivate(ctx(undefined, owner)));
    await allowed(guard.canActivate(ctx(undefined, owner)));
    expect(await bucketOf(guard.canActivate(ctx(undefined, owner)))).toBe(
      'subject:edge-unverified',
    );

    await allowed(guard.canActivate(ctx(undefined, { email: 'x1@spam.io' })));
    await allowed(guard.canActivate(ctx(undefined, { email: 'x2@spam.io' })));
    expect(
      await bucketOf(
        guard.canActivate(ctx(undefined, { email: 'x3@spam.io' })),
      ),
    ).toBe('client:edge-unverified');
  });
});
