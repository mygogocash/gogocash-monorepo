import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  AdminV2ReferralUnpaidResponse,
  AdminV2StrandedAccountsResponse,
  AdminV2TransactionsResponse,
} from "@gogocash/contracts";
import type { MockApiResult } from "@/lib/mockApiCore";
import {
  __resetMockAdminV2MoneyHomeForTest,
  tryMockAdminV2MoneyHomeRequest,
} from "@/lib/mockAdminV2MoneyHome";
import { __resetRolesForTest, createRole } from "@/lib/rbac/roleStore";

const FORBIDDEN =
  "You don't have permission for this action. Ask an administrator if you need access.";
const HQ_ONLY = "Money and attribution decisions are HQ-only.";
const OUT_OF_SCOPE = "This record is outside your assigned markets.";
const INTERNAL = "Internal server error";
const REASON_MESSAGE =
  "reason must be one of the following values: gave_up, rounded_away, stuck";
const STRANDED = "admin/money-operations/mycashback/stranded";
const UNPAID = "admin/referral-unpaid";
const TRANSACTIONS = "admin/transactions";

/** A fixture id: `id("a01")` is `665f0c0ffee0000000000a01`. */
const id = (tag: string) => `665f0c0ffee0000000000${tag}`;
/** A fixture member id: `member(1)` is `665f0c0ffee0000000000001`. */
const member = (n: number) => `665f0c0ffee000000000000${n}`;

/** The API's error envelope: four keys, no `error`. */
function apiError(statusCode: number, message: string, path: string) {
  return { statusCode, message, timestamp: expect.any(String), path };
}

/** Calls the hook the way `handleMockApiRequest` does; `path` has slashes. */
function call(
  path: string,
  query: Record<string, string> = {},
  role = "super_admin",
  method = "GET",
): MockApiResult | null {
  return tryMockAdminV2MoneyHomeRequest({
    method,
    path: path.split("/"),
    searchParams: new URLSearchParams(query),
    body: undefined,
    role,
  });
}

function answer(result: MockApiResult | null): MockApiResult {
  expect(result, "the mock owns this route").not.toBeNull();
  return result!;
}

function bodyOf<T>(result: MockApiResult | null): T {
  return answer(result).body as T;
}

function setState(key: string, state: string) {
  vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", `${key}:${state}`);
}

const accountIds = (query: Record<string, string>) =>
  bodyOf<AdminV2StrandedAccountsResponse>(call(STRANDED, query)).rows.map(
    (row) => row.account_id,
  );
const unpaidIds = (query: Record<string, string>) =>
  bodyOf<AdminV2ReferralUnpaidResponse>(call(UNPAID, query)).data.map(
    (row) => row._id,
  );
const transactionIds = (query: Record<string, string>) =>
  bodyOf<AdminV2TransactionsResponse>(call(TRANSACTIONS, query)).data.map(
    (row) => row._id,
  );

beforeEach(() => __resetMockAdminV2MoneyHomeForTest());
afterEach(() => {
  vi.unstubAllEnvs();
  __resetRolesForTest();
});

describe("routes and the fixture switch (#4378)", () => {
  it("answers only its three GET routes and leaves the rest to older handlers", () => {
    const others: [string, string][] = [
      ["GET", "admin/transactions/665f0c0ffee0000000000c01"],
      ["GET", "admin/transactions/export"],
      ["PUT", "admin/transactions/665f0c0ffee0000000000c01/flag"],
      ["POST", TRANSACTIONS],
      ["POST", UNPAID],
      ["GET", "admin/referral-payouts"],
      ["GET", "admin/money-operations/held-conversions"],
      ["POST", "admin/money-operations/mycashback/preview"],
    ];
    for (const [method, path] of others) {
      expect(
        call(path, {}, "super_admin", method),
        `${method} ${path}`,
      ).toBeNull();
    }
  });

  it("answers errors in the API's envelope, each query value redacted", () => {
    setState("transactions", "refused");
    const result = answer(call(TRANSACTIONS, { search: "somchai", page: "1" }));
    expect(result.status).toBe(403);
    expect(Object.keys(result.body as object).sort()).toEqual([
      "message",
      "path",
      "statusCode",
      "timestamp",
    ]);
    expect(result.body).toEqual(
      apiError(
        403,
        FORBIDDEN,
        "/admin/transactions?search=[redacted]&page=[redacted]",
      ),
    );
  });

  it("reads the switch on every request: an exact key wins over *", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "*:error,transactions:empty");
    expect(answer(call(TRANSACTIONS)).status).toBe(200);
    expect(answer(call(UNPAID)).status).toBe(500);
  });
});

