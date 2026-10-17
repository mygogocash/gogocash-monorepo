import { describe, expect, it } from "vitest";

import {
  BANGKOK_TIMEZONE,
  BANGKOK_UTC_OFFSET_MINUTES,
  BANGKOK_UTC_OFFSET_MS,
  bangkokCalendarDay,
  bangkokDayKey,
  bangkokDayStartUtcMs,
  bangkokMidnight,
  DAILY_CHECKIN_TIMEZONE,
  APP_OPEN_POPUP_UTC_OFFSET_MINUTES,
  nextBangkokMidnight,
} from "@gogocash/contracts";

import { dailyRewardsExpiryDayKey } from "@mobile/rewards/dailyCheckin/dailyCheckinModel";
import { bangkokDayKey as floatingWidgetDayKey } from "@mobile/screens/home/floatingWidget/floatingWidgetModel";
import {
  bangkokDay as couponBangkokDay,
  nextBangkokMidnight as couponNextBangkokMidnight,
} from "@mobile/screens/v2/deals/couponPresentation";
import { spendOccurredOn } from "@mobile/spend/spendAutolog";
import { getDateWindowStartMs } from "@mobile/wallet/transactionDateFilter";

const DAY = 86_400_000;
const at = (iso: string) => Date.parse(iso);

describe("Bangkok day constants", () => {
  it("pins Asia/Bangkok to a fixed UTC+07:00 matching the existing contracts", () => {
    expect(BANGKOK_TIMEZONE).toBe("Asia/Bangkok");
    expect(BANGKOK_TIMEZONE).toBe(DAILY_CHECKIN_TIMEZONE);
    expect(BANGKOK_UTC_OFFSET_MINUTES).toBe(420);
    expect(BANGKOK_UTC_OFFSET_MINUTES).toBe(APP_OPEN_POPUP_UTC_OFFSET_MINUTES);
    expect(BANGKOK_UTC_OFFSET_MS).toBe(7 * 60 * 60 * 1000);
  });
});

describe("bangkokDayKey", () => {
  it.each([
    ["2026-09-27T16:59:59.999Z", "2026-09-27"],
    ["2026-09-27T17:00:00.000Z", "2026-09-28"],
    ["2026-09-27T17:00:00.001Z", "2026-09-28"],
    ["2026-09-28T00:00:00.000Z", "2026-09-28"],
    ["2026-09-30T17:00:00.000Z", "2026-10-01"],
    ["2026-12-31T16:59:59.999Z", "2026-12-31"],
    ["2026-12-31T17:00:00.000Z", "2027-01-01"],
    ["2028-02-28T17:30:00.000Z", "2028-02-29"],
    ["2027-02-28T17:30:00.000Z", "2027-03-01"],
  ])("%s is Bangkok day %s", (iso, key) => {
    expect(bangkokDayKey(at(iso))).toBe(key);
    expect(bangkokDayKey(new Date(iso))).toBe(key);
  });

  it("formats DD/MM/YYYY on request, on the same day boundary", () => {
    expect(bangkokDayKey(at("2026-10-27T16:59:59.999Z"), { format: "DD/MM/YYYY" })).toBe(
      "27/10/2026",
    );
    expect(bangkokDayKey(at("2026-10-27T17:00:00.000Z"), { format: "DD/MM/YYYY" })).toBe(
      "28/10/2026",
    );
    expect(bangkokDayKey(at("2026-12-31T17:00:00.000Z"), { format: "DD/MM/YYYY" })).toBe(
      "01/01/2027",
    );
  });

  it("is DST-free: the boundary stays at 17:00Z across EU/US DST changes", () => {
    for (const date of ["2026-03-08", "2026-03-29", "2026-10-25", "2026-11-01"]) {
      const boundary = at(`${date}T17:00:00.000Z`);
      expect(bangkokDayKey(boundary - 1)).toBe(date);
      expect(bangkokDayKey(boundary)).not.toBe(date);
      expect(bangkokMidnight(boundary)).toBe(boundary);
    }
  });

  it("agrees with bangkokCalendarDay from app-open-popup", () => {
    for (const iso of ["2026-01-01T16:59:59.999Z", "2026-01-01T17:00:00.000Z", "2026-07-15T03:00:00Z"]) {
      expect(bangkokDayKey(new Date(iso))).toBe(bangkokCalendarDay(new Date(iso)));
    }
  });

  it.each([
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
    ["-Infinity", Number.NEGATIVE_INFINITY],
    ["invalid Date", new Date("not-a-date")],
    ["shifted past the Date range", 8.64e15],
  ])("returns null for %s", (_label, input) => {
    expect(bangkokDayKey(input)).toBeNull();
    expect(bangkokDayKey(input, { format: "DD/MM/YYYY" })).toBeNull();
    expect(bangkokDayStartUtcMs(input)).toBeNull();
    expect(bangkokMidnight(input)).toBeNull();
    expect(nextBangkokMidnight(input)).toBeNull();
  });
});

