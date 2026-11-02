import { cutMoney2 } from "@gogocash/contracts";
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

  it("given a third decimal > then cuts to 2 decimals, never rounds (#3106)", () => {
    expect(formatMoney(49.995)).toBe("49.99 THB");
    expect(formatMoney("49.995")).toBe("49.99 THB");
    expect(formatMoney(1.239)).toBe("1.23 THB");
    expect(formatMoney("1.239")).toBe("1.23 THB");
    expect(formatMoney(1234.567)).toBe("1,234.56 THB");
    expect(formatMoney(79.999)).toBe("79.99 THB");
    expect(formatMoney("0.285")).toBe("0.28 THB");
    expect(formatMoney("1234.005")).toBe("1,234.00 THB");
    expect(formatMoney(0.009)).toBe("0.00 THB");
  });

  it("given a negative amount > then cuts toward zero and never prints -0.00", () => {
    expect(formatMoney(-1.239)).toBe("-1.23 THB");
    expect(formatMoney("-49.995")).toBe("-49.99 THB");
    expect(formatMoney(-1234.567, "USD")).toBe("-1,234.56 USD");
    expect(formatMoney(-0.001)).toBe("0.00 THB");
    expect(formatMoney("-0.009")).toBe("0.00 THB");
    expect(formatMoney(-0)).toBe("0.00 THB");
  });

  it("given zero in any spelling > then 0.00", () => {
    expect(formatMoney(0)).toBe("0.00 THB");
    expect(formatMoney("0")).toBe("0.00 THB");
    expect(formatMoney("0.000")).toBe("0.00 THB");
  });

  it("given binary float noise > then the shared cut's guard keeps the satang", () => {
    // 0.1 + 0.2 is 0.30000000000000004 and 0.7 + 0.1 is 0.7999999999999999.
    expect(formatMoney(0.1 + 0.2)).toBe("0.30 THB");
    expect(formatMoney(0.7 + 0.1)).toBe("0.80 THB");
    // 6.37 * 100 is 636.9999999999999 in a float.
    expect(formatMoney(6.37)).toBe("6.37 THB");
    expect(formatMoney(97.87000000000012)).toBe("97.87 THB");
    // A string and the number it spells cut the same way.
    expect(formatMoney(String(0.7 + 0.1))).toBe("0.80 THB");
    expect(formatMoney(String(0.1 + 0.2))).toBe("0.30 THB");
  });

  it("given an amount that is already cut > then cutting again changes nothing", () => {
    for (const value of [49.995, 1.239, -1.239, 1234.567, 0.1 + 0.2, 6.37]) {
      expect(formatMoney(cutMoney2(value))).toBe(formatMoney(value));
    }
  });

  it("given a huge amount > then every digit is kept, with no float drift", () => {
    // Past 2^53 a float would drop digits; the string keeps every one.
    expect(formatMoney("12345678901234567890.129")).toBe(
      "12,345,678,901,234,567,890.12 THB",
    );
    expect(formatMoney("-12345678901234567890.999")).toBe(
      "-12,345,678,901,234,567,890.99 THB",
    );
    expect(formatMoney(1e20)).toBe("100,000,000,000,000,000,000.00 THB");
    expect(formatMoney(Number.MAX_SAFE_INTEGER)).toBe(
      "9,007,199,254,740,991.00 THB",
    );
    expect(formatMoney(123456789012.345)).toBe("123,456,789,012.34 THB");
    expect(formatMoney(-987654321.999)).toBe("-987,654,321.99 THB");
  });

  it("given a large exact amount as a number > then no satang is lost (review M1 on #5318)", () => {
    // Scaling by 100 in a double first printed these one satang low.
    expect(formatMoney(74835839.85)).toBe("74,835,839.85 THB");
    expect(formatMoney(80489876.96)).toBe("80,489,876.96 THB");
    expect(formatMoney(999999999.99)).toBe("999,999,999.99 THB");
    expect(formatMoney(68000000.01)).toBe("68,000,000.01 THB");
    expect(formatMoney(-74835839.85)).toBe("-74,835,839.85 THB");
    // Near 2^52 and 2^53, where a double still holds a half or is whole.
    expect(formatMoney(4503599627370495.5)).toBe(
      "4,503,599,627,370,495.50 THB",
    );
    expect(formatMoney(2 ** 53)).toBe("9,007,199,254,740,992.00 THB");
    expect(formatMoney(2 ** 53 + 2)).toBe("9,007,199,254,740,994.00 THB");
    expect(formatMoney(2 ** 60)).toBe("1,152,921,504,606,846,976.00 THB");
  });

  it("given a number in exponent form > then it is cut as its plain digits", () => {
    expect(formatMoney(1e21)).toBe("1,000,000,000,000,000,000,000.00 THB");
    expect(formatMoney(5e-7)).toBe("0.00 THB");
    expect(formatMoney(-5e-7)).toBe("0.00 THB");
    expect(formatMoney(1.5e-7)).toBe("0.00 THB");
    // 0.009999999999 is a millionth of a satang from 1 satang: the guard.
    expect(formatMoney(0.009999999999)).toBe("0.01 THB");
  });

  /**
   * A seeded million-sample sweep against a reference cut done on the decimal
   * text. Each sample has at most 15 significant digits, so the number spells
   * back exactly the text it came from, and at most 6 decimals, so the
   * millionth-of-a-satang guard never moves it: the reference is plain
   * truncation. Half the samples are exact satang up to 10 trillion, half carry
   * 3 to 6 decimals up to 1 billion. No sample may lose or gain a satang, and
   * cutting the printed amount again must print it unchanged.
   */
  it("given a million random amounts > then each number prints its text cut, and a second cut changes nothing", () => {
    let seed = 0x5307;
    const random = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const digits = (count: number) =>
      Array.from({ length: count }, () => Math.floor(random() * 10)).join("");
    const grouped = (whole: string) =>
      whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");

    const failures: string[] = [];
    for (let i = 0; i < 1_000_000 && failures.length < 5; i += 1) {
      const exactSatang = i % 2 === 0;
      const whole = String(Math.floor(random() * (exactSatang ? 1e13 : 1e9)));
      const fraction = digits(exactSatang ? 2 : 3 + Math.floor(random() * 4));
      const negative = random() < 0.1;
      const text = `${negative ? "-" : ""}${whole}.${fraction}`;
      const cutFraction = fraction.slice(0, 2);
      const isZero = /^0+$/.test(whole + cutFraction);
      const expected = `${negative && !isZero ? "-" : ""}${grouped(whole)}.${cutFraction} THB`;

      const fromNumber = formatMoney(Number(text));
      const again = formatMoney(Number(fromNumber.replace(/,| THB$/g, "")));
      if (fromNumber !== expected || again !== expected) {
        failures.push(`${text}: ${fromNumber} then ${again}, not ${expected}`);
      }
    }
    expect(failures).toEqual([]);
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
