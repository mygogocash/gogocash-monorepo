import { describe, expect, it } from "vitest";

import { gatedFeatureCustomerCopy } from "./customerFeatureVisibility";

describe("gatedFeatureCustomerCopy", () => {
  it("country Off hides the product even if who is Everyone", () => {
    const result = gatedFeatureCustomerCopy({
      productLabel: "GoGoCompare",
      countryLive: false,
      mode: "everyone",
      grantCount: 0,
    });
    expect(result.visible).toBe(false);
    expect(result.tone).toBe("hidden");
    expect(result.message).toContain("Off in this country");
  });

  it("country On plus who Off means nobody", () => {
    const result = gatedFeatureCustomerCopy({
      productLabel: "GoGoCompare",
      countryLive: true,
      mode: "off",
      grantCount: 0,
    });
    expect(result.visible).toBe(false);
    expect(result.tone).toBe("warn");
    expect(result.message).toMatch(/nobody sees it/i);
  });

  it("empty allowlist means nobody", () => {
    const result = gatedFeatureCustomerCopy({
      productLabel: "GoGoCompare",
      countryLive: true,
      mode: "allowlist",
      grantCount: 0,
    });
    expect(result.visible).toBe(false);
    expect(result.message).toMatch(/allowlist is empty/i);
  });

  it("allowlist with grants is visible", () => {
    const result = gatedFeatureCustomerCopy({
      productLabel: "GoGoCompare",
      countryLive: true,
      mode: "allowlist",
      grantCount: 2,
    });
    expect(result.visible).toBe(true);
    expect(result.message).toContain("2 allowlisted members");
  });

  it("Everyone in a live country is visible", () => {
    const result = gatedFeatureCustomerCopy({
      productLabel: "GoGoCompare",
      countryLive: true,
      mode: "everyone",
      grantCount: 0,
    });
    expect(result.visible).toBe(true);
    expect(result.message).toMatch(/everyone in this country/i);
  });

  it("Compare ranking brake stays closed even when the menu can show", () => {
    const result = gatedFeatureCustomerCopy({
      productLabel: "GoGoCompare",
      countryLive: true,
      mode: "everyone",
      grantCount: 0,
      apiBrakeClosed: true,
    });
    expect(result.visible).toBe(true);
    expect(result.tone).toBe("warn");
    expect(result.message).toContain("COMPARE_ENABLED=1");
  });
});
