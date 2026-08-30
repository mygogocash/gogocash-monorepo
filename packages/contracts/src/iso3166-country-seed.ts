/**
 * ISO-3166-1 alpha-2 country seed for the global launch registry (#2185 Phase 2a).
 *
 * Compiled + identity rows keep their authored locale packs and rails.
 * Every other ISO-2 gets English + crypto + USD lane with a primary IANA tz
 * from the committed map. Boot uses `$setOnInsert` so operator renames survive.
 */

import type { CountryRecord } from "./country-registry.ts";
import { SEEDED_COUNTRIES } from "./country-registry.ts";
import { ISO3166_ALPHA2_CODES } from "./generated/iso3166-alpha2.ts";
import { ISO3166_PRIMARY_TZ } from "./generated/iso3166-primary-tz.ts";

const seededByIso2 = new Map(
  SEEDED_COUNTRIES.map((country) => [country.iso2, country] as const),
);

const displayNames =
  typeof Intl !== "undefined" && typeof Intl.DisplayNames === "function"
    ? new Intl.DisplayNames(["en"], { type: "region" })
    : null;

function englishRegionName(iso2: string): string {
  const labeled = displayNames?.of(iso2);
  if (labeled && labeled !== iso2) return labeled;
  return iso2;
}

function primaryTimezone(iso2: string): string {
  return ISO3166_PRIMARY_TZ[iso2] || "Etc/UTC";
}

/**
 * Full boot seed: one CountryRecord per ISO-3166 alpha-2 code.
 * Seeded launch/identity rows win byte-for-byte over generated defaults.
 */
export function buildIso3166CountrySeed(): readonly CountryRecord[] {
  return ISO3166_ALPHA2_CODES.map((iso2) => {
    const seeded = seededByIso2.get(iso2);
    if (seeded) return { ...seeded };
    return {
      iso2,
      name: englishRegionName(iso2),
      timezone: primaryTimezone(iso2),
      locale_ids: ["en"],
      payout_rails: ["crypto"],
      fee_lane: "USD",
    };
  });
}

export { ISO3166_ALPHA2_CODES };

export function iso3166PrimaryTimezoneMap(): Readonly<Record<string, string>> {
  return ISO3166_PRIMARY_TZ;
}
