import { describe, expect, it } from "vitest";

import {
  DAILY_CHECKIN_BOOST_PLACEMENT_ID,
  DAILY_CHECKIN_CYCLE_LENGTH,
  DAILY_CHECKIN_DAILY_POINT_CAP,
  DAILY_CHECKIN_ERROR_CODES,
  DAILY_CHECKIN_POINT_ACTIONS,
  DAILY_CHECKIN_TIMEZONE,
  ENGAGEMENT_FORBIDDEN_ITEM_FIELDS,
  FLASH_SALE_MAX_ITEMS,
  FLASH_SALE_MAX_WINDOW_HOURS,
  FLASH_SALE_MIN_WINDOW_HOURS,
  FLOATING_WIDGET_LABEL_MAX_LENGTH,
  FLOATING_WIDGET_MOTIONS,
  HOME_FEED_CURSOR_MAX_LENGTH,
  HOME_FEED_DEFAULT_LIMIT,
  HOME_FEED_INTERLEAVE_PATTERN,
  HOME_FEED_MAX_LIMIT,
  HOME_FEED_MAX_OFFSET,
  HOME_FEED_SNAPSHOT_TTL_MS,
  MAX_FLOATING_WIDGETS,
  bangkokCalendarDay,
  boostPointsFor,
  clampHomeFeedLimit,
  decodeHomeFeedCursor,
  encodeHomeFeedCursor,
  findForbiddenEngagementFields,
  homeFeedSnapshotBucket,
  isDailyCheckinDayKey,
  isDisplayablePromoValue,
  isFloatingWidgetHttpsUrl,
  isFloatingWidgetMotion,
  nextCheckinState,
  parseDailyCheckinSchedule,
  parseIsoInstantMs,
  validateFlashSaleWindow,
  validateFloatingWidget,
  validateFloatingWidgetSet,
} from "@gogocash/contracts";
import type {
  DailyCheckinClaimResponse,
  DailyCheckinStatusResponse,
  FlashSaleCurrentResponse,
  FlashSaleItem,
  FloatingWidgetInput,
  FloatingWidgetResponse,
  HomeFeedBrandItem,
  HomeFeedCouponItem,
  HomeFeedDealItem,
  HomeFeedItem,
  HomeFeedResponse,
} from "@gogocash/contracts";

/** The owner-approved D1 schedule (2026-09-27): 160 points per cycle. */
const APPROVED_SCHEDULE = "5,10,15,20,25,35,50";

/* ------------------------------------------------------------ daily check-in */

describe("daily check-in constants", () => {
  it("pins the Bangkok day, the 50-point cap and the 7-day cycle", () => {
    expect(DAILY_CHECKIN_TIMEZONE).toBe("Asia/Bangkok");
    expect(DAILY_CHECKIN_DAILY_POINT_CAP).toBe(50);
    expect(DAILY_CHECKIN_CYCLE_LENGTH).toBe(7);
  });

  it("names the boost placement, the ledger actions and the error codes", () => {
    expect(DAILY_CHECKIN_BOOST_PLACEMENT_ID).toBe("daily_checkin_boost");
    expect([...DAILY_CHECKIN_POINT_ACTIONS]).toEqual([
      "daily_checkin",
      "daily_checkin_boost",
    ]);
    expect([...DAILY_CHECKIN_ERROR_CODES]).toEqual([
      "DAILY_CHECKIN_DISABLED",
      "DAILY_CHECKIN_MISCONFIGURED",
      "DAILY_CHECKIN_BOOST_UNAVAILABLE",
      "DAILY_CHECKIN_SUPERSEDED",
    ]);
  });
});

