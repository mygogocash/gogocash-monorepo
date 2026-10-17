import { describe, expect, it, vi } from "vitest";

import { ApiError } from "@mobile/api/client";
import {
  DAILY_CHECKIN_CLAIM_PATH,
  DAILY_CHECKIN_SCHEDULE_PATH,
  DAILY_CHECKIN_STATUS_PATH,
  createDailyCheckinApi,
  isDailyCheckinBoostUnavailableError,
  type DailyCheckinBaseClient,
  isDailyCheckinDisabledError,
  isDailyCheckinOfflineError,
  isDailyCheckinTermsError,
  playDailyCheckinBoost,
} from "@mobile/rewards/dailyCheckin/dailyCheckinApi";
import {
  DAILY_REWARDS_RESET_GRACE_MS,
  DailyCheckinPayloadError,
  createDailyCheckinIdempotencyKeys,
  dailyRewardViewedProps,
  dailyRewardsClaimAnnouncement,
  dailyRewardsExpiryDayKey,
  dailyRewardsIneligibleCopy,
  dailyRewardsNextPoints,
  dailyRewardsTodayPoints,
  dailyRewardsTokenLabel,
  msUntilDailyRewardsReset,
  parseDailyCheckinClaim,
  parseDailyCheckinSchedulePreview,
  parseDailyCheckinStatus,
  resolveDailyRewardsBoostOffer,
  resolveDailyRewardsCouponRow,
  resolveDailyRewardsCta,
  resolveDailyRewardsPreviewTokens,
  resolveDailyRewardsTokens,
  showsFreeWithdrawalChip,
  statusFromClaim,
} from "@mobile/rewards/dailyCheckin/dailyCheckinModel";
import { RewardedAdError } from "@mobile/ads/rewardedAdClient.types";
import type { RewardedAdPlatformClient } from "@mobile/ads/rewardedAdClient.types";
import { EN_VALUE_TO_KEY, MESSAGES, translateCopy } from "@mobile/i18n/messages";
import {
  DAILY_REWARDS_COPY,
  DAILY_REWARDS_SHARED_COPY,
} from "@mobile/rewards/dailyCheckin/dailyCheckinCopy";

const SCHEDULE = [5, 10, 15, 20, 25, 35, 50];

type Mutable = Record<string, unknown>;

function statusPayload(
  overrides: {
    currentDay?: number;
    claimedToday?: boolean;
    couponOn?: boolean;
    boost?: unknown;
    coupon?: unknown;
  } = {},
): Mutable {
  const currentDay = overrides.currentDay ?? 3;
  const claimedToday = overrides.claimedToday ?? false;
  return {
    day_key: "2026-09-27",
    timezone: "Asia/Bangkok",
    next_reset_at: "2026-09-27T17:00:00.000Z",
    daily_point_cap: 50,
    schedule_version: "v1",
    cycle: {
      current_day: currentDay,
      claimed_today: claimedToday,
      streak_length: claimedToday ? currentDay : currentDay - 1,
      days: SCHEDULE.map((points, index) => {
        const day = index + 1;
        return {
          day,
          points,
          reward:
            day === 7 && (overrides.couponOn ?? true)
              ? "points_and_withdraw_fee_waiver"
              : "points",
          state:
            day < currentDay || (day === currentDay && claimedToday)
              ? "claimed"
              : day === currentDay
                ? "today"
                : "upcoming",
        };
      }),
    },
    boost:
      "boost" in overrides
        ? overrides.boost
        : { available: claimedToday, points: 15, claimed: false },
    coupon: overrides.coupon ?? { status: "none", eligible: true },
  };
}

function clone(value: Mutable): Mutable {
  return JSON.parse(JSON.stringify(value)) as Mutable;
}

