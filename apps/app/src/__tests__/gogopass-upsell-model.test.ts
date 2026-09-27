import { describe, expect, it } from "vitest";

import type { GoGoPassSubscriptionStatusResponse } from "@mobile/api/billingTypes";
import {
  formatGoGoPassUpsellPoints,
  formatSatangAsBaht,
  GOGOPASS_UPSELL_COPY,
  goGoPassWaiverLabel,
  parseGoGoPassWithdrawWaiverQuote,
  resolveGoGoPassQuestMoment,
  resolveGoGoPassUpsellAudience,
  resolveGoGoPassUpsellBuildGate,
  resolveGoGoPassUpsellVisible,
  resolveGoGoPassWithdrawUpsell,
  resolveGoGoPassWithdrawWaiverLine,
  toGoGoPassSatang,
  type GoGoPassQuestMomentRow,
  type GoGoPassUpsellAudience,
} from "@mobile/billing/upsell/gogoPassUpsellModel";

/*
 * Brief section 2, slice B4: the withdrawal-fee and Quest-award upsell
 * moments. Every figure on a row comes from that exact transaction and the
 * server's own benefit numbers; a missing or inconsistent fact hides the row
 * rather than guessing.
 */

const NOW = Date.parse("2026-09-27T05:00:00.000Z");

const BENEFITS = {
  active: false,
  questBoostPercent: 20,
  ratingBoostPercent: 20,
  withdrawFeeWaiverCapThb: 20,
  withdrawFeeWaiversPerMonth: 2,
};

function status(
  overrides: Partial<GoGoPassSubscriptionStatusResponse> = {},
): GoGoPassSubscriptionStatusResponse {
  return {
    enabled: true,
    status: "none",
    isActive: false,
    enrollment: { enrollmentOpen: true, maxMembers: 100 },
    benefits: BENEFITS,
    ...overrides,
  };
}

function audienceFor(
  data: GoGoPassSubscriptionStatusResponse | null,
  overrides: Partial<Parameters<typeof resolveGoGoPassUpsellAudience>[0]> = {},
): GoGoPassUpsellAudience {
  return resolveGoGoPassUpsellAudience({
    data,
    now: NOW,
    platform: "ios",
    state: "ready",
    visible: true,
    ...overrides,
  });
}

const PROSPECT = audienceFor(status());
const MEMBER = audienceFor(
  status({
    isActive: true,
    status: "active",
    willRenew: true,
    periodType: "normal",
    benefits: { ...BENEFITS, active: true },
  }),
);
const TRIAL_MEMBER = audienceFor(
  status({
    isActive: true,
    status: "active",
    willRenew: true,
    periodType: "trial",
    benefits: { ...BENEFITS, active: true },
  }),
);

describe("build gate and runtime visibility", () => {
  it("opens the build gate only when both flags are on outside the LINE MINI App", () => {
    expect(
      resolveGoGoPassUpsellBuildGate({
        gogopassEnabled: true,
        inLineMiniApp: false,
        upsellEnabled: true,
      }),
    ).toBe(true);
    for (const off of [
      { gogopassEnabled: false, inLineMiniApp: false, upsellEnabled: true },
      { gogopassEnabled: true, inLineMiniApp: false, upsellEnabled: false },
      { gogopassEnabled: true, inLineMiniApp: true, upsellEnabled: true },
    ]) {
      expect(resolveGoGoPassUpsellBuildGate(off)).toBe(false);
    }
  });

  it("needs the build gate AND the app-chrome gogopass feature to be live", () => {
    expect(
      resolveGoGoPassUpsellVisible({ buildGate: true, chromeGoGoPass: "live" }),
    ).toBe(true);
    expect(
      resolveGoGoPassUpsellVisible({ buildGate: true, chromeGoGoPass: "hidden" }),
    ).toBe(false);
    expect(
      resolveGoGoPassUpsellVisible({ buildGate: true, chromeGoGoPass: undefined }),
    ).toBe(false);
    expect(
      resolveGoGoPassUpsellVisible({ buildGate: false, chromeGoGoPass: "live" }),
    ).toBe(false);
  });
});

