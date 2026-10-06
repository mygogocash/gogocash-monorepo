/**
 * RBAC role definitions (tiered model). Pure, dependency-free so it can be
 * imported from client components, server route handlers, and middleware alike.
 */

/**
 * `accountant` (#3113, founder decision 2026-10-03) is the only built-in that
 * holds `withdraw:approve`. It is the same id in both vocabularies and reads
 * like a viewer everywhere else.
 */
export const ROLES = [
  "super_admin",
  "admin",
  "accountant",
  "editor",
  "viewer",
] as const;
export type Role = (typeof ROLES)[number];

/** Least-privilege fallback when a session/token has no role yet. */
export const DEFAULT_ROLE: Role = "viewer";

export const ROLE_LABELS: Record<Role, string> = {
  super_admin: "Super Admin",
  admin: "Admin",
  accountant: "Accountant",
  editor: "Editor",
  viewer: "Viewer",
};

/** Badge styling per role for tables/menus. */
const ROLE_BADGE_CLASSES: Record<Role, string> = {
  super_admin:
    "bg-purple-100 text-purple-800 dark:bg-purple-900/50 dark:text-purple-200",
  admin: "bg-blue-100 text-blue-800 dark:bg-blue-900/50 dark:text-blue-200",
  accountant:
    "bg-amber-100 text-amber-950 dark:bg-amber-900/40 dark:text-amber-600",
  editor:
    "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200",
  viewer: "bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300",
};

/** Badge classes for a role id — built-in tiers use their color; custom roles
 *  fall back to a brand chip. */
export function roleBadgeClass(id: string): string {
  return (
    ROLE_BADGE_CLASSES[id as keyof typeof ROLE_BADGE_CLASSES] ??
    "bg-brand-50 text-brand-700 dark:bg-brand-500/15 dark:text-brand-300"
  );
}

export function isRole(value: unknown): value is Role {
  return (
    typeof value === "string" && (ROLES as readonly string[]).includes(value)
  );
}

/**
 * The NestJS API uses a different role vocabulary than this UI:
 *   API:      viewer | support | approver | superadmin
 *   Frontend: super_admin | admin | editor | viewer
 * API ranks map onto the closest UI tier so country leads granted
 * `approver`/`admin` see the operational shell, not a read-only viewer menu.
 * Custom role ids pass through unchanged.
 */
const API_ROLE_TO_FRONTEND: Record<string, Role> = {
  superadmin: "super_admin",
  viewer: "viewer",
  support: "editor",
  approver: "admin",
};

/**
 * Translate a role as issued by the API (POST /admin/login) into the role the
 * UI gates on. Without this, the API's `superadmin` is not a frontend `Role`
 * and silently degrades to `viewer` (empty menu, /403). Unknown non-empty ids
 * are preserved so future API-issued custom roles still reach the dynamic
 * role store; missing/empty values fall back to least privilege.
 */
export function fromApiRole(apiRole: unknown): string {
  if (typeof apiRole !== "string" || !apiRole) return DEFAULT_ROLE;
  return API_ROLE_TO_FRONTEND[apiRole] ?? apiRole;
}

/**
 * True for the API's top role, as the API id or its UI twin. Some routes are
 * `@Roles('superadmin')` on the API whatever the permission matrix grants
 * (brand-page info and main-link saves, `PATCH /admin/update-offer/:id`), so
 * their controls gate on this rather than on a permission; anyone else would
 * only get a 403.
 */
export function isSuperadminApiRole(apiRole: unknown): boolean {
  return apiRole === "superadmin" || apiRole === "super_admin";
}

/** The API's built-in tiers, lowest first, as named by `@Roles(...)`. */
export type ApiRoleFloor = "viewer" | "support" | "approver" | "superadmin";

const API_ROLE_RANK: Record<ApiRoleFloor, number> = {
  viewer: 0,
  support: 1,
  approver: 2,
  superadmin: 3,
};

/** Both vocabularies of the built-in tiers, mapped onto the API names. */
const BUILT_IN_ROLE_TO_API: Record<string, ApiRoleFloor> = {
  viewer: "viewer",
  support: "support",
  approver: "approver",
  superadmin: "superadmin",
  editor: "support",
  admin: "approver",
  super_admin: "superadmin",
  // Ranks as viewer on every API `@Roles` floor; it approves money through the
  // API's `@MoneyApproval()` routes, which check `withdraw:approve` instead.
  accountant: "viewer",
};

/**
 * True when the signed-in admin passes an API `@Roles(floor)` guard, so a
 * control is shown only when its save would be accepted.
 *
 * Mirrors the API's RolesGuard: a built-in role (either vocabulary) passes on
 * rank alone; a missing role counts as viewer. A custom role passes only when
 * the route also declares `@RequirePermission(...)` and the role holds every
 * one of those permissions, which the caller checks through `hasPermissions`.
 * Without that callback a custom role is refused, as the API refuses it.
 */
export function meetsApiRoleFloor(
  apiRole: unknown,
  floor: ApiRoleFloor,
  hasPermissions?: () => boolean,
): boolean {
  const role =
    typeof apiRole === "string" && apiRole !== "" ? apiRole : "viewer";
  const builtIn = BUILT_IN_ROLE_TO_API[role];
  if (builtIn) return API_ROLE_RANK[builtIn] >= API_ROLE_RANK[floor];
  return hasPermissions ? hasPermissions() : false;
}

/**
 * Coerce an unknown value (token/db field) into a Role, falling back safely.
 * API ranks are mapped first so `approver` is admin, not a silent viewer.
 */
export function asRole(value: unknown, fallback: Role = DEFAULT_ROLE): Role {
  const mapped = fromApiRole(value);
  return isRole(mapped) ? mapped : fallback;
}