describe("parseDailyCheckinSchedule", () => {
  it("accepts the approved env string", () => {
    expect(parseDailyCheckinSchedule(APPROVED_SCHEDULE)).toEqual([
      5, 10, 15, 20, 25, 35, 50,
    ]);
  });

  it("tolerates whitespace around entries", () => {
    expect(parseDailyCheckinSchedule(" 5, 10 ,15,20 , 25,35,50 ")).toEqual([
      5, 10, 15, 20, 25, 35, 50,
    ]);
  });

  it("accepts an array of seven integers, including both bounds", () => {
    expect(parseDailyCheckinSchedule([1, 1, 1, 1, 1, 1, 1])).toEqual([
      1, 1, 1, 1, 1, 1, 1,
    ]);
    expect(parseDailyCheckinSchedule([50, 50, 50, 50, 50, 50, 50])).toEqual([
      50, 50, 50, 50, 50, 50, 50,
    ]);
  });

  it("returns a frozen copy that does not alias the input", () => {
    const input = [5, 10, 15, 20, 25, 35, 50];
    const parsed = parseDailyCheckinSchedule(input);
    expect(parsed).not.toBe(input);
    expect(Object.isFrozen(parsed)).toBe(true);
  });

  it.each([
    ["undefined", undefined],
    ["null", null],
    ["empty string", ""],
    ["whitespace", "   "],
    ["six entries", "5,10,15,20,25,35"],
    ["eight entries", "5,10,15,20,25,35,50,5"],
    ["zero", "0,10,15,20,25,35,50"],
    ["above the cap", "5,10,15,20,25,35,51"],
    ["negative", "-5,10,15,20,25,35,50"],
    ["decimal", "5.5,10,15,20,25,35,50"],
    ["decimal that looks whole", "5.0,10,15,20,25,35,50"],
    ["exponent", "1e1,10,15,20,25,35,50"],
    ["explicit plus", "+5,10,15,20,25,35,50"],
    ["leading zero", "05,10,15,20,25,35,50"],
    ["hex", "0x5,10,15,20,25,35,50"],
    ["empty entry", "5,,15,20,25,35,50"],
    ["trailing comma", "5,10,15,20,25,35,50,"],
    ["semicolons", "5;10;15;20;25;35;50"],
    ["JSON array string", "[5,10,15,20,25,35,50]"],
    ["array with a decimal", [5, 10, 15, 20, 25, 35, 49.5]],
    ["array with NaN", [5, 10, 15, 20, 25, 35, Number.NaN]],
    ["array with Infinity", [5, 10, 15, 20, 25, 35, Number.POSITIVE_INFINITY]],
    ["array of strings", ["5", "10", "15", "20", "25", "35", "50"]],
    ["array of six", [5, 10, 15, 20, 25, 35]],
    ["nested array", [[5], 10, 15, 20, 25, 35, 50]],
    ["a number", 5],
    ["an object", { days: [5, 10, 15, 20, 25, 35, 50] }],
  ])("rejects %s", (_label, raw) => {
    expect(parseDailyCheckinSchedule(raw)).toBeNull();
  });
});

describe("isDailyCheckinDayKey", () => {
  it.each(["2026-09-27", "2028-02-29", "2026-12-31"])("accepts %s", (key) => {
    expect(isDailyCheckinDayKey(key)).toBe(true);
  });

  it.each([
    "2026-9-27",
    "2026-02-29",
    "2026-02-30",
    "2026-13-01",
    "2026-00-10",
    "2026-09-00",
    "2026-09-27T00:00:00Z",
    "",
    20260927,
    null,
  ])("rejects %s", (key) => {
    expect(isDailyCheckinDayKey(key)).toBe(false);
  });
});

