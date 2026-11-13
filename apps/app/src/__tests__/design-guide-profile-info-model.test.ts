import { describe, expect, it } from "vitest";

import type { ThaiPostcodeMatch } from "@mobile/data/thaiPostalLookup";
import type { ThaiPostcodeLookup } from "@mobile/data/thaiPostalLookupLoader";
import { PROFILE_INFO_GUIDE_COPY as COPY } from "@mobile/screens/guide/profileInfo/profileInfoGuideCopy";
import {
  PROFILE_INFO_CHANGE_READY,
  birthdayWords,
  contactAction,
  genderLabel,
  normalizeGender,
  passwordStepError,
  placeNames,
  profileAddressLines,
  regionForPostcode,
  shortUserId,
} from "@mobile/screens/guide/profileInfo/profileInfoGuideModel";

/*
 * Personal Information, design H (canvas v200, approved 2026-10-15/16): the
 * rules behind the page — which contact buttons show, the short user ID, the
 * gender words, the address lines and the postcode → province / district fill.
 */

const district = (en: string, th: string, provinceEn: string, provinceTh: string) => ({
  districtCode: 1,
  en,
  provinceCode: 10,
  provinceEn,
  provinceTh,
  th,
});

const MATCHES: Record<string, ThaiPostcodeMatch> = {
  "10330": {
    districts: [district("Pathum Wan", "ปทุมวัน", "Bangkok", "กรุงเทพมหานคร")],
    province: { en: "Bangkok", th: "กรุงเทพมหานคร" },
    provinceAmbiguous: false,
  },
  "10110": {
    districts: [
      district("Khlong Toei", "คลองเตย", "Bangkok", "กรุงเทพมหานคร"),
      district("Watthana", "วัฒนา", "Bangkok", "กรุงเทพมหานคร"),
    ],
    province: { en: "Bangkok", th: "กรุงเทพมหานคร" },
    provinceAmbiguous: false,
  },
  "83000": {
    districts: [
      district("Mueang Phuket", "เมืองภูเก็ต", "Phuket", "ภูเก็ต"),
      district("Ko Yao", "เกาะยาว", "Phangnga", "พังงา"),
    ],
    province: null,
    provinceAmbiguous: true,
  },
};
const lookup: ThaiPostcodeLookup = (input) => MATCHES[input.trim()] ?? null;

