import 'reflect-metadata';
import type { Type } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { TrackingLinksController } from '../admin/tracking-links/tracking-links.controller';
import { CommissionsXtraSyncController } from '../involve-xtra/commissions-xtra-sync.controller';
import { TasksController } from '../tasks/tasks.controller';
import { RATE_LIMIT_KEY, RateLimitOptions } from './rate-limit.guard';

/**
 * Pins the class-level `@RateLimit` budgets of the controllers that declare
 * one. Each handler's budget comes from the lookup RateLimitGuard runs,
 * `getAllAndOverride(RATE_LIMIT_KEY, [handler, class])`, so a changed budget,
 * or a handler that gains its own override, fails here.
 */
const budgetFor = (
  controller: Type<unknown>,
  handler: (...args: unknown[]) => unknown,
): RateLimitOptions | undefined =>
  new Reflector().getAllAndOverride<RateLimitOptions>(RATE_LIMIT_KEY, [
    handler,
    controller,
  ]);

const routeHandlersOf = (
  controller: Type<unknown>,
): Array<(...args: unknown[]) => unknown> =>
  Object.getOwnPropertyNames(controller.prototype)
    .filter((name) => name !== 'constructor')
    .map((name) => controller.prototype[name])
    .filter(
      (member): member is (...args: unknown[]) => unknown =>
        typeof member === 'function',
    );

const expectClassBudget = (
  controller: Type<unknown>,
  budget: RateLimitOptions,
): void => {
  const handlers = routeHandlersOf(controller);
  expect(handlers.length).toBeGreaterThan(0);
  for (const handler of handlers) {
    expect(budgetFor(controller, handler)).toEqual(budget);
  }
};

describe('controller class-level rate-limit budgets', () => {
  it('TasksController runs every handler at 10 requests per 60_000 ms', () => {
    expectClassBudget(TasksController, { windowMs: 60_000, max: 10 });
  });

  it('CommissionsXtraSyncController runs every handler at 10 requests per 60_000 ms', () => {
    expectClassBudget(CommissionsXtraSyncController, {
      windowMs: 60_000,
      max: 10,
    });
  });

  it('TrackingLinksController runs every handler at 60 requests per 60_000 ms', () => {
    expectClassBudget(TrackingLinksController, { windowMs: 60_000, max: 60 });
  });
});