describe("nextCheckinState", () => {
  it("starts a first-ever claim at Day 1", () => {
    expect(
      nextCheckinState({ lastDayKey: null, lastCycleDay: null }, "2026-09-27"),
    ).toEqual({ status: "claimable", cycleDay: 1, reason: "first" });
  });

  it("advances a consecutive day by one", () => {
    expect(
      nextCheckinState(
        { lastDayKey: "2026-09-26", lastCycleDay: 3 },
        "2026-09-27",
      ),
    ).toEqual({ status: "claimable", cycleDay: 4, reason: "consecutive" });
  });

  it("treats a second claim on the same day as an already-claimed no-op", () => {
    expect(
      nextCheckinState(
        { lastDayKey: "2026-09-27", lastCycleDay: 3 },
        "2026-09-27",
      ),
    ).toEqual({ status: "claimed", cycleDay: 3 });
  });

  it("resets to Day 1 after a missed Bangkok day", () => {
    expect(
      nextCheckinState(
        { lastDayKey: "2026-09-25", lastCycleDay: 6 },
        "2026-09-27",
      ),
    ).toEqual({ status: "claimable", cycleDay: 1, reason: "gap" });
  });

  it("starts a new cycle at Day 1 after Day 7", () => {
    expect(
      nextCheckinState(
        { lastDayKey: "2026-09-26", lastCycleDay: 7 },
        "2026-09-27",
      ),
    ).toEqual({ status: "claimable", cycleDay: 1, reason: "cycle_complete" });
  });

  it("reports a gap, not a completed cycle, when Day 7 is followed by a miss", () => {
    expect(
      nextCheckinState(
        { lastDayKey: "2026-09-20", lastCycleDay: 7 },
        "2026-09-27",
      ),
    ).toEqual({ status: "claimable", cycleDay: 1, reason: "gap" });
  });

  it.each([
    ["30-day month", "2026-09-30", "2026-10-01"],
    ["31-day month", "2026-01-31", "2026-02-01"],
    ["February, common year", "2026-02-28", "2026-03-01"],
    ["February, leap year", "2028-02-28", "2028-02-29"],
    ["leap day to March", "2028-02-29", "2028-03-01"],
    ["year end", "2026-12-31", "2027-01-01"],
  ])("continues the streak across a %s rollover", (_label, last, today) => {
    expect(
      nextCheckinState({ lastDayKey: last, lastCycleDay: 2 }, today),
    ).toEqual({ status: "claimable", cycleDay: 3, reason: "consecutive" });
  });

  it("does not treat Feb 28 to Mar 1 of a leap year as consecutive", () => {
    expect(
      nextCheckinState(
        { lastDayKey: "2028-02-28", lastCycleDay: 2 },
        "2028-03-01",
      ),
    ).toEqual({ status: "claimable", cycleDay: 1, reason: "gap" });
  });

  it("puts 16:59:59Z and 17:00:00Z on consecutive Bangkok days", () => {
    const before = bangkokCalendarDay(new Date("2026-12-31T16:59:59.000Z"));
    const after = bangkokCalendarDay(new Date("2026-12-31T17:00:00.000Z"));
    expect(before).toBe("2026-12-31");
    expect(after).toBe("2027-01-01");
    expect(
      nextCheckinState({ lastDayKey: before, lastCycleDay: 5 }, after),
    ).toEqual({ status: "claimable", cycleDay: 6, reason: "consecutive" });
  });

  it.each([
    [
      "a malformed today key",
      { lastDayKey: "2026-09-26", lastCycleDay: 3 },
      "2026-9-27",
    ],
    [
      "an impossible last key",
      { lastDayKey: "2026-02-30", lastCycleDay: 3 },
      "2026-03-01",
    ],
    ["cycle day 0", { lastDayKey: "2026-09-26", lastCycleDay: 0 }, "2026-09-27"],
    ["cycle day 8", { lastDayKey: "2026-09-26", lastCycleDay: 8 }, "2026-09-27"],
    [
      "a fractional cycle day",
      { lastDayKey: "2026-09-26", lastCycleDay: 2.5 },
      "2026-09-27",
    ],
    ["a key without a day", { lastDayKey: null, lastCycleDay: 3 }, "2026-09-27"],
    [
      "a day without a key",
      { lastDayKey: "2026-09-26", lastCycleDay: null },
      "2026-09-27",
    ],
    [
      "a last claim after today",
      { lastDayKey: "2026-09-28", lastCycleDay: 3 },
      "2026-09-27",
    ],
  ])("throws on %s instead of granting", (_label, last, today) => {
    expect(() => nextCheckinState(last, today)).toThrow(RangeError);
  });
});

describe("boostPointsFor", () => {
  it("gives +5/+10/+15/+20/+25/+15/0 on the approved schedule", () => {
    const schedule = parseDailyCheckinSchedule(APPROVED_SCHEDULE);
    expect(schedule).not.toBeNull();
    const boosts = (schedule ?? []).map((base) => boostPointsFor(base));
    expect(boosts).toEqual([5, 10, 15, 20, 25, 15, 0]);
    expect((schedule ?? []).map((base, i) => base + boosts[i])).toEqual([
      10, 20, 30, 40, 50, 50, 50,
    ]);
  });

  it("is 0 on a 50-point day", () => {
    expect(boostPointsFor(50)).toBe(0);
  });

  it("never lets base + boost exceed the cap", () => {
    for (let base = 1; base <= 50; base += 1) {
      const boost = boostPointsFor(base);
      expect(boost).toBeGreaterThanOrEqual(0);
      expect(base + boost).toBeLessThanOrEqual(50);
    }
  });

  it("honours an explicit cap", () => {
    expect(boostPointsFor(30, 40)).toBe(10);
    expect(boostPointsFor(10, 40)).toBe(10);
  });

  it.each([
    ["zero", 0, 50],
    ["negative", -5, 50],
    ["above the cap", 51, 50],
    ["fractional", 2.5, 50],
    ["NaN", Number.NaN, 50],
    ["Infinity", Number.POSITIVE_INFINITY, 50],
    ["a fractional cap", 10, 49.5],
    ["a zero cap", 0, 0],
  ])("fails closed to 0 for %s", (_label, base, cap) => {
    expect(boostPointsFor(base, cap)).toBe(0);
  });
});

/* ----------------------------------------------------------------- home feed */

