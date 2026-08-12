import { describe, expect, it } from "vitest";

import thaiPostalCodes from "./thaiPostalCodes.json";
import {
  lookupThaiPostcode,
  type ThaiDistrictMatch,
} from "./thaiPostalLookup";

/**
 * Slice 1 of the Country & region rework: resolve a Thai postcode to its
 * province ("State") and district ("City").
 *
 * The dataset is real and messy — a postcode can cover several districts, and
 * eight cover two provinces (83000 is Mueang Phuket in Phuket AND Ko Yao in
 * Phangnga, which the Phuket post office serves). The lookup must report that
 * ambiguity rather than silently pick the first row, because "silently picked
 * the wrong province" is the failure a user would never notice on a form that
 * autofills itself.
 */
describe("lookupThaiPostcode", () => {
  it("records the immutable upstream revision and bundled MIT notice", () => {
    expect(thaiPostalCodes._meta).toMatchObject({
      license: "MIT",
      licenseFile: "apps/app/src/data/thaiPostalCodes.LICENSE.txt",
      sourceRevision: "b8b3fb91c7df1129ff5b43cb46f7fcffadd2156b",
    });
    expect(thaiPostalCodes._meta.source).toContain(
      thaiPostalCodes._meta.sourceRevision,
    );
    expect(thaiPostalCodes._meta.copyright).toBe(
      "Copyright (c) 2023-Present Joe Takara",
    );
    expect(thaiPostalCodes._meta.licenseText).toContain(
      "The above copyright notice and this permission notice shall be included",
    );
  });

  it("given an unambiguous postcode > then resolves both province and district", () => {
    const result = lookupThaiPostcode("50000");
    expect(result?.province).toMatchObject({ en: "Chiang Mai" });
    expect(result?.districts).toHaveLength(1);
    expect(result?.districts[0]).toMatchObject({ en: "Mueang Chiang Mai" });
  });

  it("carries Thai names alongside English", () => {
    const result = lookupThaiPostcode("10200");
    expect(result?.province).toMatchObject({
      en: "Bangkok",
      th: "กรุงเทพมหานคร",
    });
    expect(result?.districts[0]).toMatchObject({ th: "พระนคร" });
  });

  it("given a postcode covering several districts in ONE province > then the province resolves and the districts are offered as choices", () => {
    const result = lookupThaiPostcode("10120");
    expect(result?.province).toMatchObject({ en: "Bangkok" });
    expect(result?.districts.length).toBeGreaterThan(1);
    expect(result?.districts.map((d) => d.en)).toContain("Sathon");
    // one province, so autofilling it is safe
    expect(result?.provinceAmbiguous).toBe(false);
  });

  it("given a postcode spanning two provinces > then it refuses to guess the province", () => {
    // 83000: Mueang Phuket (Phuket) and Ko Yao (Phangnga).
    const result = lookupThaiPostcode("83000");
    expect(result?.provinceAmbiguous).toBe(true);
    expect(result?.province).toBeNull();
    const provinces = result?.districts.map((d) => d.provinceEn) ?? [];
    expect(new Set(provinces).size).toBe(2);
    expect(provinces).toContain("Phuket");
    expect(provinces).toContain("Phangnga");
  });

  it("given anything that is not a known 5-digit postcode > then returns null", () => {
    for (const input of ["", "1020", "102000", "abcde", "00000", "99999", " "]) {
      expect(lookupThaiPostcode(input)).toBeNull();
    }
  });

  it("tolerates surrounding whitespace, since the field is free text", () => {
    expect(lookupThaiPostcode(" 50000 ")?.province?.en).toBe("Chiang Mai");
  });

  it("is a pure lookup — a caller cannot mutate the shared dataset", () => {
    const first = lookupThaiPostcode("10120");
    const originalLength = first?.districts.length ?? 0;
    // The type is readonly; this casts past it to prove the runtime array is a
    // fresh copy rather than a reference into the imported JSON.
    (first?.districts as ThaiDistrictMatch[]).pop();
    expect(lookupThaiPostcode("10120")?.districts).toHaveLength(originalLength);
  });
});
