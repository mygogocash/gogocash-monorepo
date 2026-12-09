/**
 * #4378 BE-12: the rewards mock answers the contract in
 * `packages/contracts/src/admin-v2-rewards.ts` in its exact shape, through
 * `handleMockApiRequest`, so page 4 (#4373) reads the fields the API (#3504)
 * will send. The declared types are parsed from source, as the other Phase
 * checks do; the word lists and the caps are pinned as literals, so a renamed
 * word or a moved cap fails here instead of agreeing with itself.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cryptoRandomBase36 } from "@/lib/securityPrimitives";

import {
  ADMIN_V2_REWARD_ACTIVITY_ACTIONS,
  ADMIN_V2_REWARD_CAP_MINOR,
  ADMIN_V2_REWARD_CAP_TEXT,
  ADMIN_V2_REWARD_CURRENCIES,
  ADMIN_V2_REWARD_ERROR_CODES,
  ADMIN_V2_REWARD_FEATURE_KEYS,
  ADMIN_V2_REWARD_GIVE_PATH,
  ADMIN_V2_REWARD_HISTORY_PATH,
  ADMIN_V2_REWARD_HISTORY_SOURCES,
  ADMIN_V2_REWARD_HISTORY_STATUSES,
  ADMIN_V2_REWARD_KEY_REFUSAL_CODES,
  ADMIN_V2_REWARD_KINDS,
  ADMIN_V2_REWARD_LIST_KINDS,
  ADMIN_V2_REWARD_LIST_MAX_ROWS,
  ADMIN_V2_REWARD_MEMBER_LIST_CAP_MINOR,
  ADMIN_V2_REWARD_LIST_SWITCH,
  ADMIN_V2_REWARD_MONEY_APPROVAL_MESSAGE,
  ADMIN_V2_REWARD_NOT_GIVEN_CODES,
  ADMIN_V2_REWARD_OUTCOMES,
  ADMIN_V2_REWARD_PAY_AT_GRACE_MS,
  ADMIN_V2_REWARD_PAY_AT_MAX_DAYS,
  ADMIN_V2_REWARD_ROW_STATUSES,
  ADMIN_V2_REWARD_SCHEDULE_NOT_GIVEN_CODES,
  ADMIN_V2_REWARD_SCHEDULE_STATUSES,
  ADMIN_V2_REWARD_SCHEDULE_SWITCH,
  adminV2RewardAccountClosed,
  adminV2RewardAmountMinor,
  adminV2RewardCancelPath,
  adminV2RewardListProblem,
  adminV2RewardPayAtMs,
  adminV2RewardPayAtWindowProblem,
  type MinorUnits,
} from "@gogocash/contracts";
import { handleMockApiRequest } from "@/lib/mockApiCore";
import { __resetMockAdminV2RewardsForTest } from "@/lib/mockAdminV2Rewards";

const REPO_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../../..",
);
const CONTRACT = readFileSync(
  resolve(REPO_ROOT, "packages/contracts/src/admin-v2-rewards.ts"),
  "utf8",
);
const MOCK = readFileSync(
  resolve(REPO_ROOT, "apps/admin/src/lib/mockAdminV2Rewards.ts"),
  "utf8",
);

const GIVE = "admin/rewards/give";
const HISTORY = "admin/rewards";
const OBJECT_ID = /^[0-9a-f]{24}$/;
const SOMCHAI = "665f0c0ffee00000000000a1";
const NOK_FROZEN = "665f0c0ffee00000000000a2";
const UNKNOWN = "665f0c0ffee00000000000ff";
const BUSY = "665f0c0ffee00000000000f1";
/** Anonymized, as a closed account: `account_closed`. */
const CLOSED = "665f0c0ffee00000000000c1";
/** The member lookup's disabled member: `account_disabled` (#5376). */
const DISABLED = "665f0c0ffee00000000000a3";
/** The seeded payout that is still waiting (the cancel story). */
const SCHEDULED_SEED = "665f0c0ffee0e00000000001";

type Fields = { required: string[]; optional: string[] };