describe("home feed cursor codec", () => {
  it("round-trips a cursor", () => {
    const cursor = { v: 1 as const, snap: 5_901_234, offset: 20 };
    const encoded = encodeHomeFeedCursor(cursor);
    expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(encoded.length).toBeLessThanOrEqual(HOME_FEED_CURSOR_MAX_LENGTH);
    expect(decodeHomeFeedCursor(encoded)).toEqual(cursor);
  });

  it("round-trips the largest accepted cursor", () => {
    const cursor = {
      v: 1 as const,
      snap: Number.MAX_SAFE_INTEGER,
      offset: HOME_FEED_MAX_OFFSET,
    };
    expect(decodeHomeFeedCursor(encodeHomeFeedCursor(cursor))).toEqual(cursor);
  });

  it("decodes the base64url of the documented JSON shape", () => {
    // {"v":1,"snap":7,"offset":40}
    expect(decodeHomeFeedCursor("eyJ2IjoxLCJzbmFwIjo3LCJvZmZzZXQiOjQwfQ")).toEqual(
      { v: 1, snap: 7, offset: 40 },
    );
  });

  const b64url = (text: string) =>
    btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

  it.each([
    ["a non-string", 42],
    ["null", null],
    ["an empty string", ""],
    ["an over-long string", "A".repeat(HOME_FEED_CURSOR_MAX_LENGTH + 1)],
    ["standard base64 characters", "eyJ2IjoxfQ+/"],
    ["padding", "eyJ2IjoxfQ=="],
    ["an impossible length", "eyJ2I"],
    ["non-JSON", b64url("not json")],
    ["a JSON array", b64url("[1,2,3]")],
    ["a JSON string", b64url('"cursor"')],
    ["a wrong version", b64url('{"v":2,"snap":7,"offset":40}')],
    ["a string version", b64url('{"v":"1","snap":7,"offset":40}')],
    ["a missing offset", b64url('{"v":1,"snap":7}')],
    ["an extra key", b64url('{"v":1,"snap":7,"offset":40,"country":"TH"}')],
    ["a negative offset", b64url('{"v":1,"snap":7,"offset":-1}')],
    ["a fractional offset", b64url('{"v":1,"snap":7,"offset":1.5}')],
    ["an offset past the bound", b64url(`{"v":1,"snap":7,"offset":${HOME_FEED_MAX_OFFSET + 1}}`)],
    ["a negative snapshot", b64url('{"v":1,"snap":-7,"offset":40}')],
    ["an unsafe snapshot", b64url('{"v":1,"snap":9007199254740993,"offset":40}')],
    ["a string snapshot", b64url('{"v":1,"snap":"7","offset":40}')],
    ["non-ASCII bytes", "_-_-"],
  ])("rejects %s", (_label, raw) => {
    expect(decodeHomeFeedCursor(raw)).toBeNull();
  });

  it("refuses to encode an invalid cursor", () => {
    expect(() =>
      encodeHomeFeedCursor({ v: 1, snap: 7, offset: -1 }),
    ).toThrow(RangeError);
    expect(() =>
      encodeHomeFeedCursor({ v: 1, snap: 7, offset: HOME_FEED_MAX_OFFSET + 1 }),
    ).toThrow(RangeError);
    expect(() =>
      encodeHomeFeedCursor({ v: 2, snap: 7, offset: 0 } as never),
    ).toThrow(RangeError);
  });

  it("derives the snapshot bucket from the 5-minute TTL", () => {
    expect(HOME_FEED_SNAPSHOT_TTL_MS).toBe(5 * 60_000);
    const start = new Date("2026-09-27T10:00:00.000Z");
    const bucket = homeFeedSnapshotBucket(start);
    expect(bucket).toBe(Math.floor(start.getTime() / HOME_FEED_SNAPSHOT_TTL_MS));
    expect(homeFeedSnapshotBucket(new Date(start.getTime() + 299_999))).toBe(
      bucket,
    );
    expect(homeFeedSnapshotBucket(new Date(start.getTime() + 300_000))).toBe(
      bucket + 1,
    );
  });
});

describe("clampHomeFeedLimit", () => {
  it("defaults to 20 and clamps into 1..30", () => {
    expect(HOME_FEED_DEFAULT_LIMIT).toBe(20);
    expect(HOME_FEED_MAX_LIMIT).toBe(30);
    expect(clampHomeFeedLimit(undefined)).toBe(20);
    expect(clampHomeFeedLimit("")).toBe(20);
    expect(clampHomeFeedLimit("12")).toBe(12);
    expect(clampHomeFeedLimit(12)).toBe(12);
    expect(clampHomeFeedLimit(0)).toBe(1);
    expect(clampHomeFeedLimit("-4")).toBe(1);
    expect(clampHomeFeedLimit(100)).toBe(30);
    expect(clampHomeFeedLimit("abc")).toBe(20);
    expect(clampHomeFeedLimit(2.5)).toBe(20);
    expect(clampHomeFeedLimit("1e3")).toBe(20);
    expect(clampHomeFeedLimit(Number.NaN)).toBe(20);
  });
});

