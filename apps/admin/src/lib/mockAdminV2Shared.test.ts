import {
  ADMIN_V2_FEATURE_KEYS,
  ADMIN_V2_INBOX_SEARCH_MESSAGE,
  ADMIN_V2_LOOKUP_INVALID_MESSAGE,
  ADMIN_V2_MEMBER_LOOKUP_INVALID_MESSAGE,
  adminV2MemberName,
} from "@gogocash/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { mockCategories } from "@/app/api/mock/data";
import type { MockApiResult } from "@/lib/mockApiCore";
import { tryMockAdminV2SharedRequest } from "@/lib/mockAdminV2Shared";
import { __resetRolesForTest, createRole } from "@/lib/rbac/roleStore";

/**
 * #4375: the admin v2 mock's numbers, drawn states and role floors, one
 * describe per route. A route answers success unless
 * `NEXT_PUBLIC_ADMIN_V2_MOCK` draws another state for it.
 */

const FORBIDDEN =
  "You don't have permission for this action. Ask an administrator if you need access.";
const REFUSED = { statusCode: 403, message: FORBIDDEN, error: "Forbidden" };
const INTERNAL = { statusCode: 500, message: "Internal server error" };
const NOT_YET = "Not available on this environment yet.";

type Obj = Record<string, unknown>;

function call(
  path: string,
  query: Record<string, string> = {},
  role = "super_admin",
) {
  return tryMockAdminV2SharedRequest({
    method: "GET",
    path: path.split("/").filter(Boolean),
    searchParams: new URLSearchParams(query),
    body: undefined,
    role,
  });
}

function draw(state: string) {
  vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", state);
}

function summaryOf(r: MockApiResult | null) {
  return (r?.body as { summary?: Obj } | undefined)?.summary;
}