function fields(name: string): Fields {
  const block = CONTRACT.match(
    new RegExp(`export interface ${name} \\{([\\s\\S]*?)\\n\\}`),
  );
  if (!block?.[1]) throw new Error(`missing interface ${name}`);
  const required: string[] = [];
  const optional: string[] = [];
  for (const match of block[1].matchAll(
    /^ {2}([A-Za-z_][A-Za-z0-9_]*)(\?)?:/gm,
  )) {
    (match[2] ? optional : required).push(match[1]);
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

function call(
  method: "GET" | "POST",
  path: string,
  body?: unknown,
  query: Record<string, string> = {},
) {
  return handleMockApiRequest({
    method,
    path: path.split("/"),
    searchParams: new URLSearchParams(query),
    body,
    role: "super_admin",
  });
}

const post = (path: string, body: unknown) => call("POST", path, body);
const get = (path: string, query: Record<string, string> = {}) =>
  call("GET", path, undefined, query);

function row(overrides: Record<string, unknown> = {}) {
  return {
    key: `parity-${cryptoRandomBase36(10)}`,
    user: SOMCHAI,
    reward_kind: "giveaway",
    reason: "November campaign",
    amount: "100.00",
    currency: "THB",
    ...overrides,
  };
}

const inDays = (days: number) =>
  new Date(Date.now() + days * 86_400_000).toISOString();

beforeEach(() => __resetMockAdminV2RewardsForTest());
afterEach(() => vi.unstubAllEnvs());

describe("Admin v2 rewards mock matches the contract (#4378 BE-12)", () => {
  it("parses the contract's field lists", () => {
    expect(fields("AdminV2RewardGiveRow")).toEqual({
      required: ["amount", "currency", "key", "reason", "reward_kind", "user"],
      optional: ["pay_at", "reference"],
    });
    expect(fields("AdminV2RewardRowResult")).toEqual({
      required: ["key", "outcome", "replayed", "user"],
      optional: ["code", "pay_at", "record_id", "scheduled_id"],
    });
    expect(fields("AdminV2RewardGiveCounts").required).toEqual([
      "not_given",
      "paid",
      "scheduled",
    ]);
    expect(fields("AdminV2RewardHistoryRow").optional).toEqual([
      "cancel_reason",
      "cancelled_at",
      "cancelled_by",
      "late",
      "not_given_code",
      "pay_at",
      "scheduled_id",
      "status",
    ]);
    expect(fields("AdminV2RewardErrorBody").optional).toEqual(["code"]);
  });

  it("names the routes, the two switches and the feature keys", () => {
    expect(ADMIN_V2_REWARD_GIVE_PATH).toBe("/admin/rewards/give");
    expect(ADMIN_V2_REWARD_HISTORY_PATH).toBe("/admin/rewards");
    expect(adminV2RewardCancelPath(SCHEDULED_SEED)).toBe(
      `/admin/rewards/scheduled/${SCHEDULED_SEED}/cancel`,
    );
    expect(ADMIN_V2_REWARD_LIST_SWITCH).toBe("REWARD_BATCH_ENABLED");
    expect(ADMIN_V2_REWARD_SCHEDULE_SWITCH).toBe("REWARD_SCHEDULE_ENABLED");
    expect([...ADMIN_V2_REWARD_FEATURE_KEYS]).toEqual([
      "reward_list",
      "reward_schedule",
    ]);
  });

  it("pins every word list as literals (decision A, and the words shared with #4970)", () => {
    expect([...ADMIN_V2_REWARD_OUTCOMES]).toEqual([
      "paid",
      "scheduled",
      "not_given",
    ]);
    expect([...ADMIN_V2_REWARD_NOT_GIVEN_CODES]).toEqual([
      "wallet_frozen",
      "member_not_found",
      "account_closed",
      "account_disabled",
      "key_conflict",
      // #5862 review round 1, L-3: a list row only; a later payout never meets it.
      "own_account",
      "failed",
    ]);
    expect([...ADMIN_V2_REWARD_SCHEDULE_STATUSES]).toEqual([
      "scheduled",
      "paid",
      "cancelled",
      "not_given",
      "failed",
    ]);
    expect([...ADMIN_V2_REWARD_SCHEDULE_NOT_GIVEN_CODES]).toEqual([
      "wallet_frozen",
      "member_not_found",
      "account_closed",
      "account_disabled",
      "key_conflict",
    ]);
    // #5484, #5376: the refusals a key release accepts.
    expect([...ADMIN_V2_REWARD_KEY_REFUSAL_CODES]).toEqual([
      "account_closed",
      "account_disabled",
      "account_merged",
      "wallet_frozen",
      "member_not_found",
      "over_cap",
      "compensation",
    ]);
    expect([...ADMIN_V2_REWARD_HISTORY_STATUSES]).toEqual([
      "given",
      "scheduled",
      "cancelled",
      "not_given",
      "failed",
      "all",
    ]);
    expect([...ADMIN_V2_REWARD_ROW_STATUSES]).toEqual([
      "given",
      "scheduled",
      "cancelled",
      "not_given",
      "failed",
    ]);
    expect([...ADMIN_V2_REWARD_HISTORY_SOURCES]).toEqual([
      "wallet_adjustment",
      "reward_conversion",
      "scheduled_reward",
    ]);
    expect([...ADMIN_V2_REWARD_KINDS]).toEqual([
      "giveaway",
      "prize",
      "compensation",
    ]);
    expect([...ADMIN_V2_REWARD_LIST_KINDS]).toEqual(["giveaway", "prize"]);
    expect([...ADMIN_V2_REWARD_CURRENCIES]).toEqual(["THB", "USD"]);
    expect([...ADMIN_V2_REWARD_ERROR_CODES]).toEqual([
      "REWARD_BATCH_DISABLED",
      "REWARD_SCHEDULE_DISABLED",
      "REWARD_OVER_CAP",
      "REWARD_ALREADY_PAID",
      "REWARD_NOT_SCHEDULED",
      "ADMIN_ACTOR_PRECONDITION_FAILED",
    ]);
    expect(ADMIN_V2_REWARD_ACTIVITY_ACTIONS).toEqual({
      granted: "conversion.reward_granted",
      listGiven: "reward.list_given",
      scheduled: "reward.scheduled",
      cancelled: "reward.schedule_cancelled",
      notGiven: "reward.schedule_not_given",
      failed: "reward.schedule_failed",
    });
  });

  it("caps each reward at 10,000.00 THB or 300.00 USD, compared in whole minor units", () => {
    expect(ADMIN_V2_REWARD_CAP_MINOR).toEqual({ THB: 1_000_000, USD: 30_000 });
    expect(ADMIN_V2_REWARD_CAP_TEXT).toEqual({
      THB: "10,000.00",
      USD: "300.00",
    });
    expect(ADMIN_V2_REWARD_LIST_MAX_ROWS).toBe(50);
    const at = (amount: string, currency: string) =>
      adminV2RewardListProblem([row({ amount, currency })]);
    expect(at("10000.00", "THB")).toBeNull();
    expect(at("10000", "THB")).toBeNull();
    expect(at("300.00", "USD")).toBeNull();
    expect(at("10000.01", "THB")).toEqual({
      row: 0,
      rows: [0],
      user: null,
      code: "REWARD_OVER_CAP",
      message:
        "Row 1: amount must be at most 10,000.00 THB per reward. Nothing in the list was given.",
    });
    expect(at("300.01", "USD")?.code).toBe("REWARD_OVER_CAP");
    // A THB-sized amount in USD is over the USD cap, never compared in THB.
    expect(at("9000.00", "USD")?.code).toBe("REWARD_OVER_CAP");
    // Three decimals is a shape problem, not a cap problem.
    expect(at("100.001", "THB")?.code).toBeNull();
    // The caps are the money layer's branded minor units (money.ts).
    const thbCap: MinorUnits<"THB"> = ADMIN_V2_REWARD_CAP_MINOR.THB;
    const usdCap: MinorUnits<"USD"> = ADMIN_V2_REWARD_CAP_MINOR.USD;
    expect([thbCap, usdCap]).toEqual([1_000_000, 30_000]);
  });

  it("caps one member at 10,000.00 THB or 300.00 USD in total across one list (founder, 1 Nov 2026, (a) A)", () => {
    expect(ADMIN_V2_REWARD_MEMBER_LIST_CAP_MINOR).toEqual({
      THB: 1_000_000,
      USD: 30_000,
    });
    const thbTotal: MinorUnits<"THB"> =
      ADMIN_V2_REWARD_MEMBER_LIST_CAP_MINOR.THB;
    expect(thbTotal).toBe(1_000_000);
    const two = (first: string, second: string, currency = "THB") =>
      adminV2RewardListProblem([
        row({ amount: first, currency }),
        row({ amount: second, currency }),
      ]);
    // Exactly the cap, summed across two rows, passes; one satang more is refused.
    expect(two("6000.00", "4000.00")).toBeNull();
    expect(two("6000.00", "4000.01")).toEqual({
      row: 1,
      rows: [0, 1],
      user: SOMCHAI,
      code: "REWARD_OVER_CAP",
      message: `Rows 1 and 2: member ${SOMCHAI} would get 10,000.01 THB in this list, over the 10,000.00 THB one member can get in one list. Nothing in the list was given.`,
    });
    expect(two("150.00", "150.00", "USD")).toBeNull();
    expect(two("150.00", "150.01", "USD")).toEqual({
      row: 1,
      rows: [0, 1],
      user: SOMCHAI,
      code: "REWARD_OVER_CAP",
      message: `Rows 1 and 2: member ${SOMCHAI} would get 300.01 USD in this list, over the 300.00 USD one member can get in one list. Nothing in the list was given.`,
    });
    // Per currency, per member; the ID's case ignored; a later payout counts.
    expect(
      adminV2RewardListProblem([
        row({ amount: "10000.00" }),
        row({ amount: "300.00", currency: "USD" }),
        row({ amount: "10000.00", user: BUSY }),
      ]),
    ).toBeNull();
    const mixed = adminV2RewardListProblem([
      row({ amount: "5000.00" }),
      row({ amount: "9999.99", user: BUSY }),
      row({ amount: "2500.00", user: SOMCHAI.toUpperCase() }),
      row({ amount: "2500.01", pay_at: inDays(1) }),
    ]);
    expect(mixed).toMatchObject({
      row: 3,
      rows: [0, 2, 3],
      user: SOMCHAI,
      code: "REWARD_OVER_CAP",
    });
    expect(mixed?.message).toMatch(
      /^Rows 1, 3 and 4: member 665f0c0ffee00000000000a1 would get 10,000\.01 THB in this list,/,
    );
    // In row order: an earlier row's own problem is named first.
    expect(
      adminV2RewardListProblem([
        row({ amount: "6000.00" }),
        row({ amount: "abc" }),
        row({ amount: "4000.01" }),
      ])?.row,
    ).toBe(1);
  });

  it("reads an account as closed when anonymized, scheduled for deletion or merged away, a malformed merge pointer included", () => {
    expect(adminV2RewardAccountClosed({})).toBe(false);
    expect(
      adminV2RewardAccountClosed({
        anonymized_at: null,
        deletion_scheduled_for: null,
        merged_into_user_id: null,
      }),
    ).toBe(false);
    expect(
      adminV2RewardAccountClosed({ anonymized_at: "2026-10-01T00:00:00Z" }),
    ).toBe(true);
    expect(
      adminV2RewardAccountClosed({
        deletion_scheduled_for: new Date("2026-12-01T00:00:00Z"),
      }),
    ).toBe(true);
    expect(adminV2RewardAccountClosed({ merged_into_user_id: SOMCHAI })).toBe(
      true,
    );
    // Fails closed, as #5199 reads the pointer: any stored value but null or
    // absent is a merge, so a wrong-typed write never reopens an account.
    for (const stored of ["", "kept-account", 0, 42, { id: "x" }, false]) {
      expect(
        adminV2RewardAccountClosed({ merged_into_user_id: stored }),
        JSON.stringify(stored),
      ).toBe(true);
    }
  });

  it("measures the reason and the reference after trimming, at 500 and 200 characters", () => {
    const one = (fields: Record<string, unknown>) =>
      adminV2RewardListProblem([row(fields)]);
    expect(one({ reason: "r".repeat(500) })).toBeNull();
    expect(one({ reason: `  ${"r".repeat(500)}  ` })).toBeNull();
    expect(one({ reason: "r".repeat(501) })?.message).toMatch(
      /^Row 1: reason must be between 1 and 500 characters\./,
    );
    expect(one({ reference: `  ${"f".repeat(200)}  ` })).toBeNull();
    expect(one({ reference: "f".repeat(201) })?.message).toMatch(
      /^Row 1: reference must be text of at most 200 characters\./,
    );
  });

  it("states the per-currency reading of (a) and what #3504's server must store", () => {
    expect(CONTRACT).toContain(
      "10,000.00 THB and 300.00 USD are two separate totals",
    );
    for (const stored of [
      "merged_into_user_id",
      "`pay_at` in the key's effect",
      "commitWalletAdjustment",
    ]) {
      expect(CONTRACT, stored).toContain(stored);
    }
  });

  it("reads a member ID with its case ignored", () => {
    expect(
      adminV2RewardListProblem([row({ user: SOMCHAI.toUpperCase() })]),
    ).toBeNull();
    expect(adminV2RewardListProblem([row({ user: "u1" })])?.message).toMatch(
      /^Row 1: user must be a 24-character member ID\./,
    );
  });

  it("names the API's words for a strict money approval (WITHDRAW_APPROVAL_ACCOUNTANT_ONLY=1)", () => {
    expect(ADMIN_V2_REWARD_MONEY_APPROVAL_MESSAGE).toBe(
      "Only admins with the Accountant role can approve withdrawals and money grants. Ask a Super Admin to assign the Accountant role if you need access.",
    );
  });

  it("reads money as decimal text into whole minor units, never through a float", () => {
    expect(adminV2RewardAmountMinor("0.29")).toBe(29);
    expect(adminV2RewardAmountMinor("1.1")).toBe(110);
    expect(adminV2RewardAmountMinor("10000.00")).toBe(1_000_000);
    expect(adminV2RewardAmountMinor("0.01")).toBe(1);
    for (const bad of [
      "0",
      "0.00",
      "-1",
      "1.005",
      "1e3",
      " 5",
      "5.",
      ".5",
      "007",
      "1,000",
      "1000000000",
      "",
    ]) {
      expect(adminV2RewardAmountMinor(bad), bad).toBeNull();
    }
  });

  it("reads pay_at only with an offset, as a real calendar time", () => {
    expect(adminV2RewardPayAtMs("2026-11-01T10:00:00+07:00")).toBe(
      Date.UTC(2026, 10, 1, 3, 0, 0),
    );
    expect(adminV2RewardPayAtMs("2026-11-01T03:00:00.000Z")).toBe(
      Date.UTC(2026, 10, 1, 3, 0, 0),
    );
    expect(adminV2RewardPayAtMs("2026-11-01T10:00+07:00")).toBe(
      Date.UTC(2026, 10, 1, 3, 0, 0),
    );
    // The offset's sign and minutes count: -05:00 is 10 hours after +05:00.
    expect(adminV2RewardPayAtMs("2026-11-01T10:00:00-05:00")).toBe(
      Date.UTC(2026, 10, 1, 15, 0, 0),
    );
    expect(adminV2RewardPayAtMs("2026-11-01T10:00:00+05:30")).toBe(
      Date.UTC(2026, 10, 1, 4, 30, 0),
    );
    expect(adminV2RewardPayAtMs("2026-11-01T10:00:00+14:00")).toBe(
      Date.UTC(2026, 9, 31, 20, 0, 0),
    );
    expect(adminV2RewardPayAtMs("2026-11-01T23:59:59.5+07:00")).toBe(
      Date.UTC(2026, 10, 1, 16, 59, 59, 500),
    );
    expect(adminV2RewardPayAtMs("2026-11-01T10:00:00.123Z")).toBe(
      Date.UTC(2026, 10, 1, 10, 0, 0, 123),
    );
    expect(adminV2RewardPayAtMs("2028-02-29T10:00:00+07:00")).toBe(
      Date.UTC(2028, 1, 29, 3, 0, 0),
    );
    for (const bad of [
      "2026-11-01T10:00:00",
      "2026-02-30T10:00:00+07:00",
      "2026-02-29T10:00:00+07:00",
      "2026-11-01T24:00:00+07:00",
      "2026-11-01T10:60+07:00",
      "2026-11-01T10:00:60+07:00",
      "2026-11-01T10:00:00+15:00",
      "2026-11-01T10:00:00+07:60",
      "2026-13-01T10:00:00+07:00",
      "2026-11-01 10:00:00+07:00",
      // The exact form only: 1 to 3 decimals, upper-case T and Z, +hh:mm.
      "2026-11-01T10:00:00.1234Z",
      "2026-11-01t10:00:00Z",
      "2026-11-01T10:00:00z",
      "2026-11-01T10:00:00+0700",
      "2026-11-01T10:00:00+07",
      "tomorrow",
    ]) {
      expect(adminV2RewardPayAtMs(bad), bad).toBeNull();
    }
    const now = Date.UTC(2026, 10, 1, 3, 0, 0);
    const day = 86_400_000;
    expect(ADMIN_V2_REWARD_PAY_AT_GRACE_MS).toBe(5 * 60_000);
    expect(ADMIN_V2_REWARD_PAY_AT_MAX_DAYS).toBe(90);
    expect(adminV2RewardPayAtWindowProblem(now - 5 * 60_000, now)).toBeNull();
    expect(adminV2RewardPayAtWindowProblem(now - 5 * 60_000 - 1, now)).toBe(
      "pay_at must be now or later.",
    );
    expect(adminV2RewardPayAtWindowProblem(now + 90 * day, now)).toBeNull();
    expect(adminV2RewardPayAtWindowProblem(now + 90 * day + 1, now)).toBe(
      "pay_at must be at most 90 days ahead.",
    );
  });

  it("a list with every outcome answers the contract's shape, and no money in the results", async () => {
    const { status, body } = await post(GIVE, {
      rows: [
        row(),
        row({ user: NOK_FROZEN }),
        row({ user: UNKNOWN }),
        row({ user: CLOSED }),
        row({ user: BUSY }),
        row({ key: "story-paid-1", amount: "1.00" }),
        row({ pay_at: inDays(2) }),
        row({ user: DISABLED }),
      ],
    });
    expect(status).toBe(200);
    expectShape(body, "AdminV2RewardGiveResponse", "give body");
    const { results, counts } = body as {
      results: Record<string, unknown>[];
      counts: unknown;
    };
    expectShape(counts, "AdminV2RewardGiveCounts", "counts");
    expect(results.map((result) => [result.outcome, result.code])).toEqual([
      ["paid", undefined],
      ["not_given", "wallet_frozen"],
      ["not_given", "member_not_found"],
      ["not_given", "account_closed"],
      ["not_given", "failed"],
      ["not_given", "key_conflict"],
      ["scheduled", undefined],
      ["not_given", "account_disabled"],
    ]);
    for (const result of results) {
      expectShape(result, "AdminV2RewardRowResult", "row result");
      expect(ADMIN_V2_REWARD_OUTCOMES).toContain(result.outcome);
      if (result.code !== undefined) {
        expect(ADMIN_V2_REWARD_NOT_GIVEN_CODES).toContain(result.code);
      }
      if (result.record_id !== undefined) {
        expect(result.record_id).toMatch(OBJECT_ID);
      }
      if (result.scheduled_id !== undefined) {
        expect(result.scheduled_id).toMatch(OBJECT_ID);
      }
      expect(Object.keys(result)).not.toContain("amount");
    }
    expect(results[6].pay_at).toMatch(
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
    );
  });

  it("the history with a status answers the contract's rows, every status and source", async () => {
    const { status, body } = await get(HISTORY, { status: "all" });
    expect(status).toBe(200);
    expectShape(body, "AdminV2RewardHistoryResponse", "history body");
    const { data, meta } = body as {
      data: Record<string, unknown>[];
      meta: unknown;
    };
    expectShape(meta, "AdminV2RewardHistoryMeta", "history meta");
    for (const entry of data) {
      expectShape(entry, "AdminV2RewardHistoryRow", "history row");
      expect(ADMIN_V2_REWARD_ROW_STATUSES).toContain(entry.status);
      expect(ADMIN_V2_REWARD_HISTORY_SOURCES).toContain(entry.source);
      // Above 0 with at most 2 decimals, read by the contract's own parser,
      // never by multiplying a float.
      const minor: MinorUnits | null = adminV2RewardAmountMinor(
        String(entry.amount),
      );
      expect(minor, String(entry.amount)).not.toBeNull();
    }
    expect(new Set(data.map((entry) => entry.status))).toEqual(
      new Set(ADMIN_V2_REWARD_ROW_STATUSES),
    );
    const cancelled = await post(
      `admin/rewards/scheduled/${SCHEDULED_SEED}/cancel`,
      { reason: "Sent to the wrong member." },
    );
    expect(cancelled.status).toBe(200);
    expectShape(cancelled.body, "AdminV2RewardHistoryRow", "cancel answer");
  });

  it("without a status, GET /admin/rewards answers given, the API's default", async () => {
    await post(GIVE, { rows: [row()] });
    const unfiltered = await get(HISTORY);
    const given = await get(HISTORY, { status: "given" });
    expect(unfiltered.status).toBe(200);
    expect(unfiltered.body).toEqual(given.body);
    const { data, meta } = unfiltered.body as {
      data: Record<string, unknown>[];
      meta: { total: number };
    };
    expect(meta.total).toBeGreaterThan(0);
    expect(data.every((entry) => entry.status === "given")).toBe(true);
  });

  it("a refusal with a code is the envelope plus that code; one without is the bare envelope", async () => {
    const overCap = await post(GIVE, { rows: [row({ amount: "10000.01" })] });
    expect(overCap.status).toBe(400);
    expectShape(overCap.body, "AdminV2RewardErrorBody", "400 over cap");
    expect(Object.keys(overCap.body as object).sort()).toEqual([
      "code",
      "message",
      "path",
      "statusCode",
      "timestamp",
    ]);
    expect((overCap.body as { code: string }).code).toBe("REWARD_OVER_CAP");

    const shape = await post(GIVE, { rows: [] });
    expect(shape.status).toBe(400);
    expect(Object.keys(shape.body as object).sort()).toEqual([
      "message",
      "path",
      "statusCode",
      "timestamp",
    ]);

    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "reward-give:off");
    const off = await post(GIVE, { rows: [row()] });
    expect(off.status).toBe(503);
    expect((off.body as { code: string }).code).toBe("REWARD_BATCH_DISABLED");

    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "reward-give:schedule-off");
    const later = await post(GIVE, { rows: [row({ pay_at: inDays(1) })] });
    expect(later.status).toBe(503);
    expect((later.body as { code: string }).code).toBe(
      "REWARD_SCHEDULE_DISABLED",
    );

    for (const result of [off, later]) {
      expectShape(result.body, "AdminV2RewardErrorBody", "503");
      expect(ADMIN_V2_REWARD_ERROR_CODES).toContain(
        (result.body as { code: string }).code,
      );
    }
  });

  it("the mock calls the contract's shared checks, so the rules cannot drift", () => {
    expect(CONTRACT).toContain("export function adminV2RewardListProblem(");
    expect(MOCK).toContain("adminV2RewardListProblem(");
    expect(MOCK).toContain("adminV2RewardPayAtWindowProblem(");
    expect(MOCK).toContain("adminV2RewardAmountMinor(");
    expect(MOCK).not.toMatch(/1_?000_?000|30_?000/);
    expect(MOCK).not.toContain("apps/api/src/withdraw");
    // Minor units back to a list row's major-unit number through the money
    // layer's helper only.
    expect(MOCK).toContain("fromMinorUnits(");
    // One closed-account rule for the server, the mock and the page.
    expect(MOCK).toContain("adminV2RewardAccountClosed(");
    expect(MOCK).not.toMatch(/amount_minor\s*\/\s*100/);
  });
});
