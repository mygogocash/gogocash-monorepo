import { describe, expect, it } from "vitest";

import { DAILY_CHECKIN_DAILY_POINT_CAP } from "@gogocash/contracts";

import {
  DAILY_REWARDS_RESET_GRACE_MS,
  DailyCheckinPayloadError,
  createDailyCheckinIdempotencyKeys,
  dailyRewardsExpiryDayKey,
  msUntilDailyRewardsReset,
  parseDailyCheckinClaim,
  parseDailyCheckinStatus,
} from "@mobile/rewards/dailyCheckin/dailyCheckinModel";
import {
  flashSaleItemHref,
  formatFlashSaleCountdown,
  formatFlashSaleStart,
  msUntilNextCountdownTick,
  parseFlashSaleCurrentResponse,
  resolveFlashSaleView,
} from "@mobile/screens/home/flashSale/flashSaleModel";
import {
  clampDragPoint,
  clampToBounds,
  isFloatingWidgetTap,
  snapToEdge,
  type FloatingWidgetBounds,
} from "@mobile/screens/home/floatingWidget/floatingWidgetModel";
import { parseFloatingWidgetResponse } from "@mobile/screens/home/floatingWidget/floatingWidgetApi";
import {
  flattenHomeFeedPages,
  feedExpiryLabel,
  parseHomeFeedResponse,
} from "@mobile/screens/home/moreFeed/homeFeedModel";
import { darkColors, lightColors } from "@mobile/theme/colorPalettes";
import { getServiceTone } from "@mobile/theme/serviceColors";
import { v2StatusTone, v2Surfaces } from "@mobile/theme/v2Tokens";
import {
  WITHDRAW_COUPON_HANDOFF_TTL_MS,
  clearWithdrawCouponHandoff,
  handOffWithdrawCoupon,
  takeWithdrawCouponHandoff,
} from "@mobile/withdraw/withdrawCouponHandoff";

/*
 * Logic-level stress for the v2 Home engagement surfaces (plan
 * 2026-09-27-v2-engagement): seeded payload fuzzing, key storms, clock skew,
 * Bangkok-midnight boundaries, oversized lists and extreme geometry. Every
 * case here is deterministic (a fixed-seed PRNG), so a failure replays.
 */

/** mulberry32: small, fast, and the same sequence on every run. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const tc = (english: string, values?: Readonly<Record<string, string | number>>) =>
  values ? english.replace(/\{(\w+)\}/g, (token, key: string) => String(values[key] ?? token)) : english;

/* ------------------------------------------------------------ Daily Rewards */

const COUPON_CODE = "FREEWD-ZZTOP2345";
const SCHEDULE = [5, 10, 15, 20, 25, 35, 50];

function statusPayload(): Record<string, unknown> {
  return {
    day_key: "2026-09-27",
    timezone: "Asia/Bangkok",
    next_reset_at: "2026-09-27T17:00:00.000Z",
    daily_point_cap: 50,
    schedule_version: "v1",
    cycle: {
      current_day: 3,
      claimed_today: false,
      streak_length: 2,
      days: SCHEDULE.map((points, index) => ({
        day: index + 1,
        points,
        reward: index === 6 ? "points_and_withdraw_fee_waiver" : "points",
        state: index < 2 ? "claimed" : index === 2 ? "today" : "upcoming",
      })),
    },
    boost: { available: false, points: 15, claimed: false },
    coupon: { status: "active", eligible: false, code: COUPON_CODE, expires_at: "2026-10-27T16:59:59.999Z", currency: "THB" },
  };
}

const HOSTILE_VALUES: readonly unknown[] = [
  undefined,
  null,
  0,
  -1,
  1.5,
  Number.NaN,
  Number.POSITIVE_INFINITY,
  1e308,
  "",
  "7",
  "x".repeat(10_000),
  "🎉🎉🎉",
  "ข้อความภาษาไทย",
  true,
  [],
  {},
  { $gt: "" },
  { $ne: null },
  [COUPON_CODE],
];

/** Every [path] to a leaf or branch of a JSON value. */
function paths(value: unknown, prefix: Array<string | number> = []): Array<Array<string | number>> {
  if (value === null || typeof value !== "object") return [prefix];
  const entries = Array.isArray(value)
    ? value.map((item, index) => [index, item] as const)
    : Object.entries(value as Record<string, unknown>);
  return [prefix, ...entries.flatMap(([key, item]) => paths(item, [...prefix, key]))];
}