describe("home feed interleave", () => {
  it("is coupon, deal, coupon, deal, brand, brand", () => {
    expect([...HOME_FEED_INTERLEAVE_PATTERN]).toEqual([
      "coupon",
      "deal",
      "coupon",
      "deal",
      "brand",
      "brand",
    ]);
  });
});

describe("isDisplayablePromoValue", () => {
  it.each([
    [{ type: "percent", percent: 10 }],
    [{ type: "percent", percent: 12.5 }],
    [{ type: "percent", percent: 100 }],
    [{ type: "cash", amountMinor: 2_000, currency: "THB" }],
  ])("accepts %j", (value) => {
    expect(isDisplayablePromoValue(value)).toBe(true);
  });

  it.each([
    [null],
    [{ type: "percent", percent: 0 }],
    [{ type: "percent", percent: -5 }],
    [{ type: "percent", percent: 101 }],
    [{ type: "percent", percent: Number.NaN }],
    [{ type: "cash", amountMinor: 0, currency: "THB" }],
    [{ type: "cash", amountMinor: 19.99, currency: "THB" }],
    [{ type: "cash", amountMinor: 2_000, currency: "thb" }],
    [{ type: "cash", amountMinor: 2_000 }],
    [{ type: "points", amount: 5 }],
  ])("never shows %j", (value) => {
    expect(isDisplayablePromoValue(value)).toBe(false);
  });
});

/* ---------------------------------------------------------------- flash sale */

describe("validateFlashSaleWindow", () => {
  const items = (count: number) =>
    Array.from({ length: count }, (_, i) => ({
      kind: i % 2 === 0 ? "coupon" : "offer",
      refId: `ref${i}`,
    }));

  it("accepts exactly 1 hour and exactly 48 hours", () => {
    expect(FLASH_SALE_MIN_WINDOW_HOURS).toBe(1);
    expect(FLASH_SALE_MAX_WINDOW_HOURS).toBe(48);
    expect(
      validateFlashSaleWindow({
        startsAt: "2026-09-27T10:00:00Z",
        endsAt: "2026-09-27T11:00:00Z",
        items: items(1),
      }),
    ).toEqual({ ok: true });
    expect(
      validateFlashSaleWindow({
        startsAt: "2026-09-27T10:00:00+07:00",
        endsAt: "2026-09-29T10:00:00+07:00",
        items: items(FLASH_SALE_MAX_ITEMS),
      }),
    ).toEqual({ ok: true });
  });

  it("accepts Date instances", () => {
    expect(
      validateFlashSaleWindow({
        startsAt: new Date("2026-09-27T10:00:00Z"),
        endsAt: new Date("2026-09-27T12:00:00Z"),
        items: items(2),
      }),
    ).toEqual({ ok: true });
  });

  it("allows the same id under two kinds, since they are different records", () => {
    expect(
      validateFlashSaleWindow({
        startsAt: "2026-09-27T10:00:00Z",
        endsAt: "2026-09-27T12:00:00Z",
        items: [
          { kind: "coupon", refId: "abc" },
          { kind: "offer", refId: "abc" },
        ],
      }),
    ).toEqual({ ok: true });
  });

  it.each([
    [
      "a window under an hour",
      "2026-09-27T10:00:00Z",
      "2026-09-27T10:59:59Z",
      "window_too_short",
    ],
    [
      "an end before the start",
      "2026-09-27T10:00:00Z",
      "2026-09-27T09:00:00Z",
      "window_too_short",
    ],
    [
      "a window over 48 hours",
      "2026-09-27T10:00:00Z",
      "2026-09-29T10:00:00.001Z",
      "window_too_long",
    ],
    ["a start with no offset", "2026-09-27T10:00:00", "2026-09-27T12:00:00Z", "invalid_starts_at"],
    ["a date-only start", "2026-09-27", "2026-09-27T12:00:00Z", "invalid_starts_at"],
    ["an impossible start", "2026-02-30T10:00:00Z", "2026-03-01T12:00:00Z", "invalid_starts_at"],
    ["garbage end", "2026-09-27T10:00:00Z", "tomorrow", "invalid_ends_at"],
  ])("rejects %s", (_label, startsAt, endsAt, reason) => {
    expect(
      validateFlashSaleWindow({ startsAt, endsAt, items: items(1) }),
    ).toEqual({ ok: false, reason });
  });

  it.each([
    ["no items", [], "too_few_items"],
    ["13 items", items(13), "too_many_items"],
    ["a non-array", "ref0", "too_few_items"],
    ["a duplicate", [{ kind: "coupon", refId: "a" }, { kind: "coupon", refId: "a" }], "duplicate_item"],
    ["an unknown kind", [{ kind: "brand", refId: "a" }], "invalid_item"],
    ["an empty ref", [{ kind: "coupon", refId: "  " }], "invalid_item"],
    ["a non-object item", ["a"], "invalid_item"],
  ])("rejects %s", (_label, badItems, reason) => {
    expect(
      validateFlashSaleWindow({
        startsAt: "2026-09-27T10:00:00Z",
        endsAt: "2026-09-27T12:00:00Z",
        items: badItems,
      }),
    ).toEqual({ ok: false, reason });
  });
});

