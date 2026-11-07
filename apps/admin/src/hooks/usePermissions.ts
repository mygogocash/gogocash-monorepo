import { useCallback } from "react";
import { useSession } from "next-auth/react";
import { useRolesQuery } from "@/hooks/useRoles";
import {
  canChangeGlobalSetting,
  canFetchForCountrySet,
  canMutateGlobalBrand,
  canMutateThbList,
  canWithDynamicPermissions,
  HQ_ACCESS,
  isHqCountrySet,
  resolveAccessFromSession,
  type Permission,
} from "@/lib/rbac";

/**
 * Resolves the current user's role + permission checks from the dynamic role
 * store (so custom roles are honored), falling back to the built-in static
 * matrix while the role list is in flight. Backs all client gating (sidebar,
 * `<Can>`, buttons, route guard).
 */
export function usePermissions() {
  const { data: session, status } = useSession();
  const roleId = (session?.user?.role as string | undefined) ?? "viewer";

  const rolesQuery = useRolesQuery();
  const rolesLoaded = rolesQuery.data !== undefined;
  const settled = rolesQuery.isSuccess || rolesQuery.isError;
  const sessionPerms = session?.user?.permissions;
  const catalogPerms = rolesQuery.data?.data.find(
    (r) => r.id === roleId,
  )?.permissions;
  const perms = sessionPerms ?? catalogPerms;

  const can = useCallback(
    (permission: Permission): boolean =>
      canWithDynamicPermissions(roleId, permission, perms),
    [perms, roleId],
  );
  const canAny = useCallback(
    (permissions: Permission[]) => permissions.some((p) => can(p)),
    [can],
  );
  const access = session?.user
    ? resolveAccessFromSession(session.user)
    : HQ_ACCESS;

  return {
    /** Original API role, retained for routes whose backend minimum role is explicit. */
    apiRole: session?.user?.apiRole,
    role: roleId,
    scope: access.scope,
    countrySet: access.countrySet,
    isHq: isHqCountrySet(access.countrySet),
    /**
     * Head office or a region lead, holding some country (#5645): a region
     * that resolves to none holds no market, and the API's
     * `assertCanMutateGlobal` refuses it.
     */
    canMutateGlobal:
      canMutateGlobalBrand(access.scope.kind) &&
      canFetchForCountrySet(access.countrySet),
    /** Head office only: the settings that apply to every country (#5326). */
    canChangeGlobalSetting: canChangeGlobalSetting(access.scope.kind),
    /**
     * Markets that include Thailand, a Thailand team included: the THB
     * lists, the membership tiers and the subscription plans (#5287).
     */
    canMutateThbList: canMutateThbList(access.countrySet, access.scope.kind),
    /** True once the session is known and the role list has settled (success or error). */
    ready: status !== "loading" && (sessionPerms != null || settled),
    /** True only when the role list actually loaded (false on fetch error). */
    rolesLoaded,
    can,
    canAny,
  };
}
