import { describe, expect, it } from "vitest";

import {
  AUTH_PLATFORMS,
  AUTH_PROVIDER_IDS,
  enforceIosEquivalentLoginRule,
  isAuthPlatform,
  isAuthProviderId,
  violatesIosEquivalentLoginRule,
} from "@gogocash/contracts";

/**
 * The safety rail behind admin-editable social login.
 *
 * App Review rejected submission 64251591-0394-46a3-a9d5-10d3111b83bd on
 * 2026-08-13 under Guideline 4.8 because iOS offered Google with no equivalent
 * option. Once an admin can flip providers per platform, this rule is the only
 * thing standing between a click and that same state — and for a live listing
 * Apple can pull the app rather than reject an update.
 *
 * These assertions are therefore load-bearing for the whole feature. The API will
 * use `violates…` to refuse a write; the client will use `enforce…` to coerce a
 * payload it cannot refuse.
 */
describe("iOS equivalent-login rule", () => {
  it("flags the exact shape that was rejected: Google on, Apple off", () => {
    expect(violatesIosEquivalentLoginRule({ google: true, apple: false })).toBe(
      true,
    );
  });

  it("flags any third-party provider without Apple, not just Google", () => {
    for (const provider of AUTH_PROVIDER_IDS.filter((p) => p !== "apple")) {
      expect(
        violatesIosEquivalentLoginRule({ [provider]: true }),
        `${provider} enabled without Apple must violate the rule`,
      ).toBe(true);
    }
  });

  it("allows Apple alongside others — Apple is the qualifying option", () => {
    expect(violatesIosEquivalentLoginRule({ apple: true, google: true })).toBe(
      false,
    );
  });

  it("allows Apple alone", () => {
    expect(violatesIosEquivalentLoginRule({ apple: true })).toBe(false);
  });

  it("allows everything off — phone and email are first-party, so 4.8 does not apply", () => {
    expect(violatesIosEquivalentLoginRule({})).toBe(false);
    expect(
      violatesIosEquivalentLoginRule({ apple: false, google: false }),
    ).toBe(false);
  });

  it("treats an absent provider as no-opinion, never as enabled", () => {
    // A missing key must not read as "on", or an empty document would look like
    // every provider enabled and iOS would violate the rule by default.
    expect(violatesIosEquivalentLoginRule({ google: undefined })).toBe(false);
  });

  it("enforce > withdraws third-party providers rather than switching Apple on", () => {
    // Enabling Apple on a binary without the native module would render a button
    // that fails — a 2.1 App Completeness rejection, strictly worse than the 4.8
    // problem being fixed.
    const coerced = enforceIosEquivalentLoginRule({
      google: true,
      facebook: true,
      apple: false,
    });

    expect(coerced.google).toBe(false);
    expect(coerced.facebook).toBe(false);
    expect(coerced.apple).toBe(false);
    expect(violatesIosEquivalentLoginRule(coerced)).toBe(false);
  });

  it("enforce > leaves a compliant set untouched", () => {
    const compliant = { apple: true, google: true };
    expect(enforceIosEquivalentLoginRule(compliant)).toBe(compliant);
  });

  it("enforce > output is always compliant, for every combination", () => {
    // Exhaustive over the 2^5 enable/disable space: whatever arrives from the
    // wire, what the client renders must never violate the rule.
    const providers = AUTH_PROVIDER_IDS;
    for (let mask = 0; mask < 1 << providers.length; mask += 1) {
      const availability = Object.fromEntries(
        providers.map((provider, index) => [
          provider,
          Boolean(mask & (1 << index)),
        ]),
      );
      expect(
        violatesIosEquivalentLoginRule(
          enforceIosEquivalentLoginRule(availability),
        ),
        `mask ${mask} produced a non-compliant result`,
      ).toBe(false);
    }
  });

  it("pins the platform and provider vocabularies the admin matrix renders", () => {
    expect([...AUTH_PLATFORMS]).toEqual(["ios", "android", "web", "miniapp"]);
    expect([...AUTH_PROVIDER_IDS]).toEqual([
      "apple",
      "google",
      "facebook",
      "line",
      "telegram",
    ]);
  });

  it("narrows untrusted wire values", () => {
    expect(isAuthPlatform("ios")).toBe(true);
    expect(isAuthPlatform("windows")).toBe(false);
    expect(isAuthPlatform(null)).toBe(false);
    expect(isAuthProviderId("apple")).toBe(true);
    expect(isAuthProviderId("wallet")).toBe(false);
    expect(isAuthProviderId(42)).toBe(false);
  });
});
