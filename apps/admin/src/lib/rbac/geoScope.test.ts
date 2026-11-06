import { describe, expect, it } from "vitest";

import {
  canChangeGlobalSetting,
  canFetchForCountrySet,
  canMutateGlobalBrand,
  canMutateThbList,
  filterCountryOptions,
  filterMarketOptions,
  formatAdminScopeLabel,
  inviteScopeFromKind,
  resolveAccessFromSession,
} from "./geoScope";

describe("admin geo scope helpers", () => {
  it("skips a fetch only when the country assignment is empty", () => {
    expect(canFetchForCountrySet(undefined)).toBe(true);
    expect(canFetchForCountrySet("all")).toBe(true);
    expect(canFetchForCountrySet(["TH"])).toBe(true);
    expect(canFetchForCountrySet(["TH", "VN"])).toBe(true);
    expect(canFetchForCountrySet([])).toBe(false);
  });

  it("treats a missing session scope as HQ", () => {
    expect(resolveAccessFromSession({})).toEqual({
      scope: { kind: "hq" },
      countrySet: "all",
    });
  });

  it("keeps country pickers inside the assigned launch markets", () => {
    expect(
      filterCountryOptions(
        [{ value: "Thailand" }, { value: "Vietnam" }, { value: "Indonesia" }],
        ["TH"],
      ),
    ).toEqual([{ value: "Thailand" }]);
  });

  it("does not silently fold an out-of-scope market filter into the assignment", () => {
    expect(
      filterMarketOptions(
        [{ value: "" }, { value: "TH" }, { value: "VN" }],
        ["TH"],
      ),
    ).toEqual([{ value: "" }, { value: "TH" }]);
  });

  it("labels a country assignment for the header chip", () => {
    expect(
      formatAdminScopeLabel({
        scope: { kind: "country", countryCodes: ["VN"] },
        countrySet: ["VN"],
      }),
    ).toBe("Viewing: Vietnam");
  });

  // #5326 (founder decision, 2 Nov 2026): the referral offer card, product
  // access and the credit-score set-up are head office's. The Fee structure
  // rule (`canMutateGlobalBrand`) keeps letting a region lead through.
  it("lets only head office change a setting that applies to every country", () => {
    expect(canChangeGlobalSetting("hq")).toBe(true);
    expect(canChangeGlobalSetting("region")).toBe(false);
    expect(canChangeGlobalSetting("country")).toBe(false);
    expect(canChangeGlobalSetting(undefined)).toBe(false);
  });

  it("keeps the Fee structure rule: head office and a region lead", () => {
    expect(canMutateGlobalBrand("hq")).toBe(true);
    expect(canMutateGlobalBrand("region")).toBe(true);
    expect(canMutateGlobalBrand("country")).toBe(false);
  });

  // #5287 (founder, 6 Nov 2026): the membership tiers and the subscription
  // plans are one THB list each, so Thailand's: any admin whose markets
  // include Thailand changes them, a Thailand team included.
  it("lets an admin whose markets include Thailand change the THB lists", () => {
    expect(canMutateThbList("all")).toBe(true);
    expect(canMutateThbList(undefined)).toBe(true);
    expect(canMutateThbList(["TH"])).toBe(true);
    expect(canMutateThbList(["VN", "TH"])).toBe(true);
    expect(canMutateThbList(["VN"])).toBe(false);
    expect(canMutateThbList(["VN", "LA"])).toBe(false);
    expect(canMutateThbList([])).toBe(false);
  });

  // "All countries" is head office's alone: the API refuses a region or a
  // country team that holds it as a malformed scope, so the page must too.
  it("keeps the THB lists from a region or a country team whose country set reads all", () => {
    expect(canMutateThbList("all", "hq")).toBe(true);
    expect(canMutateThbList(undefined, "hq")).toBe(true);
    expect(canMutateThbList("all", "country")).toBe(false);
    expect(canMutateThbList(undefined, "country")).toBe(false);
    expect(canMutateThbList("all", "region")).toBe(false);
    expect(canMutateThbList(["TH"], "country")).toBe(true);
    expect(canMutateThbList(["TH", "VN"], "region")).toBe(true);
  });

  it("builds an invite payload from the picker kind", () => {
    expect(
      inviteScopeFromKind({ kind: "country", countryCodes: ["TH"] }),
    ).toEqual({ kind: "country", countryCodes: ["TH"] });
  });
});