describe("resolveGoGoPassUpsellAudience", () => {
  it("is hidden while not visible, idle, loading or errored", () => {
    expect(audienceFor(status(), { visible: false })).toEqual({ kind: "hidden" });
    for (const state of ["idle", "loading", "error"] as const) {
      expect(audienceFor(status(), { state })).toEqual({ kind: "hidden" });
    }
    expect(audienceFor(null)).toEqual({ kind: "hidden" });
    expect(audienceFor(status({ enabled: false }))).toEqual({ kind: "hidden" });
  });

  it("makes an admitted non-member a prospect with the server's benefit numbers in satang", () => {
    expect(PROSPECT).toEqual({
      kind: "prospect",
      policy: { questBoostPercent: 20, waiverCapSatang: 2_000, waiversPerMonth: 2 },
    });
  });

  it("uses the same admission rule as the Me card", () => {
    expect(audienceFor(status({ admissionReason: "terms_required" })).kind).toBe(
      "prospect",
    );
    for (const admissionReason of [
      "not_in_region",
      "sales_closed",
      "already_active_other_store",
      "unavailable",
    ] as const) {
      expect(audienceFor(status({ admissionReason }))).toEqual({ kind: "hidden" });
    }
    expect(
      audienceFor(status({ enrollment: { enrollmentOpen: false, maxMembers: 100 } })),
    ).toEqual({ kind: "hidden" });
    expect(
      audienceFor(status({ purchaseBlockedReason: "purchase_not_open" })),
    ).toEqual({ kind: "hidden" });
  });

  it("treats a recently expired member (win-back) as a prospect", () => {
    const winback = audienceFor(
      status({ status: "expired", currentPeriodEnd: "2026-09-20T05:00:00.000Z" }),
    );
    expect(winback.kind).toBe("prospect");
  });

  it("hides the prospect rows when the benefit numbers are missing or malformed", () => {
    expect(audienceFor(status({ benefits: undefined }))).toEqual({ kind: "hidden" });
    for (const broken of [
      { withdrawFeeWaiverCapThb: 0 },
      { withdrawFeeWaiverCapThb: Number.NaN },
      { withdrawFeeWaiverCapThb: -20 },
      { withdrawFeeWaiversPerMonth: 1.5 },
      { withdrawFeeWaiversPerMonth: 0 },
      { questBoostPercent: 250 },
      { questBoostPercent: 12.5 },
    ]) {
      expect(audienceFor(status({ benefits: { ...BENEFITS, ...broken } }))).toEqual({
        kind: "hidden",
      });
    }
  });

  it("makes an active member with live benefits a member, carrying the period", () => {
    expect(MEMBER).toEqual({
      kind: "member",
      periodType: "normal",
      policy: { questBoostPercent: 20, waiverCapSatang: 2_000, waiversPerMonth: 2 },
    });
    expect(TRIAL_MEMBER).toMatchObject({ kind: "member", periodType: "trial" });
  });

  it("hides every row for a member whose benefits are not live (account hold, stale)", () => {
    expect(
      audienceFor(
        status({
          isActive: true,
          status: "active",
          benefits: { ...BENEFITS, active: false },
        }),
      ),
    ).toEqual({ kind: "hidden" });
  });

  it("keeps a member whose benefit numbers are malformed, without a policy", () => {
    expect(
      audienceFor(
        status({
          isActive: true,
          status: "active",
          benefits: { ...BENEFITS, active: true, withdrawFeeWaiversPerMonth: -1 },
        }),
      ),
    ).toEqual({ kind: "member", periodType: null, policy: null });
  });
});

describe("toGoGoPassSatang and formatting", () => {
  it("converts baht to integer satang at the boundary", () => {
    expect(toGoGoPassSatang(20)).toBe(2_000);
    expect(toGoGoPassSatang(20.5)).toBe(2_050);
    expect(toGoGoPassSatang(0.1 + 0.2)).toBe(30);
    expect(toGoGoPassSatang(0)).toBe(0);
    expect(toGoGoPassSatang(-1)).toBeNull();
    expect(toGoGoPassSatang(Number.NaN)).toBeNull();
    expect(toGoGoPassSatang(Number.POSITIVE_INFINITY)).toBeNull();
  });

  it("formats satang as baht with integer maths, whole baht without decimals", () => {
    expect(formatSatangAsBaht(2_000)).toBe("20");
    expect(formatSatangAsBaht(2_050)).toBe("20.50");
    expect(formatSatangAsBaht(5)).toBe("0.05");
    expect(formatSatangAsBaht(125_000)).toBe("1,250");
    expect(formatSatangAsBaht(1_234_567)).toBe("12,345.67");
  });

  it("formats points as grouped integers", () => {
    expect(formatGoGoPassUpsellPoints(30)).toBe("30");
    expect(formatGoGoPassUpsellPoints(1_250)).toBe("1,250");
  });
});

