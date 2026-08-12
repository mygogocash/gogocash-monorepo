import thaiPostalCodes from "./thaiPostalCodes.json";

/**
 * Postcode -> province ("State") / district ("City") for Thailand.
 *
 * Data: MIT, thailand-geography-data/thailand-geography-json. Regenerate with
 * `node scripts/generate-thai-postal-data.mjs`.
 *
 * Ambiguity is modelled, not hidden. A Thai postcode routinely covers several
 * districts, and eight cover two provinces — 83000 is Mueang Phuket (Phuket)
 * and Ko Yao (Phangnga), which the Phuket post office serves. Autofilling the
 * first row would put the wrong province on a customer's legal address without
 * anyone noticing, so a cross-province postcode resolves `province: null` and
 * leaves the choice to the person filling the form.
 */
export type ThaiPlaceName = {
  readonly en: string;
  readonly th: string;
};

export type ThaiDistrictMatch = ThaiPlaceName & {
  readonly districtCode: number;
  readonly provinceCode: number;
  readonly provinceEn: string;
  readonly provinceTh: string;
};

export type ThaiPostcodeMatch = {
  /** Null when the postcode spans more than one province. */
  readonly province: ThaiPlaceName | null;
  readonly provinceAmbiguous: boolean;
  /** Every district served by this postcode; length 1 means unambiguous. */
  readonly districts: readonly ThaiDistrictMatch[];
};

type Dataset = {
  provinces: Record<string, ThaiPlaceName>;
  districts: Record<string, { en: string; th: string; p: number }>;
  postcodes: Record<string, number[]>;
};

const data = thaiPostalCodes as unknown as Dataset;

const FIVE_DIGITS = /^\d{5}$/;

export function lookupThaiPostcode(input: string): ThaiPostcodeMatch | null {
  const postcode = input.trim();
  if (!FIVE_DIGITS.test(postcode)) return null;

  const districtCodes = data.postcodes[postcode];
  if (!districtCodes?.length) return null;

  const districts: ThaiDistrictMatch[] = [];
  for (const districtCode of districtCodes) {
    const district = data.districts[String(districtCode)];
    if (!district) continue;
    const province = data.provinces[String(district.p)];
    if (!province) continue;
    districts.push({
      districtCode,
      en: district.en,
      provinceCode: district.p,
      provinceEn: province.en,
      provinceTh: province.th,
      th: district.th,
    });
  }
  if (!districts.length) return null;

  const provinceCodes = new Set(districts.map((d) => d.provinceCode));
  const provinceAmbiguous = provinceCodes.size > 1;

  return {
    districts,
    province: provinceAmbiguous
      ? null
      : (data.provinces[String(districts[0].provinceCode)] ?? null),
    provinceAmbiguous,
  };
}