describe("bangkokMidnight / nextBangkokMidnight / bangkokDayStartUtcMs", () => {
  it.each([
    ["2026-09-27T16:59:59.999Z", "2026-09-26T17:00:00.000Z"],
    ["2026-09-27T17:00:00.000Z", "2026-09-27T17:00:00.000Z"],
    ["2026-09-28T09:30:00.000Z", "2026-09-27T17:00:00.000Z"],
    ["2026-12-31T17:00:00.000Z", "2026-12-31T17:00:00.000Z"],
  ])("%s starts its Bangkok day at %s", (iso, start) => {
    expect(bangkokMidnight(at(iso))).toBe(at(start));
    expect(nextBangkokMidnight(at(iso))).toBe(at(start) + DAY);
    expect(bangkokDayStartUtcMs(at(iso))).toBe(at(start) + BANGKOK_UTC_OFFSET_MS);
  });

  it("the next midnight is strictly after the input and flips the day key", () => {
    const now = at("2026-09-27T16:59:59.999Z");
    const next = nextBangkokMidnight(now) as number;
    expect(next).toBeGreaterThan(now);
    expect(bangkokDayKey(next - 1)).toBe("2026-09-27");
    expect(bangkokDayKey(next)).toBe("2026-09-28");
  });
});

describe("caller outputs stay byte-identical", () => {
  it("floating widget dismissal key: YYYY-MM-DD, NaN clock keeps NaN-NaN-NaN", () => {
    expect(floatingWidgetDayKey(at("2026-09-27T17:00:00.000Z"))).toBe("2026-09-28");
    expect(floatingWidgetDayKey(Number.NaN)).toBe("NaN-NaN-NaN");
  });

  it("deals: UTC-midnight day stamp and next turnover instant, NaN on NaN", () => {
    expect(couponBangkokDay(at("2026-09-27T17:00:00.000Z"))).toBe(Date.UTC(2026, 8, 28));
    expect(couponNextBangkokMidnight(at("2026-09-27T16:59:00.000Z"))).toBe(
      at("2026-09-27T17:00:00.000Z"),
    );
    expect(couponBangkokDay(Number.NaN)).toBeNaN();
    expect(couponNextBangkokMidnight(Number.NaN)).toBeNaN();
  });

  it("daily rewards expiry: exclusive midnight reads as the day before", () => {
    expect(dailyRewardsExpiryDayKey("2026-10-27T17:00:00.000Z")).toBe("2026-10-27");
    expect(dailyRewardsExpiryDayKey("2026-10-27T16:59:59.999Z")).toBe("2026-10-27");
    expect(dailyRewardsExpiryDayKey("2026-10-27T17:00:00.001Z")).toBe("2026-10-28");
    expect(dailyRewardsExpiryDayKey("not-a-date")).toBeNull();
  });

  it("spend autolog occurred_on: YYYY-MM-DD from number, string, or Date", () => {
    expect(spendOccurredOn(at("2026-09-27T17:00:00.000Z"))).toBe("2026-09-28");
    expect(spendOccurredOn("2026-09-27T16:59:59.999Z")).toBe("2026-09-27");
    expect(spendOccurredOn(new Date("2026-12-31T17:00:00.000Z"))).toBe("2027-01-01");
    expect(spendOccurredOn("garbage")).toBe(bangkokDayKey(Date.now()));
  });

  it("wallet window start: Bangkok 00:00 of today minus N-1 days, NaN on NaN", () => {
    const now = at("2026-09-28T09:30:00.000Z");
    expect(getDateWindowStartMs(now, 1)).toBe(at("2026-09-27T17:00:00.000Z"));
    expect(getDateWindowStartMs(now, 7)).toBe(at("2026-09-21T17:00:00.000Z"));
    expect(getDateWindowStartMs(Number.NaN, 7)).toBeNaN();
  });
});
