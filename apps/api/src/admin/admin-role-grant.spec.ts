import { ForbiddenException } from '@nestjs/common';
import {
  ROLE_GRANT_FORBIDDEN_MESSAGE,
  assertCanGrantAdminRole,
  canGrantAdminRole,
} from './admin-role-grant';
import { ADMIN_ASSIGNABLE_ROLES } from './dto/update-admin.dto';

/**
 * #3113 slice C: who may give which admin role. Covers every assignable role
 * in both vocabularies, so a role added to the allowlist without a rank fails
 * closed here instead of becoming grantable by anyone.
 */
describe('admin role grant ceiling (#3113)', () => {
  const SUPERADMIN_ONLY = ['superadmin', 'super_admin', 'accountant'];

  it.each(['superadmin', 'super_admin'])(
    'lets a Super Admin (%s) grant every assignable role',
    (actor) => {
      for (const target of ADMIN_ASSIGNABLE_ROLES) {
        expect([target, canGrantAdminRole(actor, target)]).toEqual([
          target,
          true,
        ]);
      }
    },
  );

  it.each(['admin', 'approver'])(
    'limits the Admin tier (%s) to roles at or below its own rank',
    (actor) => {
      const granted = ADMIN_ASSIGNABLE_ROLES.filter((target) =>
        canGrantAdminRole(actor, target),
      );
      expect([...granted].sort()).toEqual(
        ['admin', 'approver', 'editor', 'support', 'viewer'].sort(),
      );
      for (const target of SUPERADMIN_ONLY) {
        expect(canGrantAdminRole(actor, target)).toBe(false);
      }
    },
  );

  it.each(['editor', 'support'])(
    'keeps the Editor tier (%s) below Admin',
    (actor) => {
      expect(canGrantAdminRole(actor, 'admin')).toBe(false);
      expect(canGrantAdminRole(actor, 'approver')).toBe(false);
      expect(canGrantAdminRole(actor, 'editor')).toBe(true);
      expect(canGrantAdminRole(actor, 'viewer')).toBe(true);
    },
  );

  it('does not let an Accountant mint another approver', () => {
    // Accountant ranks as viewer for route floors.
    expect(canGrantAdminRole('accountant', 'accountant')).toBe(false);
    expect(canGrantAdminRole('accountant', 'editor')).toBe(false);
    expect(canGrantAdminRole('accountant', 'viewer')).toBe(false);
  });

  it.each([undefined, null, '', ' superadmin', 'custom-role-id'])(
    'fails closed for an actor role of %p',
    (actor) => {
      expect(canGrantAdminRole(actor, 'viewer')).toBe(false);
      expect(canGrantAdminRole(actor, 'editor')).toBe(false);
      expect(canGrantAdminRole(actor, 'superadmin')).toBe(false);
      expect(canGrantAdminRole(actor, 'accountant')).toBe(false);
    },
  );

  it('refuses a target role that has no rank, even for a Super Admin', () => {
    // Sync ceiling stays fail-closed for custom ids; AdminService.assign
    // resolves custom catalog rows separately (#4262).
    expect(canGrantAdminRole('superadmin', 'custom-role-id')).toBe(false);
    expect(canGrantAdminRole('superadmin', 'constructor')).toBe(false);
    expect(canGrantAdminRole('superadmin', 'ops_lead')).toBe(false);
  });

  it('refuses a target role that is not a string', () => {
    expect(canGrantAdminRole('admin', ['accountant'])).toBe(false);
    expect(canGrantAdminRole('superadmin', ['superadmin'])).toBe(false);
    expect(canGrantAdminRole('superadmin', undefined)).toBe(false);
  });

  it('throws a 403 that names the rule, not the caller role', () => {
    let caught: unknown;
    try {
      assertCanGrantAdminRole('admin', 'superadmin');
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ForbiddenException);
    expect((caught as ForbiddenException).getStatus()).toBe(403);
    expect((caught as ForbiddenException).message).toBe(
      ROLE_GRANT_FORBIDDEN_MESSAGE,
    );
    expect(() =>
      assertCanGrantAdminRole('superadmin', 'superadmin'),
    ).not.toThrow();
  });
});