beforeEach(() => {
  draw("");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

const money = (amount: number) => ({ amount, currency: "THB" });

/** A rewards item as the API sends it: every total carries its item's currency (#4177). */
function rewardsItem(
  currency: string,
  counts: Obj,
  amounts: Record<string, number>,
) {
  return {
    counts,
    totals: Object.fromEntries(
      Object.entries(amounts).map(([key, amount]) => [
        key,
        { amount, currency },
      ]),
    ),
  };
}

const NO_REWARD_COUNTS = {
  given_this_month: 0,
  given_this_year: 0,
  members_this_month: 0,
  members_this_year: 0,
  prize_this_month: 0,
  giveaway_this_month: 0,
  compensation_this_month: 0,
  untyped_this_month: 0,
  prize_this_year: 0,
  giveaway_this_year: 0,
  compensation_this_year: 0,
  untyped_this_year: 0,
};

const NO_REWARD_AMOUNTS = {
  given_this_month: 0,
  given_this_year: 0,
  prize_this_month: 0,
  giveaway_this_month: 0,
  compensation_this_month: 0,
  untyped_this_month: 0,
  prize_this_year: 0,
  giveaway_this_year: 0,
  compensation_this_year: 0,
  untyped_this_year: 0,
};

type SummaryCase = {
  path: string;
  key: string;
  superadmin?: boolean;
  success: { counts: Obj; totals: Obj; items: Obj };
  empty: { counts: Obj; totals: Obj; items: Obj };
};

const SUMMARY_CASES: SummaryCase[] = [
  {
    path: "admin/customer-inbox/summary",
    key: "inbox-summary",
    success: {
      counts: { all: 42, waiting: 7, in_app: 12, line_oa: 21, messenger: 9 },
      totals: {},
      items: {},
    },
    empty: {
      counts: { all: 0, waiting: 0, in_app: 0, line_oa: 0, messenger: 0 },
      totals: {},
      items: {},
    },
  },
  {
    path: "admin/referral-payouts/summary",
    key: "referral-payouts-summary",
    success: {
      counts: { paid: 128, not_paid: 6, paid_currency_unknown: 1 },
      totals: { paid: money(6420.5) },
      items: {
        USD: {
          counts: { paid: 2 },
          totals: { paid: { amount: 3.5, currency: "USD" } },
        },
      },
    },
    empty: {
      counts: { paid: 0, not_paid: 0 },
      totals: { paid: money(0) },
      items: {},
    },
  },
  {
    path: "admin/conversion-all/summary",
    key: "conversions-summary",
    success: {
      counts: { pending: 1834, approved: 83120, rejected: 757 },
      totals: {},
      items: {},
    },
    empty: {
      counts: { pending: 0, approved: 0, rejected: 0 },
      totals: {},
      items: {},
    },
  },
  {
    path: "admin/list-mycashback-users/summary",
    key: "mycashback-users-summary",
    success: {
      counts: { linked: 312, unlinked: 1450, banned: 18 },
      totals: {},
      items: {},
    },
    empty: {
      counts: { linked: 0, unlinked: 0, banned: 0 },
      totals: {},
      items: {},
    },
  },
  {
    path: "admin/credit-scores/summary",
    key: "credit-scores-summary",
    success: {
      counts: { Bronze: 950, Silver: 410, Gold: 120, Platinum: 15, none: 37 },
      totals: {},
      items: {},
    },
    empty: { counts: {}, totals: {}, items: {} },
  },
  {
    path: "admin/membership/users/summary",
    key: "membership-summary",
    superadmin: true,
    success: {
      counts: { left_this_month: 3, paid_this_month: 41 },
      totals: {},
      items: {},
    },
    empty: {
      counts: { left_this_month: 0, paid_this_month: 0 },
      totals: {},
      items: {},
    },
  },
  {
    path: "admin/product-access/summary",
    key: "product-access-summary",
    success: {
      counts: {},
      totals: {},
      items: {
        spend: { counts: { everyone_reach: 15890 } },
        compare: { counts: { everyone_reach: 15890 } },
      },
    },
    empty: {
      counts: {},
      totals: {},
      items: {
        spend: { counts: { everyone_reach: 0 } },
        compare: { counts: { everyone_reach: 0 } },
      },
    },
  },
  {
    path: "admin/withdraw-fee-coupons/summary",
    key: "fee-coupons-summary",
    success: {
      counts: { live: 2, ended: 1, used_this_month: 37 },
      totals: { waived_this_month: money(740) },
      items: {
        "wfc-team-12": {
          counts: { used_this_month: 37 },
          totals: { waived: money(2260) },
        },
      },
    },
    empty: {
      counts: { live: 0, ended: 0, used_this_month: 0 },
      totals: { waived_this_month: money(0) },
      items: {},
    },
  },
  {
    path: "admin/market-availability/summary",
    key: "markets-summary",
    success: {
      counts: {},
      totals: {},
      items: {
        TH: {
          counts: { members: 15890, signups_7d: 214, withdrawals_in_review: 9 },
        },
        VN: {
          counts: { members: 1203, signups_7d: 31, withdrawals_in_review: 2 },
        },
        PH: { counts: { members: 0, signups_7d: 0, withdrawals_in_review: 0 } },
        LA: { counts: { members: 0, signups_7d: 0, withdrawals_in_review: 0 } },
      },
    },
    empty: { counts: {}, totals: {}, items: {} },
  },
  {
    // #4177: the approved canvas's October 2026 numbers plus one old untyped
    // USD credit this year; empty keeps THB with zeros, as the API answers.
    path: "admin/rewards/summary",
    key: "rewards-summary",
    success: {
      counts: {},
      totals: {},
      items: {
        THB: rewardsItem(
          "THB",
          {
            given_this_month: 5,
            given_this_year: 112,
            members_this_month: 5,
            members_this_year: 64,
            prize_this_month: 3,
            giveaway_this_month: 1,
            compensation_this_month: 1,
            untyped_this_month: 0,
            prize_this_year: 66,
            giveaway_this_year: 27,
            compensation_this_year: 19,
            untyped_this_year: 0,
          },
          {
            given_this_month: 620,
            given_this_year: 14870,
            prize_this_month: 550,
            giveaway_this_month: 30,
            compensation_this_month: 40,
            untyped_this_month: 0,
            prize_this_year: 10450,
            giveaway_this_year: 2960,
            compensation_this_year: 1460,
            untyped_this_year: 0,
          },
        ),
        USD: rewardsItem(
          "USD",
          {
            ...NO_REWARD_COUNTS,
            given_this_year: 1,
            members_this_year: 1,
            untyped_this_year: 1,
          },
          {
            ...NO_REWARD_AMOUNTS,
            given_this_year: 25.5,
            untyped_this_year: 25.5,
          },
        ),
      },
    },
    empty: {
      counts: {},
      totals: {},
      items: { THB: rewardsItem("THB", NO_REWARD_COUNTS, NO_REWARD_AMOUNTS) },
    },
  },
];

for (const c of SUMMARY_CASES) {
  describe(`GET ${c.path}`, () => {
    it("answers the drawn numbers", () => {
      const r = call(c.path);
      expect(r?.status).toBe(200);
      expect(summaryOf(r)?.counts).toEqual(c.success.counts);
      expect(summaryOf(r)?.totals).toEqual(c.success.totals);
      expect(summaryOf(r)?.items).toEqual(c.success.items);
      expect(Number.isNaN(Date.parse(String(summaryOf(r)?.asOf)))).toBe(false);
    });

    it("draws empty: every count zero and no items", () => {
      draw(`${c.key}:empty`);
      const r = call(c.path);
      expect(r?.status).toBe(200);
      expect(summaryOf(r)?.counts).toEqual(c.empty.counts);
      expect(summaryOf(r)?.totals).toEqual(c.empty.totals);
      expect(summaryOf(r)?.items).toEqual(c.empty.items);
    });

    it("draws error: 500 with the drawn error body", () => {
      draw(`${c.key}:error`);
      const r = call(c.path);
      expect(r?.status).toBe(500);
      expect(r?.body).toEqual(INTERNAL);
    });

    it("draws refused: 403 with the API's words", () => {
      draw(`${c.key}:refused`);
      const r = call(c.path);
      expect(r?.status).toBe(403);
      expect(r?.body).toEqual(REFUSED);
    });

    if (c.superadmin) {
      it("refuses an admin: the API route needs superadmin", () => {
        const r = call(c.path, {}, "admin");
        expect(r?.status).toBe(403);
        expect(r?.body).toEqual(REFUSED);
      });

      it("answers a super_admin", () => {
        expect(call(c.path, {}, "super_admin")?.status).toBe(200);
      });
    }
  });
}

describe("GET admin/membership/users/summary while the billing record is not recording (#4361)", () => {
  it("draws unrecorded: paid_this_month null, never 0, with the left count kept", () => {
    draw("membership-summary:unrecorded");
    const r = call("admin/membership/users/summary");
    expect(r?.status).toBe(200);
    expect(summaryOf(r)?.counts).toEqual({
      left_this_month: 3,
      paid_this_month: null,
    });
    expect(summaryOf(r)?.totals).toEqual({});
    expect(summaryOf(r)?.items).toEqual({});
  });

  it("draws unrecorded for the membership summary only: another summary still answers success", () => {
    draw("*:unrecorded");
    expect(summaryOf(call("admin/conversion-all/summary"))?.counts).toEqual({
      pending: 1834,
      approved: 83120,
      rejected: 757,
    });
    expect(summaryOf(call("admin/membership/users/summary"))?.counts).toEqual({
      left_this_month: 3,
      paid_this_month: null,
    });
  });
});

describe("GET offer/admin/category/list/summary", () => {
  it("has one item per category, cat1 first with 3 brands and 3 terms brands", () => {
    const r = call("offer/admin/category/list/summary");
    expect(r?.status).toBe(200);
    const items = summaryOf(r)?.items as Record<string, unknown> | undefined;
    expect(Object.keys(items ?? {})).toEqual(mockCategories.map((c) => c._id));
    expect(items?.cat1).toEqual({ counts: { brands: 3, terms_brands: 3 } });
    expect(summaryOf(r)?.counts).toEqual({});
  });

  it("draws empty: no items, zeros kept", () => {
    draw("categories-summary:empty");
    expect(summaryOf(call("offer/admin/category/list/summary"))?.items).toEqual(
      {},
    );
  });

  it("draws error and refused", () => {
    draw("categories-summary:error");
    expect(call("offer/admin/category/list/summary")?.status).toBe(500);
    draw("categories-summary:refused");
    expect(call("offer/admin/category/list/summary")?.body).toEqual(REFUSED);
  });
});

describe("GET admin/activity", () => {
  type Event = { _id: string; changes: unknown[]; access_kind?: string };
  type ActivityBody = {
    data: Event[];
    total: number;
    page: number;
    limit: number;
  };
  const body = (r: MockApiResult | null) => r?.body as ActivityBody | undefined;
  const ids = (r: MockApiResult | null) => body(r)?.data.map((e) => e._id);
  const eventOf = (r: MockApiResult | null, id: string) =>
    body(r)?.data.find((e) => e._id === id);

  it("leaves reads out by default: five events, newest first", () => {
    const r = call("admin/activity");
    expect(r?.status).toBe(200);
    expect(ids(r)).toEqual([
      "act_fee",
      "act_withdraw",
      "act_flash",
      "act_rejection",
      "act_category",
    ]);
    expect(r?.body).toMatchObject({ total: 5, page: 1, limit: 20 });
  });

  it("includes reads when asked: the page's read sits second, the browser agent's third", () => {
    const r = call("admin/activity", { include_reads: "true" });
    expect(ids(r)).toHaveLength(7);
    expect(ids(r)?.slice(0, 3)).toEqual([
      "act_fee",
      "act_read",
      "act_read_agent",
    ]);
    expect(eventOf(r, "act_read")?.access_kind).toBe("read");
    // #5706 S17: only the agent's read carries `via`, as the API stores it.
    expect(eventOf(r, "act_read")).not.toHaveProperty("via");
    expect(eventOf(r, "act_read_agent")).toMatchObject({
      access_kind: "read",
      via: "webmcp",
    });
  });

  it("keeps the before and after of a fee change, with units", () => {
    expect(eventOf(call("admin/activity"), "act_fee")?.changes).toEqual([
      {
        field: "system",
        country: "TH",
        before: 5,
        after: 6,
        before_unit: "%",
        after_unit: "%",
      },
    ]);
  });

  it("gives a bare from and to change null field and country", () => {
    const r = call("admin/activity", { action: "withdraw.status_changed" });
    expect(ids(r)).toEqual(["act_withdraw"]);
    expect(eventOf(r, "act_withdraw")?.changes).toEqual([
      {
        field: null,
        country: null,
        before: "pending",
        after: "approved",
        before_unit: null,
        after_unit: null,
      },
    ]);
  });

  it("searches the summary, actor label and action, trimmed and in lower case, not the entity type", () => {
    expect(ids(call("admin/activity", { search: "flash" }))).toEqual([
      "act_flash",
    ]);
    expect(ids(call("admin/activity", { search: "  FLASH " }))).toEqual([
      "act_flash",
    ]);
    // act_rejection's entity_type is `rejection_reason_note`; no other field says it.
    expect(
      ids(call("admin/activity", { search: "rejection_reason_note" })),
    ).toEqual([]);
  });

  it("pages with page and limit", () => {
    const r = call("admin/activity", { limit: "2", page: "2" });
    expect(ids(r)).toEqual(["act_flash", "act_rejection"]);
    expect(r?.body).toMatchObject({ total: 5, page: 2, limit: 2 });
  });

  it("answers 400 with the ValidationPipe's messages, joined in the API's order", () => {
    const path = "/admin/activity";
    expect(call("admin/activity", { limit: "500" })).toEqual({
      status: 400,
      body: {
        statusCode: 400,
        message: "limit must not be greater than 100",
        timestamp: expect.any(String),
        path,
      },
    });
    expect(call("admin/activity", { limit: "0" })?.body).toEqual({
      statusCode: 400,
      message: "limit must not be less than 1",
      timestamp: expect.any(String),
      path,
    });
    expect(call("admin/activity", { limit: "2.5" })?.body).toEqual({
      statusCode: 400,
      message: "limit must be an integer number",
      timestamp: expect.any(String),
      path,
    });
    expect(call("admin/activity", { limit: "abc" })?.body).toEqual({
      statusCode: 400,
      message:
        "limit must not be greater than 100, limit must not be less than 1, limit must be an integer number",
      timestamp: expect.any(String),
      path,
    });
    expect(body(call("admin/activity", { limit: "100" }))?.limit).toBe(100);
  });

  it("includes the read events when an entity_id is named, as the API does", () => {
    expect(
      ids(call("admin/activity", { entity_id: "665f0c0ffee00000000000a1" })),
    ).toEqual(["act_read"]);
  });

  describe("a date-only `to` is that day's midnight UTC, not the end of the day", () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-10-28T12:00:00.000Z"));
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("keeps only the events at or before that midnight", () => {
      expect(ids(call("admin/activity", { to: "2026-10-28" }))).toEqual([
        "act_rejection",
        "act_category",
      ]);
      expect(ids(call("admin/activity", { to: "2026-10-27" }))).toEqual([
        "act_category",
      ]);
    });
  });

  it("gives a summary-only event an empty changes list", () => {
    expect(eventOf(call("admin/activity"), "act_category")?.changes).toEqual(
      [],
    );
  });

  it("draws empty: no events", () => {
    draw("activity:empty");
    expect(call("admin/activity")?.body).toEqual({
      data: [],
      total: 0,
      page: 1,
      limit: 20,
    });
  });

  it("draws error: 500", () => {
    draw("activity:error");
    const r = call("admin/activity");
    expect(r?.status).toBe(500);
    expect(r?.body).toEqual(INTERNAL);
  });

  it("draws refused: 403", () => {
    draw("activity:refused");
    const r = call("admin/activity");
    expect(r?.status).toBe(403);
    expect(r?.body).toEqual(REFUSED);
  });
});

describe("GET admin/feature-status", () => {
  const features = (r: MockApiResult | null) =>
    (r?.body as { features?: Obj[] } | undefined)?.features;

  it("answers the ten switches in the contract's key order", () => {
    const r = call("admin/feature-status");
    expect(r?.status).toBe(200);
    expect(features(r)?.map((f) => f.key)).toEqual([...ADMIN_V2_FEATURE_KEYS]);
  });

  it("keeps today's four switches exactly as the classic page reads them", () => {
    expect(features(call("admin/feature-status"))?.slice(0, 4)).toEqual([
      {
        key: "notification_campaign_sending",
        label: "Send notification campaigns",
        enabled: false,
        when_off: NOT_YET,
      },
      {
        key: "quest_revisions",
        label: "Change a running quest's rewards (future revisions)",
        enabled: false,
        when_off: NOT_YET,
      },
      {
        key: "brand_affiliate_linking",
        label: "Link a brand to Involve or a tracking URL",
        enabled: false,
        when_off: NOT_YET,
      },
      {
        key: "missing_order_evidence",
        label: "Customer proof on missing-order claims",
        enabled: false,
        when_off: NOT_YET,
      },
    ]);
  });

  it("reports the six new switches on and off", () => {
    const byKey = Object.fromEntries(
      (features(call("admin/feature-status")) ?? []).map(
        (f): [string, unknown] => [String(f.key), f.enabled],
      ),
    );
    expect(byKey.floating_widget).toBe(true);
    expect(byKey.quest_tasks_v2).toBe(true);
    expect(byKey.partner_reread).toBe(true);
    expect(byKey.support_chat).toBe(true);
    expect(byKey.gogopass).toBe(false);
    expect(byKey.mycashback_adjudication).toBe(false);
    expect(byKey.auto_brand_card_tags).toBe(false);
  });

  it("words the partner re-read as the API does: nightly, quest and admin (#5211)", () => {
    const reread = (features(call("admin/feature-status")) ?? []).find(
      (f) => f.key === "partner_reread",
    );
    expect(reread).toMatchObject({
      label: "Partner re-read (nightly, quest and admin)",
      when_off:
        "Until it is back on, the nightly re-read and its manual runs are skipped, the quest-score re-read stops (the 12-hour pull still updates quest scores), and the admin re-reads are refused. The 12-hour pull and the month previews still read the partner.",
    });
  });

  it("answers every role", () => {
    for (const role of [
      "viewer",
      "accountant",
      "editor",
      "admin",
      "super_admin",
    ])
      expect(call("admin/feature-status", {}, role)?.status, role).toBe(200);
  });

  it("draws empty: the same keys, every one off", () => {
    draw("feature-status:empty");
    const list = features(call("admin/feature-status")) ?? [];
    expect(list.map((f) => f.key)).toEqual([...ADMIN_V2_FEATURE_KEYS]);
    expect(list.every((f) => f.enabled === false)).toBe(true);
  });

  it("draws error: 500", () => {
    draw("feature-status:error");
    expect(call("admin/feature-status")?.body).toEqual(INTERNAL);
  });

  it("draws refused: 403", () => {
    draw("feature-status:refused");
    expect(call("admin/feature-status")?.body).toEqual(REFUSED);
  });
});

/**
 * #4273 slice 3 (review round 1, L6): the inbox counts take the list's search,
 * so the mock refuses it as the API's query pipe does: trimmed, then 1 to 100
 * characters with no NUL byte, else 400 with the contract words.
 */
describe("GET admin/customer-inbox/summary with a search", () => {
  const SUMMARY = "admin/customer-inbox/summary";
  const badRequest = {
    statusCode: 400,
    message: ADMIN_V2_INBOX_SEARCH_MESSAGE,
    timestamp: expect.any(String),
    path: "/admin/customer-inbox/summary",
  };

  it.each([[""], ["   "], ["a".repeat(101)], ["ab\u0000cd"]])(
    "refuses search=%j with 400 and the contract words",
    (search) => {
      const answer = call(SUMMARY, { search });
      expect(answer?.status).toBe(400);
      expect(answer?.body).toEqual(badRequest);
    },
  );

  it("takes 100 characters after trimming, and counts as without one", () => {
    const answer = call(SUMMARY, { search: ` ${"a".repeat(100)} ` });
    expect(answer?.status).toBe(200);
    expect(answer?.body).toMatchObject({ in_app_enabled: true });
    expect(summaryOf(answer)?.counts).toEqual({
      all: 42,
      waiting: 7,
      in_app: 12,
      line_oa: 21,
      messenger: 9,
    });
  });
});

describe("GET admin/members/lookup", () => {
  const LOOKUP = "admin/members/lookup";
  const lookup = (q: string, role?: string) => call(LOOKUP, { q }, role);
  type Lookup = {
    member: Obj | null;
    ambiguous: boolean;
  };
  const answer = (r: MockApiResult | null) => r?.body as Lookup | undefined;

  const SOMCHAI = {
    userId: "665f0c0ffee00000000000a1",
    name: { displayName: "somchai.k", source: "username" },
    status: "active",
    walletFrozen: false,
    walletFrozenAt: null,
    matchedBy: "email",
  };
  const NOK = {
    userId: "665f0c0ffee00000000000a2",
    name: { displayName: "nok.p", source: "username" },
    status: "active",
    walletFrozen: true,
    walletFrozenAt: "2026-10-20T04:00:00.000Z",
    matchedBy: "phone",
  };
  const DISABLED = {
    userId: "665f0c0ffee00000000000a3",
    name: { displayName: null, source: null },
    status: "disabled",
    walletFrozen: false,
    walletFrozenAt: null,
    matchedBy: "user_id",
  };

  it("matches an email as typed or in lower case", () => {
    expect(answer(lookup("somchai@example.com"))).toEqual({
      member: SOMCHAI,
      ambiguous: false,
    });
    expect(answer(lookup("SOMCHAI@EXAMPLE.COM"))).toEqual({
      member: SOMCHAI,
      ambiguous: false,
    });
  });

  it("matches a phone with spaces and dashes ignored, and shows the freeze", () => {
    expect(answer(lookup("+66 89-876-5432"))).toEqual({
      member: NOK,
      ambiguous: false,
    });
  });

  it("matches a Thai mobile typed in its other stored form, +66 or 0, as the API does", () => {
    expect(answer(lookup("(089) 876-5432"))).toEqual({
      member: NOK,
      ambiguous: false,
    });
    expect(answer(lookup("+66 86 666 6666"))?.member).toMatchObject({
      userId: "665f0c0ffee00000000000a5",
      matchedBy: "phone",
    });
  });

  it("matches a Thai mobile typed in the form it is stored in, with dashes ignored", () => {
    expect(answer(lookup("086-666-6666"))?.member).toMatchObject({
      userId: "665f0c0ffee00000000000a5",
      matchedBy: "phone",
    });
  });

  it("matches a member ID, and a disabled account has no name", () => {
    expect(answer(lookup("665f0c0ffee00000000000a3"))).toEqual({
      member: DISABLED,
      ambiguous: false,
    });
  });

  it("says ambiguous, with no member, when two accounts hold the email in two cases", () => {
    expect(answer(lookup("Twin@Example.com"))).toEqual({
      member: null,
      ambiguous: true,
    });
  });

  it("finds the lower-case twin alone from a lower-case search, as the API does (email case is an open owner call)", () => {
    expect(answer(lookup("twin@example.com"))).toEqual({
      member: expect.objectContaining({
        userId: "665f0c0ffee00000000000a5",
        matchedBy: "email",
      }),
      ambiguous: false,
    });
  });

  it("never matches a partial value", () => {
    expect(answer(lookup("somchai"))).toEqual({
      member: null,
      ambiguous: false,
    });
    expect(answer(lookup("+6681234"))).toEqual({
      member: null,
      ambiguous: false,
    });
  });

  it("never reads a phone that is not an optional + and 8 to 15 digits, as the API does: a blank or short stored phone is not found", () => {
    for (const q of ["--- ( )", "0812"]) {
      expect(answer(lookup(q)), q).toEqual({
        member: null,
        ambiguous: false,
      });
    }
  });

  it("refuses a missing, blank or over-long query with 400", () => {
    const badRequest = {
      statusCode: 400,
      message: ADMIN_V2_MEMBER_LOOKUP_INVALID_MESSAGE,
      timestamp: expect.any(String),
      path: "/admin/members/lookup",
    };
    expect(call(LOOKUP)?.body).toEqual(badRequest);
    expect(call(LOOKUP)?.status).toBe(400);
    expect(lookup("   ")?.body).toEqual(badRequest);
    expect(lookup("a".repeat(255))?.body).toEqual(badRequest);
  });

  it("needs support or above, plus the Accountant: a viewer and a custom role are refused", () => {
    const viewer = lookup("somchai@example.com", "viewer");
    expect(viewer?.status).toBe(403);
    expect(viewer?.body).toEqual(REFUSED);
    expect(lookup("somchai@example.com", "ops_custom")?.status).toBe(403);
    expect(lookup("somchai@example.com", "accountant")?.status).toBe(200);
    expect(lookup("somchai@example.com", "editor")?.status).toBe(200);
  });

  it("draws empty: no member found", () => {
    draw("member-lookup:empty");
    expect(answer(lookup("somchai@example.com"))).toEqual({
      member: null,
      ambiguous: false,
    });
  });

  it("draws error: 500", () => {
    draw("member-lookup:error");
    expect(lookup("somchai@example.com")?.body).toEqual(INTERNAL);
  });

  it("draws refused: 403", () => {
    draw("member-lookup:refused");
    expect(lookup("somchai@example.com")?.body).toEqual(REFUSED);
  });
});

describe("GET point/admin-quest/:id/live-scoring", () => {
  const scoring = (id: string, role?: string) =>
    call(`point/admin-quest/${id}/live-scoring`, {}, role);
  const answer = (r: MockApiResult | null) => r?.body;

  it("reports a quest switched on for live scoring as live", () => {
    expect(answer(scoring("q_live"))).toEqual({
      quest_id: "q_live",
      configured: true,
      mode: "live",
      live: true,
    });
  });

  it("reports a quest with no live scoring as off", () => {
    expect(answer(scoring("q_off"))).toEqual({
      quest_id: "q_off",
      configured: false,
      mode: "off",
      live: false,
    });
  });

  it("reports shadow mode as configured but not live", () => {
    expect(answer(scoring("q_shadow"))).toEqual({
      quest_id: "q_shadow",
      configured: true,
      mode: "shadow",
      live: false,
    });
  });

  it("decodes the quest id from the path", () => {
    expect(answer(scoring("a%2Fb"))).toEqual({
      quest_id: "a/b",
      configured: true,
      mode: "live",
      live: true,
    });
  });

  it("answers every role", () => {
    expect(scoring("q_live", "viewer")?.status).toBe(200);
  });

  it("draws empty: off", () => {
    draw("quest-live-scoring:empty");
    expect(answer(scoring("q_live"))).toEqual({
      quest_id: "q_live",
      configured: false,
      mode: "off",
      live: false,
    });
  });

  it("draws error: 500", () => {
    draw("quest-live-scoring:error");
    expect(scoring("q_live")?.body).toEqual(INTERNAL);
  });

  it("draws refused: 403", () => {
    draw("quest-live-scoring:refused");
    expect(scoring("q_live")?.body).toEqual(REFUSED);
  });
});

describe("routes it does not own", () => {
  function rawCall(method: string, path: string) {
    return tryMockAdminV2SharedRequest({
      method,
      path: path.split("/").filter(Boolean),
      searchParams: new URLSearchParams(),
      body: undefined,
      role: "super_admin",
    });
  }

  it.each([
    ["POST", "admin/feature-status"],
    ["GET", "admin/activity/export"],
    ["GET", "admin/members/x/activity"],
    ["GET", "admin/conversion-all"],
    ["GET", "point/admin-quest/q1/score-status"],
  ])("%s %s is left to the other handlers", (method, path) => {
    expect(rawCall(method, path)).toBeNull();
  });
});

describe("GET admin/subscription/subscriptions/summary: page 27 has no summary (#4361)", () => {
  it("page 27 is left to the other handlers: as super_admin, as admin, and with every route drawn refused", () => {
    const path = "admin/subscription/subscriptions/summary";
    expect(call(path)).toBeNull();
    expect(call(path, {}, "admin")).toBeNull();
    draw("*:refused");
    expect(call(path)).toBeNull();
  });
});

describe("adminV2MemberName", () => {
  it("trims a username into the display name", () => {
    expect(adminV2MemberName("  nok.p ")).toEqual({
      displayName: "nok.p",
      source: "username",
    });
  });

  it.each([[""], ["   "], [null], [42]])("has no name for %j", (username) => {
    expect(adminV2MemberName(username)).toEqual({
      displayName: null,
      source: null,
    });
  });
});

/**
 * #5796 slice 2: POST admin/lookup, the command palette's member and record
 * lookup, as the API answers it: the search in the body, masked contacts,
 * the same 400s and 403s, and the drawn states under `admin-lookup`.
 */
describe("POST admin/lookup (#5796)", () => {
  const LOOKUP = "admin/lookup";
  const ALL_FOUR = [
    "conversion:view",
    "users:view",
    "withdraw:view",
    "brands:view",
  ] as const;
  const NOTHING = {
    members: [],
    membersMore: false,
    records: [],
    recordsMore: false,
    orderNumbersUnavailable: false,
  };

  function post(body: unknown, role = "super_admin") {
    return tryMockAdminV2SharedRequest({
      method: "POST",
      path: LOOKUP.split("/"),
      searchParams: new URLSearchParams(),
      body,
      role,
    });
  }

  type Answer = {
    members: Obj[];
    membersMore: boolean;
    records: Obj[];
    recordsMore: boolean;
    orderNumbersUnavailable: boolean;
  };
  const answer = (q: string) => {
    const r = post({ q });
    expect(r?.status, q).toBe(200);
    return r?.body as Answer;
  };
  const memberIds = (q: string) =>
    answer(q).members.map((m) => [m.userId, m.matchedBy]);
  const recordIds = (q: string) =>
    answer(q).records.map((r) => [r.kind, r.id, r.matchedBy]);

  afterEach(() => {
    __resetRolesForTest();
  });

  it("finds a name inside a username, case ignored, masked, in the contract's shape", () => {
    expect(answer("  SOMCHAI ")).toEqual({
      ...NOTHING,
      members: [
        {
          userId: "665f0c0ffee00000000000a1",
          name: { displayName: "somchai.k", source: "username" },
          maskedEmail: "s***@example.com",
          maskedPhone: "***5678",
          market: "TH",
          status: "active",
          matchedBy: "name",
        },
      ],
    });
  });

  it("finds an email by its start, as typed or in lower case, newest account first", () => {
    expect(memberIds("Twin@Ex")).toEqual([
      ["665f0c0ffee00000000000a5", "email"],
      ["665f0c0ffee00000000000a4", "email"],
    ]);
    expect(memberIds("twin@ex")).toEqual([
      ["665f0c0ffee00000000000a5", "email"],
    ]);
  });

  it("finds a phone by its start, a Thai number in both stored forms", () => {
    expect(memberIds("086-666")).toEqual([
      ["665f0c0ffee00000000000a5", "phone"],
    ]);
    expect(memberIds("+66 86 666")).toEqual([
      ["665f0c0ffee00000000000a5", "phone"],
    ]);
    expect(memberIds("+66 89 876")).toEqual([
      ["665f0c0ffee00000000000a2", "phone"],
    ]);
  });

  it("finds a member by id, case ignored, and a name search also tries the email", () => {
    expect(memberIds("665F0C0FFEE00000000000A2")).toEqual([
      ["665f0c0ffee00000000000a2", "user_id"],
    ]);
    expect(memberIds("noname")).toEqual([
      ["665f0c0ffee00000000000a3", "email"],
    ]);
  });

  it("masks a username that gives the email away, and answers null for a missing contact", () => {
    const [noName] = answer("noname").members;
    expect(noName).toMatchObject({
      name: { displayName: null, source: null },
      status: "disabled",
    });
    const [blank] = answer("blank.contacts").members;
    expect(blank).toMatchObject({ maskedEmail: null, maskedPhone: null });
    const [twinB] = answer("twin.b").members;
    expect(twinB).toMatchObject({ maskedPhone: "***6666" });
    const [linh] = answer("linh").members;
    expect(linh).toMatchObject({
      name: { displayName: "l***", source: "username" },
      maskedEmail: "l***@example.vn",
      market: "VN",
    });
    const wire = JSON.stringify(answer("twin"));
    expect(wire).not.toContain("twin@example.com");
    expect(wire).not.toContain("866666666");
  });

  it("finds a partner record by its id, and partner records by order number newest first", () => {
    expect(answer("763322654").records).toEqual([
      {
        kind: "partner_record",
        id: "763322654",
        userId: "665f0c0ffee00000000000a1",
        orderNumber: "LZD-555",
        shopName: "Lazada TH",
        status: "approved",
        market: "TH",
        occurredAt: "2026-11-01T03:00:00.000Z",
        matchedBy: "record_id",
      },
    ]);
    expect(recordIds("lzd-555")).toEqual([
      ["partner_record", "900000002", "order_number"],
      ["partner_record", "763322654", "order_number"],
    ]);
    expect(answer("lzd-555").records[0]).toMatchObject({ userId: null });
  });

  it("never reads a number with a leading zero as a partner record id", () => {
    expect(answer("0763322654").records).toEqual([]);
  });

  it("lists an id match once when the order number finds it too", () => {
    expect(recordIds("800000001")).toEqual([
      ["partner_record", "800000001", "record_id"],
    ]);
  });

  it("finds a payout and a claim by id, case ignored", () => {
    expect(recordIds("665f0c0ffee00000000000d1")).toEqual([
      ["payout", "665f0c0ffee00000000000d1", "record_id"],
    ]);
    expect(recordIds("665F0C0FFEE00000000000E1")).toEqual([
      ["claim", "665f0c0ffee00000000000e1", "record_id"],
    ]);
  });

  it.each([
    ["a missing q", {}],
    ["no body", undefined],
    ["a blank q", { q: "    " }],
    ["a two-character q", { q: " ab " }],
    ["a q over 120 characters", { q: "a".repeat(121) }],
    ["an array q", { q: ["somchai"] }],
    ["a number q", { q: 12345 }],
    ["a control character", { q: "som\u0007chai" }],
  ])("answers %s with the API's 400", (_label, body) => {
    const r = post(body);
    expect(r?.status).toBe(400);
    expect(r?.body).toEqual({
      statusCode: 400,
      message: ADMIN_V2_LOOKUP_INVALID_MESSAGE,
      timestamp: expect.any(String),
      path: "/admin/lookup",
    });
  });

  it("refuses any other key with the API's 400", () => {
    const r = post({ q: "somchai", limit: 50 });
    expect(r?.status).toBe(400);
    expect(r?.body).toMatchObject({
      message: "property limit should not exist",
    });
  });

  it("admits every built-in role, and a custom role only with all four read permissions", () => {
    for (const role of [
      "super_admin",
      "admin",
      "editor",
      "viewer",
      "accountant",
    ]) {
      expect(post({ q: "somchai" }, role)?.status, role).toBe(200);
    }
    const all = createRole({
      label: "Palette all four",
      permissions: [...ALL_FOUR],
    });
    expect(post({ q: "somchai" }, all.id)?.status).toBe(200);
    for (const missing of ALL_FOUR) {
      const partial = createRole({
        label: `Palette without ${missing}`,
        permissions: ALL_FOUR.filter((p) => p !== missing),
      });
      const r = post({ q: "somchai" }, partial.id);
      expect([missing, r?.status, r?.body]).toEqual([missing, 403, REFUSED]);
    }
  });

  it("draws empty, error and refused", () => {
    draw("admin-lookup:empty");
    expect(post({ q: "somchai" })?.body).toEqual(NOTHING);
    draw("admin-lookup:error");
    expect(post({ q: "somchai" })?.body).toEqual(INTERNAL);
    draw("admin-lookup:refused");
    expect(post({ q: "somchai" })?.body).toEqual(REFUSED);
  });

  it("has no GET twin that would put the search in the address", () => {
    expect(call(LOOKUP, { q: "somchai@example.com" })).toBeNull();
  });
});
