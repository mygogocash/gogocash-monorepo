import { COMPILED_COUNTRY_CODES, parseIso2 } from "@gogocash/contracts";

import { forbiddenException } from "./nest-exception.ts";

/**
 * The admin market-scope helpers handlers call
 * (apps/api/src/admin/scope/admin-geo-scope.ts), with the country
 * canonicaliser they use (apps/api/src/utils/country.ts toIso2Server) and the
 * admin `?market=` parser (apps/api/src/utils/market.ts parseMarketListFilter).
 *
 * A missing scope, or one whose kind is not hq, region or country, is HQ: it
 * sees every market. A Worker must therefore never read a scope it failed to
 * decode as missing; that is a 503, not HQ.
 */

export const ADMIN_GEO_SCOPE_KINDS = ["hq", "region", "country"] as const;
export type AdminGeoScopeKind = (typeof ADMIN_GEO_SCOPE_KINDS)[number];

export type AdminGeoScope = {
  kind: AdminGeoScopeKind;
  regionIds?: string[];
  countryCodes?: string[];
};

export type AdminRegionRecord = {
  slug: string;
  label: string;
  countryCodes: string[];
};

export type AdminCountrySet = "all" | readonly string[];

export type AdminGeoAccess = {
  scope: AdminGeoScope;
  countrySet: AdminCountrySet;
};

export const HQ_SCOPE: AdminGeoScope = { kind: "hq" };

/** The compiled region the API uses when `admin_regions` is empty. */
export const SEA_ADMIN_REGION: AdminRegionRecord = {
  slug: "sea",
  label: "Southeast Asia",
  countryCodes: [...COMPILED_COUNTRY_CODES],
};

export const HQ_ACCESS: AdminGeoAccess = { scope: HQ_SCOPE, countrySet: "all" };

export const ADMIN_GEO_OUT_OF_SCOPE = "This record is outside your assigned markets.";
export const ADMIN_GEO_GLOBAL_REFUSED = "Country teams cannot change worldwide brand settings.";

// ---------------------------------------------------------------------------
// utils/country.ts toIso2Server

const LABEL_TO_ISO2: Readonly<Record<string, string>> = {
  thailand: "TH",
  singapore: "SG",
  malaysia: "MY",
  indonesia: "ID",
  philippines: "PH",
  vietnam: "VN",
  japan: "JP",
  taiwan: "TW",
  "hong kong": "HK",
  china: "CN",
  india: "IN",
  australia: "AU",
  "new zealand": "NZ",
  "united states": "US",
  "united states of america": "US",
  "united kingdom": "GB",
  cambodia: "KH",
  laos: "LA",
  myanmar: "MM",
  "south korea": "KR",
  "korea, republic of": "KR",
};

/**
 * Any country string to uppercase ISO-2: empty for blank input, a 2-character
 * value uppercased, a known English name mapped, anything else trimmed and
 * uppercased.
 */
export function toIso2Server(value: string | null | undefined): string {
  if (!value) return "";
  const trimmed = value.trim();
  if (!trimmed) return "";
  if (trimmed.length === 2) return trimmed.toUpperCase();
  const mapped = LABEL_TO_ISO2[trimmed.toLowerCase()];
  if (mapped) return mapped;
  return trimmed.toUpperCase();
}

/** utils/market.ts parseMarketListFilter: strict ISO-2 after trim and uppercase, else undefined. */
export function parseMarketListFilter(value: unknown): string | undefined {
  return parseIso2(value);
}

// ---------------------------------------------------------------------------
// Scope resolution

function isAdminGeoScopeKind(value: unknown): value is AdminGeoScopeKind {
  return typeof value === "string" && (ADMIN_GEO_SCOPE_KINDS as readonly string[]).includes(value);
}

function normalizeIso2Codes(values: readonly string[]): string[] {
  const codes: string[] = [];
  for (const value of values) {
    const code = toIso2Server(value);
    if (code && !codes.includes(code)) codes.push(code);
  }
  return codes;
}

function readScopeFields(value: unknown): { kind?: unknown; regionIds?: unknown; countryCodes?: unknown } {
  if (value == null || typeof value !== "object") return {};
  return value as { kind?: unknown; regionIds?: unknown; countryCodes?: unknown };
}

function readRegionIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((id): id is string => typeof id === "string")
    .map((id) => id.trim())
    .filter(Boolean);
}

function readCountryCodes(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return normalizeIso2Codes(value.filter((code): code is string => typeof code === "string"));
}