describe("parseDailyCheckinStatus", () => {
  it("accepts the contract shape exactly as the server sends it", () => {
    const status = parseDailyCheckinStatus(statusPayload());
    expect(status.day_key).toBe("2026-09-27");
    expect(status.cycle.days.map((day) => day.points)).toEqual(SCHEDULE);
    expect(status.cycle.days[6].reward).toBe("points_and_withdraw_fee_waiver");
    expect(status.boost).toEqual({ available: false, points: 15, claimed: false });
  });

  it.each([
    ["missing day_key", (p: Mutable) => delete p.day_key, "day_key"],
    ["impossible day_key", (p: Mutable) => (p.day_key = "2026-02-30"), "day_key"],
    ["wrong timezone", (p: Mutable) => (p.timezone = "Asia/Manila"), "timezone"],
    ["next_reset_at without offset", (p: Mutable) => (p.next_reset_at = "2026-09-27T17:00:00"), "next_reset_at"],
    ["cap above 50", (p: Mutable) => (p.daily_point_cap = 51), "daily_point_cap"],
    ["missing schedule_version", (p: Mutable) => delete p.schedule_version, "schedule_version"],
    ["current_day 8", (p: Mutable) => ((p.cycle as Mutable).current_day = 8), "cycle.current_day"],
    ["claimed_today as string", (p: Mutable) => ((p.cycle as Mutable).claimed_today = "false"), "cycle.claimed_today"],
    ["six days", (p: Mutable) => ((p.cycle as Mutable).days as unknown[]).pop(), "cycle.days"],
    ["missing points", (p: Mutable) => delete ((p.cycle as Mutable).days as Mutable[])[2].points, "cycle.days[2].points"],
    ["decimal points", (p: Mutable) => (((p.cycle as Mutable).days as Mutable[])[2].points = 15.5), "cycle.days[2].points"],
    ["points above the cap", (p: Mutable) => (((p.cycle as Mutable).days as Mutable[])[6].points = 60), "cycle.days[6].points"],
    ["days out of order", (p: Mutable) => (((p.cycle as Mutable).days as Mutable[])[1].day = 3), "cycle.days[1].day"],
    ["unknown state", (p: Mutable) => (((p.cycle as Mutable).days as Mutable[])[0].state = "missed"), "cycle.days[0].state"],
    ["waiver on day 3", (p: Mutable) => (((p.cycle as Mutable).days as Mutable[])[2].reward = "points_and_withdraw_fee_waiver"), "cycle.days[2].reward"],
    ["boost absent", (p: Mutable) => delete p.boost, "boost"],
    ["boost points missing", (p: Mutable) => (p.boost = { available: true, claimed: false }), "boost.points"],
    ["coupon missing", (p: Mutable) => delete p.coupon, "coupon"],
    ["unknown coupon status", (p: Mutable) => (p.coupon = { status: "used", eligible: true }), "coupon.status"],
    ["active coupon without code", (p: Mutable) => (p.coupon = { status: "active", eligible: false, expires_at: "2026-10-27T16:59:59.999Z" }), "coupon.code"],
    ["active coupon without expiry", (p: Mutable) => (p.coupon = { status: "active", eligible: false, code: "FREEWD-ABCD2345" }), "coupon.expires_at"],
    ["active coupon with a code that could break the path", (p: Mutable) => (p.coupon = { status: "active", eligible: false, code: "A B/../x", expires_at: "2026-10-27T16:59:59.999Z" }), "coupon.code"],
    ["unknown ineligible reason", (p: Mutable) => (p.coupon = { status: "none", eligible: false, ineligible_reason: "banned" }), "coupon.ineligible_reason"],
  ])("throws on %s and never defaults a number", (_name, mutate, path) => {
    const payload = clone(statusPayload());
    mutate(payload);
    expect(() => parseDailyCheckinStatus(payload)).toThrow(DailyCheckinPayloadError);
    expect(() => parseDailyCheckinStatus(payload)).toThrow(path);
  });

  it("throws on a non-object payload", () => {
    for (const payload of [null, undefined, "ok", 3, []]) {
      expect(() => parseDailyCheckinStatus(payload)).toThrow(DailyCheckinPayloadError);
    }
  });

  it("never puts a coupon code in the error message", () => {
    const payload = clone(statusPayload());
    payload.coupon = { status: "active", eligible: false, code: "FREEWD-SECRET01", expires_at: "nope" };
    try {
      parseDailyCheckinStatus(payload);
      throw new Error("expected a parse error");
    } catch (error) {
      expect(String((error as Error).message)).not.toContain("FREEWD-SECRET01");
    }
  });

  it("keeps an active coupon's code and drops a closed coupon's code", () => {
    const active = parseDailyCheckinStatus(
      statusPayload({
        coupon: { status: "active", eligible: false, code: "FREEWD-ABCD2345", expires_at: "2026-10-27T16:59:59.999Z", currency: "THB", ineligible_reason: "already_holding" },
      }),
    );
    expect(active.coupon.code).toBe("FREEWD-ABCD2345");
    expect(active.coupon.currency).toBe("THB");

    const redeemed = parseDailyCheckinStatus(
      statusPayload({ coupon: { status: "redeemed", eligible: true, code: "FREEWD-ABCD2345" } }),
    );
    expect(redeemed.coupon.code).toBeUndefined();
  });

  it("accepts a null boost (ads off for this member)", () => {
    expect(parseDailyCheckinStatus(statusPayload({ boost: null })).boost).toBeNull();
  });
});

