import type { RegionCode } from "@mobile/i18n/regionTypes";

const SOUTHEAST_ASIA_REGION_CODES = [
  "TH",
  "VN",
  "SG",
  "MY",
  "MM",
  "ID",
  "PH",
  "LA",
] as const;

const REGION_COUNTRY_ALIASES: Record<string, readonly string[]> = {
  TH: ["th", "thailand"],
  TW: ["tw", "taiwan"],
  CN: ["cn", "china"],
  JP: ["jp", "japan"],
  SG: ["sg", "singapore"],
  MY: ["my", "malaysia"],
  MM: ["mm", "myanmar", "burma"],
  ID: ["id", "indonesia"],
  PH: ["ph", "philippines"],
  VN: ["vn", "vietnam"],
  LA: ["la", "laos"],
};

function parseCountryTokens(countries: string | undefined): string[] {
  return (countries ?? "")
    .split(",")
    .map((token) => token.trim().toLowerCase())
    .filter(Boolean);
}

function countryTokenMatchesRegion(token: string, regionCode: string): boolean {
  const normalizedRegion = regionCode.trim().toUpperCase();
  const aliases = REGION_COUNTRY_ALIASES[normalizedRegion] ?? [normalizedRegion.toLowerCase()];
  return aliases.includes(token);
}

export function resolveApiCountryParam(regionCode: string): string | undefined {
  const normalized = regionCode.trim().toUpperCase();
  if (!normalized || normalized === "SEA") {
    return undefined;
  }
  return normalized;
}

/**
 * Membership market on the session, if the account has one. Distinct from the
 * browse picker: a VN member who still has TH in the globe is still VN.
 */
export function sessionMembershipMarket(
  session: { market?: unknown } | null | undefined,
): string | undefined {
  if (typeof session?.market !== "string") {
    return undefined;
  }
  const market = session.market.trim().toUpperCase();
  return market || undefined;
}

/**
 * Catalog `?country=` for brand / store / product reads. Signed-in launch
 * market wins; logged-out (or a session with no market yet) uses the picker.
 */
export function resolveCatalogCountry(
  sessionMarket: string | null | undefined,
  region: string,
): string {
  return sessionMembershipMarket({ market: sessionMarket }) ?? region.trim().toUpperCase();
}

export function offerMatchesRegion(
  countries: string | undefined,
  regionCode: RegionCode | string,
  isGlobal?: boolean,
): boolean {
  if (isGlobal === true) {
    return true;
  }

  const normalizedRegion = regionCode.trim().toUpperCase();
  const countryTokens = parseCountryTokens(countries);

  // #728: a legacy "International" / "Global" country token means the offer is
  // available in every market (parity with the API countryFilterRegex), so it
  // must appear on any region's browse — e.g. Ninja Wifi (International) on TH.
  if (countryTokens.some((token) => token === "international" || token === "global")) {
    return true;
  }

  if (normalizedRegion === "SEA") {
    return countryTokens.some((token) =>
      SOUTHEAST_ASIA_REGION_CODES.some((code) => countryTokenMatchesRegion(token, code)),
    );
  }

  if (countryTokens.length === 0) {
    // Legacy offers without country metadata stay visible until admin tags them.
    return true;
  }

  return countryTokens.some((token) => countryTokenMatchesRegion(token, normalizedRegion));
}

export function filterCatalogItemsByRegion<T extends { countries?: string; isGlobal?: boolean }>(
  items: readonly T[],
  regionCode: RegionCode | string,
): T[] {
  return items.filter((item) =>
    offerMatchesRegion(item.countries, regionCode, item.isGlobal),
  );
}
