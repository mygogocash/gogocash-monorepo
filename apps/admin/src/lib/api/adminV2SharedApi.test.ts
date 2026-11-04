import { afterEach, describe, expect, it, vi } from "vitest";

import client from "@/lib/axios/client";
import {
  getCategoriesSummary,
  getConversionListSummary,
  getCreditScoresSummary,
  getCustomerInboxSummary,
  getFeatureStatus,
  getFeeCouponsSummary,
  getMarketsSummary,
  getMembershipSummary,
  getMyCashbackUsersSummary,
  getPlatformActivity,
  getProductAccessSummary,
  getQuestLiveScoring,
  getReferralPayoutsSummary,
  getRewardsSummary,
  lookupMember,
} from "@/lib/api/adminV2SharedApi";

/**
 * #4375: each typed call requests its contract route with the query passed
 * through, and returns the response body. Errors are not caught here: the
 * page shows the API's `message`.
 */

vi.mock("@/lib/axios/client", () => ({ default: { get: vi.fn() } }));

const get = vi.mocked(client.get);

afterEach(() => {
  get.mockReset();
});

type Case = [name: string, call: () => Promise<unknown>, args: unknown[]];

const CASES: Case[] = [
  [
    "getCustomerInboxSummary",
    () => getCustomerInboxSummary({ channel: "line_oa" }),
    ["/admin/customer-inbox/summary", { params: { channel: "line_oa" } }],
  ],
  [
    "getReferralPayoutsSummary",
    () => getReferralPayoutsSummary({ from: "2026-10-01" }),
    ["/admin/referral-payouts/summary", { params: { from: "2026-10-01" } }],
  ],
  [
    "getConversionListSummary",
    () => getConversionListSummary({ status: "pending" }),
    ["/admin/conversion-all/summary", { params: { status: "pending" } }],
  ],
  [
    "getMyCashbackUsersSummary",
    () => getMyCashbackUsersSummary({ status: "banned" }),
    ["/admin/list-mycashback-users/summary", { params: { status: "banned" } }],
  ],
  [
    "getCreditScoresSummary",
    () => getCreditScoresSummary({ tier: "silver" }),
    ["/admin/credit-scores/summary", { params: { tier: "silver" } }],
  ],
  [
    "getMembershipSummary",
    () => getMembershipSummary({ market: "TH" }),
    ["/admin/membership/users/summary", { params: { market: "TH" } }],
  ],
  [
    "getProductAccessSummary",
    () => getProductAccessSummary(),
    ["/admin/product-access/summary"],
  ],
  [
    "getCategoriesSummary",
    () => getCategoriesSummary({ market: "TH" }),
    ["/offer/admin/category/list/summary", { params: { market: "TH" } }],
  ],
  [
    "getFeeCouponsSummary",
    () => getFeeCouponsSummary({ status: "live" }),
    ["/admin/withdraw-fee-coupons/summary", { params: { status: "live" } }],
  ],
  [
    "getMarketsSummary",
    () => getMarketsSummary(),
    ["/admin/market-availability/summary"],
  ],
  ["getRewardsSummary", () => getRewardsSummary(), ["/admin/rewards/summary"]],
  [
    "getPlatformActivity",
    () =>
      getPlatformActivity({ action: "fee.rate_updated", include_reads: true }),
    [
      "/admin/activity",
      { params: { action: "fee.rate_updated", include_reads: true } },
    ],
  ],
  ["getFeatureStatus", () => getFeatureStatus(), ["/admin/feature-status"]],
  [
    "lookupMember",
    () => lookupMember("nok@example.com"),
    ["/admin/members/lookup", { params: { q: "nok@example.com" } }],
  ],
  [
    "getQuestLiveScoring",
    () => getQuestLiveScoring("a/b"),
    ["/point/admin-quest/a%2Fb/live-scoring"],
  ],
];

describe("admin v2 shared reads", () => {
  it("covers the 15 typed calls", () => {
    expect(CASES).toHaveLength(15);
  });

  it("exports exactly those calls: none for page 27, whose free-trial frame shows Not available (#4361)", async () => {
    const api = await import("@/lib/api/adminV2SharedApi");
    expect(Object.keys(api)).not.toContain("getSubscriptionsSummary");
    expect(Object.keys(api).sort()).toEqual(CASES.map(([name]) => name).sort());
  });

  it.each(CASES)(
    "%s requests its route and returns the body",
    async (_name, call, args) => {
      const body = { answered: true };
      get.mockResolvedValueOnce({ data: body } as never);
      await expect(call()).resolves.toEqual(body);
      expect(get).toHaveBeenCalledWith(...args);
    },
  );

  it("does not catch a failed request: the caller gets the error", async () => {
    const failure = new Error("Request failed with status code 403");
    get.mockRejectedValueOnce(failure);
    await expect(getFeatureStatus()).rejects.toBe(failure);
  });
});