describe("resolveGoGoPassWithdrawUpsell (non-member row)", () => {
  const base = {
    audience: PROSPECT,
    baseFeeSatang: 2_000,
    couponApplied: false,
    currency: "THB",
    method: "bank_transfer",
  };

  it("waives min(fee, cap) on this exact fee: a ฿20 fee would be ฿0", () => {
    expect(resolveGoGoPassWithdrawUpsell(base)).toEqual({
      kind: "prospect",
      feeSatang: 2_000,
      remainingSatang: 0,
      waivedSatang: 2_000,
      waiversPerMonth: 2,
    });
  });

  it("never claims ฿0 when the fee is above the cap", () => {
    expect(resolveGoGoPassWithdrawUpsell({ ...base, baseFeeSatang: 2_500 })).toEqual({
      kind: "prospect",
      feeSatang: 2_500,
      remainingSatang: 500,
      waivedSatang: 2_000,
      waiversPerMonth: 2,
    });
    expect(resolveGoGoPassWithdrawUpsell({ ...base, baseFeeSatang: 1_550 })).toMatchObject({
      remainingSatang: 0,
      waivedSatang: 1_550,
    });
  });

  it("stays hidden when the fact is missing, the fee is zero or the withdrawal is not a THB bank payout", () => {
    const hidden = { kind: "hidden" };
    expect(resolveGoGoPassWithdrawUpsell({ ...base, baseFeeSatang: 0 })).toEqual(hidden);
    expect(resolveGoGoPassWithdrawUpsell({ ...base, baseFeeSatang: null })).toEqual(hidden);
    expect(resolveGoGoPassWithdrawUpsell({ ...base, baseFeeSatang: 20.5 })).toEqual(hidden);
    expect(resolveGoGoPassWithdrawUpsell({ ...base, currency: "USD" })).toEqual(hidden);
    expect(resolveGoGoPassWithdrawUpsell({ ...base, method: "minipay_manual" })).toEqual(
      hidden,
    );
  });

  it("stays hidden when a coupon is applied (coupons and GoGoPass never stack)", () => {
    expect(resolveGoGoPassWithdrawUpsell({ ...base, couponApplied: true })).toEqual({
      kind: "hidden",
    });
  });

  it("is only for prospects", () => {
    expect(resolveGoGoPassWithdrawUpsell({ ...base, audience: MEMBER })).toEqual({
      kind: "hidden",
    });
    expect(
      resolveGoGoPassWithdrawUpsell({ ...base, audience: { kind: "hidden" } }),
    ).toEqual({ kind: "hidden" });
  });
});

describe("parseGoGoPassWithdrawWaiverQuote (member quote from /withdraw/preview-fee)", () => {
  const quote = {
    available_balance: 3_000,
    base_fee: 20,
    currency: "THB",
    discount: 20,
    final_fee: 0,
    min_withdraw: 300,
    remaining_cashback: 2_000,
    you_will_receive: 1_000,
    gogopass_waiver: {
      discount: 20,
      periodEnd: "2026-10-15T00:00:00.000Z",
      periodStart: "2026-09-15T00:00:00.000Z",
      remainingAfterClaim: 1,
      slot: 1,
    },
  };

  it("accepts a self-consistent quote for the amount it was asked for", () => {
    const parsed = parseGoGoPassWithdrawWaiverQuote(quote, { amountSatang: 100_000 });
    expect(parsed).toMatchObject({
      amountSatang: 100_000,
      discountSatang: 2_000,
      remainingAfterClaim: 1,
    });
    expect(parsed?.preview.final_fee).toBe(0);
    expect(parsed?.preview.you_will_receive).toBe(1_000);
  });

  it("accepts a partial waiver on a fee above the cap", () => {
    const partial = {
      ...quote,
      base_fee: 25,
      discount: 20,
      final_fee: 5,
      you_will_receive: 995,
    };
    expect(
      parseGoGoPassWithdrawWaiverQuote(partial, { amountSatang: 100_000 })?.discountSatang,
    ).toBe(2_000);
  });

  it("rejects anything that is not a GoGoPass waiver quote for this amount", () => {
    const withWaiver = (waiver: Record<string, unknown>) => ({
      ...quote,
      gogopass_waiver: { ...quote.gogopass_waiver, ...waiver },
    });
    const rejects: unknown[] = [
      null,
      "quote",
      { ...quote, gogopass_waiver: undefined },
      { ...quote, coupon: { code: "SAVE", name: "Save" } },
      { ...quote, currency: "USD" },
      { ...quote, discount: 10 },
      { ...quote, final_fee: 5 },
      { ...quote, you_will_receive: 990 },
      withWaiver({ discount: 0 }),
      withWaiver({ remainingAfterClaim: -1 }),
      withWaiver({ remainingAfterClaim: 0.5 }),
      withWaiver({ slot: 0 }),
      withWaiver({ discount: Number.NaN }),
    ];
    for (const payload of rejects) {
      expect(parseGoGoPassWithdrawWaiverQuote(payload, { amountSatang: 100_000 })).toBeNull();
    }
    // A quote for a different amount is stale.
    expect(parseGoGoPassWithdrawWaiverQuote(quote, { amountSatang: 50_000 })).toBeNull();
  });
});