describe("Personal Information design · model", () => {
  it("contactAction > given no value > then the row offers add", () => {
    expect(contactAction("", false)).toBe("add");
    expect(contactAction("  ", true)).toBe("add");
  });

  it("contactAction > given a value and a change flow that is not ready > then the row shows no button", () => {
    expect(contactAction("somchai@example.com", false)).toBeNull();
  });

  it("contactAction > given a value and a ready change flow > then the row offers change", () => {
    expect(contactAction("+66812345678", true)).toBe("change");
  });

  it("change flows > given today > then email change (#3664) stays hidden and phone change (#3665) is on", () => {
    expect(PROFILE_INFO_CHANGE_READY).toEqual({ email: false, phone: true });
  });

  it("shortUserId > given a long ID > then keeps the first 8 and last 4 around an ellipsis", () => {
    expect(shortUserId("6704e1b2c3d4e5f6a7b87a91")).toBe("6704e1b2…7a91");
  });

  it("shortUserId > given a short ID > then shows it whole", () => {
    expect(shortUserId("sample-user")).toBe("sample-user");
  });

  it("normalizeGender > given stored words in any case > then one of male, female, unspecified or empty", () => {
    expect(normalizeGender("Male")).toBe("male");
    expect(normalizeGender(" female ")).toBe("female");
    expect(normalizeGender("unspecified")).toBe("unspecified");
    expect(normalizeGender("")).toBe("");
    expect(normalizeGender("something else")).toBe("");
    expect(normalizeGender(undefined)).toBe("");
  });

  it("genderLabel > given each value > then the drawn words, and not-set reads as not specified", () => {
    expect(genderLabel("male")).toBe(COPY.genderMale);
    expect(genderLabel("female")).toBe(COPY.genderFemale);
    expect(genderLabel("unspecified")).toBe(COPY.genderUnspecified);
    expect(genderLabel("")).toBe(COPY.genderUnspecified);
  });

  it("passwordStepError > given a new password under 6 characters > then short", () => {
    expect(passwordStepError("12345", "12345")).toBe("short");
  });

  it("passwordStepError > given two different passwords > then mismatch", () => {
    expect(passwordStepError("123456", "1234567")).toBe("mismatch");
  });

  it("passwordStepError > given a matching password of 6 or more > then none", () => {
    expect(passwordStepError("secret1", "secret1")).toBeNull();
  });

  it("profileAddressLines > given a full Thai address > then the street, then district province postcode · country", () => {
    expect(
      profileAddressLines({ address: "99 ถนนพระราม 1", city: "ปทุมวัน", country: "ไทย", state: "กรุงเทพมหานคร", zip: "10330" }),
    ).toEqual(["99 ถนนพระราม 1", "ปทุมวัน กรุงเทพมหานคร 10330 · ไทย"]);
  });

  it("profileAddressLines > given only some parts > then skips the empty ones", () => {
    expect(profileAddressLines({ address: "", city: "", country: "Japan", state: "", zip: "" })).toEqual(["Japan"]);
    expect(profileAddressLines({ address: "", city: "", country: "", state: "", zip: "" })).toEqual([]);
  });

  it("regionForPostcode > given another country or an unfinished postcode > then nothing to fill", () => {
    expect(regionForPostcode(lookup, false, "10330")).toEqual({ kind: "idle" });
    expect(regionForPostcode(lookup, true, "103")).toEqual({ kind: "idle" });
    expect(regionForPostcode(null, true, "10330")).toEqual({ kind: "idle" });
  });

  it("regionForPostcode > given a five-digit postcode the list does not know > then unknown", () => {
    expect(regionForPostcode(lookup, true, "10999")).toEqual({ kind: "unknown" });
  });

  it("regionForPostcode > given a postcode with one district > then province and district are filled", () => {
    expect(regionForPostcode(lookup, true, "10330")).toMatchObject({ city: "Pathum Wan", kind: "found", state: "Bangkok" });
  });

  it("regionForPostcode > given a postcode with two districts > then the province is filled and the district is left to pick from those two", () => {
    const region = regionForPostcode(lookup, true, "10110");
    expect(region).toMatchObject({ city: "", kind: "found", state: "Bangkok" });
    expect(region.kind === "found" ? region.districts.map((d) => d.en) : []).toEqual(["Khlong Toei", "Watthana"]);
  });

  it("regionForPostcode > given a postcode across two provinces > then both are offered and nothing is guessed", () => {
    const region = regionForPostcode(lookup, true, "83000");
    expect(region).toMatchObject({ city: "", kind: "found", state: "" });
    expect(region.kind === "found" ? region.provinces.map((p) => p.en) : []).toEqual(["Phuket", "Phangnga"]);
  });

  it("birthdayWords > given a saved birthday > then day, short month and year as drawn (Buddhist year in Thai)", () => {
    expect(birthdayWords("12-05-1994", "th")).toBe("12 พ.ค. 2537");
    expect(birthdayWords("12-05-1994", "en")).toBe("12 May 1994");
    expect(birthdayWords("", "th")).toBe("");
  });

  it("placeNames > given saved English names and a Thai reader > then the Thai names from the postcode list", () => {
    expect(placeNames(lookup, "10330", "Bangkok", "Pathum Wan", "th")).toEqual({ city: "ปทุมวัน", state: "กรุงเทพมหานคร" });
  });

  it("placeNames > given an English reader, no list yet or an unknown name > then the saved words as they are", () => {
    expect(placeNames(lookup, "10330", "Bangkok", "Pathum Wan", "en")).toEqual({ city: "Pathum Wan", state: "Bangkok" });
    expect(placeNames(null, "10330", "Bangkok", "Pathum Wan", "th")).toEqual({ city: "Pathum Wan", state: "Bangkok" });
    expect(placeNames(lookup, "10330", "Bangkok", "Somewhere", "th")).toEqual({ city: "Somewhere", state: "กรุงเทพมหานคร" });
  });
});