describe("parseIsoInstantMs", () => {
  it("reads an explicit offset without consulting the host timezone", () => {
    expect(parseIsoInstantMs("2026-09-27T17:00:00+07:00")).toBe(
      Date.UTC(2026, 8, 27, 10, 0, 0),
    );
    expect(parseIsoInstantMs("2026-09-27T10:00Z")).toBe(
      Date.UTC(2026, 8, 27, 10, 0, 0),
    );
    expect(parseIsoInstantMs("2026-09-27T10:00:00.250Z")).toBe(
      Date.UTC(2026, 8, 27, 10, 0, 0, 250),
    );
  });

  it.each([
    "2026-09-27T10:00:00",
    "2026-09-27",
    "2026-09-27T24:00:00Z",
    "2026-09-27T10:60:00Z",
    "2026-02-29T10:00:00Z",
    "2026-09-27T10:00:00+15:00",
    "",
    42,
  ])("rejects %s", (value) => {
    expect(parseIsoInstantMs(value)).toBeNull();
  });
});

/* ----------------------------------------------------------- floating widget */

const validWidget = (
  overrides: Partial<FloatingWidgetInput> = {},
): FloatingWidgetInput => ({
  enabled: true,
  endsAt: "2026-10-27T00:00:00+07:00",
  imageAnimatedUrl: null,
  imageStaticUrl: "https://media.gogocash.co/floating-widget/a.png",
  label: "Spin to win",
  link: { destination: "quest", kind: "app" },
  motion: "bob",
  priority: 10,
  startsAt: "2026-09-27T00:00:00+07:00",
  ...overrides,
});