describe("resolveGoGoPassWithdrawWaiverLine (member line item)", () => {
  const quote = parseGoGoPassWithdrawWaiverQuote(
    {
      available_balance: 3_000,
      base_fee: 20,
      currency: "THB",
      discount: 20,
      final_fee: 0,
      min_withdraw: 300,
      remaining_cashback: 2_000,
      you_will_receive: 1_000,
      gogopass_waiver: {
        discount: 20,
        periodEnd: "2026-10-15T00:00:00.000Z",
        periodStart: "2026-09-15T00:00:00.000Z",
        remainingAfterClaim: 1,
        slot: 1,
      },
    },
    { amountSatang: 100_000 },
  );

  it("counts this waiver against the monthly allowance: 1 of 2 this month", () => {
    expect(resolveGoGoPassWithdrawWaiverLine({ audience: MEMBER, quote })).toEqual({
      allowance: 2,
      discountSatang: 2_000,
      trial: false,
      used: 1,
    });
    const last = quote && { ...quote, remainingAfterClaim: 0 };
    expect(resolveGoGoPassWithdrawWaiverLine({ audience: MEMBER, quote: last })).toMatchObject(
      { used: 2, allowance: 2 },
    );
  });

  it("drops the count when the server's numbers do not add up", () => {
    const odd = quote && { ...quote, remainingAfterClaim: 5 };
    expect(resolveGoGoPassWithdrawWaiverLine({ audience: MEMBER, quote: odd })).toEqual({
      allowance: null,
      discountSatang: 2_000,
      trial: false,
      used: null,
    });
  });

  it("names a trial waiver without a monthly count", () => {
    expect(resolveGoGoPassWithdrawWaiverLine({ audience: TRIAL_MEMBER, quote })).toEqual({
      allowance: null,
      discountSatang: 2_000,
      trial: true,
      used: null,
    });
  });

  it("shows nothing without a member and a quote", () => {
    expect(resolveGoGoPassWithdrawWaiverLine({ audience: PROSPECT, quote })).toBeNull();
    expect(resolveGoGoPassWithdrawWaiverLine({ audience: MEMBER, quote: null })).toBeNull();
  });

  it("labels the line from catalog templates", () => {
    expect(
      goGoPassWaiverLabel({ allowance: 2, discountSatang: 2_000, trial: false, used: 1 }),
    ).toEqual({
      template: "GoGoPass waiver ({used} of {allowance} this month)",
      values: { allowance: "2", used: "1" },
    });
    expect(
      goGoPassWaiverLabel({ allowance: null, discountSatang: 2_000, trial: true, used: null }),
    ).toEqual({ template: "GoGoPass waiver (free trial)", values: {} });
    expect(
      goGoPassWaiverLabel({ allowance: null, discountSatang: 2_000, trial: false, used: null }),
    ).toEqual({ template: "GoGoPass waiver", values: {} });
  });
});