function mutate(root: unknown, path: Array<string | number>, next: unknown): unknown {
  if (path.length === 0) return next;
  const copy = structuredClone(root) as Record<string | number, unknown>;
  let cursor = copy;
  for (const key of path.slice(0, -1)) cursor = cursor[key] as Record<string | number, unknown>;
  const last = path[path.length - 1];
  if (next === undefined && !Array.isArray(cursor)) delete cursor[last];
  else cursor[last] = next;
  return copy;
}

/**
 * What the app actually receives: a JSON body. The round trip turns
 * `undefined` array slots, NaN and Infinity into `null`, as the wire would.
 */
function wire(payload: unknown): unknown {
  const text = JSON.stringify(payload);
  return text === undefined ? undefined : JSON.parse(text);
}

describe("Daily Rewards parser under fuzz", () => {
  it("every single-field mutation either parses to in-range numbers or throws the typed error, never leaking the coupon code", () => {
    const base = statusPayload();
    const allPaths = paths(base);
    let rejected = 0;
    for (const path of allPaths) {
      for (const hostile of HOSTILE_VALUES) {
        const payload = wire(mutate(base, path, hostile));
        try {
          const status = parseDailyCheckinStatus(payload);
          expect(status.daily_point_cap).toBeLessThanOrEqual(DAILY_CHECKIN_DAILY_POINT_CAP);
          for (const day of status.cycle.days) {
            expect(Number.isInteger(day.points)).toBe(true);
            expect(day.points).toBeGreaterThanOrEqual(1);
            expect(day.points).toBeLessThanOrEqual(status.daily_point_cap);
          }
          expect(status.cycle.current_day).toBeGreaterThanOrEqual(1);
          expect(status.cycle.current_day).toBeLessThanOrEqual(7);
        } catch (error) {
          rejected += 1;
          expect(error, `${path.join(".")} = ${String(hostile).slice(0, 20)}`).toBeInstanceOf(DailyCheckinPayloadError);
          expect((error as Error).message).not.toContain(COUPON_CODE);
          expect((error as Error).message).not.toContain("FREEWD");
        }
      }
    }
    // The fuzz really exercised the rejection path, not just the happy one.
    expect(rejected).toBeGreaterThan(allPaths.length * 5);
  });

  it("2,000 random multi-field mutations never throw anything but the typed error", () => {
    const random = prng(20260927);
    const base = statusPayload();
    const allPaths = paths(base);
    for (let round = 0; round < 2_000; round += 1) {
      let payload: unknown = base;
      const edits = 1 + Math.floor(random() * 4);
      for (let edit = 0; edit < edits; edit += 1) {
        const path = allPaths[Math.floor(random() * allPaths.length)];
        const hostile = HOSTILE_VALUES[Math.floor(random() * HOSTILE_VALUES.length)];
        try {
          payload = mutate(payload, path, hostile);
        } catch {
          // The path vanished under an earlier edit; skip it.
        }
      }
      payload = wire(payload);
      try {
        parseDailyCheckinStatus(payload);
        parseDailyCheckinClaim({ ...(payload as object), granted: { points: 15, cycle_day: 3, streak_length: 3, coupon_issued: false }, replayed: false });
      } catch (error) {
        expect(error).toBeInstanceOf(DailyCheckinPayloadError);
        expect((error as Error).message).not.toContain(COUPON_CODE);
      }
    }
  });

  it("a claim can never grant more than the day's cap or a fractional point", () => {
    const base = { ...statusPayload(), replayed: false };
    for (const points of [0, -1, 51, 15.5, "15", 1e9]) {
      expect(() =>
        parseDailyCheckinClaim({ ...base, granted: { points, cycle_day: 3, streak_length: 3, coupon_issued: false } }),
      ).toThrow(DailyCheckinPayloadError);
    }
  });
});

