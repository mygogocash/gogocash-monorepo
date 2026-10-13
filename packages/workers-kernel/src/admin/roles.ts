import { forbiddenException } from "./nest-exception.ts";

/**
 * The API's RolesGuard (apps/api/src/admin/roles.guard.ts:95-202), its rank
 * check (admin/user-admin/schemas/user-admin.schema.ts:26-62), the built-in
 * role catalog (admin/roles/built-in-admin-roles.ts) and
 * AdminRoleService.permissionsForRole (admin/roles/admin-role.service.ts:60-68).
 *
 * The rank tables are plain objects indexed the way the API indexes them, so
 * a role that names an Object.prototype member ranks exactly as it does there.
 * The money-approval branch (@MoneyApproval) is not ported: no op served by a
 * Worker declares it yet.
 */

export const ADMIN_FORBIDDEN = "You don't have permission for this action. Ask an administrator if you need access.";

/** The API role vocabulary, weakest first. */
export type AdminRole = "viewer" | "support" | "approver" | "superadmin";

const ROLE_RANK: Record<string, number> = {
  viewer: 0,
  support: 1,
  approver: 2,
  superadmin: 3,
};

/** The admin-UI vocabulary mapped onto the API tiers; accountant ranks as viewer. */
const UI_ROLE_TO_API: Record<string, string> = {
  super_admin: "superadmin",
  admin: "approver",
  editor: "support",
  viewer: "viewer",
  accountant: "viewer",
};

function normalizeRole(role: unknown): unknown {
  if (role == null) return undefined;
  return UI_ROLE_TO_API[role as string] ?? role;
}

/**
 * roleHasAccess: a missing (null or absent) role ranks as viewer; any other
 * role that is not an API tier after the UI mapping, a custom role id
 * included, ranks -1 and meets no floor.
 */
export function roleHasAccess(actual: unknown, required: string): boolean {
  const a = normalizeRole(actual) ?? "viewer";
  const req = normalizeRole(required) ?? required;
  return ((ROLE_RANK[a as string] ?? -1) as number) >= (ROLE_RANK[req as string] as number);
}

// ---------------------------------------------------------------------------
// Built-in role catalog (built-in-admin-roles.ts). test/admin/roles.spec.ts
// pins it to the API's file.

export type AdminRoleDef = {
  id: string;
  label: string;
  description: string;
  system: boolean;
  permissions: string[];
};

const ADMIN_ROLE_RESOURCES = [
  "dashboard",
  "activity",
  "users",
  "adminUsers",
  "brands",
  "withdraw",
  "fee",
  "conversion",
  "banner",
  "catalog",
  "inventory",
  "orders",
  "payments",
  "coupon",
  "quest",
  "partner",
  "sponsor",
  "legal",
  "inbox",
  "notification",
] as const;

const allViewPermissions = ADMIN_ROLE_RESOURCES.filter((resource) => resource !== "legal" && resource !== "sponsor").map(
  (resource) => `${resource}:view`,
);

const allManagePermissions = ADMIN_ROLE_RESOURCES.map((resource) => `${resource}:manage`);

const API_ROLE_TO_UI: Record<string, string> = {
  superadmin: "super_admin",
  support: "editor",
  approver: "admin",
  viewer: "viewer",
};

export const BUILT_IN_ADMIN_ROLES: readonly AdminRoleDef[] = [
  {
    id: "super_admin",
    label: "Super Admin",
    description: "Full access, including managing admin users and roles.",
    system: true,
    permissions: [
      ...allViewPermissions,
      ...allManagePermissions,
      "sponsor:view",
      "payments:refund",
      "partner:credentials",
      "legal:view",
      "legal:publish",
      "notification:approve",
    ],
  },
  {
    id: "admin",
    label: "Admin",
    description: "Full operational access; cannot manage admin users.",
    system: true,
    permissions: [
      ...allViewPermissions,
      ...allManagePermissions.filter((permission) => permission !== "adminUsers:manage"),
      "sponsor:view",
      "payments:refund",
      "partner:credentials",
      "legal:view",
      "notification:approve",
    ],
  },
  {
    id: "accountant",
    label: "Accountant",
    description: "Approves withdrawals and money grants; read-only everywhere else.",
    system: true,
    permissions: [...allViewPermissions, "withdraw:manage", "withdraw:approve"],
  },
  {
    id: "editor",
    label: "Editor",
    description: "Manage content (brands, banners, coupons, quests, conversions); read the rest.",
    system: true,
    permissions: [
      ...allViewPermissions,
      "sponsor:view",
      "brands:manage",
      "banner:manage",
      "coupon:manage",
      "quest:manage",
      "conversion:manage",
      "legal:view",
      "legal:manage",
      "inbox:manage",
      "notification:manage",
    ],
  },
  {
    id: "viewer",
    label: "Viewer",
    description: "Read-only access to everything.",
    system: true,
    permissions: [...allViewPermissions],
  },
];

/** toUiRoleId: a falsy role is viewer; API tier names map to their UI ids; anything else is kept. */
export function toUiRoleId(role: unknown): unknown {
  if (!role) return "viewer";
  return API_ROLE_TO_UI[role as string] ?? role;
}

/** True for the system tiers in either vocabulary. */
export function isBuiltInAdminRole(role: unknown): boolean {
  const id = toUiRoleId(role);
  return BUILT_IN_ADMIN_ROLES.some((entry) => entry.id === id);
}

export function permissionsForAdminRole(role: unknown): string[] {
  const id = toUiRoleId(role);
  const builtIn = BUILT_IN_ADMIN_ROLES.find((entry) => entry.id === id);
  return builtIn ? [...builtIn.permissions] : [];
}

