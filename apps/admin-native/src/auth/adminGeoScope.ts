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
      ? raw.countryCodes.filter(
          (code): code is string => typeof code === "string",
        )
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

export function formatAdminScopeLabel(
  access:
    | {
        scope?: AdminGeoScope;
        countrySet?: AdminCountrySet;
      }
    | null
    | undefined,
): string | null {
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

export function isHqCountrySet(
  countrySet: AdminCountrySet | undefined,
): countrySet is "all" | undefined {
  return countrySet === "all" || countrySet === undefined;
}

export function canMutateGlobalBrand(
  kind: AdminGeoScopeKind | undefined,
): boolean {
  return kind === "hq" || kind === "region";
}

export type ClampedListMarket =
  { kind: "omit" } | { kind: "value"; value: string } | { kind: "empty" };

/**
 * Clamp a list `?market=` to the signed-in countrySet. Empty means do not
 * fetch. A multi-country region omits `market=` so the server countrySet
 * keeps every assigned market — do not invent the first country.
 */
export function clampedListMarket(
  countrySet: AdminCountrySet | undefined,
  requested?: string,
): ClampedListMarket {
  const market = requested?.trim() ?? "";
  if (isHqCountrySet(countrySet)) {
    return market ? { kind: "value", value: market } : { kind: "omit" };
  }
  if (countrySet.length === 0) return { kind: "empty" };
  if (!market) {
    return countrySet.length === 1
      ? { kind: "value", value: countrySet[0]! }
      : { kind: "omit" };
  }
  return countrySet.includes(market)
    ? { kind: "value", value: market }
    : { kind: "empty" };
}

export function applyClampedMarket(
  params: URLSearchParams,
  countrySet: AdminCountrySet | undefined,
  requested?: string,
): boolean {
  const clamp = clampedListMarket(countrySet, requested);
  if (clamp.kind === "empty") return false;
  if (clamp.kind === "value") params.set("market", clamp.value);
  return true;
}

/**
 * Endpoints that do not accept `?market=` still must skip an empty assignment
 * instead of fetching the HQ-wide list.
 */
export function canFetchForCountrySet(
  countrySet: AdminCountrySet | undefined,
): boolean {
  return clampedListMarket(countrySet).kind !== "empty";
}

const COUNTRY_NAME_TO_CODE: Record<string, string> = {
  Thailand: "TH",
  Vietnam: "VN",
  Philippines: "PH",
  Laos: "LA",
};

export function filterBrandCountries<T extends string>(
  options: readonly T[],
  countrySet: AdminCountrySet | undefined,
): T[] {
  if (isHqCountrySet(countrySet)) return [...options];
  return options.filter((name) => {
    const code = COUNTRY_NAME_TO_CODE[name];
    return Boolean(code && countrySet.includes(code));
  });
}