describe("Daily Rewards idempotency keys under a storm", () => {
  it("200 concurrent claims for one member and day share one key; 50 interleaved members get one key each", async () => {
    let minted = 0;
    const keys = createDailyCheckinIdempotencyKeys(() => `key-${(minted += 1)}`);
    const same = await Promise.all(
      Array.from({ length: 200 }, async () => {
        await Promise.resolve();
        return keys.keyFor("member-a", "2026-09-27");
      }),
    );
    expect(new Set(same).size).toBe(1);

    const members = Array.from({ length: 50 }, (_, index) => `member-${index}`);
    const interleaved = await Promise.all(
      Array.from({ length: 400 }, async (_, call) => {
        await Promise.resolve();
        const member = members[call % members.length];
        return [member, keys.keyFor(member, "2026-09-27")] as const;
      }),
    );
    const byMember = new Map<string, Set<string>>();
    for (const [member, key] of interleaved) {
      byMember.set(member, (byMember.get(member) ?? new Set()).add(key));
    }
    for (const set of byMember.values()) expect(set.size).toBe(1);
    const allKeys = new Set([...byMember.values()].flatMap((set) => [...set]));
    expect(allKeys.size).toBe(50);
    // member-a's key survives the storm of other members.
    expect(keys.keyFor("member-a", "2026-09-27")).toBe(same[0]);
  });

  it("a new Bangkok day mints a new key, and going back never resurrects the old one", () => {
    let minted = 0;
    const keys = createDailyCheckinIdempotencyKeys(() => `key-${(minted += 1)}`);
    const today = keys.keyFor("m", "2026-09-27");
    const tomorrow = keys.keyFor("m", "2026-09-28");
    expect(tomorrow).not.toBe(today);
    expect(keys.keyFor("m", "2026-09-28")).toBe(tomorrow);
    // A stale status for yesterday (a slow response) gets a fresh key, never today's.
    expect(keys.keyFor("m", "2026-09-27")).not.toBe(tomorrow);
  });
});

describe("Daily Rewards clocks", () => {
  const reset = "2026-09-27T17:00:00.000Z";
  const resetMs = Date.parse(reset);

  it("a device clock hours or days ahead refetches at once (the caller bounds the retries)", () => {
    for (const ahead of [1, 60_000, 3_600_000, 86_400_000 * 3]) {
      expect(msUntilDailyRewardsReset(reset, resetMs + ahead)).toBe(Math.max(0, DAILY_REWARDS_RESET_GRACE_MS - ahead));
    }
  });

  it("a device clock far behind never overflows setTimeout into an immediate fire", () => {
    const delay = msUntilDailyRewardsReset(reset, resetMs - 86_400_000 * 365);
    expect(delay).toBe(2_147_483_647);
  });

  it("non-finite clocks and junk instants schedule nothing", () => {
    expect(msUntilDailyRewardsReset(reset, Number.NaN)).toBeNull();
    expect(msUntilDailyRewardsReset(reset, Number.POSITIVE_INFINITY)).toBeNull();
    expect(msUntilDailyRewardsReset("2026-09-27T17:00:00", resetMs)).toBeNull();
    expect(msUntilDailyRewardsReset("", resetMs)).toBeNull();
  });

  it("a coupon's last day rolls exactly at Bangkok midnight (17:00Z), exclusive", () => {
    expect(dailyRewardsExpiryDayKey("2026-10-27T16:59:59.999Z")).toBe("2026-10-27");
    expect(dailyRewardsExpiryDayKey("2026-10-27T17:00:00.000Z")).toBe("2026-10-27");
    expect(dailyRewardsExpiryDayKey("2026-10-27T17:00:00.001Z")).toBe("2026-10-28");
    // Year end in Bangkok is still 2026 in UTC.
    expect(dailyRewardsExpiryDayKey("2026-12-31T16:59:59.999Z")).toBe("2026-12-31");
    expect(dailyRewardsExpiryDayKey("2026-12-31T17:00:00.001Z")).toBe("2027-01-01");
    expect(dailyRewardsExpiryDayKey("not a date")).toBeNull();
  });
});