describe("BE-29 stranded MyCashback accounts", () => {
  it("lists every funded account by id, phone and email masked, THB as exact text", () => {
    const body = bodyOf<AdminV2StrandedAccountsResponse>(call(STRANDED));
    expect(body.rows.map((row) => row.account_id)).toEqual([
      id("a01"),
      id("a02"),
      id("a03"),
      id("a04"),
      id("a05"),
    ]);
    expect(body.rows[0]).toEqual({
      account_id: id("a01"),
      buyer_id: "4410023187",
      phone: "***5678",
      email: "s***@example.com",
      balance_thb: "1250.5",
    });
    expect(body.rows[1]).toEqual({
      account_id: id("a02"),
      buyer_id: "4410023902",
      phone: "***2222",
      email: "N***@Example.com",
      balance_thb: "89.99",
    });
    expect(body.rows[2]).toEqual({
      account_id: id("a03"),
      buyer_id: null,
      phone: "(none)",
      email: "(none)",
      balance_thb: "3.125",
    });
    expect(body).toMatchObject({
      total: 5,
      truncated: false,
      total_thb: "1855.99",
      q: null,
    });
  });

  it("finds one account by its id, in any case, and echoes the search", () => {
    const body = bodyOf<AdminV2StrandedAccountsResponse>(
      call(STRANDED, { q: "665F0C0FFEE0000000000A04" }),
    );
    expect(body.rows.map((row) => row.account_id)).toEqual([id("a04")]);
    expect(body).toMatchObject({
      total: 1,
      total_thb: "0.375",
      q: "665F0C0FFEE0000000000A04",
    });
  });

  it("finds one account by email, case ignored, the search trimmed", () => {
    const body = bodyOf<AdminV2StrandedAccountsResponse>(
      call(STRANDED, { q: "  NOK.P@EXAMPLE.COM " }),
    );
    expect(body.rows.map((row) => row.account_id)).toEqual([id("a02")]);
    expect(body.q).toBe("NOK.P@EXAMPLE.COM");
  });

  it("finds one account by phone, however the number is written", () => {
    for (const q of [
      "0812345678",
      "081-234-5678",
      "+66 81 234 5678",
      "(081) 234 5678",
    ]) {
      expect(accountIds({ q }), q).toEqual([id("a01")]);
    }
    // Stored with +66, found by the local number.
    expect(accountIds({ q: "0861112222" })).toEqual([id("a02")]);
  });

  it("finds one account by buyer id, exactly", () => {
    expect(accountIds({ q: "4410025512" })).toEqual([id("a05")]);
    expect(accountIds({ q: "441002551" })).toEqual([]);
  });

  it("never answers a partial list: part of an email or phone finds nothing", () => {
    for (const q of [
      "@example.com",
      "example.com",
      "5678",
      "somsak",
      // prefixes (a missing "$" anchor or startsWith) find nothing
      "somsak.k@",
      "somsak.k@example",
      "081234",
      "+66 81 234",
      "4410025",
      // longer than a stored value finds nothing
      "somsak.k@example.com.evil",
      "08123456789",
      "44100255120",
    ]) {
      expect(accountIds({ q }), q).toEqual([]);
    }
  });

  it("answers a search with no match as an empty list, the search echoed", () => {
    expect(bodyOf(call(STRANDED, { q: "nobody@example.com" }))).toEqual({
      rows: [],
      total: 0,
      truncated: false,
      total_thb: "0",
      q: "nobody@example.com",
    });
  });

  it("treats a blank search as no search", () => {
    const body = bodyOf<AdminV2StrandedAccountsResponse>(
      call(STRANDED, { q: "   " }),
    );
    expect(body.total).toBe(5);
    expect(body.q).toBeNull();
  });

  it("refuses a search longer than 254 characters with the pipe's words", () => {
    const tooLong = answer(call(STRANDED, { q: "4".repeat(255) }));
    expect(tooLong.status).toBe(400);
    expect(tooLong.body).toEqual(
      apiError(
        400,
        "q must be shorter than or equal to 254 characters",
        "/admin/money-operations/mycashback/stranded?q=[redacted]",
      ),
    );
    expect(answer(call(STRANDED, { q: "4".repeat(254) })).status).toBe(200);
  });

  it("admits approver and up, and a custom role holding withdraw:approve, as the API's guard", () => {
    for (const role of ["viewer", "editor", "accountant"]) {
      expect(answer(call(STRANDED, {}, role)).body, role).toEqual(
        apiError(403, FORBIDDEN, `/${STRANDED}`),
      );
    }
    for (const role of ["admin", "super_admin"]) {
      expect(answer(call(STRANDED, {}, role)).status, role).toBe(200);
    }
    const desk = createRole({
      label: "Payout desk",
      permissions: ["withdraw:approve"],
    });
    expect(answer(call(STRANDED, {}, desk.id)).status).toBe(200);
    const reader = createRole({
      label: "Conversion reader",
      permissions: ["conversion:view"],
    });
    expect(answer(call(STRANDED, {}, reader.id)).status).toBe(403);
  });

  it("answers each drawn state: empty keeps the search, error, refused with the head-office words", () => {
    setState("stranded-accounts", "empty");
    expect(bodyOf(call(STRANDED, { q: "0812345678" }))).toEqual({
      rows: [],
      total: 0,
      truncated: false,
      total_thb: "0",
      q: "0812345678",
    });
    setState("stranded-accounts", "error");
    expect(answer(call(STRANDED)).body).toEqual(
      apiError(500, INTERNAL, `/${STRANDED}`),
    );
    setState("stranded-accounts", "refused");
    expect(answer(call(STRANDED)).body).toEqual(
      apiError(403, HQ_ONLY, `/${STRANDED}`),
    );
  });
});

