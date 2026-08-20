import { fromApiRole } from "@/lib/rbac";

export type AdminAuthRoleClaims = {
  apiRole?: string;
  role: string;
  permissions?: string[];
};

/** Preserve the backend role for API-aligned actions while mapping UI access. */
export function resolveAdminAuthRoleClaims(
  apiRole: unknown,
  permissions?: unknown,
): AdminAuthRoleClaims {
  const rawRole = typeof apiRole === "string" && apiRole ? apiRole : undefined;
  const perms = Array.isArray(permissions)
    ? permissions.filter((item): item is string => typeof item === "string")
    : undefined;
  return {
    ...(rawRole ? { apiRole: rawRole } : {}),
    role: fromApiRole(rawRole),
    ...(perms ? { permissions: perms } : {}),
  };
}
