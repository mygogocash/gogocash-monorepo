import { describe, expect, it } from "vitest";

import {
  FIXTURE_ENDED,
  FIXTURE_LIST_1A,
  FIXTURE_LIVE,
  FIXTURE_NOW_MS,
  FIXTURE_OFF,
  FIXTURE_SCHEDULED,
} from "./flashSaleFixtures";
import {
  appearanceFromLook,
  couponsInCampaign,
  flashSaleCardTitle,
  filterFlashSalesByFrame,
  flashSaleFrameCounts,
  flashSaleMarketClock,
  flashSaleStatusWord,
  formatFlashSaleWhen,
  lookValueFromAppearance,
} from "./flashSaleModel";

describe("flash sale redesign model", () => {
  const clock = flashSaleMarketClock("TH");

  it("maps status words Live, Starts later, Ended, Off", () => {
    expect(flashSaleStatusWord(FIXTURE_LIVE, FIXTURE_NOW_MS)).toBe("Live");
    expect(flashSaleStatusWord(FIXTURE_SCHEDULED, FIXTURE_NOW_MS)).toBe(
      "Starts later",
    );
    expect(flashSaleStatusWord(FIXTURE_ENDED, FIXTURE_NOW_MS)).toBe("Ended");
    expect(flashSaleStatusWord(FIXTURE_OFF, FIXTURE_NOW_MS)).toBe("Off");
  });

  it("prints guide date lines in the market zone", () => {
    expect(formatFlashSaleWhen(FIXTURE_LIVE.startsAt, clock)).toBe(
      "28/10/2026 · 10:00",
    );
    expect(formatFlashSaleWhen(FIXTURE_LIVE.endsAt, clock)).toBe(
      "28/10/2026 · 22:00",
    );
  });

  it("titles a phone card by the sale and its start, so two sales with one title read apart, and never as an empty heading (#5707 review round 1, L4)", () => {
    expect(flashSaleCardTitle(FIXTURE_LIVE, clock)).toBe(
      `Flash sale ${FIXTURE_LIVE.title}, starts 28/10/2026 · 10:00`,
    );
    const later = {
      ...FIXTURE_LIVE,
      startsAt: "2026-10-29T03:00:00.000Z",
    };
    expect(flashSaleCardTitle(later, clock)).not.toBe(
      flashSaleCardTitle(FIXTURE_LIVE, clock),
    );
    expect(flashSaleCardTitle({ ...FIXTURE_LIVE, title: "  " }, clock)).toBe(
      "Flash sale with no title, starts 28/10/2026 · 10:00",
    );
  });

  it("counts and filters the three frames", () => {
    expect(flashSaleFrameCounts(FIXTURE_LIST_1A, FIXTURE_NOW_MS)).toEqual({
      live: 1,
      "starts-later": 1,
      ended: 1,
    });
    expect(
      filterFlashSalesByFrame(FIXTURE_LIST_1A, "live", FIXTURE_NOW_MS).map(
        (row) => row.id,
      ),
    ).toEqual(["fs-live"]);
    expect(
      filterFlashSalesByFrame(FIXTURE_LIST_1A, null, FIXTURE_NOW_MS),
    ).toHaveLength(4);
  });

  it("counts coupons in a campaign and maps look presets", () => {
    expect(couponsInCampaign(FIXTURE_LIVE)).toBe(3);
    expect(lookValueFromAppearance({ preset: "green" })).toBe("green");
    expect(appearanceFromLook("blue")).toEqual({ preset: "blue" });
    expect(appearanceFromLook("custom").preset).toBe("custom");
  });
});