describe("BE-30 unpaid referral bonuses", () => {
  it("lists owed bonuses largest first, an unvalued one last, as the API shapes rows", () => {
    const { data } = bodyOf<AdminV2ReferralUnpaidResponse>(call(UNPAID));
    expect(data.map((row) => row._id)).toEqual([
      id("b01"),
      id("b04"),
      id("b02"),
      id("b03"),
      id("b05"),
      id("b06"),
    ]);
    expect(data[0]).toEqual({
      _id: id("b01"),
      conversion_id: 700101,
      inviter: { _id: member(1), username: "arun.w" },
      friend: { _id: member(2), username: "nok.p" },
      friend_cashback: 120.45,
      owed: 18.06,
      reason: "gave_up",
    });
    expect(data[4]).not.toHaveProperty("conversion_id");
    expect(data[4].inviter).toEqual({ _id: "", username: "" });
    expect(data[5]).toMatchObject({
      friend_cashback: null,
      owed: null,
      reason: "gave_up",
    });
  });

  it("totals every owed bonus: owedTotal and byReason add satang once", () => {
    const { meta } = bodyOf<AdminV2ReferralUnpaidResponse>(call(UNPAID));
    expect(meta).toEqual({
      total: 6,
      page: 1,
      limit: 20,
      totalPages: 1,
      owedTotal: 31.46,
      byReason: {
        gave_up: { owed: 18.06, count: 2 },
        stuck: { owed: 12.01, count: 1 },
        rounded_away: { owed: 1.39, count: 3 },
      },
    });
    // 99 + 30 + 10 satang / 100 once is 1.39; a float sum of quotients is not.
    expect(meta.byReason.rounded_away?.owed).toBe(1.39);
    const filtered = bodyOf<AdminV2ReferralUnpaidResponse>(
      call(UNPAID, { reason: "rounded_away" }),
    );
    expect(filtered.meta.owedTotal).toBe(
      filtered.meta.byReason.rounded_away?.owed,
    );
  });

  it("narrows the rows and their total by reason, never the split by reason", () => {
    const all = bodyOf<AdminV2ReferralUnpaidResponse>(call(UNPAID));
    const body = bodyOf<AdminV2ReferralUnpaidResponse>(
      call(UNPAID, { reason: "rounded_away" }),
    );
    expect(body.data.map((row) => row._id)).toEqual([
      id("b02"),
      id("b03"),
      id("b05"),
    ]);
    expect(body.meta).toMatchObject({
      total: 3,
      totalPages: 1,
      owedTotal: 1.39,
    });
    expect(body.meta.byReason).toEqual(all.meta.byReason);
  });

  it("refuses an unknown reason with the pipe's words", () => {
    const result = answer(call(UNPAID, { reason: "broken" }));
    expect(result.status).toBe(400);
    expect(result.body).toEqual(
      apiError(400, REASON_MESSAGE, "/admin/referral-unpaid?reason=[redacted]"),
    );
  });

  it("joins reason before page and limit, the unpaid DTO's own key first", () => {
    expect(
      answer(call(UNPAID, { page: "x", limit: "y", reason: "z" })).body,
    ).toEqual(
      apiError(
        400,
        `${REASON_MESSAGE}, page must be a number string, limit must be a number string`,
        "/admin/referral-unpaid?page=[redacted]&limit=[redacted]&reason=[redacted]",
      ),
    );
  });

  it("pages as the service does", () => {
    const second = bodyOf<AdminV2ReferralUnpaidResponse>(
      call(UNPAID, { limit: "2", page: "2" }),
    );
    expect(second.data.map((row) => row._id)).toEqual([id("b02"), id("b03")]);
    expect(second.meta).toMatchObject({
      total: 6,
      page: 2,
      limit: 2,
      totalPages: 3,
    });
    expect(unpaidIds({ limit: "0" })).toHaveLength(6);
    expect(
      bodyOf<AdminV2ReferralUnpaidResponse>(call(UNPAID, { limit: "0" })).meta
        .limit,
    ).toBe(20);
    expect(
      bodyOf<AdminV2ReferralUnpaidResponse>(call(UNPAID, { limit: "5000" }))
        .meta.limit,
    ).toBe(1000);
    expect(
      bodyOf<AdminV2ReferralUnpaidResponse>(call(UNPAID, { page: "0" })).meta
        .page,
    ).toBe(1);
  });

  it("admits every built-in role and refuses a custom role", () => {
    for (const role of ["viewer", "accountant", "editor", "admin"]) {
      expect(answer(call(UNPAID, {}, role)).status, role).toBe(200);
    }
    expect(answer(call(UNPAID, {}, "ops_custom")).body).toEqual(
      apiError(403, FORBIDDEN, `/${UNPAID}`),
    );
  });

  it("answers each drawn state: empty, refused with the market words, error", () => {
    setState("referral-unpaid", "empty");
    expect(bodyOf(call(UNPAID))).toEqual({
      data: [],
      meta: {
        total: 0,
        page: 1,
        limit: 20,
        totalPages: 1,
        owedTotal: 0,
        byReason: {},
      },
    });
    setState("referral-unpaid", "refused");
    expect(answer(call(UNPAID)).body).toEqual(
      apiError(403, OUT_OF_SCOPE, `/${UNPAID}`),
    );
    setState("referral-unpaid", "error");
    expect(answer(call(UNPAID)).body).toEqual(
      apiError(500, INTERNAL, `/${UNPAID}`),
    );
  });
});

