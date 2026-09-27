import { describe, expect, it, vi } from "vitest";

import {
  WITHDRAW_FEE_COUPON_SOURCE_VIEW_OPTIONS,
  bulkDisableWithdrawFeeCoupons,
  dailyRewardsCouponRedemption,
  distinctBulkDisableFailureReasons,
  formatBangkokDate,
  isSystemIssuedWithdrawFeeCoupon,
  memberSearchHref,
  parseWithdrawFeeCouponSourceView,
  selectableForBulkDisable,
  withdrawFeeCouponListParams,
  withdrawFeeCouponPageSize,
  type SourceFilterCouponRow,
} from "./withdrawFeeCouponSourceFilter";

const MEMBER_ID = "64b7f0c2a1b2c3d4e5f60718";

function systemRow(
  overrides: Partial<SourceFilterCouponRow> = {},
): SourceFilterCouponRow {
  return {
    _id: "sys-1",
    assigned_user_id: MEMBER_ID,
    disabled: false,
    end_at: "2026-10-27T16:59:59.999Z",
    quantity: 1,
    quantity_used: 0,
    source: "daily_checkin",
    ...overrides,
  };
}

describe("parseWithdrawFeeCouponSourceView", () => {
  it("defaults to the team (admin-authored) view", () => {
    expect(parseWithdrawFeeCouponSourceView(undefined)).toBe("admin");
    expect(parseWithdrawFeeCouponSourceView(null)).toBe("admin");
    expect(parseWithdrawFeeCouponSourceView("")).toBe("admin");
    expect(parseWithdrawFeeCouponSourceView("admin")).toBe("admin");
  });

  it("opts in to system-issued coupons only on the exact value", () => {
    expect(parseWithdrawFeeCouponSourceView("daily_checkin")).toBe(
      "daily_checkin",
    );
    expect(parseWithdrawFeeCouponSourceView("DAILY_CHECKIN")).toBe("admin");
    expect(parseWithdrawFeeCouponSourceView("all")).toBe("admin");
    expect(parseWithdrawFeeCouponSourceView(42)).toBe("admin");
  });

  it("offers exactly the two views the API accepts, team first", () => {
    expect(WITHDRAW_FEE_COUPON_SOURCE_VIEW_OPTIONS).toEqual([
      { value: "admin", label: "Team coupons" },
      { value: "daily_checkin", label: "System-issued (Daily Rewards)" },
    ]);
  });
});

describe("withdrawFeeCouponListParams", () => {
  it("sends no source param for the default view, so the request is unchanged", () => {
    const params = withdrawFeeCouponListParams({
      limit: 25,
      page: 2,
      search: "",
      source: "admin",
    });
    expect(params).toEqual({ limit: 25, page: 2, search: undefined });
    expect(params).not.toHaveProperty("source");
  });

  it("asks the API for system-issued coupons explicitly", () => {
    expect(
      withdrawFeeCouponListParams({
        limit: 100,
        page: 1,
        search: "FREEWD",
        source: "daily_checkin",
      }),
    ).toEqual({
      limit: 100,
      page: 1,
      search: "FREEWD",
      source: "daily_checkin",
    });
  });
});

describe("withdrawFeeCouponPageSize", () => {
  it("keeps the team list at 25 and uses the API maximum for the revoke view", () => {
    expect(withdrawFeeCouponPageSize("admin")).toBe(25);
    expect(withdrawFeeCouponPageSize("daily_checkin")).toBe(100);
  });
});

describe("isSystemIssuedWithdrawFeeCoupon", () => {
  it("is true only for Daily Rewards coupons", () => {
    expect(isSystemIssuedWithdrawFeeCoupon(systemRow())).toBe(true);
    expect(
      isSystemIssuedWithdrawFeeCoupon(systemRow({ source: undefined })),
    ).toBe(false);
    expect(isSystemIssuedWithdrawFeeCoupon(systemRow({ source: null }))).toBe(
      false,
    );
    expect(
      isSystemIssuedWithdrawFeeCoupon(systemRow({ source: "other" })),
    ).toBe(false);
  });
});

describe("dailyRewardsCouponRedemption", () => {
  const beforeExpiry = new Date("2026-10-27T16:59:59.999Z");
  const afterExpiry = new Date("2026-10-27T17:00:00.000Z");

  it("reads an unused, enabled coupon inside its window as Unused", () => {
    expect(dailyRewardsCouponRedemption(systemRow(), beforeExpiry)).toBe(
      "Unused",
    );
  });

  it("reports Redeemed once quantity_used reaches quantity, whatever else changed", () => {
    const redeemed = systemRow({ quantity_used: 1 });
    expect(dailyRewardsCouponRedemption(redeemed, beforeExpiry)).toBe(
      "Redeemed",
    );
    expect(
      dailyRewardsCouponRedemption(
        { ...redeemed, disabled: true },
        afterExpiry,
      ),
    ).toBe("Redeemed");
  });

  it("treats a missing quantity as the single use the issuer grants", () => {
    expect(
      dailyRewardsCouponRedemption(
        systemRow({ quantity: undefined, quantity_used: 1 }),
        beforeExpiry,
      ),
    ).toBe("Redeemed");
  });

  it("shows Disabled for an unused revoked coupon", () => {
    expect(
      dailyRewardsCouponRedemption(systemRow({ disabled: true }), beforeExpiry),
    ).toBe("Disabled");
  });

  it("expires strictly after end_at (Bangkok 23:59:59.999)", () => {
    expect(dailyRewardsCouponRedemption(systemRow(), afterExpiry)).toBe(
      "Expired",
    );
  });
});

