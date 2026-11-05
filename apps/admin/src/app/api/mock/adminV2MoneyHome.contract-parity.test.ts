import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ADMIN_V2_REFERRAL_PAYOUT_STATE_MESSAGE,
  ADMIN_V2_REFERRAL_PAYOUT_STATES,
  ADMIN_V2_REFERRAL_UNPAID_REASONS,
  ADMIN_V2_TRANSACTION_FLAG_SOURCES,
  ADMIN_V2_TRANSACTION_RANGES,
  ADMIN_V2_TRANSACTION_SYSTEM_HOLD_CODE,
  ADMIN_V2_TRANSACTION_TYPES,
} from "@gogocash/contracts";
import { handleMockApiRequest } from "@/lib/mockApiCore";
import { __resetMockAdminV2MoneyHomeForTest } from "@/lib/mockAdminV2MoneyHome";

/**
 * #4378: the Phase 4 mock answers the contract in
 * `packages/contracts/src/admin-v2-money-home.ts` in its exact shape, through
 * `handleMockApiRequest`, so the Money pages read the fields the API sends.
 * The declared types are parsed from source, as the Phase 2 check does; the
 * sanity checks make a rename fail here instead of silently matching nothing.
 */

const REPO_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../../..",
);
const contract = readFileSync(
  resolve(REPO_ROOT, "packages/contracts/src/admin-v2-money-home.ts"),
  "utf8",
);

const STRANDED = "admin/money-operations/mycashback/stranded";
const UNPAID = "admin/referral-unpaid";
const TRANSACTIONS = "admin/transactions";
/** #4195 BE-30b: the payout ledger, answered by mockAdminFeatures.ts. */
const PAYOUTS = "admin/referral-payouts";
/** Exact decimal text as the API writes it: no exponent, no trailing zeros. */
const DECIMAL_TEXT = /^(0|[1-9]\d*)(\.\d*[1-9])?$/;

type Fields = { required: string[]; optional: string[] };

function fields(name: string): Fields {
  const block = contract.match(
    new RegExp(`export interface ${name} \\{([\\s\\S]*?)\\n\\}`),
  );
  expect(block, `${name} not found in the contract`).toBeTruthy();
  const required: string[] = [];
  const optional: string[] = [];
  for (const m of block![1].matchAll(/^ {2}([A-Za-z_][A-Za-z0-9_]*)(\?)?:/gm)) {
    (m[2] ? optional : required).push(m[1]);
  }
  return { required: required.sort(), optional: optional.sort() };
}

function expectShape(value: unknown, name: string, label: string) {
  const shape = fields(name);
  expect(
    typeof value === "object" && value !== null && !Array.isArray(value),
    label,
  ).toBe(true);
  const keys = Object.keys(value as object);
  for (const key of shape.required) {
    expect(keys, `${label} lacks ${key}`).toContain(key);
  }
  for (const key of keys) {
    expect(
      [...shape.required, ...shape.optional],
      `${label} has extra ${key}`,
    ).toContain(key);
  }
}

function call(path: string, query: Record<string, string> = {}) {
  return handleMockApiRequest({
    method: "GET",
    path: path.split("/"),
    searchParams: new URLSearchParams(query),
    body: undefined,
    role: "super_admin",
  });
}

beforeEach(() => __resetMockAdminV2MoneyHomeForTest());
afterEach(() => vi.unstubAllEnvs());

