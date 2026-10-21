/**
 * Built-in admin role catalog. Keep in lockstep with apps/admin
 * `ROLE_PERMISSIONS` — GET /admin/roles is preferred over the UI static
 * matrix, so omitting a resource here strips that surface for every built-in.
 *
 * `withdraw:approve` belongs to the Accountant alone (#3113, founder decision
 * Q1, 2026-10-03). Super Admin and Admin no longer list it; until
 * `WITHDRAW_APPROVAL_ACCOUNTANT_ONLY=1` their rank still approves (see
 * money-approval.ts), so this catalog edit revokes nothing on its own.
 */

export type BuiltInAdminRoleId =
  'super_admin' | 'admin' | 'accountant' | 'editor' | 'viewer';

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
      'payments:refund',
      'partner:credentials',
      'legal:view',
      'notification:approve',
    ],
  },
  {
    // Ranks as `viewer` for every `@Roles` floor (user-admin.schema.ts). The
    // only routes it passes above that floor are the `@MoneyApproval()` ones,
    // because it holds `withdraw:approve`; as a built-in it never takes the
    // generic `@RequirePermission` path, so `withdraw:manage` here opens no
    // other route.
    id: 'accountant',
    label: 'Accountant',
    description:
      'Approves withdrawals and money grants; read-only everywhere else.',
    system: true,
    permissions: [...allViewPermissions, 'withdraw:manage', 'withdraw:approve'],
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

/** True for the system tiers in either API or UI vocabulary. */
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
