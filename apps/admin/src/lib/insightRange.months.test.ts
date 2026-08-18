import { describe, expect, it } from "vitest";

import {
  calendarMonthRangeToken,
  lastMonthRange,
  matchCalendarMonthRange,
  thisMonthRange,
} from "./insightRange";

// Local noon, matching parseIsoDateLocal's anchoring.
const at = (y: number, m: number, d: number) =>
  new Date(y, m - 1, d, 12, 0, 0, 0);

describe("thisMonthRange", () => {
  it("runs from the 1st to today (month-to-date, not a rolling 30 days)", () => {
    expect(thisMonthRange(at(2026, 7, 25))).toEqual({
      from: "2026-07-01",
      to: "2026-07-25",
    });
  });

  it("collapses to a single day on the 1st", () => {
    expect(thisMonthRange(at(2026, 7, 1))).toEqual({
      from: "2026-07-01",
      to: "2026-07-01",
    });
  });
});

describe("lastMonthRange", () => {
  it("covers the whole previous month", () => {
    expect(lastMonthRange(at(2026, 7, 25))).toEqual({
      from: "2026-06-01",
      to: "2026-06-30",
    });
  });

  it("crosses the year boundary from January", () => {
    expect(lastMonthRange(at(2026, 1, 15))).toEqual({
      from: "2025-12-01",
      to: "2025-12-31",
    });
  });

  it("handles a 31-day previous month", () => {
    expect(lastMonthRange(at(2026, 6, 10))).toEqual({
      from: "2026-05-01",
      to: "2026-05-31",
    });
  });

  it("gets February right in a non-leap year", () => {
    expect(lastMonthRange(at(2026, 3, 5))).toEqual({
      from: "2026-02-01",
      to: "2026-02-28",
    });
  });

  it("gets February right in a leap year", () => {
    expect(lastMonthRange(at(2028, 3, 5))).toEqual({
      from: "2028-02-01",
      to: "2028-02-29",
    });
  });
});

describe("calendarMonthRangeToken + matchCalendarMonthRange", () => {
  const now = at(2026, 7, 25);

  it("round-trips this-month through the custom token", () => {
    const token = calendarMonthRangeToken("this-month", now);
    expect(token).toBe("custom:2026-07-01:2026-07-25");
    expect(matchCalendarMonthRange(token, now)).toBe("this-month");
  });

  it("round-trips last-month through the custom token", () => {
    const token = calendarMonthRangeToken("last-month", now);
    expect(token).toBe("custom:2026-06-01:2026-06-30");
    expect(matchCalendarMonthRange(token, now)).toBe("last-month");
  });

  it("returns null for presets and unrelated custom ranges", () => {
    expect(matchCalendarMonthRange("30d", now)).toBeNull();
    expect(matchCalendarMonthRange("all", now)).toBeNull();
    expect(
      matchCalendarMonthRange("custom:2026-07-02:2026-07-20", now),
    ).toBeNull();
  });

  it("stops matching this-month once the day advances", () => {
    const token = calendarMonthRangeToken("this-month", now);
    // Yesterday's month-to-date token is no longer today's window.
    expect(matchCalendarMonthRange(token, at(2026, 7, 26))).toBeNull();
  });
});
