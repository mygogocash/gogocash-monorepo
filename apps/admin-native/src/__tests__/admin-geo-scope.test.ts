import { describe, expect, it } from "vitest";

import {
  canFetchForCountrySet,
  clampedListMarket,
  filterBrandCountries,
  formatAdminScopeLabel,
  parseAdminCountrySet,
  parseAdminGeoScope,
} from "@admin/auth/adminGeoScope";

describe("adminGeoScope", () => {
  it("defaults a missing payload to HQ", () => {
    expect(parseAdminGeoScope(undefined)).toEqual({ kind: "hq" });
    expect(parseAdminCountrySet(undefined)).toBe("all");
    expect(formatAdminScopeLabel(undefined)).toBeNull();
    expect(
      formatAdminScopeLabel({
        scope: { kind: "hq" },
        countrySet: "all",
      }),
    ).toBe("All markets");
  });

  it("labels a country set without importing the web geo helper", () => {
    expect(
      formatAdminScopeLabel({
        scope: { kind: "country", countryCodes: ["TH"] },
        countrySet: ["TH"],
      }),
    ).toBe("Viewing: Thailand");
  });

  it("clamps list market to the assignment and does not fold out-of-scope into TH", () => {
    expect(clampedListMarket(["TH"])).toEqual({ kind: "value", value: "TH" });
    expect(clampedListMarket(["TH"], "VN")).toEqual({ kind: "empty" });
    expect(clampedListMarket("all", "VN")).toEqual({
      kind: "value",
      value: "VN",
    });
    expect(canFetchForCountrySet(undefined)).toBe(true);
    expect(canFetchForCountrySet("all")).toBe(true);
    expect(canFetchForCountrySet(["TH"])).toBe(true);
    expect(canFetchForCountrySet([])).toBe(false);
    expect(clampedListMarket(["TH", "VN"])).toEqual({ kind: "omit" });
    expect(canFetchForCountrySet(["TH", "VN"])).toBe(true);
    expect(clampedListMarket(["TH", "VN"], "VN")).toEqual({
      kind: "value",
      value: "VN",
    });
    expect(clampedListMarket(["TH", "VN"], "SG")).toEqual({ kind: "empty" });
  });

  it("filters brand country chips to the assigned launch markets", () => {
    expect(
      filterBrandCountries(["Thailand", "Vietnam", "Indonesia"] as const, [
        "TH",
      ]),
    ).toEqual(["Thailand"]);
  });
});
