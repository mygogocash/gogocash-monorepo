import 'reflect-metadata';
import { ExecutionContext, HttpException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { MAINTENANCE_WRITES_FROZEN_ENV } from '../common/maintenance-gate';
import { RateLimitGuard } from './rate-limit.guard';
import {
  setSharedRateLimitStore,
  type RateLimitHitStore,
} from './rate-limit.store';

/**
 * #6406 decision 3A. While the write freeze is on, the rate limiter does not
 * count GET or HEAD: the counter is a database write. With the switch off it
 * counts exactly as before.
 */
describe('RateLimitGuard while the write freeze is on', () => {
  const saved = process.env[MAINTENANCE_WRITES_FROZEN_ENV];
  const tryConsume = jest.fn();
  const store: RateLimitHitStore = { tryConsume };

  const guard = () =>
    new RateLimitGuard({
      getAllAndOverride: jest
        .fn()
        .mockReturnValue({ windowMs: 60_000, max: 1 }),
    } as unknown as Reflector);

  const ctx = (method?: string): ExecutionContext =>
    ({
      switchToHttp: () => ({
        getRequest: () => ({
          ...(method === undefined ? {} : { method }),
          route: { path: '/offer' },
          socket: { remoteAddress: '10.0.0.1' },
          headers: {},
        }),
      }),
      getHandler: () => function list() {},
      getClass: () => class {},
    }) as unknown as ExecutionContext;

  beforeEach(() => {
    tryConsume.mockReset();
    tryConsume.mockReturnValue({ allowed: true, recent: [] });
    setSharedRateLimitStore(store);
    delete process.env[MAINTENANCE_WRITES_FROZEN_ENV];
  });
  afterEach(() => {
    setSharedRateLimitStore(undefined);
    if (saved === undefined) delete process.env[MAINTENANCE_WRITES_FROZEN_ENV];
    else process.env[MAINTENANCE_WRITES_FROZEN_ENV] = saved;
  });

  describe('switch on', () => {
    beforeEach(() => {
      process.env[MAINTENANCE_WRITES_FROZEN_ENV] = '1';
    });

    it.each(['GET', 'HEAD', 'get', 'head'])(
      'lets a %s through without reading or writing the counter',
      (method) => {
        expect(guard().canActivate(ctx(method))).toBe(true);
        expect(tryConsume).not.toHaveBeenCalled();
      },
    );

    it('lets a read through even when the budget is spent', () => {
      tryConsume.mockReturnValue({ allowed: false, recent: [Date.now()] });
      expect(guard().canActivate(ctx('GET'))).toBe(true);
      expect(tryConsume).not.toHaveBeenCalled();
    });

    it.each(['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', undefined])(
      'still counts a %s (writes are refused earlier, by the gate)',
      (method) => {
        expect(guard().canActivate(ctx(method))).toBe(true);
        expect(tryConsume).toHaveBeenCalledTimes(1);
      },
    );
  });

  describe.each([undefined, '', '0', 'true', ' 1', '1 '])(
    'switch %p (off)',
    (value) => {
      beforeEach(() => {
        if (value === undefined)
          delete process.env[MAINTENANCE_WRITES_FROZEN_ENV];
        else process.env[MAINTENANCE_WRITES_FROZEN_ENV] = value;
      });

      it('counts a GET and a HEAD as today', () => {
        expect(guard().canActivate(ctx('GET'))).toBe(true);
        expect(guard().canActivate(ctx('HEAD'))).toBe(true);
        expect(tryConsume).toHaveBeenCalledTimes(2);
        expect(tryConsume).toHaveBeenCalledWith(
          expect.stringContaining('/offer::'),
          expect.any(Number),
          60_000,
          1,
        );
      });

      it('still refuses a read over budget', () => {
        tryConsume.mockReturnValue({ allowed: false, recent: [Date.now()] });
        expect(() => guard().canActivate(ctx('GET'))).toThrow(HttpException);
      });
    },
  );
});
