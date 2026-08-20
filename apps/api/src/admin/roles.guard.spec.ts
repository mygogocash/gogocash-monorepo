import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { RolesGuard } from './roles.guard';
import { ROLES_KEY } from './roles.decorator';
import { PERMISSIONS_KEY } from './permissions.decorator';
import type { AdminRoleService } from './roles/admin-role.service';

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
    try {
      guard.canActivate(makeContext({ role: 'viewer' }));
      throw new Error('expected ForbiddenException');
    } catch (e) {
      const msg = (e as ForbiddenException).message;
      expect(msg).toBe(
        "You don't have permission for this action. Ask an administrator if you need access.",
      );
      // Internal role names must never reach the client.
      expect(msg).not.toContain('superadmin');
      expect(msg).not.toContain('viewer');
    }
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
});