describe("withdraw coupon handoff", () => {
  it("is good for exactly 60s (inclusive) and gone at 60s + 1ms", () => {
    const t0 = 1_800_000_000_000;
    handOffWithdrawCoupon(COUPON_CODE, t0);
    expect(takeWithdrawCouponHandoff(t0 + WITHDRAW_COUPON_HANDOFF_TTL_MS)).toBe(COUPON_CODE);
    handOffWithdrawCoupon(COUPON_CODE, t0);
    expect(takeWithdrawCouponHandoff(t0 + WITHDRAW_COUPON_HANDOFF_TTL_MS + 1)).toBeNull();
    expect(WITHDRAW_COUPON_HANDOFF_TTL_MS).toBe(60_000);
  });

  it("is one-shot under a burst of readers, and a blank handoff or a session write clears it", async () => {
    const t0 = 1_800_000_000_000;
    handOffWithdrawCoupon(COUPON_CODE, t0);
    const reads = await Promise.all(
      Array.from({ length: 100 }, async () => {
        await Promise.resolve();
        return takeWithdrawCouponHandoff(t0 + 1);
      }),
    );
    expect(reads.filter((code) => code === COUPON_CODE)).toHaveLength(1);

    handOffWithdrawCoupon(COUPON_CODE, t0);
    handOffWithdrawCoupon("   ", t0);
    expect(takeWithdrawCouponHandoff(t0 + 1)).toBeNull();

    handOffWithdrawCoupon(COUPON_CODE, t0);
    clearWithdrawCouponHandoff();
    expect(takeWithdrawCouponHandoff(t0 + 1)).toBeNull();

    // The latest handoff wins; a second tap never queues two codes.
    handOffWithdrawCoupon("FREEWD-FIRST2345", t0);
    handOffWithdrawCoupon(COUPON_CODE, t0 + 5);
    expect(takeWithdrawCouponHandoff(t0 + 10)).toBe(COUPON_CODE);
    expect(takeWithdrawCouponHandoff(t0 + 10)).toBeNull();
  });
});

/* --------------------------------------------------------------- Flash Sale */

const SERVER_NOW = "2026-09-27T10:00:00.000Z";
const SERVER_NOW_MS = Date.parse(SERVER_NOW);

function couponItem(id: string, patch: Record<string, unknown> = {}) {
  return {
    kind: "coupon",
    id,
    brandId: `brand-${id}`,
    brandName: "Siam Mall",
    logoUrl: null,
    imageUrl: null,
    title: "฿20 off",
    value: { type: "cash", amountMinor: 2000, currency: "THB" },
    ...patch,
  };
}

function livePayload(items: unknown[]) {
  return {
    status: "live",
    serverNow: SERVER_NOW,
    campaign: {
      id: "fs-1",
      title: "Payday Flash Sale",
      subtitle: null,
      startsAt: "2026-09-27T09:00:00.000Z",
      endsAt: "2026-09-27T12:00:00.000Z",
      items,
    },
  };
}

describe("Flash Sale parser under load and duplicates", () => {
  it("500 items from a runaway server keep the first 12, in order, in well under a frame budget", () => {
    const items = Array.from({ length: 500 }, (_, index) => couponItem(`c${index}`));
    const started = performance.now();
    const parsed = parseFlashSaleCurrentResponse(livePayload(items));
    const elapsed = performance.now() - started;
    expect(parsed?.campaign?.items?.map((item) => item.id)).toEqual(
      Array.from({ length: 12 }, (_, index) => `c${index}`),
    );
    expect(elapsed).toBeLessThan(50);
  });

  it("a repeated item is shown once, so the grid never has two cards (or two React keys) for it", () => {
    const parsed = parseFlashSaleCurrentResponse(
      livePayload([
        couponItem("c1"),
        couponItem("c1", { title: "a second copy" }),
        couponItem("c2"),
        { ...couponItem("c1"), kind: "brand" },
        couponItem("c1"),
      ]),
    );
    const items = parsed?.campaign?.items ?? [];
    expect(items.map((item) => `${item.kind}:${item.id}`)).toEqual(["coupon:c1", "coupon:c2", "brand:c1"]);
    // The first copy wins, like the feed's dedupe.
    expect(items[0].title).toBe("฿20 off");
  });

  it("duplicates do not use up the 12 slots", () => {
    const items = [
      ...Array.from({ length: 20 }, () => couponItem("dup")),
      ...Array.from({ length: 20 }, (_, index) => couponItem(`c${index}`)),
    ];
    const parsed = parseFlashSaleCurrentResponse(livePayload(items));
    expect(parsed?.campaign?.items).toHaveLength(12);
    expect(new Set(parsed?.campaign?.items?.map((item) => item.id)).size).toBe(12);
  });

  it("operator objects, giant strings and hostile URLs in item fields are dropped, never rendered", () => {
    const parsed = parseFlashSaleCurrentResponse(
      livePayload([
        couponItem("ok"),
        couponItem("op-id", { id: { $gt: "" } }),
        couponItem("op-brand", { brandId: { $ne: null } }),
        couponItem("op-kind", { kind: { $in: ["coupon"] } }),
        couponItem("js-img", { imageUrl: "javascript:alert(1)", logoUrl: "http://insecure.test/x.png" }),
      ]),
    );
    const items = parsed?.campaign?.items ?? [];
    expect(items.map((item) => item.id)).toEqual(["ok", "js-img"]);
    expect(items[1].imageUrl).toBeNull();
    expect(items[1].logoUrl).toBeNull();
    // A brand id is only ever a path segment.
    expect(flashSaleItemHref({ brandId: "../../admin?x=1#y" })).toBe("/shop/..%2F..%2Fadmin%3Fx%3D1%23y");
  });

  it("a campaign title in Thai or emoji at exactly 40 UTF-16 units is kept; 41 is refused like the server refuses it", () => {
    const thai = "ก".repeat(40);
    const emoji = "🔥".repeat(20); // 40 UTF-16 units
    for (const title of [thai, emoji]) {
      const payload = livePayload([couponItem("c1")]);
      payload.campaign.title = title;
      expect(parseFlashSaleCurrentResponse(payload)?.campaign?.title).toBe(title);
    }
    const payload = livePayload([couponItem("c1")]);
    payload.campaign.title = `${thai}ก`;
    expect(parseFlashSaleCurrentResponse(payload)).toBeNull();
  });
});