describe("parseDailyCheckinClaim", () => {
  it("requires the grant and the replay flag", () => {
    const payload = { ...statusPayload({ claimedToday: true }), granted: { points: 15, cycle_day: 3, streak_length: 3, coupon_issued: false }, replayed: true };
    const claim = parseDailyCheckinClaim(payload);
    expect(claim.replayed).toBe(true);
    expect(claim.granted.points).toBe(15);
    expect(statusFromClaim(claim)).not.toHaveProperty("granted");
    expect(statusFromClaim(claim)).not.toHaveProperty("replayed");

    expect(() => parseDailyCheckinClaim({ ...payload, replayed: undefined })).toThrow("replayed");
    expect(() => parseDailyCheckinClaim({ ...payload, granted: { ...payload.granted, points: 0 } })).toThrow("granted.points");
    expect(() => parseDailyCheckinClaim({ ...payload, granted: undefined })).toThrow("granted");
  });
});

describe("parseDailyCheckinSchedulePreview", () => {
  it("accepts 7 days and rejects anything else", () => {
    const days = SCHEDULE.map((points, index) => ({ day: index + 1, points, reward: index === 6 ? "points_and_withdraw_fee_waiver" : "points" }));
    expect(parseDailyCheckinSchedulePreview({ days, daily_point_cap: 50 }).days).toHaveLength(7);
    expect(() => parseDailyCheckinSchedulePreview({ days: days.slice(1), daily_point_cap: 50 })).toThrow("days");
    expect(() => parseDailyCheckinSchedulePreview({ days })).toThrow("daily_point_cap");
  });
});

describe("tokens and labels", () => {
  it("marks claimed days, today's column and the Day-7 voucher", () => {
    const tokens = resolveDailyRewardsTokens(parseDailyCheckinStatus(statusPayload({ currentDay: 3 })));
    expect(tokens.map((token) => token.claimed)).toEqual([true, true, false, false, false, false, false]);
    expect(tokens.map((token) => token.today)).toEqual([false, false, true, false, false, false, false]);
    expect(tokens.map((token) => token.voucher)).toEqual([false, false, false, false, false, false, true]);
  });

  it("shows a coin, not a voucher, on Day 7 while the coupon brake is off", () => {
    const tokens = resolveDailyRewardsTokens(parseDailyCheckinStatus(statusPayload({ couponOn: false })));
    expect(tokens.some((token) => token.voucher)).toBe(false);
  });

  it("previews the public schedule with nothing claimed and no today", () => {
    const preview = parseDailyCheckinSchedulePreview({
      days: SCHEDULE.map((points, index) => ({ day: index + 1, points, reward: "points" })),
      daily_point_cap: 50,
    });
    const tokens = resolveDailyRewardsPreviewTokens(preview);
    expect(tokens.every((token) => !token.claimed && !token.today)).toBe(true);
  });

  it("labels each token for screen readers", () => {
    const tokens = resolveDailyRewardsTokens(parseDailyCheckinStatus(statusPayload({ currentDay: 3 })));
    expect(dailyRewardsTokenLabel(tokens[0])).toEqual({ template: "Day {day}, {points} points, claimed", values: { day: 1, points: 5 } });
    expect(dailyRewardsTokenLabel(tokens[2]).template).toBe("Day {day}, {points} points, today");
    expect(dailyRewardsTokenLabel(tokens[3]).template).toBe("Day {day}, {points} points");
    expect(dailyRewardsTokenLabel(tokens[6]).template).toBe("Day {day}, {points} points plus one free withdrawal");
  });
});