describe("BE-31 transactions", () => {
  it("lists conversions and withdrawals together, newest first, in the API's row shape", () => {
    const body = bodyOf<AdminV2TransactionsResponse>(call(TRANSACTIONS));
    expect(body.data.map((row) => row._id)).toEqual([
      id("c01"),
      id("c02"),
      id("d01"),
      id("c03"),
      id("d02"),
      id("c04"),
      id("d03"),
      id("c05"),
      id("d04"),
    ]);
    expect(body.meta).toEqual({ total: 9, page: 1, limit: 20, totalPages: 1 });
    expect(body.data[0]).toEqual({
      _id: id("c01"),
      type: "conversion",
      user_id: member(1),
      amount: 64.52,
      currency: "THB",
      status: "approved",
      date: expect.any(String),
      offer_name: "Shopee TH",
      flagged: false,
    });
    expect(body.data[4]).toEqual({
      _id: id("d02"),
      type: "withdrawal",
      user_id: member(5),
      amount: 250.75,
      currency: "THB",
      status: "rejected",
      date: expect.any(String),
      flagged: true,
      flag_source: "admin",
      admin_flag_reason: "Bank name does not match the account",
      rejection_code: "payout_details_expired",
    });
    expect(body.data[2]).not.toHaveProperty("offer_name");
    expect(body.data[2]).not.toHaveProperty("rejection_code");
  });

  it("BE-31b: carries the admin's flag note on a row that has one, flagged or cleared, and no key on a row with none", () => {
    const rows = bodyOf<AdminV2TransactionsResponse>(call(TRANSACTIONS)).data;
    const noteOf = (tag: string) =>
      rows.find((row) => row._id === id(tag))?.admin_flag_reason;
    expect(noteOf("c02")).toBe("Partner says this order was cancelled");
    expect(noteOf("d02")).toBe("Bank name does not match the account");
    // A cleared flag keeps the note it was cleared with.
    expect(rows.find((row) => row._id === id("c04"))).toMatchObject({
      flagged: false,
      admin_flag_reason: "Checked with Shopee: genuine",
    });
    // Flagged by the system, with no admin note.
    const c05 = rows.find((row) => row._id === id("c05"));
    expect(c05?.flagged).toBe(true);
    expect(c05).not.toHaveProperty("admin_flag_reason");
    expect(rows[0]).not.toHaveProperty("admin_flag_reason");
  });

  it("#5305: says who set each flag, as the API reads the same rows, and only on a flagged row", () => {
    const rows = bodyOf<AdminV2TransactionsResponse>(call(TRANSACTIONS)).data;
    const sourceOf = (tag: string) =>
      rows.find((row) => row._id === id(tag))?.flag_source;
    // c02: the system holds it (missing_merchant_id) and an admin noted it.
    expect(sourceOf("c02")).toBe("system");
    // d02: an admin's own flag.
    expect(sourceOf("d02")).toBe("admin");
    // c05: the system holds it, with no note.
    expect(sourceOf("c05")).toBe("system");
    for (const row of rows) {
      if (row.flagged) {
        expect(["admin", "system"]).toContain(row.flag_source);
      } else {
        expect(row).not.toHaveProperty("flag_source");
      }
    }
  });

  it("#5305: the flagged-only list keeps each row's source", () => {
    const rows = bodyOf<AdminV2TransactionsResponse>(
      call(TRANSACTIONS, { flagged: "true" }),
    ).data;
    expect(rows.map((row) => [row._id, row.flag_source])).toEqual([
      [id("c02"), "system"],
      [id("d02"), "admin"],
      [id("c05"), "system"],
    ]);
  });

  it("BE-31b: a whole User ID finds that member's conversions and withdrawals, trimmed and in any case", () => {
    // A withdrawal names its member only by user_id.
    expect(transactionIds({ search: member(3) })).toEqual([id("d01")]);
    expect(
      transactionIds({ search: `  ${member(1).toUpperCase()}  ` }),
    ).toEqual([id("c01"), id("c04")]);
    expect(
      transactionIds({
        search: member(5),
        type: "withdrawal",
        flagged: "true",
      }),
    ).toEqual([id("d02")]);
  });

  it("BE-31b: part of a User ID, or a longer value, finds no withdrawal by its member", () => {
    for (const search of [member(3).slice(0, 23), `${member(3)}0`]) {
      expect(transactionIds({ search, type: "withdrawal" })).toEqual([]);
    }
  });

  it("passes stored amounts through uncut, each in its own currency", () => {
    const rows = bodyOf<AdminV2TransactionsResponse>(call(TRANSACTIONS)).data;
    expect(rows.find((row) => row._id === id("c02"))).toMatchObject({
      amount: 12.345,
      currency: "THB",
    });
    expect(rows.find((row) => row._id === id("c03"))).toMatchObject({
      amount: 3.2,
      currency: "USD",
    });
  });

  it("keeps the rows of the last 7, 30 or 90 days for a range", () => {
    expect(transactionIds({ range: "7d" })).toEqual([
      id("c01"),
      id("c02"),
      id("d01"),
    ]);
    expect(transactionIds({ range: "30d" })).toEqual([
      id("c01"),
      id("c02"),
      id("d01"),
      id("c03"),
      id("d02"),
    ]);
    expect(transactionIds({ range: "90d" })).toEqual([
      id("c01"),
      id("c02"),
      id("d01"),
      id("c03"),
      id("d02"),
      id("c04"),
      id("d03"),
    ]);
  });

  it("keeps a 7D row to the end of the last Bangkok day its window holds it, and drops it at the next 00:00 (#5540)", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      // d01 is requested 5 days before noon on 30/10: noon on 25/10 in Bangkok.
      vi.setSystemTime(new Date("2026-10-30T05:00:00.000Z"));
      __resetMockAdminV2MoneyHomeForTest();
      // 23:59:59.999 on 31/10: 7D is 25/10 to 31/10.
      vi.setSystemTime(new Date("2026-10-31T16:59:59.999Z"));
      expect(transactionIds({ range: "7d", type: "withdrawal" })).toEqual([
        id("d01"),
      ]);
      // 00:00 on 01/11: 7D is 26/10 to 01/11.
      vi.setSystemTime(new Date("2026-10-31T17:00:00.000Z"));
      expect(transactionIds({ range: "7d", type: "withdrawal" })).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps flagged rows only for flagged=true", () => {
    expect(transactionIds({ flagged: "true" })).toEqual([
      id("c02"),
      id("d02"),
      id("c05"),
    ]);
  });

  it("combines range, flagged, type and status; approved finds legacy paid conversions", () => {
    expect(
      transactionIds({ range: "30d", flagged: "true", type: "withdrawal" }),
    ).toEqual([id("d02")]);
    const approved = bodyOf<AdminV2TransactionsResponse>(
      call(TRANSACTIONS, { status: "approved", type: "conversion" }),
    ).data;
    expect(approved.map((row) => row._id)).toEqual([
      id("c01"),
      id("c04"),
      id("c05"),
    ]);
    expect(approved[2].status).toBe("approved");
    expect(transactionIds({ status: "paid", type: "withdrawal" })).toEqual([
      id("d03"),
    ]);
  });

  it("searches shop name and aff_sub1 on conversions, account and bank names on withdrawals, case ignored", () => {
    expect(transactionIds({ search: "shopee" })).toEqual([
      id("c01"),
      id("c04"),
    ]);
    expect(transactionIds({ search: "KASIKORN" })).toEqual([
      id("d01"),
      id("d03"),
    ]);
    expect(transactionIds({ search: member(2) })).toEqual([id("c02")]);
  });

  it("refuses a bad page, type, range or flagged with the pipe's words, joined in the DTO's order", () => {
    expect(
      answer(
        call(TRANSACTIONS, {
          page: "x",
          type: "refund",
          range: "1y",
          flagged: "false",
        }),
      ).body,
    ).toEqual(
      apiError(
        400,
        "page must be a number string, type must be one of the following values: conversion, withdrawal, range must be one of the following values: 7d, 30d, 90d, flagged must be one of the following values: true",
        "/admin/transactions?page=[redacted]&type=[redacted]&range=[redacted]&flagged=[redacted]",
      ),
    );
  });

  it("pages as the service does", () => {
    const third = bodyOf<AdminV2TransactionsResponse>(
      call(TRANSACTIONS, { limit: "4", page: "3" }),
    );
    expect(third.data.map((row) => row._id)).toEqual([id("d04")]);
    expect(third.meta).toEqual({ total: 9, page: 3, limit: 4, totalPages: 3 });
    expect(
      bodyOf<AdminV2TransactionsResponse>(call(TRANSACTIONS, { limit: "500" }))
        .meta.limit,
    ).toBe(100);
  });

  it("admits every built-in role and refuses a custom role", () => {
    for (const role of ["viewer", "accountant", "editor"]) {
      expect(answer(call(TRANSACTIONS, {}, role)).status, role).toBe(200);
    }
    expect(answer(call(TRANSACTIONS, {}, "ops_custom")).body).toEqual(
      apiError(403, FORBIDDEN, `/${TRANSACTIONS}`),
    );
  });

  it("answers each drawn state: empty, error, refused", () => {
    setState("transactions", "empty");
    expect(bodyOf(call(TRANSACTIONS))).toEqual({
      data: [],
      meta: { total: 0, page: 1, limit: 20, totalPages: 0 },
    });
    setState("transactions", "error");
    expect(answer(call(TRANSACTIONS)).body).toEqual(
      apiError(500, INTERNAL, `/${TRANSACTIONS}`),
    );
    setState("*", "refused");
    expect(answer(call(TRANSACTIONS)).body).toEqual(
      apiError(403, FORBIDDEN, `/${TRANSACTIONS}`),
    );
  });
});