// ---------------------------------------------------------------------------
// AdminRoleService.permissionsForRole

/**
 * A custom role row: `admin_roles.findOne({roleId, system: false})`. `system` is
 * part of the contract, so the port can refuse a row the reader did not filter.
 */
export interface CustomAdminRole {
  readonly system: boolean;
  readonly permissions?: readonly unknown[] | null;
}

/** Reads the custom role with this id (system: false), or null when there is none. */
export type CustomAdminRoleLookup = (roleId: string) => Promise<CustomAdminRole | null>;

/**
 * The error mongoose raises when it cannot cast the `roleId` filter to a string.
 * It reaches the client as a 500, exactly as the API answers.
 */
function castFailure(): Error {
  return new Error('Cast to string failed for value at path "roleId"');
}

/**
 * Mongoose's string cast of the `roleId` filter. admin_roles' roleId is a trimmed String
 * path (apps/api/src/admin/roles/admin-role.schema.ts:7), so mongoose casts the value to a
 * string with its own toString (mongoose/lib/cast/string.js), then trims it
 * (mongoose/lib/schema/string.js). The id is a string unless the role names an
 * Object.prototype member: a function is cast with its own toString, and an object with
 * the default toString (Object.prototype, for a role named `__proto__`) throws. Arrays are
 * refused here too: mongoose would turn one into an `$in` query, which the port does not
 * model, so the port answers 500 rather than match it.
 */
function castRoleId(value: unknown): string {
  const { toString } = value as { toString?: unknown };
  if (typeof toString === "function" && toString !== Object.prototype.toString && !Array.isArray(value)) {
    return (value as { toString(): string }).toString().trim();
  }
  throw castFailure();
}

/**
 * The custom role's permissions when one exists, else the built-in catalog's. A stored role
 * that is an object or an array is refused before the lookup: the API's filter cast cannot
 * take it (an `_id` or `$ne` key, or an `$in` array, is an operator, not a role id), so the
 * port never reads admin_roles for it. The lookup must filter `system: false`; a built-in row
 * coming back is a reader bug and throws, so a custom id never gets Super Admin's catalog.
 */
export async function permissionsForRole(role: unknown, lookup: CustomAdminRoleLookup): Promise<unknown[]> {
  if (typeof role === "object" && role !== null) throw castFailure();
  const id = toUiRoleId(role);
  const custom = await lookup(castRoleId(id));
  if (custom) {
    if (custom.system !== false) throw new Error("admin_roles lookup returned a built-in role: the reader must filter system: false");
    return [...(custom.permissions ?? [])];
  }
  return permissionsForAdminRole(role);
}

// ---------------------------------------------------------------------------
// RolesGuard

/** The part of request.user RolesGuard reads: the role from the database, the token's `permissions` claim. */
export interface RolesGuardUser {
  readonly role?: unknown;
  readonly permissions?: unknown;
}

export interface RolesGuardRoute {
  /** @Roles(...): the route passes when the role meets any of these minimums. Empty: no check. */
  readonly roles: readonly string[];
  /** @RequirePermission(...): every one is required. */
  readonly permissions?: readonly string[];
  /** AdminRoleService is injected into the route's RolesGuard (its module imports AdminRoleModule). */
  readonly adminRoleService: boolean;
}

/**
 * A non-empty array of attached permissions is authoritative. An empty one,
 * or one with no strings, is ignored.
 */
function attachedPermissions(user: RolesGuardUser | undefined): string[] | undefined {
  const raw = user?.permissions;
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const perms = raw.filter((entry): entry is string => typeof entry === "string");
  return perms.length > 0 ? perms : undefined;
}

function hasEveryPermission(granted: readonly unknown[], required: readonly string[]): boolean {
  return required.every((permission) => granted.includes(permission));
}

/**
 * RolesGuard.canActivate without the money-approval branch. Resolves when the
 * user may call the route and rejects with the guard's 403 otherwise:
 * 1. any @Roles minimum met: pass;
 * 2. no @RequirePermission: 403;
 * 3. a built-in role: 403 (@Roles stays its floor);
 * 4. a token `permissions` claim: it alone decides;
 * 5. AdminRoleService injected: the custom role's permissions (built-in
 *    catalog when none); otherwise the built-in catalog.
 * `lookup` is read only in step 5 with the service injected; when it rejects,
 * the API answers 500, and so does `authorizeAdminRequest`.
 */
export async function rolesGuard(user: RolesGuardUser | undefined, route: RolesGuardRoute, lookup: CustomAdminRoleLookup): Promise<void> {
  const required = route.roles;
  if (!required || required.length === 0) return;
  if (required.some((role) => roleHasAccess(user?.role, role))) return;

  const requiredPermissions = route.permissions;
  if (!requiredPermissions || requiredPermissions.length === 0) throw forbiddenException(ADMIN_FORBIDDEN);
  if (isBuiltInAdminRole(user?.role)) throw forbiddenException(ADMIN_FORBIDDEN);

  const attached = attachedPermissions(user);
  if (attached) {
    if (hasEveryPermission(attached, requiredPermissions)) return;
    throw forbiddenException(ADMIN_FORBIDDEN);
  }

  const granted = route.adminRoleService ? await permissionsForRole(user?.role, lookup) : permissionsForAdminRole(user?.role);
  if (hasEveryPermission(granted, requiredPermissions)) return;
  throw forbiddenException(ADMIN_FORBIDDEN);
}
