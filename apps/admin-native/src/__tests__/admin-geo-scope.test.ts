import { describe, expect, it } from "vitest";

import {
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
});