describe("points shown on the CTA come from the server schedule", () => {
  it("claims today's base and promises tomorrow's scheduled value", () => {
    const day3 = parseDailyCheckinStatus(statusPayload({ currentDay: 3 }));
    expect(dailyRewardsTodayPoints(day3)).toBe(15);
    expect(dailyRewardsNextPoints(day3)).toBe(20);
    const day6 = parseDailyCheckinStatus(statusPayload({ currentDay: 6, claimedToday: true }));
    expect(dailyRewardsNextPoints(day6)).toBe(50);
  });

  it("promises no number after Day 7: the status holds Day 1's granted points, not tomorrow's schedule", () => {
    // Day 1 was granted 5; an operator has since changed the schedule, so
    // tomorrow's new cycle pays config.schedule[0], which the status omits.
    const payload = statusPayload({ currentDay: 7, claimedToday: true }) as { cycle: { days: Array<{ points: number }> } };
    payload.cycle.days[0].points = 5;
    const day7 = parseDailyCheckinStatus(payload);
    expect(dailyRewardsNextPoints(day7)).toBeNull();
    expect(
      resolveDailyRewardsCta({ status: day7, claiming: false, offline: false, termsRequired: false, boostPhase: "idle", boostOffer: null }),
    ).toEqual({ kind: "claimed", nextPoints: null, boost: null });
  });
});

describe("resolveDailyRewardsBoostOffer (boost, never gate)", () => {
  const claimed = parseDailyCheckinStatus(statusPayload({ claimedToday: true, boost: { available: true, points: 15, claimed: false } }));

  it("needs the ads flag, rewarded-ad support and an available unclaimed boost", () => {
    expect(resolveDailyRewardsBoostOffer({ status: claimed, adsEnabled: true, supportsRewardedAd: true })).toEqual({ points: 15 });
    expect(resolveDailyRewardsBoostOffer({ status: claimed, adsEnabled: false, supportsRewardedAd: true })).toBeNull();
    expect(resolveDailyRewardsBoostOffer({ status: claimed, adsEnabled: true, supportsRewardedAd: false })).toBeNull();
  });

  it("stays hidden before the claim, once used, when unavailable, at 0 points or with no boost", () => {
    const cases = [
      statusPayload({ claimedToday: false, boost: { available: true, points: 15, claimed: false } }),
      statusPayload({ claimedToday: true, boost: { available: true, points: 15, claimed: true } }),
      statusPayload({ claimedToday: true, boost: { available: false, points: 15, claimed: false } }),
      statusPayload({ claimedToday: true, boost: { available: true, points: 0, claimed: false } }),
      statusPayload({ claimedToday: true, boost: null }),
    ];
    for (const payload of cases) {
      expect(
        resolveDailyRewardsBoostOffer({ status: parseDailyCheckinStatus(payload), adsEnabled: true, supportsRewardedAd: true }),
      ).toBeNull();
    }
  });
});