describe("selectableForBulkDisable", () => {
  it("keeps only enabled system-issued rows", () => {
    const rows = [
      systemRow({ _id: "a" }),
      systemRow({ _id: "b", disabled: true }),
      systemRow({ _id: "c", quantity_used: 1 }),
      systemRow({ _id: "d", source: undefined }),
    ];
    expect(selectableForBulkDisable(rows).map((row) => row._id)).toEqual([
      "a",
      "c",
    ]);
  });
});

describe("formatBangkokDate", () => {
  it("formats the Bangkok calendar day as dd/mm/yyyy", () => {
    expect(formatBangkokDate("2026-10-27T16:59:59.999Z")).toBe("27/10/2026");
    expect(formatBangkokDate("2026-10-27T17:00:00.000Z")).toBe("28/10/2026");
    expect(formatBangkokDate("2026-12-31T17:00:00.000Z")).toBe("01/01/2027");
  });

  it("falls back to an em dash for missing or invalid input", () => {
    expect(formatBangkokDate(undefined)).toBe("—");
    expect(formatBangkokDate("")).toBe("—");
    expect(formatBangkokDate("not-a-date")).toBe("—");
  });
});

describe("memberSearchHref", () => {
  it("links a 24-hex member id to the users search", () => {
    expect(memberSearchHref(MEMBER_ID)).toBe(`/users?search=${MEMBER_ID}`);
  });

  it("returns null for anything that is not an exact ObjectId", () => {
    expect(memberSearchHref(undefined)).toBeNull();
    expect(memberSearchHref(null)).toBeNull();
    expect(memberSearchHref("")).toBeNull();
    expect(memberSearchHref("abc")).toBeNull();
    expect(memberSearchHref(`${MEMBER_ID}0`)).toBeNull();
    expect(memberSearchHref("zzzzzzzzzzzzzzzzzzzzzzzz")).toBeNull();
  });
});

describe("bulkDisableWithdrawFeeCoupons", () => {
  it("disables every id and reports progress", async () => {
    const disableOne = vi.fn().mockResolvedValue(undefined);
    const progress: Array<[number, number]> = [];
    const result = await bulkDisableWithdrawFeeCoupons(
      ["a", "b", "c"],
      disableOne,
      {
        describeError: () => "unused",
        onProgress: (done, total) => progress.push([done, total]),
      },
    );
    expect(disableOne.mock.calls.map(([id]) => id).sort()).toEqual([
      "a",
      "b",
      "c",
    ]);
    expect(result).toEqual({ disabled: ["a", "b", "c"], failed: [], total: 3 });
    expect(progress.at(-1)).toEqual([3, 3]);
  });

  it("keeps going past a failure and returns the described reason", async () => {
    const disableOne = vi.fn(async (id: string) => {
      if (id === "b") throw new Error("boom");
    });
    const result = await bulkDisableWithdrawFeeCoupons(
      ["a", "b", "c"],
      disableOne,
      { describeError: (err) => `reason: ${(err as Error).message}` },
    );
    expect(result.disabled).toEqual(["a", "c"]);
    expect(result.failed).toEqual([{ id: "b", message: "reason: boom" }]);
    expect(result.total).toBe(3);
  });

  it("never runs more than `concurrency` requests at once", async () => {
    let inFlight = 0;
    let peak = 0;
    const disableOne = vi.fn(async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 1));
      inFlight -= 1;
    });
    const ids = Array.from({ length: 10 }, (_, i) => `id-${i}`);
    const result = await bulkDisableWithdrawFeeCoupons(ids, disableOne, {
      concurrency: 3,
      describeError: String,
    });
    expect(disableOne).toHaveBeenCalledTimes(10);
    expect(peak).toBeLessThanOrEqual(3);
    expect(peak).toBeGreaterThan(1);
    expect(result.disabled).toHaveLength(10);
  });

  it("de-duplicates ids and makes no request for an empty selection", async () => {
    const disableOne = vi.fn().mockResolvedValue(undefined);
    await bulkDisableWithdrawFeeCoupons([], disableOne, {
      describeError: String,
    });
    expect(disableOne).not.toHaveBeenCalled();

    const result = await bulkDisableWithdrawFeeCoupons(
      ["a", "a", "b"],
      disableOne,
      { describeError: String },
    );
    expect(disableOne).toHaveBeenCalledTimes(2);
    expect(result.total).toBe(2);
  });
});

describe("distinctBulkDisableFailureReasons", () => {
  it("groups identical server reasons with a count", () => {
    expect(
      distinctBulkDisableFailureReasons([
        { id: "a", message: "Needs a superadmin." },
        { id: "b", message: "Coupon not found" },
        { id: "c", message: "Needs a superadmin." },
      ]),
    ).toEqual(["Needs a superadmin. (2)", "Coupon not found"]);
  });
});
