/**
 * Built-in admin role catalog. Keep in lockstep with apps/admin
 * `ROLE_PERMISSIONS` — GET /admin/roles is preferred over the UI static
 * matrix, so omitting a resource here strips that surface for every built-in.
 */

export type BuiltInAdminRoleId = 'super_admin' | 'admin' | 'editor' | 'viewer';

export type AdminRoleDef = {
  id: string;
  label: string;
  description: string;
  system: boolean;
  permissions: string[];
};

const ADMIN_ROLE_RESOURCES = [
  'dashboard',
  'activity',
  'users',
  'adminUsers',
  'brands',
  'withdraw',
  'fee',
  'conversion',
  'banner',
  'catalog',
  'inventory',
  'orders',
  'payments',
  'coupon',
  'quest',
  'partner',
  'sponsor',
  'legal',
  'inbox',
  'notification',
] as const;

const allViewPermissions = ADMIN_ROLE_RESOURCES.filter(
  (resource) => resource !== 'legal' && resource !== 'sponsor',
).map((resource) => `${resource}:view`);

const allManagePermissions = ADMIN_ROLE_RESOURCES.map(
  (resource) => `${resource}:manage`,
);

const API_ROLE_TO_UI: Record<string, BuiltInAdminRoleId> = {
  superadmin: 'super_admin',
  support: 'editor',
  approver: 'admin',
  viewer: 'viewer',
};

export const BUILT_IN_ADMIN_ROLES: readonly AdminRoleDef[] = [
  {
    id: 'super_admin',
    label: 'Super Admin',
    description: 'Full access, including managing admin users and roles.',
    system: true,
    permissions: [
      ...allViewPermissions,
      ...allManagePermissions,
      'sponsor:view',
      'withdraw:approve',
      'payments:refund',
      'partner:credentials',
      'legal:view',
      'legal:publish',
      'notification:approve',
    ],
  },
  {
    id: 'admin',
    label: 'Admin',
    description: 'Full operational access; cannot manage admin users.',
    system: true,
    permissions: [
      ...allViewPermissions,
      ...allManagePermissions.filter(
        (permission) => permission !== 'adminUsers:manage',
      ),
      'sponsor:view',
      'withdraw:approve',
      'payments:refund',
      'partner:credentials',
      'legal:view',
      'notification:approve',
    ],
  },
  {
    id: 'editor',
    label: 'Editor',
    description:
      'Manage content (brands, banners, coupons, quests, conversions); read the rest.',
    system: true,
    permissions: [
      ...allViewPermissions,
      'sponsor:view',
      'brands:manage',
      'banner:manage',
      'coupon:manage',
      'quest:manage',
      'conversion:manage',
      'legal:view',
      'legal:manage',
      'inbox:manage',
      'notification:manage',
    ],
  },
  {
    id: 'viewer',
    label: 'Viewer',
    description: 'Read-only access to everything.',
    system: true,
    permissions: [...allViewPermissions],
  },
];

export function toUiRoleId(role: string | null | undefined): string {
  if (!role) return 'viewer';
  return API_ROLE_TO_UI[role] ?? role;
}

/** True for the four system tiers in either API or UI vocabulary. */
export function isBuiltInAdminRole(role: string | null | undefined): boolean {
  const id = toUiRoleId(role);
  return BUILT_IN_ADMIN_ROLES.some((entry) => entry.id === id);
}

export function permissionsForAdminRole(
  role: string | null | undefined,
): string[] {
  const id = toUiRoleId(role);
  const builtIn = BUILT_IN_ADMIN_ROLES.find((entry) => entry.id === id);
  return builtIn ? [...builtIn.permissions] : [];
}

export function presentBuiltInAdminRoles(): AdminRoleDef[] {
  return BUILT_IN_ADMIN_ROLES.map((role) => ({
    ...role,
    permissions: [...role.permissions],
  }));
}