describe("floating widget validation", () => {
  it("knows the four motion presets and the 3-widget cap", () => {
    expect([...FLOATING_WIDGET_MOTIONS]).toEqual([
      "none",
      "bob",
      "pulse",
      "wiggle",
    ]);
    expect(isFloatingWidgetMotion("pulse")).toBe(true);
    expect(isFloatingWidgetMotion("spin")).toBe(false);
    expect(MAX_FLOATING_WIDGETS).toBe(3);
  });

  it.each([
    ["a fixed app key", { link: { destination: "quest", kind: "app" as const } }],
    ["a parameterised app key", { link: { destination: "shop:6512ab", kind: "app" as const } }],
    ["an https link", { link: { kind: "external" as const, url: "https://gogocash.co/promo?x=1" } }],
    ["an animated asset", { imageAnimatedUrl: "https://media.gogocash.co/floating-widget/a.webp" }],
    ["motion none", { motion: "none" as const }],
    ["a server id", { widgetId: "w_01HZX" }],
  ])("accepts %s", (_label, overrides) => {
    expect(validateFloatingWidget(validWidget(overrides))).toEqual({ ok: true });
  });

  it.each([
    ["an unknown motion", { motion: "spin" }, "invalid_motion"],
    ["an unknown app key", { link: { destination: "nowhere", kind: "app" } }, "invalid_link"],
    ["an app key missing its id", { link: { destination: "shop:", kind: "app" } }, "invalid_link"],
    ["a plain-http link", { link: { kind: "external", url: "http://gogocash.co" } }, "invalid_link"],
    ["a javascript link", { link: { kind: "external", url: "javascript:alert(1)" } }, "invalid_link"],
    ["an intent link", { link: { kind: "external", url: "intent://x#Intent;end" } }, "invalid_link"],
    ["credentials in the link", { link: { kind: "external", url: "https://u:p@gogocash.co" } }, "invalid_link"],
    ["an unknown link kind", { link: { kind: "deeplink", url: "https://gogocash.co" } }, "invalid_link"],
    ["a missing link", { link: null }, "invalid_link"],
    ["an empty label", { label: "  " }, "invalid_label"],
    ["an over-long label", { label: "x".repeat(FLOATING_WIDGET_LABEL_MAX_LENGTH + 1) }, "invalid_label"],
    ["a missing static image", { imageStaticUrl: "" }, "invalid_image"],
    ["a plain-http static image", { imageStaticUrl: "http://media.gogocash.co/a.png" }, "invalid_image"],
    ["a plain-http animated image", { imageAnimatedUrl: "http://media.gogocash.co/a.gif" }, "invalid_animated_image"],
    ["a fractional priority", { priority: 1.5 }, "invalid_priority"],
    ["a negative priority", { priority: -1 }, "invalid_priority"],
    ["a non-boolean enabled", { enabled: "yes" }, "invalid_enabled"],
    ["an end before the start", { endsAt: "2026-09-26T00:00:00+07:00" }, "invalid_window"],
    ["a start with no offset", { startsAt: "2026-09-27T00:00:00" }, "invalid_window"],
    ["a malformed id", { widgetId: "bad id!" }, "invalid_widget_id"],
  ])("rejects %s", (_label, overrides, reason) => {
    expect(
      validateFloatingWidget({ ...validWidget(), ...(overrides as object) }),
    ).toEqual({ ok: false, reason });
  });

  it("rejects a non-object", () => {
    expect(validateFloatingWidget("widget")).toEqual({
      ok: false,
      reason: "not_object",
    });
  });

  it("checks https without accepting other schemes", () => {
    expect(isFloatingWidgetHttpsUrl("https://gogocash.co")).toBe(true);
    expect(isFloatingWidgetHttpsUrl(" https://gogocash.co ")).toBe(false);
    expect(isFloatingWidgetHttpsUrl("HTTPS://gogocash.co")).toBe(true);
    expect(isFloatingWidgetHttpsUrl("ftp://gogocash.co")).toBe(false);
    expect(isFloatingWidgetHttpsUrl(`https://gogocash.co/${"a".repeat(2048)}`)).toBe(false);
  });

  it("caps the set at three and names the offending index", () => {
    expect(validateFloatingWidgetSet([])).toEqual({ ok: true });
    expect(
      validateFloatingWidgetSet([validWidget(), validWidget(), validWidget()]),
    ).toEqual({ ok: true });
    expect(
      validateFloatingWidgetSet([
        validWidget(),
        validWidget(),
        validWidget(),
        validWidget(),
      ]),
    ).toEqual({ ok: false, reason: "too_many" });
    expect(validateFloatingWidgetSet("nope")).toEqual({
      ok: false,
      reason: "not_array",
    });
    expect(
      validateFloatingWidgetSet([validWidget(), validWidget({ motion: "spin" as never })]),
    ).toEqual({ index: 1, ok: false, reason: "invalid_motion" });
    expect(
      validateFloatingWidgetSet([
        validWidget({ widgetId: "w1" }),
        validWidget({ widgetId: "w1" }),
      ]),
    ).toEqual({ index: 1, ok: false, reason: "duplicate_widget_id" });
  });
});

/* ------------------------------------------- no tracking or destination URLs */

const couponItem = {
  brandId: "offer1",
  brandName: "Brand",
  endsAt: "2026-10-01T16:59:59.999Z",
  hasCode: true,
  id: "coupon1",
  imageUrl: "https://media.gogocash.co/c.png",
  kind: "coupon",
  logoUrl: "https://media.gogocash.co/l.png",
  minSpend: { amountMinor: 30_000, currency: "THB" },
  sponsored: false,
  title: "฿20 off",
  value: { amountMinor: 2_000, currency: "THB", type: "cash" },
} satisfies Required<HomeFeedCouponItem>;

const dealItem = {
  brandId: "offer2",
  brandName: "Brand",
  endsAt: null,
  hasCode: false,
  id: "deal1",
  imageUrl: null,
  kind: "deal",
  logoUrl: null,
  sponsored: false,
  title: "Deal",
} satisfies Required<HomeFeedDealItem>;

const brandItem = {
  brandId: "offer3",
  brandName: "Brand",
  cashbackRate: "Up to 5%",
  id: "offer3",
  imageUrl: null,
  kind: "brand",
  logoUrl: "https://media.gogocash.co/l.png",
  sponsored: false,
  title: "Brand",
} satisfies Required<HomeFeedBrandItem>;