describe("resolveDailyRewardsCta", () => {
  const base = { claiming: false, offline: false, termsRequired: false, boostPhase: "idle" as const, boostOffer: null };

  it("offers today's claim, busy while in flight", () => {
    const status = parseDailyCheckinStatus(statusPayload({ currentDay: 4 }));
    expect(resolveDailyRewardsCta({ ...base, status })).toEqual({ kind: "claim", points: 20, busy: false });
    expect(resolveDailyRewardsCta({ ...base, status, claiming: true })).toEqual({ kind: "claim", points: 20, busy: true });
  });

  it("disables the claim offline and routes to terms when they are required", () => {
    const status = parseDailyCheckinStatus(statusPayload());
    expect(resolveDailyRewardsCta({ ...base, status, offline: true })).toEqual({ kind: "offline" });
    expect(resolveDailyRewardsCta({ ...base, status, termsRequired: true })).toEqual({ kind: "terms" });
  });

  it("after the claim: tomorrow's points, the optional boost, then pending", () => {
    const status = parseDailyCheckinStatus(statusPayload({ currentDay: 3, claimedToday: true }));
    expect(resolveDailyRewardsCta({ ...base, status })).toEqual({ kind: "claimed", nextPoints: 20, boost: null });
    expect(resolveDailyRewardsCta({ ...base, status, boostOffer: { points: 15 }, boostPhase: "playing" })).toEqual({
      kind: "claimed",
      nextPoints: 20,
      boost: { points: 15, busy: true },
    });
    expect(resolveDailyRewardsCta({ ...base, status, boostPhase: "pending" })).toEqual({ kind: "boost_pending" });
  });

  it("drops the pending line once the server shows the boost claimed", () => {
    const status = parseDailyCheckinStatus(statusPayload({ claimedToday: true, boost: { available: false, points: 15, claimed: true } }));
    expect(resolveDailyRewardsCta({ ...base, status, boostPhase: "pending" }).kind).toBe("claimed");
  });
});

describe("resolveDailyRewardsCouponRow", () => {
  const active = { status: "active", eligible: false, code: "FREEWD-ABCD2345", expires_at: "2026-10-27T16:59:59.999Z" };

  it("shows an active coupon, with the hold note when Day 7 will pay points only", () => {
    expect(resolveDailyRewardsCouponRow(parseDailyCheckinStatus(statusPayload({ coupon: active })))).toEqual({
      kind: "active",
      code: "FREEWD-ABCD2345",
      expiresAt: "2026-10-27T16:59:59.999Z",
      holdNote: false,
    });
    const holding = resolveDailyRewardsCouponRow(
      parseDailyCheckinStatus(statusPayload({ coupon: { ...active, ineligible_reason: "already_holding" } })),
    );
    expect(holding).toMatchObject({ kind: "active", holdNote: true });
  });

  it("keeps showing an active coupon after the brake turns off", () => {
    const row = resolveDailyRewardsCouponRow(parseDailyCheckinStatus(statusPayload({ couponOn: false, coupon: active })));
    expect(row).toMatchObject({ kind: "active", holdNote: false });
  });

  it("explains ineligibility, and closed coupons quietly, only while a coupon is offered", () => {
    const phone = statusPayload({ coupon: { status: "none", eligible: false, ineligible_reason: "phone_unverified" } });
    expect(resolveDailyRewardsCouponRow(parseDailyCheckinStatus(phone))).toEqual({ kind: "ineligible", reason: "phone_unverified" });
    const expired = statusPayload({ coupon: { status: "expired", eligible: true } });
    expect(resolveDailyRewardsCouponRow(parseDailyCheckinStatus(expired))).toEqual({ kind: "closed", status: "expired" });

    const phoneOff = statusPayload({ couponOn: false, coupon: { status: "none", eligible: false, ineligible_reason: "phone_unverified" } });
    expect(resolveDailyRewardsCouponRow(parseDailyCheckinStatus(phoneOff))).toBeNull();
    expect(resolveDailyRewardsCouponRow(parseDailyCheckinStatus(statusPayload()))).toBeNull();
  });

  it("has copy for every ineligible reason", () => {
    for (const reason of ["phone_unverified", "lane_unsupported", "deletion_scheduled", "already_holding"] as const) {
      expect(dailyRewardsIneligibleCopy(reason)).toMatch(/free withdrawal/i);
    }
  });

  it("shows the Day-7 chip only when the coupon is offered and the member qualifies", () => {
    expect(showsFreeWithdrawalChip(parseDailyCheckinStatus(statusPayload()))).toBe(true);
    expect(showsFreeWithdrawalChip(parseDailyCheckinStatus(statusPayload({ couponOn: false })))).toBe(false);
    expect(
      showsFreeWithdrawalChip(parseDailyCheckinStatus(statusPayload({ coupon: { status: "none", eligible: false, ineligible_reason: "lane_unsupported" } }))),
    ).toBe(false);
  });
});

