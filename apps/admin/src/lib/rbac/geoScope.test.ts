import { describe, expect, it } from "vitest";

import {
  canFetchForCountrySet,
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

  it("builds an invite payload from the picker kind", () => {
    expect(
      inviteScopeFromKind({ kind: "country", countryCodes: ["TH"] }),
    ).toEqual({ kind: "country", countryCodes: ["TH"] });
  });
});
