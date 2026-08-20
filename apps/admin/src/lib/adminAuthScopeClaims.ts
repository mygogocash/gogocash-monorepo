import {
  HQ_ACCESS,
  HQ_SCOPE,
  parseAdminCountrySet,
  parseAdminGeoScope,
  type AdminCountrySet,
  type AdminGeoScope,
} from "@/lib/rbac/geoScope";

export type AdminAuthScopeClaims = {
  scope: AdminGeoScope;
  countrySet: AdminCountrySet;
};

export function resolveAdminAuthScopeClaims(
  payload: { scope?: unknown; countrySet?: unknown } | null | undefined,
): AdminAuthScopeClaims {
  if (!payload) {
    return { scope: HQ_SCOPE, countrySet: HQ_ACCESS.countrySet };
  }
  return {
    scope: parseAdminGeoScope(payload.scope),
    countrySet: parseAdminCountrySet(payload.countrySet),
  };
}
