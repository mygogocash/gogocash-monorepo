import {
  regionCodeToFlagEmoji,
  resolveRegionPickerOption,
  type RegionPickerOption,
} from "@mobile/i18n/regionPickerOptions";
import { SEA_REGION_CODE } from "@mobile/i18n/regionTypes";

/**
 * The "Shopping in" chip and its "Where do you shop?" sheet (owner pick A1,
 * 2026-10-24). One runtime UI flag (PostHog, boolean) turns the chip on, on the
 * sign-in page and the first-launch onboarding alike. Off by default: the owner
 * turns it on. UI only: the region it sets is the one the app already uses.
 */
export const SHOPPING_COUNTRY_CHIP_FLAG_KEY = "signin-shopping-country-chip-v1";
export const SHOPPING_COUNTRY_CHIP_FLAG_DEFAULT = false;

/**
 * In English; tc() reads each in the member's language (mobile overlay keys
 * shoppingCountry*). The drawing's "Change it any time in Settings" is not true
 * here: once an account exists its market is set by the account and Settings
 * locks the country, so the line says what does happen. The detected caption
 * says "device settings", not "location": the app reads the phone's region
 * setting, never its position.
 */
export const SHOPPING_COUNTRY_COPY = {
  chipPrefix: "Shopping in",
  chipLabel: "Shopping in {country}. Change country",
  title: "Where do you shop?",
  body: "You'll see stores and cashback for this country. When you sign up, your account is set to this country.",
  search: "Search country",
  detected: "Based on your device settings",
  allCountries: "All countries",
  seaLine: "Browse stores from every country",
  noMatch: "No matching countries",
} as const;

/** Each country's own name, as drawn; shown verbatim, never translated. */
export const REGION_NATIVE_NAMES: Readonly<Record<string, string>> = {
  CN: "中国",
  JP: "日本",
  LA: "ລາວ",
  MM: "မြန်မာ",
  PH: "Pilipinas",
  TH: "ไทย",
  TW: "台灣",
  VN: "Việt Nam",
};

export type ShoppingCountryRow = {
  readonly code: string;
  readonly flag: string;
  /** In the member's language. */
  readonly label: string;
  /** The country's own name, when the label does not already read it. */
  readonly native: string | null;
  /** The Southeast Asia row: every country's stores. */
  readonly sea: boolean;
};

type ShoppingCountryRows = {
  readonly current: ShoppingCountryRow | null;
  /** A to Z in the member's language; never the current country or Southeast Asia. */
  readonly others: readonly ShoppingCountryRow[];
  /** Last, unless it is the current choice. */
  readonly sea: ShoppingCountryRow | null;
};

/** NFC first: some keyboards send Vietnamese as base letters plus combining marks. */
function fold(value: string): string {
  return value.normalize("NFC").toLocaleLowerCase();
}

function toRow(
  option: RegionPickerOption,
  localize: (english: string) => string,
): ShoppingCountryRow {
  const label = localize(option.label);
  const own = REGION_NATIVE_NAMES[option.code] ?? null;
  return {
    code: option.code,
    flag: option.flag,
    label,
    native: own && !fold(label).includes(fold(own)) ? own : null,
    sea: option.code === SEA_REGION_CODE,
  };
}

function fallbackOption(region: string): RegionPickerOption {
  const code = region.trim().toUpperCase();
  return { code, flag: regionCodeToFlagEmoji(code), label: code };
}

/**
 * The sheet's rows: the current region on top (even one outside the list, such
 * as a detected US phone), every other listed country A to Z, Southeast Asia
 * last. A search keeps the rows whose English name, name in the member's
 * language or own name holds it.
 */
export function buildShoppingCountryRows({
  locale,
  localize,
  options,
  query,
  region,
}: {
  options: readonly RegionPickerOption[];
  region: string;
  query: string;
  localize: (english: string) => string;
  locale: string;
}): ShoppingCountryRows {
  const currentOption =
    resolveRegionPickerOption(options, region) ?? fallbackOption(region);
  const needle = fold(query.trim());
  const matches = (option: RegionPickerOption, row: ShoppingCountryRow) =>
    !needle ||
    [option.label, row.label, row.native ?? ""].some(
      (name) => name && fold(name).includes(needle),
    );
  const keep = (
    option: RegionPickerOption | undefined,
  ): ShoppingCountryRow | null => {
    if (!option) return null;
    const row = toRow(option, localize);
    return matches(option, row) ? row : null;
  };

  const others = options
    .filter(
      (option) =>
        option.code !== currentOption.code && option.code !== SEA_REGION_CODE,
    )
    .map((option) => keep(option))
    .filter((row): row is ShoppingCountryRow => row !== null)
    .sort((a, b) => a.label.localeCompare(b.label, locale));

  const seaOption =
    currentOption.code === SEA_REGION_CODE
      ? undefined
      : options.find((option) => option.code === SEA_REGION_CODE);

  return { current: keep(currentOption), others, sea: keep(seaOption) };
}

/** What the chip reads: the current region's flag and name in the member's language. */
export function shoppingCountryChoice(
  options: readonly RegionPickerOption[],
  region: string,
  localize: (english: string) => string,
): { flag: string; label: string } {
  const option =
    resolveRegionPickerOption(options, region) ?? fallbackOption(region);
  return { flag: option.flag, label: localize(option.label) };
}
