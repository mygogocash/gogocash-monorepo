/**
 * Tiny geo-scope helpers for the native admin app.
 *
 * Do not import `apps/admin/src/lib/rbac/geoScope.ts` into Metro — that module
 * sits in the web console and would pull Next/admin-web into this bundle.
 */

export const ADMIN_GEO_SCOPE_KINDS = ["hq", "region", "country"] as const;
export type AdminGeoScopeKind = (typeof ADMIN_GEO_SCOPE_KINDS)[number];

export type AdminGeoScope = {
  kind: AdminGeoScopeKind;
  regionIds?: string[];
  countryCodes?: string[];
};

export type AdminCountrySet = "all" | readonly string[];

export const HQ_SCOPE: AdminGeoScope = { kind: "hq" };

export function isAdminGeoScopeKind(
  value: unknown,
): value is AdminGeoScopeKind {
  return (
    typeof value === "string" &&
    (ADMIN_GEO_SCOPE_KINDS as readonly string[]).includes(value)
  );
}

export function parseAdminGeoScope(value: unknown): AdminGeoScope {
  if (value == null || typeof value !== "object") return HQ_SCOPE;
  const raw = value as {
    kind?: unknown;
    regionIds?: unknown;
    countryCodes?: unknown;
  };
  if (!isAdminGeoScopeKind(raw.kind) || raw.kind === "hq") return HQ_SCOPE;
  if (raw.kind === "region") {
    return {
      kind: "region",
      regionIds: Array.isArray(raw.regionIds)
        ? raw.regionIds.filter((id): id is string => typeof id === "string")
        : [],
    };
  }
  return {
    kind: "country",
    countryCodes: Array.isArray(raw.countryCodes)
      ? raw.countryCodes.filter((code): code is string => typeof code === "string")
      : [],
  };
}

export function parseAdminCountrySet(value: unknown): AdminCountrySet {
  if (value === "all" || value == null) return "all";
  if (!Array.isArray(value)) return "all";
  return value.filter((code): code is string => typeof code === "string");
}

const COUNTRY_LABEL: Record<string, string> = {
  TH: "Thailand",
  VN: "Vietnam",
  PH: "Philippines",
  LA: "Laos",
};

export function formatAdminScopeLabel(access: {
  scope?: AdminGeoScope;
  countrySet?: AdminCountrySet;
} | null | undefined): string | null {
  if (!access || access.countrySet === undefined) return null;
  if (access.countrySet === "all") return "All markets";
  if (access.scope?.kind === "region") {
    const slugs = access.scope.regionIds ?? [];
    return slugs.length
      ? `Viewing: ${slugs.join(", ")} (${access.countrySet.length} countries)`
      : `Viewing: ${access.countrySet.length} countries`;
  }
  const names = access.countrySet
    .map((code) => COUNTRY_LABEL[code] ?? code)
    .join(", ");
  return names ? `Viewing: ${names}` : null;
}
