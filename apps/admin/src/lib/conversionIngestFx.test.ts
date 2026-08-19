import { describe, expect, it } from "vitest";

import { formatIngestFxRate, hasIngestFxPin } from "./conversionIngestFx";

describe("hasIngestFxPin", () => {
  it("given a VND pin > then it is present", () => {
    expect(
      hasIngestFxPin({
        original_currency: "VND",
        ingest_fx_rate: 0.00004,
      }),
    ).toBe(true);
  });

  it("given a ledger row with no pin fields > then it is absent", () => {
    expect(hasIngestFxPin({})).toBe(false);
    expect(
      hasIngestFxPin({ original_currency: null, ingest_fx_rate: null }),
    ).toBe(false);
  });

  it("given a blank original currency and no rate > then it is absent", () => {
    expect(
      hasIngestFxPin({ original_currency: "   ", ingest_fx_rate: 0 }),
    ).toBe(false);
  });
});

describe("formatIngestFxRate", () => {
  it("given a VND-scale rate > then it keeps the stored digits", () => {
    expect(formatIngestFxRate(0.00004)).toBe("0.00004");
  });

  it("given a missing or non-positive rate > then it returns null", () => {
    expect(formatIngestFxRate(undefined)).toBeNull();
    expect(formatIngestFxRate(0)).toBeNull();
    expect(formatIngestFxRate(-1)).toBeNull();
  });
});