describe("dailyRewardsExpiryDayKey (Bangkok calendar day)", () => {
  it("reads the Bangkok date of the end-of-day expiry", () => {
    expect(dailyRewardsExpiryDayKey("2026-10-27T16:59:59.999Z")).toBe("2026-10-27");
    // An exclusive Bangkok midnight still reads as the day before.
    expect(dailyRewardsExpiryDayKey("2026-10-27T17:00:00.000Z")).toBe("2026-10-27");
    expect(dailyRewardsExpiryDayKey("2026-12-31T16:59:59.999Z")).toBe("2026-12-31");
    expect(dailyRewardsExpiryDayKey("not a date")).toBeNull();
  });
});

describe("analytics payloads", () => {
  it("maps the card state without any code, amount or free text", () => {
    expect(dailyRewardViewedProps(null)).toEqual({ state: "guest" });
    expect(dailyRewardViewedProps(parseDailyCheckinStatus(statusPayload({ currentDay: 2 })))).toEqual({ state: "unclaimed", cycle_day: 2 });
    expect(dailyRewardViewedProps(parseDailyCheckinStatus(statusPayload({ currentDay: 2, claimedToday: true })))).toEqual({ state: "claimed", cycle_day: 2 });
    expect(dailyRewardViewedProps(parseDailyCheckinStatus(statusPayload({ currentDay: 7, claimedToday: true })))).toEqual({ state: "cycle_complete", cycle_day: 7 });
  });

  it("announces the grant with the cycle length", () => {
    expect(dailyRewardsClaimAnnouncement({ points: 15, cycle_day: 3, streak_length: 3, coupon_issued: false })).toEqual({
      template: "You got {points} points. Day {day} of {total}.",
      values: { points: 15, day: 3, total: 7 },
    });
  });
});

describe("msUntilDailyRewardsReset", () => {
  const reset = "2026-09-27T17:00:00.000Z";
  const resetMs = Date.parse(reset);

  it("waits until just past the next Bangkok midnight", () => {
    expect(msUntilDailyRewardsReset(reset, resetMs - 60_000)).toBe(60_000 + DAILY_REWARDS_RESET_GRACE_MS);
  });

  it("returns 0 for a reset already past (device clock ahead), never a negative delay", () => {
    expect(msUntilDailyRewardsReset(reset, resetMs + 10 * 60_000)).toBe(0);
  });

  it("clamps to the platform timer ceiling and rejects a non-instant", () => {
    expect(msUntilDailyRewardsReset(reset, resetMs - 40 * 86_400_000)).toBe(2_147_483_647);
    expect(msUntilDailyRewardsReset("tomorrow", resetMs)).toBeNull();
  });
});

describe("createDailyCheckinIdempotencyKeys", () => {
  it("reuses one key per member per day_key and rotates on a new day", () => {
    let n = 0;
    const keys = createDailyCheckinIdempotencyKeys(() => `key-${++n}`);
    expect(keys.keyFor("user-a", "2026-09-27")).toBe("key-1");
    expect(keys.keyFor("user-a", "2026-09-27")).toBe("key-1");
    expect(keys.keyFor("user-b", "2026-09-27")).toBe("key-2");
    expect(keys.keyFor("user-a", "2026-09-28")).toBe("key-3");
    expect(keys.keyFor("user-a", "2026-09-28")).toBe("key-3");
  });
});

