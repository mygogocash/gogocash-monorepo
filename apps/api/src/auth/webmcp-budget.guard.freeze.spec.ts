import 'reflect-metadata';
import { ExecutionContext, HttpException, Logger } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { ADMIN_AGENT_HEADER } from '@gogocash/contracts';

import { MAINTENANCE_WRITES_FROZEN_ENV } from 'src/common/maintenance-gate';
import {
  setSharedRateLimitStore,
  type RateLimitHitStore,
} from './rate-limit.store';
import { WebMcpBudgetGuard } from './webmcp-budget.guard';

/**
 * #6406 decision 3A. While the write freeze is on, the browser agent's budget
 * guard does not touch the counter store for GET or HEAD. With the switch off
 * it counts exactly as before.
 */
describe('WebMcpBudgetGuard while the write freeze is on', () => {
  const saved = process.env[MAINTENANCE_WRITES_FROZEN_ENV];
  const tryConsume = jest.fn();
  const store: RateLimitHitStore = { tryConsume };
  const guard = () => new WebMcpBudgetGuard({} as Reflector);

  const ctx = (method?: string): ExecutionContext =>
    ({
      switchToHttp: () => ({
        getRequest: () => ({
          ...(method === undefined ? {} : { method }),
          route: { path: '/admin/missing-orders' },
          headers: { [ADMIN_AGENT_HEADER]: 'webmcp' },
          user: { sub: 'admin-1', role: 'viewer' },
        }),
        getResponse: () => ({ setHeader: jest.fn() }),
      }),
      getHandler: () => function findAll() {},
      getClass: () => class MissingOrdersController {},
    }) as unknown as ExecutionContext;

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    tryConsume.mockReset();
    tryConsume.mockReturnValue({ allowed: true, recent: [] });
    setSharedRateLimitStore(store);
    delete process.env[MAINTENANCE_WRITES_FROZEN_ENV];
  });
  afterEach(() => {
    jest.restoreAllMocks();
    setSharedRateLimitStore(undefined);
    if (saved === undefined) delete process.env[MAINTENANCE_WRITES_FROZEN_ENV];
    else process.env[MAINTENANCE_WRITES_FROZEN_ENV] = saved;
  });

  describe('switch on', () => {
    beforeEach(() => {
      process.env[MAINTENANCE_WRITES_FROZEN_ENV] = '1';
    });

    it.each(['GET', 'HEAD', 'get', 'head'])(
      'lets an agent %s through without touching the counter store',
      (method) => {
        expect(guard().canActivate(ctx(method))).toBe(true);
        expect(tryConsume).not.toHaveBeenCalled();
      },
    );

    it('lets an agent read through even when the budget is spent', () => {
      tryConsume.mockReturnValue({ allowed: false, recent: [Date.now()] });
      expect(guard().canActivate(ctx('GET'))).toBe(true);
      expect(tryConsume).not.toHaveBeenCalled();
    });

    it.each(['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', undefined])(
      'still counts an agent %s (writes are refused earlier, by the gate)',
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

      it('counts an agent GET and HEAD as today', () => {
        expect(guard().canActivate(ctx('GET'))).toBe(true);
        expect(guard().canActivate(ctx('HEAD'))).toBe(true);
        expect(tryConsume).toHaveBeenCalledTimes(2);
        expect(tryConsume).toHaveBeenCalledWith(
          expect.stringContaining('webmcp::/admin/missing-orders::'),
          expect.any(Number),
          60_000,
          expect.any(Number),
        );
      });

      it('still refuses an agent read over budget', () => {
        tryConsume.mockReturnValue({ allowed: false, recent: [Date.now()] });
        expect(() => guard().canActivate(ctx('GET'))).toThrow(HttpException);
      });
    },
  );

  it('never counts a page read, frozen or not', () => {
    process.env[MAINTENANCE_WRITES_FROZEN_ENV] = '1';
    const page = {
      switchToHttp: () => ({
        getRequest: () => ({ method: 'GET', headers: {}, user: { sub: 'a' } }),
      }),
      getHandler: () => function findAll() {},
      getClass: () => class X {},
    } as unknown as ExecutionContext;
    expect(guard().canActivate(page)).toBe(true);
    expect(tryConsume).not.toHaveBeenCalled();
  });
});