describe("Flash Sale countdown across Bangkok midnight and a wrong device clock", () => {
  it("counts through Bangkok midnight without a jump, and ends exactly at the server end instant", () => {
    const payload = {
      ...livePayload([couponItem("c1")]),
      serverNow: "2026-09-27T16:59:58.000Z", // 23:59:58 Bangkok
    };
    payload.campaign.endsAt = "2026-09-27T17:00:03.000Z"; // 00:00:03 Bangkok
    const response = parseFlashSaleCurrentResponse(payload)!;
    // A device 5 hours fast, then 7 hours slow: the chip reads the same.
    for (const skew of [5 * 3_600_000, -7 * 3_600_000]) {
      const receivedAtMs = Date.parse(payload.serverNow) + skew;
      const snapshot = { response, receivedAtMs };
      const at = (elapsed: number) => resolveFlashSaleView(snapshot, receivedAtMs + elapsed);
      const chips = [0, 1_000, 2_000, 2_500, 4_999].map((elapsed) => {
        const view = at(elapsed);
        return view.kind === "live" ? formatFlashSaleCountdown(view.remainingMs) : view.kind;
      });
      expect(chips).toEqual(["00:00:05", "00:00:04", "00:00:03", "00:00:03", "00:00:01"]);
      expect(at(5_000).kind).toBe("ended");
    }
  });

  it("never shows a negative, NaN or overflowing chip, and always aims the next tick forward", () => {
    for (const value of [-1, -86_400_000, Number.NaN, Number.NEGATIVE_INFINITY]) {
      expect(formatFlashSaleCountdown(value)).toBe("00:00:00");
    }
    expect(formatFlashSaleCountdown(48 * 3_600_000)).toBe("48:00:00");
    for (const remaining of [1, 999, 1_000, 1_001, 59_999, 3_600_000, 7_654_321]) {
      const tick = msUntilNextCountdownTick(remaining);
      expect(tick).toBeGreaterThan(0);
      expect(tick).toBeLessThanOrEqual(1_000);
      // After the tick the displayed second has changed by exactly one.
      const before = formatFlashSaleCountdown(remaining);
      const after = formatFlashSaleCountdown(remaining - tick);
      expect(after).not.toBe(before);
    }
  });

  it("'starts tomorrow' flips to 'starts' exactly at Bangkok midnight", () => {
    const start = Date.parse("2026-09-27T17:30:00.000Z"); // 00:30 Bangkok on the 28th
    expect(formatFlashSaleStart(start, Date.parse("2026-09-27T16:59:59.999Z"), "en", "Asia/Bangkok", tc, "short")).toBe(
      "Starts tomorrow at 00:30",
    );
    expect(formatFlashSaleStart(start, Date.parse("2026-09-27T17:00:00.000Z"), "en", "Asia/Bangkok", tc, "short")).toBe(
      "Starts at 00:30",
    );
  });
});

