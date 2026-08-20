import {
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
});