describe("Admin v2 Money mock matches the contract (#4378)", () => {
  it("parses the contract's field lists", () => {
    expect(fields("AdminV2StrandedAccount").required).toContain("balance_thb");
    expect(fields("AdminV2StrandedAccountsResponse").optional).toEqual(["q"]);
    expect(fields("AdminV2ReferralUnpaidRow").optional).toEqual([
      "conversion_id",
    ]);
    expect(fields("AdminV2ReferralUnpaidMeta").required).toContain("byReason");
    expect(fields("AdminV2TransactionRow").optional).toEqual([
      "admin_flag_reason",
      "flag_source",
      "offer_name",
      "rejection_code",
    ]);
    expect(fields("AdminV2ReferralPayoutsQuery").optional).toEqual([
      "from",
      "limit",
      "page",
      "search",
      "state",
      "to",
    ]);
  });

  it("pins the reason, range and type words as literals", () => {
    // Literals, not the constants: the mock reads the same constants, so a
    // reordered or renamed word would otherwise still agree with itself.
    expect([...ADMIN_V2_REFERRAL_UNPAID_REASONS]).toEqual([
      "gave_up",
      "rounded_away",
      "stuck",
    ]);
    expect([...ADMIN_V2_TRANSACTION_RANGES]).toEqual(["7d", "30d", "90d"]);
    expect([...ADMIN_V2_TRANSACTION_TYPES]).toEqual([
      "conversion",
      "withdrawal",
    ]);
    // #5305: who set a row's flag.
    expect([...ADMIN_V2_TRANSACTION_FLAG_SOURCES]).toEqual(["admin", "system"]);
    expect(ADMIN_V2_TRANSACTION_SYSTEM_HOLD_CODE).toBe(
      "TRANSACTION_SYSTEM_HOLD",
    );
    expect([...ADMIN_V2_REFERRAL_PAYOUT_STATES]).toEqual(["paid", "not_paid"]);
  });

  it("stranded accounts: the answer and every row have the contract's fields, money as exact decimal text", async () => {
    const { status, body } = await call(STRANDED);
    expect(status).toBe(200);
    expectShape(body, "AdminV2StrandedAccountsResponse", "stranded body");
    const { rows, total_thb } = body as {
      rows: Record<string, unknown>[];
      total_thb: string;
    };
    expect(rows.length).toBeGreaterThan(0);
    expect(total_thb).toMatch(DECIMAL_TEXT);
    for (const row of rows) {
      expectShape(row, "AdminV2StrandedAccount", "stranded row");
      expect(row.balance_thb).toMatch(DECIMAL_TEXT);
    }
    const searched = await call(STRANDED, { q: "0812345678" });
    expect((searched.body as { q: unknown }).q).toBe("0812345678");
  });

  it("unpaid bonuses: the answer, meta, rows, people and reason totals have the contract's fields", async () => {
    const { status, body } = await call(UNPAID);
    expect(status).toBe(200);
    expectShape(body, "AdminV2ReferralUnpaidResponse", "unpaid body");
    const { data, meta } = body as {
      data: Record<string, unknown>[];
      meta: { byReason: Record<string, unknown> };
    };
    expectShape(meta, "AdminV2ReferralUnpaidMeta", "unpaid meta");
    expect(data.length).toBeGreaterThan(0);
    for (const row of data) {
      expectShape(row, "AdminV2ReferralUnpaidRow", "unpaid row");
      expectShape(row.inviter, "AdminV2ReferralUnpaidPerson", "inviter");
      expectShape(row.friend, "AdminV2ReferralUnpaidPerson", "friend");
      expect(ADMIN_V2_REFERRAL_UNPAID_REASONS).toContain(row.reason);
    }
    expect(Object.keys(meta.byReason).length).toBeGreaterThan(0);
    for (const [reason, share] of Object.entries(meta.byReason)) {
      expect(ADMIN_V2_REFERRAL_UNPAID_REASONS).toContain(reason);
      expectShape(share, "AdminV2ReferralUnpaidReasonTotal", reason);
    }
  });

  it("transactions: the answer, meta and every row have the contract's fields", async () => {
    const { status, body } = await call(TRANSACTIONS);
    expect(status).toBe(200);
    expectShape(body, "AdminV2TransactionsResponse", "transactions body");
    const { data, meta } = body as {
      data: Record<string, unknown>[];
      meta: unknown;
    };
    expectShape(meta, "AdminV2TransactionsMeta", "transactions meta");
    expect(new Set(data.map((row) => row.type))).toEqual(
      new Set(ADMIN_V2_TRANSACTION_TYPES),
    );
    for (const row of data) {
      expectShape(row, "AdminV2TransactionRow", "transaction row");
    }
    expect(data.some((row) => "rejection_code" in row)).toBe(true);
    // #4195 BE-31b: the admin's flag note, on the rows that have one.
    expect(data.some((row) => "admin_flag_reason" in row)).toBe(true);
    expect(data.some((row) => !("admin_flag_reason" in row))).toBe(true);
    // #5305: who set the flag, on every flagged row and on no other; both
    // sources are drawn.
    for (const row of data) {
      if (row.flagged === true) {
        expect(ADMIN_V2_TRANSACTION_FLAG_SOURCES).toContain(row.flag_source);
      } else {
        expect(row).not.toHaveProperty("flag_source");
      }
    }
    expect(new Set(data.map((row) => row.flag_source))).toEqual(
      new Set([undefined, ...ADMIN_V2_TRANSACTION_FLAG_SOURCES]),
    );
  });

  it("payout ledger (#4195 BE-30b): state keeps the frame's rows, and refuses any other value in the contract words", async () => {
    const rowsIn = async (query: Record<string, string>) => {
      const { status, body } = await call(PAYOUTS, { limit: "100", ...query });
      expect(status).toBe(200);
      return body as { data: { state: string }[]; meta: { total: number } };
    };
    const all = await rowsIn({});
    const paid = await rowsIn({ state: "paid" });
    const notPaid = await rowsIn({ state: "not_paid" });
    expect(paid.data.length).toBeGreaterThan(0);
    expect(notPaid.data.length).toBeGreaterThan(0);
    expect(paid.data.every((row) => row.state === "paid")).toBe(true);
    expect(notPaid.data.every((row) => row.state !== "paid")).toBe(true);
    expect(paid.meta.total + notPaid.meta.total).toBe(all.meta.total);
    const refused = await call(PAYOUTS, { state: "pending" });
    expect(refused.status).toBe(400);
    expect((refused.body as { message: unknown }).message).toBe(
      ADMIN_V2_REFERRAL_PAYOUT_STATE_MESSAGE,
    );
  });

  it("every route refuses in the API's envelope: four keys, message as text", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "*:refused");
    for (const path of [STRANDED, UNPAID, TRANSACTIONS]) {
      const result = await call(path);
      expect(result.status, path).toBe(403);
      const envelope = result.body as Record<string, unknown>;
      expect(Object.keys(envelope).sort(), path).toEqual([
        "message",
        "path",
        "statusCode",
        "timestamp",
      ]);
      expect(envelope.statusCode, path).toBe(403);
      expect(typeof envelope.message, path).toBe("string");
      expect(envelope.path, path).toBe(`/${path}`);
    }
  });

  it("every route answers the drawn error in the same envelope", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "*:error");
    for (const path of [STRANDED, UNPAID, TRANSACTIONS]) {
      const result = await call(path);
      expect(result.status, path).toBe(500);
      expect(result.body, path).toEqual({
        statusCode: 500,
        message: "Internal server error",
        timestamp: expect.any(String),
        path: `/${path}`,
      });
    }
  });
});
