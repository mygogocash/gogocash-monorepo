import 'reflect-metadata';
import { ExecutionContext, HttpException, Logger } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import {
  RATE_LIMIT_KEY,
  RateLimitGuard,
  RateLimitOptions,
} from './rate-limit.guard';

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
      get: jest.fn().mockReturnValue(opts),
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
    }) as unknown as ExecutionContext;

  it('separates authenticated members behind the same unverified edge client', () => {
    process.env.CF_EDGE_SECRET = 'edge-secret';
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const guard = new RateLimitGuard({
      get: jest.fn().mockReturnValue({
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
      get: jest.fn().mockReturnValue({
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
      get: jest.fn().mockReturnValue({
        windowMs: 60_000,
        max: 1,
        authenticatedPrincipal: { maxPerClient: 10 },
      }),
    } as unknown as Reflector);

    expect(guard.canActivate(makeContext())).toBe(true);
    expect(() => guard.canActivate(makeContext())).toThrow(HttpException);
  });

  // #1284 — production could not tell whether a member was refused by their own
  // budget or by the shared client ceiling, and the two remedies are opposite
  // (raise the member budget vs fix the edge header). Only the server warn log
  // carried it, so a client-side error-tracking issue was untriageable.
  it('reports which dimension refused: the member budget', () => {
    process.env.CF_EDGE_SECRET = 'edge-secret';
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const guard = new RateLimitGuard({
      get: jest.fn().mockReturnValue({
        windowMs: 60_000,
        max: 1,
        authenticatedPrincipal: { maxPerClient: 50 },
      }),
    } as unknown as Reflector);

    expect(guard.canActivate(makeContext('user-a'))).toBe(true);
    try {
      guard.canActivate(makeContext('user-a'));
      throw new Error('expected limiter to reject');
    } catch (error) {
      expect((error as HttpException).getResponse()).toMatchObject({
        code: 'RATE_LIMITED',
        scope: 'principal',
      });
    }
  });

  it('reports which dimension refused: the shared client ceiling', () => {
    process.env.CF_EDGE_SECRET = 'edge-secret';
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const guard = new RateLimitGuard({
      get: jest.fn().mockReturnValue({
        windowMs: 60_000,
        max: 50,
        authenticatedPrincipal: { maxPerClient: 2 },
      }),
    } as unknown as Reflector);

    // Three DIFFERENT members, none near their own budget of 50: the only thing
    // that can refuse user-c is the ceiling they involuntarily share.
    expect(guard.canActivate(makeContext('user-a'))).toBe(true);
    expect(guard.canActivate(makeContext('user-b'))).toBe(true);
    try {
      guard.canActivate(makeContext('user-c'));
      throw new Error('expected limiter to reject');
    } catch (error) {
      expect((error as HttpException).getResponse()).toMatchObject({
        code: 'RATE_LIMITED',
        scope: 'client',
      });
    }
  });

  // The discriminator must never carry the bucket identity it discriminates on.
  it('keeps the principal hash, client key and counts out of the 429 body', () => {
    process.env.CF_EDGE_SECRET = 'edge-secret';
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const guard = new RateLimitGuard({
      get: jest.fn().mockReturnValue({
        windowMs: 60_000,
        max: 1,
        authenticatedPrincipal: { maxPerClient: 50 },
      }),
    } as unknown as Reflector);

    expect(guard.canActivate(makeContext('user-a'))).toBe(true);
    try {
      guard.canActivate(makeContext('user-a'));
      throw new Error('expected limiter to reject');
    } catch (error) {
      const body = JSON.stringify((error as HttpException).getResponse());
      expect(body).not.toContain('user-a');
      expect(body).not.toContain('10.0.0.1');
      expect(body).not.toContain('edge-unverified');
      expect(body).not.toContain('create-affiliate');
    }
  });

  it('returns a stable code and bounded retry metadata on 429', () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-07-28T00:00:00Z'));
    const guard = new RateLimitGuard({
      get: jest.fn().mockReturnValue({ windowMs: 60_000, max: 1 }),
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
});
