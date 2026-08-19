import { describe, expect, it } from "vitest";

import { FEE_REGION_PRESETS } from "./feeRegionPresets";

describe("FEE_REGION_PRESETS launch markets", () => {
  it("pins VN/PH/LA to USD so quick-add matches the withdraw resolver", () => {
    const byCode = Object.fromEntries(
      FEE_REGION_PRESETS.map((preset) => [preset.countryCode, preset]),
    );
    expect(byCode.VN).toEqual({
      countryCode: "VN",
      currency: "USD",
      label: "Vietnam (USD)",
    });
    expect(byCode.PH).toEqual({
      countryCode: "PH",
      currency: "USD",
      label: "Philippines (USD)",
    });
    expect(byCode.LA).toEqual({
      countryCode: "LA",
      currency: "USD",
      label: "Laos (USD)",
    });
    expect(byCode.TH).toMatchObject({ currency: "THB" });
  });
});
