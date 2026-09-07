/**
 * Country registry (Country OS Phase 3).
 *
 * Launch and payout brakes stay on `market_availability`. This document is
 * identity only: ISO-2, display name, timezone, locale ids this binary can
 * serve, closed payout rails, and fee lane. Create country inserts a row.
 * It does not compile a new binary, add GCash/MoMo, or ship a locale pack.
 *
 * Unknown iso2 is fail-closed (not launched), never folded to TH on read.
 */

export const COUNTRY_FEE_LANES = ["USD", "THB"] as const;
export type CountryFeeLane = (typeof COUNTRY_FEE_LANES)[number];

/**
 * Locale packs as data. `en`/`th`/`vi` have catalogs in this binary.
 * `fil`/`lo`/`id`/`ms` are identity packs: Create country may attach them,
 * the language picker only offers a pack once its catalog ships.
 */
export const COUNTRY_LOCALE_PACKS = [
  { id: "en", label: "English", shipped: true },
  { id: "th", label: "ไทย", shipped: true },
  { id: "vi", label: "Tiếng Việt", shipped: true },
  { id: "fil", label: "Filipino", shipped: false },
  { id: "lo", label: "ລາວ", shipped: false },
  { id: "id", label: "Bahasa Indonesia", shipped: false },
  { id: "ms", label: "Bahasa Melayu", shipped: false },
] as const;

export const COUNTRY_LOCALE_IDS = COUNTRY_LOCALE_PACKS.map((pack) => pack.id);
export type CountryLocaleId = (typeof COUNTRY_LOCALE_PACKS)[number]["id"];

export const SHIPPED_LOCALE_IDS = COUNTRY_LOCALE_PACKS.filter(
  (pack) => pack.shipped,
).map((pack) => pack.id);

export const COUNTRY_PAYOUT_RAILS = ["bank", "promptpay", "crypto"] as const;
export type CountryPayoutRail = (typeof COUNTRY_PAYOUT_RAILS)[number];

export type CountryRecord = {
  iso2: string;
  name: string;
  timezone: string;
  locale_ids: CountryLocaleId[];
  payout_rails: CountryPayoutRail[];
  fee_lane: CountryFeeLane;
};

/**
 * Compiled seed for the four launch markets. Boot `$setOnInsert` upserts every
 * ISO-3166 row (see `buildIso3166CountrySeed`); these four plus identity tenants
 * keep their authored locale packs and rails when that seed runs.
 * Create country does not replace this list — it appends a row.
 */
export const COMPILED_COUNTRIES: readonly CountryRecord[] = [
  {
    iso2: "TH",
    name: "Thailand",
    timezone: "Asia/Bangkok",
    locale_ids: ["en", "th"],
    payout_rails: ["bank", "promptpay", "crypto"],
    fee_lane: "THB",
  },
  {
    iso2: "VN",
    name: "Vietnam",
    timezone: "Asia/Ho_Chi_Minh",
    locale_ids: ["en", "vi"],
    payout_rails: ["crypto"],
    fee_lane: "USD",
  },
  {
    iso2: "PH",
    name: "Philippines",
    timezone: "Asia/Manila",
    locale_ids: ["en", "fil"],
    payout_rails: ["crypto"],
    fee_lane: "USD",
  },
  {
    iso2: "LA",
    name: "Laos",
    timezone: "Asia/Vientiane",
    locale_ids: ["en", "lo"],
    payout_rails: ["crypto"],
    fee_lane: "USD",
  },
];

/** Compiled seed ISO-2 codes, in seed order. Runtime lists come from the registry. */
export const COMPILED_COUNTRY_CODES: readonly string[] = COMPILED_COUNTRIES.map(
  (country) => country.iso2,
);

/**
 * Identity tenants the binary already knows how to merchandise.
 * Not launch/payout markets — those stay `COMPILED_COUNTRY_CODES` until
 * Availability + a fee rule + a paid receipt. Create country can still
 * append rows beyond this list.
 */
export const IDENTITY_COUNTRIES: readonly CountryRecord[] = [
  {
    iso2: "ID",
    name: "Indonesia",
    timezone: "Asia/Jakarta",
    locale_ids: ["en", "id"],
    payout_rails: ["crypto"],
    fee_lane: "USD",
  },
  {
    iso2: "SG",
    name: "Singapore",
    timezone: "Asia/Singapore",
    locale_ids: ["en"],
    payout_rails: ["crypto"],
    fee_lane: "USD",
  },
  {
    iso2: "MY",
    name: "Malaysia",
    timezone: "Asia/Kuala_Lumpur",
    locale_ids: ["en", "ms"],
    payout_rails: ["crypto"],
    fee_lane: "USD",
  },
  {
    iso2: "MM",
    name: "Myanmar",
    timezone: "Asia/Yangon",
    locale_ids: ["en"],
    payout_rails: ["crypto"],
    fee_lane: "USD",
  },
];

