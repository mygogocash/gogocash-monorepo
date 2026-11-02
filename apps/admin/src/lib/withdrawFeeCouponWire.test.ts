import { describe, expect, it } from "vitest";

import {
  changedFeeCouponFields,
  feeCouponDayOf,
  feeCouponEndAt,
  feeCouponStartAt,
} from "./withdrawFeeCouponWire";

/**
 * #5157: both withdraw fee coupon pages save and load Bangkok days through
 * this module. Every expectation is an explicit instant, so the file passes in
 * any time zone; the checks run it under TZ=UTC (as CI does) and
 * TZ=Asia/Bangkok.
 */
describe("withdraw fee coupon days are Bangkok days (#5157)", () => {
  it("a start day begins at 00:00 Bangkok, 17:00 UTC the day before", () => {
    expect(feeCouponStartAt("2026-11-01")).toBe("2026-10-31T17:00:00.000Z");
    expect(feeCouponStartAt("2027-01-01")).toBe("2026-12-31T17:00:00.000Z");
  });

  it("an end day runs to its last millisecond, Bangkok", () => {
    expect(feeCouponEndAt("2026-11-30")).toBe("2026-11-30T16:59:59.999Z");
    expect(feeCouponEndAt("2026-12-31")).toBe("2026-12-31T16:59:59.999Z");
    expect(feeCouponEndAt("2028-02-29")).toBe("2028-02-29T16:59:59.999Z");
  });

  it("a stored instant loads as the Bangkok day it falls on", () => {
    expect(feeCouponDayOf("2026-10-31T17:00:00.000Z")).toBe("2026-11-01");
    expect(feeCouponDayOf("2026-11-30T16:59:59.999Z")).toBe("2026-11-30");
    expect(feeCouponDayOf("2026-10-31T16:59:59.999Z")).toBe("2026-10-31");
    expect(feeCouponDayOf(Date.parse("2026-10-31T18:30:00.000Z"))).toBe(
      "2026-11-01",
    );
    expect(feeCouponDayOf(new Date("2026-10-31T18:30:00.000Z"))).toBe(
      "2026-11-01",
    );
  });

  it("a coupon the old pages saved on UTC days loads the Bangkok days it really runs", () => {
    // Typed 01/11 to 30/11 before #5157, it ran 07:00 on 1 Nov to 06:59 on 1 Dec.
    expect(feeCouponDayOf("2026-11-01T00:00:00.000Z")).toBe("2026-11-01");
    expect(feeCouponDayOf("2026-11-30T23:59:59.000Z")).toBe("2026-12-01");
  });

  it("every day from 2026 to 2028 round-trips and lasts one day less a millisecond", () => {
    const problems: string[] = [];
    for (let i = 0; i < 3 * 366; i += 1) {
      const utcMidnight = Date.UTC(2026, 0, 1 + i);
      const day = new Date(utcMidnight).toISOString().slice(0, 10);
      const start = Date.parse(feeCouponStartAt(day));
      const end = Date.parse(feeCouponEndAt(day));
      if (start !== utcMidnight - 7 * 3_600_000) problems.push(`${day} start`);
      if (end - start !== 86_400_000 - 1) problems.push(`${day} length`);
      if (feeCouponDayOf(start) !== day || feeCouponDayOf(end) !== day) {
        problems.push(`${day} round trip`);
      }
    }
    expect(problems).toEqual([]);
  });

  it("an empty or invalid box never becomes a date", () => {
    expect(() => feeCouponStartAt("")).toThrow(RangeError);
    expect(() => feeCouponEndAt("")).toThrow(RangeError);
    // Date.UTC would roll 30 Feb into March.
    expect(() => feeCouponEndAt("2026-02-30")).toThrow(RangeError);
    expect(() => feeCouponEndAt("01/11/2026")).toThrow(RangeError);
    expect(feeCouponDayOf("")).toBe("");
    expect(feeCouponDayOf("not a date")).toBe("");
  });
});

describe("an edit sends only what changed (#5157)", () => {
  type Body = {
    name: string;
    discount_value: number;
    disabled: boolean;
    quantity?: number;
    end_at: string;
  };
  const before: Body = {
    name: "Half fee",
    discount_value: 50,
    disabled: false,
    quantity: 10,
    end_at: "2027-01-01T16:59:59.999Z",
  };

  it("sends nothing when nothing changed", () => {
    expect(changedFeeCouponFields({ ...before }, before)).toStrictEqual({});
  });

  it("sends exactly the keys that changed", () => {
    expect(
      changedFeeCouponFields({ ...before, name: "Half fee two" }, before),
    ).toStrictEqual({ name: "Half fee two" });
    expect(
      changedFeeCouponFields(
        { ...before, name: "X", end_at: "2026-12-31T16:59:59.999Z" },
        before,
      ),
    ).toStrictEqual({ name: "X", end_at: "2026-12-31T16:59:59.999Z" });
  });

  it("sends false and 0 when they are the change", () => {
    expect(
      changedFeeCouponFields(
        { ...before, disabled: false, discount_value: 0 },
        { ...before, disabled: true },
      ),
    ).toStrictEqual({ disabled: false, discount_value: 0 });
  });

  it("leaves out a key whose new value is undefined", () => {
    expect(
      changedFeeCouponFields({ ...before, quantity: undefined }, before),
    ).toStrictEqual({});
  });
});
