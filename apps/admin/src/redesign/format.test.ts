import { describe, expect, it } from "vitest";

import {
  EMPTY_VALUE,
  formatDateTimeLine,
  formatDateTimeParts,
  formatMoney,
} from "./format";

// Local-time Dates keep these tests independent of the machine's time zone,
// which is the convention the formatters follow (see format.ts).
const filed = new Date(2026, 9, 14, 20, 41);

describe("formatDateTimeLine", () => {
  it("given a Date > then prints dd/mm/yyyy · hh:mm", () => {
    expect(formatDateTimeLine(filed)).toBe("14/10/2026 · 20:41");
  });

  it("given epoch ms or a local ISO string > then prints the same line", () => {
    expect(formatDateTimeLine(filed.getTime())).toBe("14/10/2026 · 20:41");
    expect(formatDateTimeLine("2026-10-14T20:41:00")).toBe(
      "14/10/2026 · 20:41",
    );
  });

  it("pads single digits and keeps a 24-hour clock", () => {
    expect(formatDateTimeLine(new Date(2026, 0, 5, 9, 7))).toBe(
      "05/01/2026 · 09:07",
    );
    expect(formatDateTimeLine(new Date(2026, 0, 5, 0, 0))).toBe(
      "05/01/2026 · 00:00",
    );
  });

  it("given a date-only string > then prints the date alone, unshifted", () => {
    expect(formatDateTimeLine("2026-10-14")).toBe("14/10/2026");
  });

  it("given missing or unreadable input > then prints one em dash", () => {
    for (const value of [null, undefined, "", "not a date", Number.NaN]) {
      expect(formatDateTimeLine(value)).toBe(EMPTY_VALUE);
    }
    expect(EMPTY_VALUE).toBe("—");
  });
});

describe("formatDateTimeParts", () => {
  it("given a date and time > then splits them for a table cell", () => {
    expect(formatDateTimeParts(filed)).toEqual({
      date: "14/10/2026",
      time: "20:41",
    });
  });

  it("given a date-only string > then the time is empty", () => {
    expect(formatDateTimeParts("2026-10-14")).toEqual({
      date: "14/10/2026",
      time: "",
    });
  });

  it("given unreadable input > then one em dash and no time", () => {
    expect(formatDateTimeParts("nope")).toEqual({ date: "—", time: "" });
  });
});

describe("formatMoney", () => {
  it("prints two decimals, thousands commas, then the code", () => {
    expect(formatMoney(1290)).toBe("1,290.00 THB");
    expect(formatMoney(1234567.891)).toBe("1,234,567.89 THB");
    expect(formatMoney(0)).toBe("0.00 THB");
    expect(formatMoney(-25)).toBe("-25.00 THB");
  });

  it("given a numeric string > then formats it", () => {
    expect(formatMoney("1290.5")).toBe("1,290.50 THB");
    expect(formatMoney(" 12.5 ")).toBe("12.50 THB");
  });

  it("given another currency > then prints that code", () => {
    expect(formatMoney(50, "USD")).toBe("50.00 USD");
  });

  it("given a decimal string > then rounds the exact decimal, never a binary float", () => {
    // (0.285).toFixed(2) is "0.28" because the float is 0.28499...
    expect(formatMoney("0.285")).toBe("0.29 THB");
    expect(formatMoney("1234.005")).toBe("1,234.01 THB");
    // Past 2^53 a float would drop digits; the string keeps every one.
    expect(formatMoney("12345678901234567890.125")).toBe(
      "12,345,678,901,234,567,890.13 THB",
    );
  });

  it("given anything that is not a plain number > then one em dash", () => {
    for (const value of [
      "1,290",
      "abc",
      "",
      "12.",
      Number.NaN,
      Number.POSITIVE_INFINITY,
      null,
      undefined,
    ]) {
      expect(formatMoney(value)).toBe("—");
    }
  });
});