/** The stored scope. Never throws: missing or an unknown kind is HQ. */
export function parseAdminGeoScope(value: unknown): AdminGeoScope {
  const raw = readScopeFields(value);
  if (!isAdminGeoScopeKind(raw.kind) || raw.kind === "hq") return HQ_SCOPE;
  if (raw.kind === "region") return { kind: "region", regionIds: readRegionIds(raw.regionIds) };
  return { kind: "country", countryCodes: readCountryCodes(raw.countryCodes) };
}

/** HQ is "all"; a region is the union of its known regions' countries; an unknown region adds none. */
export function resolveCountrySet(scope: AdminGeoScope | null | undefined, regions: readonly AdminRegionRecord[]): AdminCountrySet {
  const resolved = scope ?? HQ_SCOPE;
  if (resolved.kind === "hq") return "all";
  if (resolved.kind === "country") return normalizeIso2Codes(resolved.countryCodes ?? []);
  const codes: string[] = [];
  const slugs = new Set((resolved.regionIds ?? []).map((id) => id.trim()));
  for (const region of regions) {
    if (!slugs.has(region.slug)) continue;
    for (const code of normalizeIso2Codes(region.countryCodes)) {
      if (!codes.includes(code)) codes.push(code);
    }
  }
  return codes;
}

/** request.user's scope (from the admin row) resolved against the region catalog. */
export function resolveAccessFromUser(user: { scope?: unknown } | null | undefined, regions: readonly AdminRegionRecord[]): AdminGeoAccess {
  const scope = parseAdminGeoScope(user?.scope);
  return { scope, countrySet: resolveCountrySet(scope, regions) };
}

export function isHqCountrySet(countrySet: AdminCountrySet): countrySet is "all" {
  return countrySet === "all";
}

/** An assigned scope with no countries: lists answer empty, never worldwide. */
export function isEmptyCountryAssignment(countrySet: AdminCountrySet): boolean {
  return !isHqCountrySet(countrySet) && countrySet.length === 0;
}

function countrySetIncludes(countrySet: AdminCountrySet, code: string | null | undefined): boolean {
  if (isHqCountrySet(countrySet)) return true;
  const iso2 = toIso2Server(code);
  return Boolean(iso2 && countrySet.includes(iso2));
}

function tokensSubsetOfCountrySet(tokens: readonly string[] | null | undefined, countrySet: AdminCountrySet): boolean {
  if (isHqCountrySet(countrySet)) return true;
  const meaningful = (tokens ?? []).map((token) => toIso2Server(token)).filter((token) => token && token !== "INTERNATIONAL" && token !== "GLOBAL");
  if (meaningful.length === 0) return false;
  return meaningful.every((token) => countrySet.includes(token));
}

export function canMutateGlobalBrand(kind: AdminGeoScopeKind): boolean {
  return kind === "hq" || kind === "region";
}

// ---------------------------------------------------------------------------
// Clamps and assertions

export type ClampResult = { kind: "unrestricted" } | { kind: "value"; value: string } | { kind: "empty" };

export function clampRequestedCountry(requested: string | null | undefined, countrySet: AdminCountrySet): ClampResult {
  const trimmed = requested?.trim() ?? "";
  if (isHqCountrySet(countrySet)) return trimmed ? { kind: "value", value: trimmed } : { kind: "unrestricted" };
  if (!trimmed) return { kind: "unrestricted" };
  return countrySetIncludes(countrySet, trimmed) ? { kind: "value", value: trimmed } : { kind: "empty" };
}

/**
 * An admin list's `?market=`: HQ keeps a valid ISO-2 and ignores anything
 * else; a scoped admin gets the market only inside the assignment, and an
 * empty list for an invalid or foreign one.
 */
export function clampRequestedMarket(requested: string | null | undefined, countrySet: AdminCountrySet): ClampResult {
  const market = parseMarketListFilter(requested);
  if (isHqCountrySet(countrySet)) return market ? { kind: "value", value: market } : { kind: "unrestricted" };
  if (!requested?.trim()) return { kind: "unrestricted" };
  if (!market) return { kind: "empty" };
  return countrySetIncludes(countrySet, market) ? { kind: "value", value: market } : { kind: "empty" };
}

/** Every meaningful code (worldwide markers ignored) must be inside the assignment; none at all is refused. */
export function assertInScope(countryCodes: readonly string[], countrySet: AdminCountrySet): void {
  if (isHqCountrySet(countrySet)) return;
  if (!tokensSubsetOfCountrySet(countryCodes, countrySet)) throw forbiddenException(ADMIN_GEO_OUT_OF_SCOPE);
}

/** HQ and region leads may change worldwide settings; country teams may not. */
export function assertCanMutateGlobal(access: AdminGeoAccess): void {
  if (!canMutateGlobalBrand(access.scope.kind)) throw forbiddenException(ADMIN_GEO_GLOBAL_REFUSED);
}
