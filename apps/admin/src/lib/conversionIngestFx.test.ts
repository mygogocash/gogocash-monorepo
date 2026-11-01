import { describe, expect, it } from "vitest";

import {
  formatIngestFxRate,
  formatIngestFxSource,
  hasIngestFxPin,
} from "./conversionIngestFx";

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

describe("formatIngestFxSource (#3097)", () => {
  it("given a Bank of Thailand rate > then it names the bank and the BOT day", () => {
    expect(
      formatIngestFxSource({
        ingest_fx_source: "bot.or.th/Stat-ExchangeRate/v2/DAILY_AVG_EXG_RATE",
        ingest_fx_bot_day: "2026-10-02",
        ingest_fx_last_good: false,
      }),
    ).toBe("Bank of Thailand · BOT day 2026-10-02");
  });

  it("given exchangerate-api.com served as a stored last-good rate > then it says so", () => {
    expect(
      formatIngestFxSource({
        ingest_fx_source: "exchangerate-api.com/v4/latest",
        ingest_fx_bot_day: null,
        ingest_fx_last_good: true,
      }),
    ).toBe("exchangerate-api.com · stored last-good rate");
  });

  it("given a provider the admin does not know > then it shows the stored string", () => {
    expect(formatIngestFxSource({ ingest_fx_source: "other.example/v1" })).toBe(
      "other.example/v1",
    );
  });

  it("given only the last-good mark > then it still says a stored last-good rate answered", () => {
    expect(formatIngestFxSource({ ingest_fx_last_good: true })).toBe(
      "Source not recorded · stored last-good rate",
    );
  });

  it("given a row priced before the source was kept > then it returns null", () => {
    expect(formatIngestFxSource({})).toBeNull();
    expect(
      formatIngestFxSource({
        ingest_fx_source: "  ",
        ingest_fx_bot_day: null,
        ingest_fx_last_good: false,
      }),
    ).toBeNull();
  });
});
