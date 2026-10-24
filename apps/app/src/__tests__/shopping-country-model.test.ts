import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";
import { buildRegionPickerOptions } from "@mobile/i18n/regionPickerOptions";
import {
  buildShoppingCountryRows,
  REGION_NATIVE_NAMES,
  SHOPPING_COUNTRY_CHIP_FLAG_DEFAULT,
  SHOPPING_COUNTRY_CHIP_FLAG_KEY,
  SHOPPING_COUNTRY_COPY,
  shoppingCountryChoice,
} from "@mobile/screens/guide/signin/shoppingCountryModel";

/*
 * The "Where do you shop?" sheet (owner pick A1, 2026-10-24): the current
 * country on top, every other country A to Z with its own name where that
 * differs, Southeast Asia last, and a search over English and native names.
 */

// The brand-shell cold start: what the sheet lists before (or without) the registry.
const OPTIONS = buildRegionPickerOptions([]);
const english = (value: string) => value;
const thai = (value: string) => translateCopy(value, "th");

function rows(region: string, query = "", localize = english, locale = "en") {
  return buildShoppingCountryRows({
    locale,
    localize,
    options: OPTIONS,
    query,
    region,
  });
}

const codes = (list: readonly { code: string }[]) =>
  list.map((row) => row.code);

describe("buildShoppingCountryRows", () => {
  it("given Thailand > puts it on top, every other country A to Z after, and Southeast Asia last", () => {
    const result = rows("TH");
    expect(result.current?.code).toBe("TH");
    expect(result.current?.label).toBe("Thailand");
    expect(codes(result.others)).toEqual([
      "CN",
      "ID",
      "JP",
      "LA",
      "MY",
      "MM",
      "PH",
      "SG",
      "TW",
      "VN",
    ]);
    expect(result.sea?.code).toBe("SEA");
    expect(result.sea?.sea).toBe(true);
  });

  it("given a country > shows its own name only where it differs from the English one", () => {
    const result = rows("TH");
    expect(result.current?.native).toBe("ไทย");
    const native = Object.fromEntries(
      result.others.map((row) => [row.code, row.native]),
    );
    expect(native).toEqual({
      CN: "中国",
      ID: null,
      JP: "日本",
      LA: "ລາວ",
      MM: "မြန်မာ",
      MY: null,
      PH: "Pilipinas",
      SG: null,
      TW: "台灣",
      VN: "Việt Nam",
    });
  });

  it("given a Thai member > lists names in Thai and drops an own name the Thai name already holds", () => {
    const result = rows("TH", "", thai, "th");
    expect(result.current?.label).toBe("ประเทศไทย");
    // ประเทศไทย already reads ไทย; Laos's own name is in Lao script, so it stays.
    expect(result.current?.native).toBeNull();
    expect(result.others.find((row) => row.code === "LA")?.native).toBe("ລາວ");
  });

  it("given Southeast Asia is the current choice > it sits on top and is not repeated at the end", () => {
    const result = rows("SEA");
    expect(result.current?.code).toBe("SEA");
    expect(result.current?.sea).toBe(true);
    expect(result.sea).toBeNull();
    expect(codes(result.others)).toContain("TH");
  });

  it("given a search in English > keeps only the countries whose name matches", () => {
    const result = rows("TH", "jap");
    expect(result.current).toBeNull();
    expect(codes(result.others)).toEqual(["JP"]);
    expect(result.sea).toBeNull();
  });

  it("given a search in a country's own script > finds it", () => {
    expect(codes(rows("TH", "ລາວ").others)).toEqual(["LA"]);
    expect(codes(rows("JP", "ไทย").others)).toEqual(["TH"]);
    expect(rows("JP", "ไทย").current).toBeNull();
  });

  it("given a search for the current country's own name > keeps the current row", () => {
    expect(rows("TH", "ไทย").current?.code).toBe("TH");
    expect(rows("TH", "ไทย").others).toEqual([]);
  });

  it("given a Thai member searching in Thai > matches the Thai name", () => {
    expect(codes(rows("TH", "ญี่ปุ่น", thai, "th").others)).toEqual(["JP"]);
  });

  it("given a Vietnamese name typed in decomposed form > still matches", () => {
    // Some keyboards send "Việt" as base letters plus combining marks.
    expect(codes(rows("TH", "Việt".normalize("NFD")).others)).toEqual(["VN"]);
  });

  it("given a search with no match > returns nothing at all", () => {
    expect(rows("TH", "zzz")).toEqual({ current: null, others: [], sea: null });
  });

  it("given a search for Southeast Asia > keeps that row", () => {
    expect(rows("TH", "southeast").sea?.code).toBe("SEA");
  });

  it("given a region outside the list (a detected US phone) > still shows it on top with its flag", () => {
    const result = rows("US");
    expect(result.current).toMatchObject({
      code: "US",
      flag: "🇺🇸",
      label: "US",
      native: null,
    });
    expect(result.others).toHaveLength(11);
  });
});

describe("shoppingCountryChoice", () => {
  it("given a listed region > the chip reads its flag and name, in the member's language", () => {
    expect(shoppingCountryChoice(OPTIONS, "TH", english)).toEqual({
      flag: "🇹🇭",
      label: "Thailand",
    });
    expect(shoppingCountryChoice(OPTIONS, "TH", thai)).toEqual({
      flag: "🇹🇭",
      label: "ประเทศไทย",
    });
    expect(shoppingCountryChoice(OPTIONS, "SEA", english)).toEqual({
      flag: "🌏",
      label: "Southeast Asia",
    });
  });

  it("given an unlisted region > falls back to its code and its flag", () => {
    expect(shoppingCountryChoice(OPTIONS, "us", english)).toEqual({
      flag: "🇺🇸",
      label: "US",
    });
  });
});

describe("shopping country chip > flag and copy", () => {
  it("is one boolean runtime UI flag, off by default", () => {
    expect(SHOPPING_COUNTRY_CHIP_FLAG_KEY).toBe(
      "signin-shopping-country-chip-v1",
    );
    expect(SHOPPING_COUNTRY_CHIP_FLAG_DEFAULT).toBe(false);
  });

  it("names every native name the drawing shows", () => {
    expect(REGION_NATIVE_NAMES).toEqual({
      CN: "中国",
      JP: "日本",
      LA: "ລາວ",
      MM: "မြန်မာ",
      PH: "Pilipinas",
      TH: "ไทย",
      TW: "台灣",
      VN: "Việt Nam",
    });
  });

  it.each(Object.entries(SHOPPING_COUNTRY_COPY))(
    "%s > has Thai and Vietnamese, so no member reads silent English",
    (_name, line) => {
      for (const locale of ["th", "vi"] as const) {
        const translated = translateCopy(line, locale);
        expect(translated, `${locale}: ${line}`).not.toBe(line);
        expect(translated.trim().length).toBeGreaterThan(0);
        // A placeholder must survive translation, or the country name is lost.
        if (line.includes("{country}"))
          expect(translated).toContain("{country}");
      }
    },
  );

  it("reads the Thai lines as written", () => {
    expect(translateCopy(SHOPPING_COUNTRY_COPY.chipPrefix, "th")).toBe(
      "ช้อปใน",
    );
    expect(translateCopy(SHOPPING_COUNTRY_COPY.title, "th")).toBe(
      "คุณช้อปที่ประเทศไหน?",
    );
    expect(
      translateCopy(SHOPPING_COUNTRY_COPY.chipLabel, "th", {
        country: "ประเทศไทย",
      }),
    ).toBe("ช้อปในประเทศไทย เปลี่ยนประเทศ");
  });
});
