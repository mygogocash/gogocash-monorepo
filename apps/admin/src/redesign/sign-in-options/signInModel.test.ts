import { describe, expect, it } from "vitest";

import {
  cellKey,
  effectiveAvailability,
  iosRowViolates,
  pendingChanges,
  signInAllCountriesLabel,
  signInCountryOptions,
  switchLabel,
} from "./signInModel";

describe("signInModel", () => {
  it("names each switch with the board platform label", () => {
    expect(switchLabel("ios", "google")).toBe("Google on iPhone");
    expect(switchLabel("miniapp", "line")).toBe("LINE on LINE mini app");
  });

  it("lists seeded countries for HQ and the base all-label", () => {
    const options = signInCountryOptions("all");
    expect(options.map((row) => row.code)).toContain("TH");
    expect(signInAllCountriesLabel("all")).toBe("Base (all countries)");
    expect(signInAllCountriesLabel(["TH", "VN"])).toBe(
      "Base (all your countries)",
    );
    expect(signInCountryOptions(["VN", "TH"]).map((row) => row.code)).toEqual([
      "TH",
      "VN",
    ]);
  });

  it("overlays pending edits and drops no-ops from the change list", () => {
    const stored = { web: { google: true } };
    const pending = new Map([[cellKey("web", "google"), false] as const]);
    expect(
      effectiveAvailability(stored, pending).get(cellKey("web", "google")),
    ).toBe(false);
    expect(pendingChanges(pending)).toEqual([
      { platform: "web", provider: "google", enabled: false },
    ]);
  });

  it("flags the Apple rule when iPhone offers Google without Apple", () => {
    const pending = new Map([
      [cellKey("ios", "apple"), false] as const,
      [cellKey("ios", "google"), true] as const,
    ]);
    const effective = effectiveAvailability({}, pending);
    expect(iosRowViolates(effective)).toBe(true);
  });
});