describe("createDailyCheckinApi", () => {
  // Generic get<T>/post<T> cannot be satisfied by a vi.fn literal; the mocks
  // are asserted on directly and handed to the API through one cast.
  function fakeClient(response: unknown) {
    const mocks = {
      get: vi.fn(async (..._args: unknown[]) => response),
      post: vi.fn(async (..._args: unknown[]) => response),
    };
    return Object.assign(mocks, { api: mocks as unknown as DailyCheckinBaseClient });
  }

  it("reads the member status through the strict parser with the session guard", async () => {
    const client = fakeClient(statusPayload());
    const identity = { accessToken: "t", accountId: "user-a" };
    const status = await createDailyCheckinApi(client.api, identity).getStatus();
    expect(status.cycle.current_day).toBe(3);
    expect(client.get).toHaveBeenCalledWith(DAILY_CHECKIN_STATUS_PATH, { expectedSessionIdentity: identity });
  });

  it("rejects an invalid status payload instead of rendering numbers", async () => {
    const client = fakeClient({ ...statusPayload(), daily_point_cap: "50" });
    await expect(createDailyCheckinApi(client.api).getStatus()).rejects.toBeInstanceOf(DailyCheckinPayloadError);
  });

  it("reads the public schedule preview", async () => {
    const client = fakeClient({
      days: SCHEDULE.map((points, index) => ({ day: index + 1, points, reward: "points" })),
      daily_point_cap: 50,
    });
    await createDailyCheckinApi(client.api).getSchedule();
    expect(client.get).toHaveBeenCalledWith(DAILY_CHECKIN_SCHEDULE_PATH);
  });

  it("claims with an empty body and the Idempotency-Key header", async () => {
    const client = fakeClient({ ...statusPayload({ claimedToday: true }), granted: { points: 15, cycle_day: 3, streak_length: 3, coupon_issued: false }, replayed: false });
    const identity = { accessToken: "t", accountId: "user-a" };
    const claim = await createDailyCheckinApi(client.api, identity).claim("key-1");
    expect(claim.granted.cycle_day).toBe(3);
    expect(client.post).toHaveBeenCalledWith(DAILY_CHECKIN_CLAIM_PATH, {}, { "Idempotency-Key": "key-1" }, { expectedSessionIdentity: identity });
  });

  it("refuses to claim without a key", async () => {
    const client = fakeClient({});
    await expect(createDailyCheckinApi(client.api).claim("  ")).rejects.toThrow(/Idempotency-Key/);
    expect(client.post).not.toHaveBeenCalled();
  });

  it("classifies the server's refusals", () => {
    expect(isDailyCheckinDisabledError(new ApiError("off", 404, "DAILY_CHECKIN_DISABLED"))).toBe(true);
    // An API that predates the route answers a bare 404: same unmount.
    expect(isDailyCheckinDisabledError(new ApiError("Not Found", 404))).toBe(true);
    expect(isDailyCheckinDisabledError(new ApiError("bad", 503, "DAILY_CHECKIN_MISCONFIGURED"))).toBe(false);
    expect(isDailyCheckinOfflineError(new ApiError("Network request failed", 0, "NETWORK_ERROR"))).toBe(true);
    expect(isDailyCheckinOfflineError(new ApiError("bad", 500))).toBe(false);
    expect(isDailyCheckinTermsError(new ApiError("terms", 428, "TERMS_REACCEPTANCE_REQUIRED"))).toBe(true);
    expect(isDailyCheckinBoostUnavailableError(new ApiError("no", 403, "DAILY_CHECKIN_BOOST_UNAVAILABLE"))).toBe(true);
    expect(isDailyCheckinBoostUnavailableError(new ApiError("no", 403, "PLAY_INTEGRITY_REQUIRED"))).toBe(false);
    expect(isDailyCheckinDisabledError(new Error("404"))).toBe(false);
  });
});

