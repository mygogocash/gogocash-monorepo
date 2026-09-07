import { describe, expect, it } from "vitest";

import {
  spendCalendarWeeks,
  spendFullDateLabel,
  spendCalendarMonthLabel,
} from "@mobile/spend/spendCalendar";

/**
 * The date control on the add panel (owner call 2026-09-07, design B+C).
 *
 * A strip of recent days for the common case — recording a spend a day or two
 * late — with our own calendar behind a button for anything older. The heading
 * above the strip is the month of whichever day is chosen, so swiping back over
 * a month boundary says so without every card carrying a label.
 */
describe("spendFullDateLabel", () => {
  it("given a day > then it reads day, then month, then year", () => {
    // The app writes dates day-first everywhere else ("28 Mar 2026"), and the
    // `en` locale would otherwise hand back the American order.
    expect(spendFullDateLabel("2026-09-07", "en")).toBe("7 September 2026");
  });

  it("given Thai > then the year is the one the record carries, not the Buddhist era", () => {
    const label = spendFullDateLabel("2026-09-07", "th");
    expect(label).toContain("2026");
    expect(label).not.toContain("2569");
  });

  it("given nothing > then it is empty rather than the words Invalid Date", () => {
    expect(spendFullDateLabel("", "en")).toBe("");
    expect(spendFullDateLabel("2026-02-31", "en")).toBe("");
  });
});

describe("spendCalendarMonthLabel", () => {
  it("given a month > then it carries the year, because the arrows walk years", () => {
    expect(spendCalendarMonthLabel("2026-09", "en")).toBe("September 2026");
    expect(spendCalendarMonthLabel("2025-12", "en")).toBe("December 2025");
  });

  it("given Thai > then the year is the one the record carries, not the Buddhist era", () => {
    const label = spendCalendarMonthLabel("2026-09", "th");
    expect(label).toContain("2026");
    expect(label).not.toContain("2569");
  });

  it("given nothing > then it is empty rather than the words Invalid Date", () => {
    expect(spendCalendarMonthLabel("", "en")).toBe("");
  });
});

describe("spendCalendarWeeks", () => {
  it("given a month > then whole weeks, Sunday first, padded from the months either side", () => {
    const weeks = spendCalendarWeeks("2026-09", "2026-09-07");
    expect(weeks.every((week) => week.length === 7)).toBe(true);
    expect(weeks[0]?.[0]?.date).toBe("2026-08-30");
    expect(weeks[0]?.[0]?.inMonth).toBe(false);
    expect(weeks[0]?.[2]).toMatchObject({ date: "2026-09-01", inMonth: true });
  });

  it("given days after today > then they cannot be picked, because they have not happened", () => {
    const days = spendCalendarWeeks("2026-09", "2026-09-07").flat();
    expect(days.find((d) => d.date === "2026-09-07")?.future).toBe(false);
    expect(days.find((d) => d.date === "2026-09-08")?.future).toBe(true);
  });

  it("given a past month > then no day in it is out of reach", () => {
    const days = spendCalendarWeeks("2026-08", "2026-09-07").flat();
    expect(days.filter((d) => d.inMonth).every((d) => !d.future)).toBe(true);
  });

  it("given a month starting on a Sunday > then it needs no padding in front", () => {
    // 1 February 2026 is a Sunday.
    expect(spendCalendarWeeks("2026-02", "2026-09-07")[0]?.[0]?.date).toBe(
      "2026-02-01",
    );
  });
});
