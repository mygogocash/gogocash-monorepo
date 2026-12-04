import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { RolesGuard } from './roles.guard';
import { ROLES_KEY } from './roles.decorator';
import { PERMISSIONS_KEY } from './permissions.decorator';
import type { AdminRoleService } from './roles/admin-role.service';
import { MONEY_APPROVAL_KEY, assertMoneyApprover } from './money-approval';
import { thrownBy } from 'src/test-support/thrown-by';

function makeContext(user?: { role?: string; permissions?: string[] }): any {
  const req = { user };
  return {
    switchToHttp: () => ({ getRequest: () => req }),
    getHandler: () => ({}),
    getClass: () => ({}),
  };
}

function guardRequiring(
  required: string[] | undefined,
  permissions?: string[],
  adminRoles?: AdminRoleService,
): RolesGuard {
  const reflector = {
    getAllAndOverride: jest.fn((key: string) => {
      if (key === ROLES_KEY) return required;
      if (key === PERMISSIONS_KEY) return permissions;
      return undefined;
    }),
  } as unknown as Reflector;
  return new RolesGuard(reflector, adminRoles);
}

describe('RolesGuard', () => {
  it('allows routes without @Roles (opt-in guard)', () => {
    expect(
      guardRequiring(undefined).canActivate(makeContext({ role: 'viewer' })),
    ).toBe(true);
  });

  it('allows when the actual role meets the required minimum', () => {
    expect(
      guardRequiring(['superadmin']).canActivate(
        makeContext({ role: 'superadmin' }),
      ),
    ).toBe(true);
  });

  it('rejects an under-privileged role with leak-free, actionable copy', () => {
    const guard = guardRequiring(['superadmin']);
    expect(() => guard.canActivate(makeContext({ role: 'viewer' }))).toThrow(
      ForbiddenException,
    );
    const refusal = thrownBy(() =>
      guard.canActivate(makeContext({ role: 'viewer' })),
    );
    const msg = (refusal as ForbiddenException).message;
    expect(msg).toBe(
      "You don't have permission for this action. Ask an administrator if you need access.",
    );
    // Internal role names must never reach the client.
    expect(msg).not.toContain('superadmin');
    expect(msg).not.toContain('viewer');
  });

  it('rejects a missing role claim (fails closed to viewer)', () => {
    const guard = guardRequiring(['approver']);
    expect(() => guard.canActivate(makeContext(undefined))).toThrow(
      ForbiddenException,
    );
  });

  it('still rejects a custom role when no @RequirePermission is present', () => {
    const guard = guardRequiring(['approver']);
    expect(() => guard.canActivate(makeContext({ role: 'ops_lead' }))).toThrow(
      ForbiddenException,
    );
  });

  it('allows a custom role when attached permissions satisfy @RequirePermission', () => {
    const guard = guardRequiring(['approver'], ['withdraw:approve']);
    expect(
      guard.canActivate(
        makeContext({
          role: 'ops_lead',
          permissions: ['withdraw:view', 'withdraw:approve'],
        }),
      ),
    ).toBe(true);
  });

  it('does not treat an empty attached permissions list as authoritative', async () => {
    const adminRoles = {
      permissionsForRole: jest
        .fn()
        .mockResolvedValue(['withdraw:view', 'withdraw:approve']),
    } as unknown as AdminRoleService;
    const guard = guardRequiring(
      ['approver'],
      ['withdraw:approve'],
      adminRoles,
    );

    await expect(
      guard.canActivate(makeContext({ role: 'ops_lead', permissions: [] })),
    ).resolves.toBe(true);
    expect(adminRoles.permissionsForRole).toHaveBeenCalledWith('ops_lead');
  });

  it('looks up AdminRoleService for a custom role when permissions are not attached', async () => {
    const adminRoles = {
      permissionsForRole: jest.fn().mockResolvedValue(['withdraw:approve']),
    } as unknown as AdminRoleService;
    const guard = guardRequiring(
      ['approver'],
      ['withdraw:approve'],
      adminRoles,
    );

    await expect(
      guard.canActivate(makeContext({ role: 'ops_lead' })),
    ).resolves.toBe(true);
  });

  it('rejects a custom role whose catalog is missing a required permission', async () => {
    const adminRoles = {
      permissionsForRole: jest.fn().mockResolvedValue(['withdraw:view']),
    } as unknown as AdminRoleService;
    const guard = guardRequiring(
      ['approver'],
      ['withdraw:approve'],
      adminRoles,
    );

    await expect(
      guard.canActivate(makeContext({ role: 'ops_lead' })),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('stays synchronous when AdminRoleService is absent', () => {
    const guard = guardRequiring(['approver'], ['withdraw:approve']);
    expect(() => guard.canActivate(makeContext({ role: 'ops_lead' }))).toThrow(
      ForbiddenException,
    );
  });

  it('does not let a built-in admin skip a superadmin floor via fee:manage', () => {
    const guard = guardRequiring(['superadmin'], ['fee:manage']);
    expect(() => guard.canActivate(makeContext({ role: 'approver' }))).toThrow(
      ForbiddenException,
    );
    expect(() =>
      guard.canActivate(
        makeContext({ role: 'admin', permissions: ['fee:manage'] }),
      ),
    ).toThrow(ForbiddenException);
  });

  it('does not let a built-in editor skip an approver floor via brands:manage', () => {
    const guard = guardRequiring(['approver'], ['brands:manage']);
    expect(() => guard.canActivate(makeContext({ role: 'support' }))).toThrow(
      ForbiddenException,
    );
    expect(() =>
      guard.canActivate(
        makeContext({
          role: 'editor',
          permissions: ['brands:manage', 'banner:manage'],
        }),
      ),
    ).toThrow(ForbiddenException);
  });

  it('does not let a custom role skip a superadmin floor via fee:manage (#4262)', () => {
    const guard = guardRequiring(['superadmin'], ['fee:manage']);
    expect(() =>
      guard.canActivate(
        makeContext({
          role: 'ops_lead',
          permissions: ['fee:manage', 'adminUsers:manage'],
        }),
      ),
    ).toThrow(ForbiddenException);
  });

  it('still lets a custom role through an approver floor with the matching permission (#4262)', () => {
    const guard = guardRequiring(['approver'], ['users:manage']);
    expect(
      guard.canActivate(
        makeContext({
          role: 'ops_lead',
          permissions: ['users:manage'],
        }),
      ),
    ).toBe(true);
  });
});

/**
 * #3113 slice C: `@MoneyApproval()` routes check `withdraw:approve` before rank.
 * Route-level coverage against the real controllers lives in
 * admin-rbac-guards.spec.ts; these pin the guard's own branches.
 */
describe('RolesGuard money approval', () => {
  const FLAG = 'WITHDRAW_APPROVAL_ACCOUNTANT_ONLY';
  const savedFlag = process.env[FLAG];
  afterEach(() => {
    if (savedFlag === undefined) delete process.env[FLAG];
    else process.env[FLAG] = savedFlag;
  });

  function moneyGuard(
    required: string[],
    scope: 'route' | 'handler',
    options: { permissions?: string[]; adminRoles?: AdminRoleService } = {},
  ): RolesGuard {
    const reflector = {
      getAllAndOverride: jest.fn((key: string) => {
        if (key === ROLES_KEY) return required;
        if (key === PERMISSIONS_KEY) return options.permissions;
        if (key === MONEY_APPROVAL_KEY) return scope;
        return undefined;
      }),
    } as unknown as Reflector;
    return new RolesGuard(reflector, options.adminRoles);
  }

  function contextWith(user?: Record<string, unknown>) {
    const request: Record<string, unknown> = { user };
    return {
      request,
      ctx: {
        switchToHttp: () => ({ getRequest: () => request }),
        getHandler: () => ({}),
        getClass: () => ({}),
      } as any,
    };
  }

  const rolesWith = (granted: string[]) =>
    ({
      permissionsForRole: jest.fn().mockResolvedValue(granted),
    }) as unknown as AdminRoleService;

  it('lets a custom role holding withdraw:approve through a superadmin grant only when the flag is on', async () => {
    const adminRoles = rolesWith(['withdraw:view', 'withdraw:approve']);
    const guard = moneyGuard(['superadmin'], 'route', { adminRoles });

    process.env[FLAG] = '1';
    await expect(
      guard.canActivate(contextWith({ role: 'finance_ops' }).ctx),
    ).resolves.toBe(true);

    expect(adminRoles.permissionsForRole).toHaveBeenCalledWith('finance_ops');

    // Flag off: main's rank rules, so a custom role cannot pass a superadmin
    // floor that declares no permission.
    delete process.env[FLAG];
    await expect(
      Promise.resolve().then(() =>
        guard.canActivate(contextWith({ role: 'finance_ops' }).ctx),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  // With the switch off, every role but the Accountant takes main's path:
  // rank first, and no database read that could fail an approval that passed
  // on rank before.
  it.each(['superadmin', 'super_admin', 'approver', 'admin'])(
    'flag off: %s passes on rank without reading role permissions',
    (role) => {
      delete process.env[FLAG];
      const adminRoles = rolesWith([]);
      const guard = moneyGuard(['approver'], 'route', {
        permissions: ['withdraw:approve'],
        adminRoles,
      });
      expect(guard.canActivate(contextWith({ role }).ctx)).toBe(true);
      expect(adminRoles.permissionsForRole).not.toHaveBeenCalled();
    },
  );

  it('flag off: the Accountant still passes through its permission', async () => {
    delete process.env[FLAG];
    const adminRoles = rolesWith(['withdraw:view', 'withdraw:approve']);
    const guard = moneyGuard(['approver'], 'route', {
      permissions: ['withdraw:approve'],
      adminRoles,
    });
    await expect(
      guard.canActivate(contextWith({ role: 'accountant' }).ctx),
    ).resolves.toBe(true);
    expect(adminRoles.permissionsForRole).toHaveBeenCalledWith('accountant');
  });

  it('reads the database-authoritative role, not the rank, for superadmin', async () => {
    const adminRoles = rolesWith(['adminUsers:manage', 'withdraw:manage']);
    const guard = moneyGuard(['approver'], 'route', {
      permissions: ['withdraw:approve'],
      adminRoles,
    });
    process.env[FLAG] = '1';
    await expect(
      guard.canActivate(contextWith({ role: 'superadmin' }).ctx),
    ).rejects.toThrow(/Accountant role/);
  });

  it('lets signed token permissions narrow, never widen, the approval', () => {
    process.env[FLAG] = '1';
    const guard = moneyGuard(['approver'], 'route');
    // Catalog says Accountant holds it; a stale token without it is refused.
    expect(() =>
      guard.canActivate(
        contextWith({ role: 'accountant', permissions: ['withdraw:view'] }).ctx,
      ),
    ).toThrow(ForbiddenException);
    // A token claiming it cannot add it to a role whose catalog lacks it.
    expect(() =>
      guard.canActivate(
        contextWith({ role: 'superadmin', permissions: ['withdraw:approve'] })
          .ctx,
      ),
    ).toThrow(ForbiddenException);
  });

  it('stamps the request so a handler-scoped route can decide after the body is parsed', () => {
    process.env[FLAG] = '1';
    const guard = moneyGuard(['approver'], 'handler', {
      permissions: ['withdraw:manage'],
    });

    const owner = contextWith({ role: 'superadmin' });
    expect(guard.canActivate(owner.ctx)).toBe(true);
    expect(() => assertMoneyApprover(owner.request)).toThrow(
      ForbiddenException,
    );

    const acct = contextWith({ role: 'accountant' });
    expect(guard.canActivate(acct.ctx)).toBe(true);
    expect(() => assertMoneyApprover(acct.request)).not.toThrow();
  });

  it('never stamps approval for a caller the guard refuses', () => {
    process.env[FLAG] = '1';
    const guard = moneyGuard(['approver'], 'handler', {
      permissions: ['withdraw:manage'],
    });
    const viewer = contextWith({ role: 'viewer' });
    expect(() => guard.canActivate(viewer.ctx)).toThrow(ForbiddenException);
    expect(() => assertMoneyApprover(viewer.request)).toThrow(
      ForbiddenException,
    );
  });

  it('treats a missing role claim as a non-holder (fails closed)', () => {
    process.env[FLAG] = '1';
    const guard = moneyGuard(['approver'], 'route');
    expect(() => guard.canActivate(contextWith(undefined).ctx)).toThrow(
      ForbiddenException,
    );
  });

  it('assertMoneyApprover is a no-op unless the flag is the literal 1', () => {
    for (const value of [undefined, '', '0', 'true', ' 1', '1 ']) {
      const env = value === undefined ? {} : { [FLAG]: value };
      expect(() => assertMoneyApprover({}, env)).not.toThrow();
    }
    expect(() => assertMoneyApprover({}, { [FLAG]: '1' })).toThrow(
      ForbiddenException,
    );
    expect(() => assertMoneyApprover(undefined, { [FLAG]: '1' })).toThrow(
      ForbiddenException,
    );
  });
});