/* ---------------------------------------------------------------- More feed */

describe("More feed under load", () => {
  function feedItem(index: number) {
    return {
      kind: "coupon",
      id: `c${index}`,
      brandId: `brand-${index}`,
      brandName: "Siam Mall",
      title: `Deal ${index}`,
      value: { type: "percent", percent: 10 },
      hasCode: false,
      minSpend: null,
      endsAt: null,
      logoUrl: null,
      imageUrl: null,
      sponsored: false,
    };
  }

  it("a 500-row page keeps one maximum page (30) and 1,000 rows flatten to the 60-card cap fast", () => {
    const page = parseHomeFeedResponse({ items: Array.from({ length: 500 }, (_, index) => feedItem(index)), nextCursor: "abc" });
    expect(page?.items).toHaveLength(30);

    const pages = Array.from({ length: 34 }, (_, pageIndex) =>
      parseHomeFeedResponse({
        items: Array.from({ length: 30 }, (_, index) => feedItem(pageIndex * 30 + index)),
        nextCursor: "abc",
      })!,
    );
    const started = performance.now();
    const flat = flattenHomeFeedPages(pages, { excludeIds: new Set(), now: SERVER_NOW_MS });
    expect(performance.now() - started).toBeLessThan(50);
    expect(flat.entries).toHaveLength(60);
    expect(flat.capped).toBe(true);
  });

  it("operator objects and path tricks in ids never make a card", () => {
    const page = parseHomeFeedResponse({
      items: [
        feedItem(1),
        { ...feedItem(2), id: { $gt: "" } },
        { ...feedItem(3), brandId: "../admin" },
        { ...feedItem(4), brandId: { $ne: null } },
        { ...feedItem(5), kind: { $in: ["coupon"] } },
      ],
      nextCursor: { $gt: "" },
    });
    expect(page?.items.map((item) => item.id)).toEqual(["c1"]);
    expect(page?.nextCursor).toBeNull();
  });

  it("'Ends today' holds to the last millisecond of the Bangkok day", () => {
    const endsAt = "2026-09-27T17:00:00.000Z"; // Bangkok midnight, exclusive
    expect(feedExpiryLabel(endsAt, Date.parse("2026-09-27T16:59:59.998Z"), tc)).toBe("Ends today");
    expect(feedExpiryLabel(endsAt, Date.parse("2026-09-27T17:00:00.000Z"), tc)).toBeNull();
    expect(feedExpiryLabel(endsAt, Date.parse("2026-09-26T17:00:00.000Z"), tc)).toBe("Ends today");
    expect(feedExpiryLabel(endsAt, Date.parse("2026-09-26T16:59:59.999Z"), tc)).toBe("Ends tomorrow");
  });
});

/* ---------------------------------------------------------- Floating widget */