describe("resolveGoGoPassQuestMoment", () => {
  const row = (overrides: Partial<GoGoPassQuestMomentRow>): GoGoPassQuestMomentRow => ({
    activeAwardedPoints: 150,
    key: "quest:spend",
    pointsValue: 150,
    state: "completed",
    taskType: "spend_target",
    ...overrides,
  });

  it("offers a prospect the real floor(award x boost%) on the first completed, unboosted award", () => {
    const moment = resolveGoGoPassQuestMoment({
      audience: PROSPECT,
      rows: [
        row({ key: "quest:progress", state: "in_progress", activeAwardedPoints: 0 }),
        row({ key: "quest:partner", taskType: "partner_action", pointsValue: 7, activeAwardedPoints: 7 }),
        row({}),
      ],
    });
    expect(moment.prospect).toEqual({
      boostPercent: 20,
      bonusPoints: 1,
      taskKey: "quest:partner",
    });
    expect(moment.bonusByKey.size).toBe(0);
  });

  it("never makes a zero or unproven claim", () => {
    const skipped = [
      row({ pointsValue: 4, activeAwardedPoints: 4 }), // floor(0.8) = 0
      row({ taskType: "brand_purchase" }), // awards no points
      row({ taskType: "friend_referral" }),
      row({ state: "compensated" }),
      row({ state: "not_started" }),
      row({ activeAwardedPoints: undefined }), // older server: award unproven
      row({ activeAwardedPoints: 0 }), // award no longer active
      row({ activeAwardedPoints: 180 }), // already boosted while a member
      row({ pointsValue: 150.5, activeAwardedPoints: 150.5 }),
    ];
    for (const candidate of skipped) {
      expect(
        resolveGoGoPassQuestMoment({ audience: PROSPECT, rows: [candidate] }).prospect,
      ).toBeNull();
    }
  });

  it("reports a member's real bonus only when the server's award matches the boost policy", () => {
    const moment = resolveGoGoPassQuestMoment({
      audience: MEMBER,
      rows: [
        row({ key: "quest:a", activeAwardedPoints: 180 }),
        row({ key: "quest:b", activeAwardedPoints: 175 }),
        row({ key: "quest:c", activeAwardedPoints: 150 }),
      ],
    });
    expect(moment.prospect).toBeNull();
    expect([...moment.bonusByKey.entries()]).toEqual([["quest:a", 30]]);
  });

  it("keeps a lapsed member's earned bonus line while offering an unboosted award", () => {
    const moment = resolveGoGoPassQuestMoment({
      audience: PROSPECT,
      rows: [
        row({ key: "quest:boosted", activeAwardedPoints: 180 }),
        row({ key: "quest:plain" }),
      ],
    });
    expect([...moment.bonusByKey.entries()]).toEqual([["quest:boosted", 30]]);
    expect(moment.prospect?.taskKey).toBe("quest:plain");
  });

  it("shows nothing for a hidden audience or a member without a policy", () => {
    const rows = [row({ activeAwardedPoints: 180 }), row({ key: "quest:b" })];
    const hidden = resolveGoGoPassQuestMoment({ audience: { kind: "hidden" }, rows });
    expect(hidden.prospect).toBeNull();
    expect(hidden.bonusByKey.size).toBe(0);
    const noPolicy = resolveGoGoPassQuestMoment({
      audience: { kind: "member", periodType: null, policy: null },
      rows,
    });
    expect(noPolicy.bonusByKey.size).toBe(0);
  });
});

describe("GOGOPASS_UPSELL_COPY", () => {
  it("lists every template the rows render, with no price, trial promise or 'up to' claim", () => {
    const lines = Object.values(GOGOPASS_UPSELL_COPY);
    expect(lines).toHaveLength(9);
    expect(lines).toEqual(
      expect.arrayContaining([
        "With GoGoPass this ฿{fee} fee would be ฿0 ({count} a month)",
        "With GoGoPass this ฿{fee} fee would be ฿{remaining} (฿{waived} off, {count} a month)",
        "Members get +{percent}% on eligible Quests. This one would have added +{points} points.",
        "+{points} GoGoPass bonus",
        "GoGoPass waiver ({used} of {allowance} this month)",
        "GoGoPass waiver (free trial)",
        "GoGoPass waiver",
        "See GoGoPass",
        "Dismiss GoGoPass suggestion",
      ]),
    );
    for (const line of lines) {
      expect(line).not.toMatch(/up to|฿49|฿490|free month|start free|save up/i);
    }
  });
});
