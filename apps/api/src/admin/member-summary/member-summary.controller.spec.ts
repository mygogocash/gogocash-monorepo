import 'reflect-metadata';

import {
  ExecutionContext,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { RATE_LIMIT_KEY, RateLimitGuard } from 'src/auth/rate-limit.guard';
import { WebMcpBudgetGuard } from 'src/auth/webmcp-budget.guard';
import { ADMIN_MCP_READ_KEY, ADMIN_MCP_WRITE_KEY } from '../admin-mcp-write';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { PERMISSIONS_KEY } from '../permissions.decorator';
import { ROLES_KEY } from '../roles.decorator';
import { RolesGuard } from '../roles.guard';
import { MemberSummaryController } from './member-summary.controller';

const GUARDS_METADATA = '__guards__';

/**
 * #5708 S18 slice 3: viewer and up, no permission a custom role could pass
 * on, Admin MCP readable and never writable, the agent budget then 60 a
 * minute, after the class's sign-in and role guards. Without the scope or
 * the access log the route refuses before it reads.
 */
describe('GET /admin/members/:id/summary is a viewer read for the admin agent (#5708)', () => {
  const handler = MemberSummaryController.prototype.getOne;
  const guard = new RolesGuard(new Reflector());
  const run = (user: Record<string, unknown>) =>
    guard.canActivate({
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
      getHandler: () => handler,
      getClass: () => MemberSummaryController,
    } as unknown as ExecutionContext);

  it('runs the sign-in and role guards, then the agent budget, then the rate limit', () => {
    expect(
      Reflect.getMetadata(GUARDS_METADATA, MemberSummaryController),
    ).toEqual([AuthAdminGuard, RolesGuard]);
    expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toEqual([
      WebMcpBudgetGuard,
      RateLimitGuard,
    ]);
    expect(Reflect.getMetadata(RATE_LIMIT_KEY, handler)).toEqual({
      windowMs: 60_000,
      max: 60,
    });
  });

  it('declares viewer and no permission, and is an Admin MCP read', () => {
    expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual(['viewer']);
    expect(Reflect.getMetadata(PERMISSIONS_KEY, handler)).toBeUndefined();
    expect(Reflect.getMetadata(ADMIN_MCP_READ_KEY, handler)).toBe(true);
    expect(Reflect.getMetadata(ADMIN_MCP_WRITE_KEY, handler)).toBeUndefined();
  });

  it.each(['viewer', 'support', 'admin', 'superadmin'])('admits %s', (role) => {
    expect(run({ sub: `${role}-1`, role })).toBe(true);
  });

  it('counts a session with no role as a viewer', () => {
    expect(run({ sub: 'admin-1' })).toBe(true);
  });

  it('refuses a custom role', () => {
    expect(() =>
      run({
        sub: 'custom-1',
        role: 'marketing_ops',
        permissions: ['member:view', 'withdraw:view'],
      }),
    ).toThrow(ForbiddenException);
  });
});

describe('MemberSummaryController.getOne fails closed (#5708)', () => {
  const signedIn = { user: { sub: 'admin-1', username: 'Support One' } };

  function make(options: { scope?: boolean; activity?: boolean } = {}) {
    const getOne = jest.fn();
    const resolveFromRequest = jest.fn();
    const appendRead = jest.fn();
    const controller = new MemberSummaryController(
      { getOne } as never,
      options.scope === false ? undefined : ({ resolveFromRequest } as never),
      options.activity === false ? undefined : ({ appendRead } as never),
    );
    return { controller, getOne, resolveFromRequest, appendRead };
  }

  it('refuses without the country-scope service, before anything is read', async () => {
    const { controller, getOne } = make({ scope: false });

    await expect(
      controller.getOne('id', signedIn as never),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(getOne).not.toHaveBeenCalled();
  });

  it('refuses without the access-log service, before anything is read', async () => {
    const { controller, getOne, resolveFromRequest } = make({
      activity: false,
    });

    await expect(
      controller.getOne('id', signedIn as never),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(resolveFromRequest).not.toHaveBeenCalled();
    expect(getOne).not.toHaveBeenCalled();
  });

  it('refuses a session with no admin identity, before the scope is resolved', async () => {
    const { controller, getOne, resolveFromRequest } = make();

    await expect(
      controller.getOne('id', { user: {} } as never),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(resolveFromRequest).not.toHaveBeenCalled();
    expect(getOne).not.toHaveBeenCalled();
  });
});