// Between them the coupon and brand fixtures carry every FlashSaleItem key
// (claimedPct is coupon-only, cashbackRate brand-only), so a new key fails
// this typecheck until a fixture carries it through the forbidden-field scan.
const flashItem = {
  brandId: "offer1",
  brandName: "Brand",
  claimedPct: 40,
  id: "coupon1",
  imageUrl: "https://media.gogocash.co/c.png",
  kind: "coupon",
  logoUrl: null,
  title: "10% off",
  value: { percent: 10, type: "percent" },
} satisfies Required<Omit<FlashSaleItem, "cashbackRate">>;

const flashBrandItem = {
  brandId: "offer3",
  brandName: "Brand",
  cashbackRate: "Up to 5%",
  id: "offer3",
  imageUrl: null,
  kind: "brand",
  logoUrl: "https://media.gogocash.co/l.png",
  title: "Brand",
  value: null,
} satisfies Required<Omit<FlashSaleItem, "claimedPct">>;

// Compile-time guard (app typecheck): adding a forbidden key to any member of
// either item union turns one of these `true` literals into a type error.
type AllKeys<T> = T extends unknown ? keyof T : never;
type ForbiddenField = (typeof ENGAGEMENT_FORBIDDEN_ITEM_FIELDS)[number];
const feedHasNoForbiddenKey: [
  Extract<AllKeys<HomeFeedItem>, ForbiddenField>,
] extends [never]
  ? true
  : false = true;
const flashHasNoForbiddenKey: [
  Extract<AllKeys<FlashSaleItem>, ForbiddenField>,
] extends [never]
  ? true
  : false = true;

describe("feed and flash-sale items carry no tracking or destination URL", () => {
  it("bans the tracking, destination, competitor and code fields", () => {
    expect(feedHasNoForbiddenKey).toBe(true);
    expect(flashHasNoForbiddenKey).toBe(true);
    for (const field of [
      "tracking_link",
      "trackingLink",
      "destination_url",
      "destinationUrl",
      "competitor_rates",
      "code",
      "voucherCode",
    ]) {
      expect(ENGAGEMENT_FORBIDDEN_ITEM_FIELDS).toContain(field);
    }
  });

  it("finds nothing forbidden in a fully populated page", () => {
    const page: HomeFeedResponse = {
      items: [couponItem, dealItem, brandItem],
      nextCursor: encodeHomeFeedCursor({ v: 1, snap: 1, offset: 3 }),
      snapshotAt: "2026-09-27T10:00:00.000Z",
    };
    const flash: FlashSaleCurrentResponse = {
      campaign: {
        endsAt: "2026-09-27T12:00:00.000Z",
        id: "fs1",
        items: [flashItem, flashBrandItem],
        startsAt: "2026-09-27T10:00:00.000Z",
        subtitle: null,
        title: "Payday",
      },
      serverNow: "2026-09-27T10:30:00.000Z",
      status: "live",
    };
    expect(findForbiddenEngagementFields(JSON.parse(JSON.stringify(page)))).toEqual([]);
    expect(findForbiddenEngagementFields(JSON.parse(JSON.stringify(flash)))).toEqual([]);
  });

  it("names the path of any forbidden field a producer leaks", () => {
    expect(
      findForbiddenEngagementFields({
        items: [
          { id: "a" },
          { id: "b", offer: { tracking_link: "https://x" } },
        ],
        nextCursor: null,
        code: "SAVE20",
      }),
    ).toEqual(["items[1].offer.tracking_link", "code"]);
  });
});

/* ------------------------------------------------------ wire shape examples */

describe("wire shapes type-check against the plan's contracts", () => {
  it("builds a status, a claim, a flag-off widget and a flag-off feed", () => {
    const status: DailyCheckinStatusResponse = {
      boost: null,
      coupon: { eligible: false, ineligible_reason: "phone_unverified", status: "none" },
      cycle: {
        claimed_today: false,
        current_day: 1,
        days: [
          { day: 1, points: 5, reward: "points", state: "today" },
          { day: 7, points: 50, reward: "points_and_withdraw_fee_waiver", state: "upcoming" },
        ],
        streak_length: 0,
      },
      daily_point_cap: 50,
      day_key: "2026-09-27",
      next_reset_at: "2026-09-27T17:00:00.000Z",
      schedule_version: "v1",
      timezone: "Asia/Bangkok",
    };
    const claim: DailyCheckinClaimResponse = {
      ...status,
      granted: { coupon_issued: false, cycle_day: 1, points: 5, streak_length: 1 },
      replayed: false,
    };
    const widget: FloatingWidgetResponse = { widget: null };
    const feed: HomeFeedResponse = { items: [], nextCursor: null, snapshotAt: null };
    expect(claim.granted.points).toBe(5);
    expect(widget.widget).toBeNull();
    expect(feed.items).toHaveLength(0);
  });
});
