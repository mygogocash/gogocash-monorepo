import 'reflect-metadata';
import { ExecutionContext, HttpException } from '@nestjs/common';
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';

import { TrackingLinksController } from '../admin/tracking-links/tracking-links.controller';
import { UniversalSearchController } from '../admin/universal-search/universal-search.controller';
import { CommissionsXtraSyncController } from '../involve-xtra/commissions-xtra-sync.controller';
import { TasksController } from '../tasks/tasks.controller';
import { RateLimitGuard } from './rate-limit.guard';
import { setSharedRateLimitStore } from './rate-limit.store';

/**
 * These controllers declare `@RateLimit` once at class level. Until the guard
 * read class metadata, every one of their routes silently got the 20/min
 * default instead. Each case drives the real guard against the real controller
 * class and handlers, so it pins the budget a request actually gets.
 */

type Controller = abstract new (...args: never[]) => unknown;
type Handler = (...args: unknown[]) => unknown;

afterEach(() => {
  setSharedRateLimitStore(undefined);
});

const joinPath = (...parts: unknown[]): string =>
  `/${parts
    .map((part) => String((Array.isArray(part) ? part[0] : part) ?? ''))
    .map((part) => part.replace(/^\/+|\/+$/g, ''))
    .filter(Boolean)
    .join('/')}`;

const routesOf = (controller: Controller) => {
  const proto = controller.prototype as Record<string, Handler>;
  return Object.getOwnPropertyNames(proto)
    .filter((name) => name !== 'constructor')
    .filter(
      (name) =>
        typeof proto[name] === 'function' &&
        Reflect.getMetadata(METHOD_METADATA, proto[name]) !== undefined,
    )
    .map((name) => ({
      name,
      handler: proto[name],
      path: joinPath(
        Reflect.getMetadata(PATH_METADATA, controller),
        Reflect.getMetadata(PATH_METADATA, proto[name]),
      ),
    }));
};

const contextFor = (
  controller: Controller,
  route: { handler: Handler; path: string },
): ExecutionContext =>
  ({
    switchToHttp: () => ({
      getRequest: () => ({
        ip: '198.51.100.20',
        route: { path: route.path },
        headers: {},
      }),
    }),
    getHandler: () => route.handler,
    getClass: () => controller,
  }) as unknown as ExecutionContext;

const allowedBeforeReject = (
  guard: RateLimitGuard,
  context: ExecutionContext,
  ceiling = 200,
): number => {
  for (let hit = 0; hit < ceiling; hit += 1) {
    try {
      guard.canActivate(context);
    } catch (error) {
      expect(error).toBeInstanceOf(HttpException);
      expect((error as HttpException).getStatus()).toBe(429);
      return hit;
    }
  }
  throw new Error(`limiter never rejected within ${ceiling} hits`);
};

/** Budget per route per client in one window, keyed `METHOD /path`. */
const effectiveBudgets = (controller: Controller): Record<string, number> => {
  // One guard for the whole controller, so a shared controller-wide bucket
  // would show up as later routes getting fewer hits than earlier ones.
  const guard = new RateLimitGuard(new Reflector());
  const routes = routesOf(controller);
  expect(routes.length).toBeGreaterThan(0);
  return Object.fromEntries(
    routes.map((route) => [
      route.path,
      allowedBeforeReject(guard, contextFor(controller, route)),
    ]),
  );
};

describe('class-level @RateLimit effective budgets', () => {
  it.each([
    // Superadmin break-glass jobs that mutate conversions and points.
    { controller: TasksController, max: 10 },
    // Superadmin Involve Xtra catalogue syncs.
    { controller: CommissionsXtraSyncController, max: 10 },
    // Read-only admin lookups.
    { controller: UniversalSearchController, max: 60 },
    { controller: TrackingLinksController, max: 60 },
  ])(
    '$controller.name gives every route $max requests per minute per client',
    ({ controller, max }) => {
      expect(Reflect.getMetadata(GUARDS_METADATA, controller)).toContain(
        RateLimitGuard,
      );
      const budgets = effectiveBudgets(controller);
      expect(budgets).toEqual(
        Object.fromEntries(Object.keys(budgets).map((path) => [path, max])),
      );
    },
  );
});
