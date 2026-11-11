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
  lookupMembersAndRecords,
} from "@/lib/api/adminV2SharedApi";
import { EmptyAnswerError } from "@/redesign/ui/errorCases";
import type { AdminV2LookupResponse } from "@gogocash/contracts";

/**
 * #4375: each typed call requests its contract route with the query passed
 * through, and returns the response body. Errors are not caught here: the
 * page shows the API's `message`.
 */

vi.mock("@/lib/axios/client", () => ({
  default: { get: vi.fn(), post: vi.fn() },
}));

const get = vi.mocked(client.get);
const post = vi.mocked(client.post);

afterEach(() => {
  get.mockReset();
  post.mockReset();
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

/**
 * The one POST, tested apart below: the command palette's lookup (#5796),
 * whose typed text travels in the body and never in an address.
 */
const POST_CALLS = ["lookupMembersAndRecords"];

describe("admin v2 shared reads", () => {
  it("covers the 15 typed reads and the 1 typed lookup", () => {
    expect(CASES).toHaveLength(15);
    expect(POST_CALLS).toHaveLength(1);
  });

  it("exports exactly those calls: none for page 27, whose free-trial frame shows Not available (#4361)", async () => {
    const api = await import("@/lib/api/adminV2SharedApi");
    expect(Object.keys(api)).not.toContain("getSubscriptionsSummary");
    expect(Object.keys(api).sort()).toEqual(
      [...CASES.map(([name]) => name), ...POST_CALLS].sort(),
    );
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

const LOOKUP_ANSWER: AdminV2LookupResponse = {
  members: [],
  membersMore: false,
  records: [],
  recordsMore: false,
  orderNumbersUnavailable: false,
};
const REQUEST_ID = "3f2b8c1e-9d4a-4e6b-8a7c-1d2e3f4a5b6c";

describe("lookupMembersAndRecords (#5796 slice 2b)", () => {
  it("posts the typed text in the body to the lookup route, with the signal, and returns the body", async () => {
    const signal = new AbortController().signal;
    post.mockResolvedValueOnce({ data: LOOKUP_ANSWER } as never);
    await expect(lookupMembersAndRecords("somchai", { signal })).resolves.toBe(
      LOOKUP_ANSWER,
    );
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith(
      "/admin/lookup",
      { q: "somchai" },
      { signal },
    );
  });

  it("never puts the typed text in the address: no query string, no params", async () => {
    post.mockResolvedValueOnce({ data: LOOKUP_ANSWER } as never);
    await lookupMembersAndRecords("somchai@example.com");
    const [url, body, config] = post.mock.calls[0];
    expect(url).toBe("/admin/lookup");
    expect(String(url)).not.toMatch(/[?#]|somchai/);
    expect(Object.keys(body as object)).toEqual(["q"]);
    expect(config ?? {}).not.toHaveProperty("params");
  });

  it.each([
    ["no body", undefined],
    ["a body with no members", { records: [] }],
    ["a body with no records", { members: [] }],
    ["members that are not a list", { members: {}, records: [] }],
  ])(
    "reads %s as an empty answer, so the error kit says no answer came back",
    async (_name, data) => {
      post.mockResolvedValueOnce({ data } as never);
      await expect(lookupMembersAndRecords("somchai")).rejects.toBeInstanceOf(
        EmptyAnswerError,
      );
    },
  );

  it("keeps the empty answer's request id, so the kit can draw its Ref", async () => {
    post.mockResolvedValueOnce({
      data: {},
      headers: { "x-request-id": REQUEST_ID },
    } as never);
    await expect(lookupMembersAndRecords("somchai")).rejects.toMatchObject({
      requestId: REQUEST_ID,
    });
  });

  it("does not catch a failed request: the caller gets the error as the client rejected it", async () => {
    const failure = { status: 429, data: { message: "Too many requests" } };
    post.mockRejectedValueOnce(failure);
    await expect(lookupMembersAndRecords("somchai")).rejects.toBe(failure);
  });
});