describe("playDailyCheckinBoost", () => {
  function adClient(outcome: "rewarded" | "dismissed_early" | "no_fill", supports = true): RewardedAdPlatformClient {
    return {
      supportsRewardedAd: supports,
      configure: vi.fn(async () => {}),
      load: vi.fn(async () => {}),
      show: vi.fn(async () =>
        outcome === "rewarded" ? { outcome: "rewarded" as const, grantId: "g1" } : { outcome },
      ),
    };
  }
  const claimedStatus = (boostClaimed: boolean) =>
    parseDailyCheckinStatus(statusPayload({ claimedToday: true, boost: { available: !boostClaimed, points: 15, claimed: boostClaimed } }));

  it("uses the daily_checkin_boost placement and reports a server-confirmed grant", async () => {
    const client = adClient("rewarded");
    const requestPermit = vi.fn(async () => ({ permitId: "p1" }));
    const outcome = await playDailyCheckinBoost({
      requestPermit,
      client,
      userId: "user-a",
      adUnitId: "unit",
      refetchStatus: async () => claimedStatus(true),
    });
    expect(outcome.result).toBe("granted");
    expect(requestPermit).toHaveBeenCalledTimes(1);
    expect(client.show).toHaveBeenCalledWith({ expectedUserId: "user-a", placementId: "daily_checkin_boost", permitId: "p1" });
    expect(client.configure).toHaveBeenCalledWith({ adUnitId: "unit", nonPersonalised: true, userId: "user-a" });
  });

  it("is pending when the ad rewarded but the mint has not landed yet", async () => {
    const outcome = await playDailyCheckinBoost({
      requestPermit: async () => ({ permitId: "p1" }),
      client: adClient("rewarded"),
      userId: "user-a",
      adUnitId: "unit",
      refetchStatus: async () => claimedStatus(false),
    });
    expect(outcome.result).toBe("pending");
    expect(outcome.status?.boost?.claimed).toBe(false);
  });

  it("stays pending (not an error) when the status refetch fails after a rewarded ad", async () => {
    const outcome = await playDailyCheckinBoost({
      requestPermit: async () => ({ permitId: "p1" }),
      client: adClient("rewarded"),
      userId: "user-a",
      adUnitId: "unit",
      refetchStatus: async () => {
        throw new ApiError("Network request failed", 0, "NETWORK_ERROR");
      },
    });
    expect(outcome).toEqual({ result: "pending", status: null });
  });

  it("reports dismissed and no-fill outcomes", async () => {
    const common = { requestPermit: async () => ({ permitId: "p1" }), userId: "user-a", adUnitId: "unit", refetchStatus: async () => claimedStatus(false) };
    expect((await playDailyCheckinBoost({ ...common, client: adClient("dismissed_early") })).result).toBe("dismissed");
    expect((await playDailyCheckinBoost({ ...common, client: adClient("no_fill") })).result).toBe("no_fill");
  });

  it("never requests a permit on a platform without rewarded ads", async () => {
    const requestPermit = vi.fn(async () => ({ permitId: "p1" }));
    await expect(
      playDailyCheckinBoost({ requestPermit, client: adClient("rewarded", false), userId: "user-a", adUnitId: "unit", refetchStatus: async () => claimedStatus(false) }),
    ).rejects.toBeInstanceOf(RewardedAdError);
    expect(requestPermit).not.toHaveBeenCalled();
  });
});

describe("Daily Rewards copy", () => {
  const placeholders = (text: string) => (text.match(/\{[a-zA-Z0-9_]+\}/g) ?? []).sort();

  it("ships a TH and VI line for every new string, keeping every placeholder", () => {
    // I-i18n merged these into mobile-overlay.{en,th,vi}.json under homeV2DailyRewards* keys.
    for (const english of new Set(Object.values(DAILY_REWARDS_COPY))) {
      const key = EN_VALUE_TO_KEY.get(english);
      expect(key, english).toMatch(/^homeV2DailyRewards/);
      for (const locale of ["th", "vi"] as const) {
        const translated = MESSAGES[locale][key!] ?? "";
        expect(translated.trim(), `${locale}: ${english}`).not.toBe("");
        expect(placeholders(translated), `${locale}: ${english}`).toEqual(placeholders(english));
      }
    }
  });

  it("reuses strings the catalogs already translate instead of adding duplicates", () => {
    for (const english of Object.values(DAILY_REWARDS_SHARED_COPY)) {
      expect(translateCopy(english, "th"), english).not.toBe(english);
      expect(translateCopy(english, "vi"), english).not.toBe(english);
      expect(EN_VALUE_TO_KEY.get(english), english).not.toMatch(/^homeV2DailyRewards/);
    }
  });

  it("never states a point value, rate or coupon lifetime outside a placeholder", () => {
    for (const english of Object.values(DAILY_REWARDS_COPY)) {
      const withoutPlaceholders = english.replace(/\{[a-zA-Z0-9_]+\}/g, "");
      // "Day 7" and "Day 1" name cycle days, not amounts.
      expect(withoutPlaceholders.replace(/Day [17]\b/g, ""), english).not.toMatch(/\d/);
      expect(english).not.toMatch(/฿|%/);
    }
  });
});