export const IDENTITY_COUNTRY_CODES: readonly string[] = IDENTITY_COUNTRIES.map(
  (country) => country.iso2,
);

export const SEEDED_COUNTRIES: readonly CountryRecord[] = [
  ...COMPILED_COUNTRIES,
  ...IDENTITY_COUNTRIES,
];

export const SEEDED_COUNTRY_CODES: readonly string[] = SEEDED_COUNTRIES.map(
  (country) => country.iso2,
);

/**
 * Markets that own public CMS docs. Empty stays empty — never leak Thai art.
 * ISO-3166 seed countries (US/FR/…) are browse regions, not CMS tenants.
 */
export const PUBLIC_CMS_COUNTRY_QUERY_CODES: readonly string[] = [
  ...COMPILED_COUNTRY_CODES,
  "ID",
  "MY",
  "MM",
];

/**
 * Browse regions that keep Thai public CMS until HQ uploads local art.
 * SG is intentional; TW/CN/JP are picker chrome that must not blank to empty.
 */
export const PUBLIC_CMS_COUNTRY_QUERY_OMIT_CODES: readonly string[] = [
  "SG",
  "TW",
  "CN",
  "JP",
];

/**
 * Append `?country=` only for markets that own CMS docs (compiled + ID/MY/MM).
 * ISO-seed picker chrome (US/FR/…) and the omit set (SG/TW/CN/JP) keep today's
 * Thai public read — otherwise a Mac on en-US blanks home banners against an
 * empty `banner-home?country=US`. SEA and non-ISO region codes never reach
 * here (`resolveApiCountryParam` returns undefined).
 *
 * Allowlist is the only gate. Omit is documentation of picker chrome that must
 * not be added to the allowlist — checking omit first would leak Thai art into
 * VN if someone later put VN on that list.
 */
export function shouldAppendPublicCmsCountryQuery(
  country: string | null | undefined,
): boolean {
  const code = parseIso2(country);
  if (!code) return false;
  return PUBLIC_CMS_COUNTRY_QUERY_CODES.includes(code);
}

export function countryByIso2(
  iso2: string,
  countries: readonly CountryRecord[] = SEEDED_COUNTRIES,
): CountryRecord | undefined {
  return countries.find((country) => country.iso2 === iso2);
}

/**
 * IANA timezone for a market. Unknown or missing iso2 fail closed to
 * Asia/Bangkok — the same fallback popup windows use. Does not change Quest TZ.
 */
export function countryTimezone(
  iso2: string | undefined,
  countries: readonly CountryRecord[] = SEEDED_COUNTRIES,
): string {
  if (!iso2) return "Asia/Bangkok";
  return countryByIso2(iso2, countries)?.timezone ?? "Asia/Bangkok";
}

export function countryLabel(
  iso2: string,
  countries: readonly CountryRecord[] = SEEDED_COUNTRIES,
): string {
  return countryByIso2(iso2, countries)?.name ?? iso2;
}

export const COUNTRY_ALREADY_EXISTS_MESSAGE =
  "A country with this ISO-2 already exists.";

export const COUNTRY_UNKNOWN_LOCALE_MESSAGE =
  "locale_ids must be locale packs this binary knows (en, th, vi, fil, lo, id, ms). Unshipped packs are identity until a catalog lands.";

export const COUNTRY_UNKNOWN_PAYOUT_RAIL_MESSAGE =
  "payout_rails must be bank, promptpay, or crypto. GCash/MoMo wait on the local-fiat payout trigger.";

export function isCountryFeeLane(value: unknown): value is CountryFeeLane {
  return (
    typeof value === "string" &&
    (COUNTRY_FEE_LANES as readonly string[]).includes(value)
  );
}

export function isCountryLocaleId(value: unknown): value is CountryLocaleId {
  return (
    typeof value === "string" &&
    (COUNTRY_LOCALE_IDS as readonly string[]).includes(value)
  );
}

export function isCountryPayoutRail(
  value: unknown,
): value is CountryPayoutRail {
  return (
    typeof value === "string" &&
    (COUNTRY_PAYOUT_RAILS as readonly string[]).includes(value)
  );
}

export function isIso2(value: unknown): value is string {
  return typeof value === "string" && /^[A-Z]{2}$/.test(value.trim());
}

export function parseIso2(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const code = value.trim().toUpperCase();
  return /^[A-Z]{2}$/.test(code) ? code : undefined;
}
