import {
  BUILT_IN_ADMIN_ROLE_IDS,
  BUILT_IN_ADMIN_ROLE_PERMISSIONS,
} from '@gogocash/contracts';
import {
  BUILT_IN_ADMIN_ROLES,
  isBuiltInAdminRole,
  permissionsForAdminRole,
  presentBuiltInAdminRoles,
  toUiRoleId,
} from './built-in-admin-roles';

describe('built-in admin roles', () => {
  it('maps API ranks onto the UI role vocabulary', () => {
    expect(toUiRoleId('superadmin')).toBe('super_admin');
    expect(toUiRoleId('approver')).toBe('admin');
    expect(toUiRoleId('support')).toBe('editor');
    expect(toUiRoleId('viewer')).toBe('viewer');
    expect(toUiRoleId('ops_lead')).toBe('ops_lead');
    expect(toUiRoleId(undefined)).toBe('viewer');
  });

  it('treats both vocabularies as built-in and leaves custom ids out', () => {
    expect(isBuiltInAdminRole('approver')).toBe(true);
    expect(isBuiltInAdminRole('admin')).toBe(true);
    expect(isBuiltInAdminRole('support')).toBe(true);
    expect(isBuiltInAdminRole(undefined)).toBe(true);
    expect(isBuiltInAdminRole('ops_lead')).toBe(false);
  });

  it('includes partner and legal permissions on built-in roles', () => {
    const roles = presentBuiltInAdminRoles();
    const viewer = roles.find((role) => role.id === 'viewer');
    const admin = roles.find((role) => role.id === 'admin');
    const superAdmin = roles.find((role) => role.id === 'super_admin');

    expect(viewer?.permissions).toEqual(
      expect.arrayContaining(['partner:view', 'catalog:view']),
    );
    expect(viewer?.permissions).not.toContain('legal:view');
    expect(admin?.permissions).toEqual(
      expect.arrayContaining([
        'partner:view',
        'legal:view',
        'withdraw:approve',
      ]),
    );
    expect(admin?.permissions).not.toContain('adminUsers:manage');
    expect(superAdmin?.permissions).toEqual(
      expect.arrayContaining([
        'partner:credentials',
        'legal:publish',
        'adminUsers:manage',
      ]),
    );
  });

  it('resolves permissions for API ranks and unknown custom ids', () => {
    expect(permissionsForAdminRole('approver')).toEqual(
      expect.arrayContaining(['brands:manage', 'legal:view']),
    );
    expect(permissionsForAdminRole('ops_lead')).toEqual([]);
  });

  // Deliberate snapshot change (2026-09-27, in-app updates plan §5.6): the
  // second-admin campaign approval is an approver-and-up grant. `support`
  // (UI editor) composes campaigns but must never approve them.
  it('grants notification:approve to approver and superadmin only', () => {
    expect(permissionsForAdminRole('superadmin')).toContain(
      'notification:approve',
    );
    expect(permissionsForAdminRole('approver')).toContain(
      'notification:approve',
    );
    expect(permissionsForAdminRole('support')).not.toContain(
      'notification:approve',
    );
    expect(permissionsForAdminRole('viewer')).not.toContain(
      'notification:approve',
    );
  });

  it('matches the shared API/UI permission snapshot', () => {
    for (const id of BUILT_IN_ADMIN_ROLE_IDS) {
      const live = BUILT_IN_ADMIN_ROLES.find((role) => role.id === id);
      expect(live).toBeDefined();
      expect([...(live?.permissions ?? [])].sort()).toEqual([
        ...BUILT_IN_ADMIN_ROLE_PERMISSIONS[id],
      ]);
    }
  });
});
