import type { ThaiDistrictMatch, ThaiPlaceName } from "@mobile/data/thaiPostalLookup";
import type { ThaiPostcodeLookup } from "@mobile/data/thaiPostalLookupLoader";
import type { Locale } from "@mobile/i18n/locales";
import { getLocaleMessages, translateCopy } from "@mobile/i18n/messages";

import { partsFromDmy, yearLabel } from "../age/ageWheelModel";
import { walletLocale, walletMonthShort } from "../wallet/walletGuideModel";

import { PROFILE_INFO_GUIDE_COPY as COPY } from "./profileInfoGuideCopy";

/** "12 พ.ค. 2537" / "12 May 1994", as drawn; "" when no birthday is saved. */
export function birthdayWords(dmy: string, locale: string): string {
  const parts = partsFromDmy(dmy);
  if (!parts) return "";
  return `${parts.day} ${walletMonthShort(parts.month, walletLocale(locale))} ${yearLabel(parts.year, locale)}`;
}

/** Saved as the English country name; Thailand reads ไทย here, as drawn (the shared "Thailand" reads ประเทศไทย). */
export function countryWords(country: string, locale: Locale): string {
  if (country === "Thailand") return getLocaleMessages(locale).guideKeyedCountryThailand ?? country;
  return country ? translateCopy(country, locale) : "";
}

/**
 * Whether the server can change a linked email or phone yet. Until it can, the
 * row shows no เปลี่ยน button (owner, 2026-10-16: "built > hide … once the
 * server works > turn it up"). Turn each on with its ticket:
 * email #3518, phone #3519.
 */
export const PROFILE_INFO_CHANGE_READY = { email: false, phone: false } as const;

export type ContactAction = "add" | "change" | null;

/** An empty row offers เพิ่ม; a filled one offers เปลี่ยน only once that flow works. */
export function contactAction(value: string, changeReady: boolean): ContactAction {
  if (!value.trim()) return "add";
  return changeReady ? "change" : null;
}

const USER_ID_HEAD = 8;
const USER_ID_TAIL = 4;

/** "6704e1b2…7a91": the first 8 and the last 4, as drawn. */
export function shortUserId(id: string): string {
  if (id.length <= USER_ID_HEAD + USER_ID_TAIL + 1) return id;
  return `${id.slice(0, USER_ID_HEAD)}…${id.slice(-USER_ID_TAIL)}`;
}

export type ProfileGender = "male" | "female" | "unspecified" | "";

export const PROFILE_GENDER_OPTIONS: readonly Exclude<ProfileGender, "">[] = ["male", "female", "unspecified"];

/** The server keeps gender as free words; only the three the page offers count. */
export function normalizeGender(raw: unknown): ProfileGender {
  if (typeof raw !== "string") return "";
  const value = raw.trim().toLowerCase();
  return (PROFILE_GENDER_OPTIONS as readonly string[]).includes(value) ? (value as ProfileGender) : "";
}

const GENDER_WORDS: Readonly<Record<ProfileGender, string>> = {
  "": COPY.genderUnspecified,
  female: COPY.genderFemale,
  male: COPY.genderMale,
  unspecified: COPY.genderUnspecified,
};

/** Catalogue words for a gender; not set yet reads ไม่ระบุ, as drawn. */
export function genderLabel(gender: ProfileGender): string {
  return GENDER_WORDS[gender];
}

const PASSWORD_MIN_LENGTH = 6;

/** Step 2 of change password: at least 6 characters, typed the same twice. */
export function passwordStepError(next: string, confirm: string): "short" | "mismatch" | null {
  if (next.length < PASSWORD_MIN_LENGTH) return "short";
  return next === confirm ? null : "mismatch";
}

/** Two lines, as drawn: the street, then "district province postcode · country". Empty parts drop out. */
export function profileAddressLines(parts: { address: string; city: string; country: string; state: string; zip: string }): string[] {
  const region = [parts.city, parts.state, parts.zip].map((part) => part.trim()).filter(Boolean).join(" ");
  const place = [region, parts.country.trim()].filter(Boolean).join(" · ");
  return [parts.address.trim(), place].filter(Boolean);
}

export type PostcodeRegion =
  | { kind: "idle" }
  | { kind: "unknown" }
  | { kind: "found"; state: string; city: string; provinces: ThaiPlaceName[]; districts: ThaiDistrictMatch[] };

const FIVE_DIGITS = /^\d{5}$/;

/**
 * The postcode fills province and district (Thailand only). One district fills
 * both; several leave the district to pick; a postcode across two provinces
 * leaves both to pick rather than guess a legal address.
 */
export function regionForPostcode(lookup: ThaiPostcodeLookup | null, isThailand: boolean, zip: string): PostcodeRegion {
  const postcode = zip.trim();
  if (!isThailand || !lookup || !FIVE_DIGITS.test(postcode)) return { kind: "idle" };
  const match = lookup(postcode);
  if (!match) return { kind: "unknown" };
  const provinces: ThaiPlaceName[] = [];
  for (const district of match.districts) {
    if (!provinces.some((province) => province.en === district.provinceEn)) {
      provinces.push({ en: district.provinceEn, th: district.provinceTh });
    }
  }
  return {
    city: match.districts.length === 1 ? match.districts[0].en : "",
    districts: [...match.districts],
    kind: "found",
    provinces,
    state: match.province?.en ?? "",
  };
}

/** Province and district are saved in English; a Thai reader sees the Thai names from the postcode list. */
export function placeNames(
  lookup: ThaiPostcodeLookup | null,
  zip: string,
  state: string,
  city: string,
  locale: string,
): { city: string; state: string } {
  const match = locale === "th" && lookup ? lookup(zip) : null;
  if (!match) return { city, state };
  const province = match.districts.find((district) => district.provinceEn === state);
  const district = match.districts.find((entry) => entry.en === city);
  return { city: district?.th ?? city, state: province?.provinceTh ?? state };
}
