import {
  COMPILED_COUNTRIES,
  COMPILED_COUNTRY_CODES,
} from "@gogocash/contracts";

export const ADMIN_GEO_SCOPE_KINDS = ["hq", "region", "country"] as const;
export type AdminGeoScopeKind = (typeof ADMIN_GEO_SCOPE_KINDS)[number];

export type AdminGeoScope = {
  kind: AdminGeoScopeKind;
  regionIds?: string[];
  countryCodes?: string[];
};

export type AdminCountrySet = "all" | readonly string[];

export type AdminGeoAccess = {
  scope: AdminGeoScope;
  countrySet: AdminCountrySet;
};

export type AdminRegionRecord = {
  slug: string;
  label: string;
  countryCodes: string[];
};

export const HQ_SCOPE: AdminGeoScope = { kind: "hq" };

export const HQ_ACCESS: AdminGeoAccess = {
  scope: HQ_SCOPE,
  countrySet: "all",
};

export const SEA_ADMIN_REGION: AdminRegionRecord = {
  slug: "sea",
  label: "Southeast Asia",
  countryCodes: [...COMPILED_COUNTRY_CODES],
};

export const LAUNCH_COUNTRY_CODES = COMPILED_COUNTRY_CODES;
export type LaunchCountryCode = string;

export const LAUNCH_COUNTRY_LABEL: Record<string, string> = Object.fromEntries(
  COMPILED_COUNTRIES.map((country) => [country.iso2, country.name]),
);

const LAUNCH_COUNTRY_NAME_TO_CODE: Record<string, string> = Object.fromEntries(
  COMPILED_COUNTRIES.map((country) => [
    country.name.toLowerCase(),
    country.iso2,
  ]),
);

export function isAdminGeoScopeKind(
  value: unknown,
): value is AdminGeoScopeKind {
  return (
    typeof value === "string" &&
    (ADMIN_GEO_SCOPE_KINDS as readonly string[]).includes(value)
  );
}

export function isHqCountrySet(
  countrySet: AdminCountrySet | undefined,
): countrySet is "all" {
  return countrySet === "all" || countrySet === undefined;
}

/**
 * Empty assignment → do not fetch. HQ / omitted still fetches. A country or
 * region assignment still fetches — JWT scopes the list; do not invent
 * `?market=` from the first code (that would hide the rest of a region).
 */
export function canFetchForCountrySet(
  countrySet: AdminCountrySet | undefined,
): boolean {
  if (isHqCountrySet(countrySet)) return true;
  return Array.isArray(countrySet) && countrySet.length > 0;
}

export function canMutateGlobalBrand(
  kind: AdminGeoScopeKind | undefined,
): boolean {
  return kind === "hq" || kind === "region";
}

/**
 * #5326 (founder decision, 2 Nov 2026): the referral offer card, product
 * access and the credit-score set-up apply to every country, so only head
 * office changes them; a region lead and a country team read them. #5366
 * (3 Nov 2026) adds the Fee structure's referral bonus. Narrower than
 * `canMutateGlobalBrand`, which the rest of the Fee structure page keeps.
 * Read from the scope kind, as the API's `requireGlobalSettingWrite` does,
 * never from the country list.
 */
export function canChangeGlobalSetting(
  kind: AdminGeoScopeKind | undefined,
): boolean {
  return kind === "hq";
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

export function resolveAccessFromSession(input: {
  scope?: unknown;
  countrySet?: unknown;
}): AdminGeoAccess {
  const scope = parseAdminGeoScope(input.scope);
  if (input.countrySet !== undefined) {
    return { scope, countrySet: parseAdminCountrySet(input.countrySet) };
  }
  if (scope.kind === "hq") return HQ_ACCESS;
  if (scope.kind === "country") {
    return { scope, countrySet: scope.countryCodes ?? [] };
  }
  const codes = (scope.regionIds ?? []).includes(SEA_ADMIN_REGION.slug)
    ? [...SEA_ADMIN_REGION.countryCodes]
    : [];
  return { scope, countrySet: codes };
}

export function formatAdminScopeLabel(
  access: AdminGeoAccess,
  regions: readonly AdminRegionRecord[] = [SEA_ADMIN_REGION],
): string {
  if (isHqCountrySet(access.countrySet)) return "All markets";
  if (access.scope.kind === "region") {
    const labels = (access.scope.regionIds ?? [])
      .map(
        (slug) => regions.find((region) => region.slug === slug)?.label ?? slug,
      )
      .join(", ");
    return `Viewing: ${labels} (${access.countrySet.length} countries)`;
  }
  const names = access.countrySet
    .map((code) => LAUNCH_COUNTRY_LABEL[code as LaunchCountryCode] ?? code)
    .join(", ");
  return `Viewing: ${names}`;
}

export function inviteScopeFromKind(input: {
  kind: AdminGeoScopeKind;
  regionIds?: string[];
  countryCodes?: string[];
}): AdminGeoScope {
  if (input.kind === "hq") return { kind: "hq" };
  if (input.kind === "region") {
    return { kind: "region", regionIds: input.regionIds ?? [] };
  }
  return { kind: "country", countryCodes: input.countryCodes ?? [] };
}

export function countryNameToLaunchCode(
  name: string | null | undefined,
): LaunchCountryCode | undefined {
  if (!name) return undefined;
  return LAUNCH_COUNTRY_NAME_TO_CODE[name.trim().toLowerCase()];
}

export function filterCountryOptions<T extends { value: string }>(
  options: readonly T[],
  countrySet: AdminCountrySet,
): T[] {
  if (isHqCountrySet(countrySet)) return [...options];
  return options.filter((option) => {
    const code = countryNameToLaunchCode(option.value);
    return Boolean(code && countrySet.includes(code));
  });
}

export function filterMarketOptions<T extends { value: string }>(
  options: readonly T[],
  countrySet: AdminCountrySet,
): T[] {
  if (isHqCountrySet(countrySet)) return [...options];
  return options.filter(
    (option) => option.value === "" || countrySet.includes(option.value),
  );
}