describe("Floating widget geometry at the extremes", () => {
  const portrait: FloatingWidgetBounds = { width: 390, height: 844, top: 128, bottom: 110 };
  const landscape: FloatingWidgetBounds = { width: 844, height: 390, top: 80, bottom: 90 };

  it("any release point, however wild, lands on a side edge inside the frame", () => {
    const random = prng(7);
    const wild = [-1e9, -5_000, -1, 0, 195, 1e9, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];
    const points = [
      ...wild.flatMap((x) => wild.map((y) => ({ x, y }))),
      ...Array.from({ length: 500 }, () => ({ x: (random() - 0.5) * 20_000, y: (random() - 0.5) * 20_000 })),
    ];
    for (const bounds of [portrait, landscape]) {
      const maxY = bounds.height - bounds.bottom - 64;
      for (const point of points) {
        const placed = snapToEdge(point, bounds)!;
        expect([22, bounds.width - 22 - 64]).toContain(placed.x);
        expect(placed.y).toBeGreaterThanOrEqual(bounds.top);
        expect(placed.y).toBeLessThanOrEqual(maxY);
        const lifted = clampDragPoint(point, bounds);
        expect(lifted.x).toBeGreaterThanOrEqual(0);
        expect(lifted.x).toBeLessThanOrEqual(bounds.width - 64);
        expect(lifted.y).toBeGreaterThanOrEqual(bounds.top);
        expect(lifted.y).toBeLessThanOrEqual(maxY);
      }
    }
  });

  it("a remembered spot survives portrait → landscape → portrait", () => {
    const saved = { side: "left" as const, y: 600 };
    expect(clampToBounds(saved, landscape)).toEqual({ side: "left", x: 22, y: 236 });
    expect(clampToBounds(saved, portrait)).toEqual({ side: "left", x: 22, y: 600 });
    expect(clampToBounds({ side: "right", y: Number.NaN }, landscape)).toEqual({ side: "right", x: 844 - 86, y: 236 });
  });

  it("the tap slop is 6dp by distance, straight or diagonal, and junk deltas are never a tap", () => {
    expect(isFloatingWidgetTap(6, 0)).toBe(true);
    expect(isFloatingWidgetTap(0, -6)).toBe(true);
    expect(isFloatingWidgetTap(4, 4)).toBe(true);
    expect(isFloatingWidgetTap(6.01, 0)).toBe(false);
    expect(isFloatingWidgetTap(5, 5)).toBe(false);
    expect(isFloatingWidgetTap(Number.NaN, 0)).toBe(false);
  });

  it("a hostile widget body (operator objects, 41-char label, http image) shows no widget", () => {
    const widget = {
      id: "songkran_2026",
      label: "Songkran rewards",
      imageUrl: "https://media.gogocash.co/w.webp",
      animatedImageUrl: null,
      motion: "bob",
      link: { kind: "app", destination: "quest" },
      endsAt: "2099-01-01T00:00:00Z",
    };
    expect(parseFloatingWidgetResponse({ widget })).not.toBeNull();
    for (const patch of [
      { id: { $gt: "" } },
      { label: "ก".repeat(41) },
      { label: "   " },
      { imageUrl: "http://media.gogocash.co/w.webp" },
      { link: { kind: "external", url: "javascript:alert(1)" } },
      { link: { kind: "app", destination: { $ne: null } } },
      { motion: "spin" },
      { endsAt: "2099-01-01T00:00:00" },
    ]) {
      expect(parseFloatingWidgetResponse({ widget: { ...widget, ...patch } })).toBeNull();
    }
    // Thai at exactly the 40-char limit is fine.
    expect(parseFloatingWidgetResponse({ widget: { ...widget, label: "ก".repeat(40) } })?.label).toHaveLength(40);
  });
});

/* ------------------------------------------------------------ Dark mode AA */

function luminance(hex: string): number {
  const channels = [0, 2, 4]
    .map((index) => parseInt(hex.replace("#", "").slice(index, index + 2), 16) / 255)
    .map((value) => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrast(first: string, second: string): number {
  const [light, dark] = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
}

describe("Daily Rewards card contrast in light and dark", () => {
  it("text clears 4.5:1 and glyphs and outlines clear 3:1 in both themes", () => {
    for (const colors of [lightColors, darkColors]) {
      const surfaces = v2Surfaces(colors);
      const quest = getServiceTone(colors, "quest");
      const meta = v2StatusTone(colors, "neutral").fg;
      const buttonFill = colors.isDark ? colors.primaryDark : colors.accentSoft;
      const buttonInk = colors.isDark ? colors.onPrimaryDark : colors.onPrimary;
      const theme = colors.isDark ? "dark" : "light";
      const text: Array<[string, string, string]> = [
        ["bar text on the quest tint", colors.ink, quest.tint],
        ["title", surfaces.inkStrong, colors.card],
        ["+N token labels", colors.ink, colors.card],
        ["primary button", buttonInk, buttonFill],
        ["secondary button", colors.ink, colors.card],
        ["coupon caption", meta, colors.card],
      ];
      for (const [name, fg, bg] of text) {
        expect(contrast(fg, bg), `${theme}: ${name}`).toBeGreaterThanOrEqual(4.5);
      }
      const glyphs: Array<[string, string, string]> = [
        ["claimed check", quest.onSolid, quest.solid],
        ["today coin", quest.fg, quest.tint],
        ["upcoming coin", meta, surfaces.skeletonBase],
        ["today outline", quest.fg, colors.card],
      ];
      for (const [name, fg, bg] of glyphs) {
        expect(contrast(fg, bg), `${theme}: ${name}`).toBeGreaterThanOrEqual(3);
      }
    }
  });
});
