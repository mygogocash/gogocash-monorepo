/**
 * #4378 BE-12: the rewards mock's stories. Every row outcome of a list give
 * (decision A on #3504: each reward pays on its own), a later payout and its
 * cancel, the worker paying a due payout, and every refusal the page draws.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ADMIN_V2_REWARD_ACTOR_MESSAGE,
  ADMIN_V2_REWARD_ALREADY_PAID_MESSAGE,
  ADMIN_V2_REWARD_BAD_SCHEDULED_ID_MESSAGE,
  ADMIN_V2_REWARD_CANCEL_REASON_MESSAGE,
  ADMIN_V2_REWARD_COMPENSATION_MESSAGE,
  ADMIN_V2_REWARD_FORBIDDEN_MESSAGE,
  ADMIN_V2_REWARD_HQ_ONLY_MESSAGE,
  ADMIN_V2_REWARD_LIST_OFF_MESSAGE,
  ADMIN_V2_REWARD_LIST_ROWS_MESSAGE,
  ADMIN_V2_REWARD_MONEY_APPROVAL_MESSAGE,
  ADMIN_V2_REWARD_NOT_SCHEDULED_MESSAGE,
  ADMIN_V2_REWARD_SCHEDULE_OFF_MESSAGE,
  ADMIN_V2_REWARD_SCHEDULED_NOT_FOUND_MESSAGE,
  ADMIN_V2_REWARD_STATUS_MESSAGE,
  adminV2RewardRowMessage,
  type AdminV2RewardGiveResponse,
  type AdminV2RewardHistoryResponse,
  type AdminV2RewardHistoryRow,
} from "@gogocash/contracts";
import { handleMockApiRequest } from "@/lib/mockApiCore";
import {
  __resetMockAdminV2RewardsForTest,
  tryMockAdminV2RewardsRequest,
} from "@/lib/mockAdminV2Rewards";

const SOMCHAI = "665f0c0ffee00000000000a1";
const NOK_FROZEN = "665f0c0ffee00000000000a2";
const TWIN_A = "665f0c0ffee00000000000a4";
const TWIN_B = "665f0c0ffee00000000000a5";
const UNKNOWN = "665f0c0ffee00000000000ff";
const BUSY = "665f0c0ffee00000000000f1";
const OWN_MEMBER = "665f0c0ffee00000000000f2";
const SEED_SCHEDULED = "665f0c0ffee0e00000000001";
const SEED_CANCELLED = "665f0c0ffee0e00000000003";
const SEED_NOT_GIVEN = "665f0c0ffee0e00000000004";
const SEED_FAILED = "665f0c0ffee0e00000000005";
const SEED_PAID = "665f0c0ffee0e00000000006";
const SEED_RECORD = "665f0c0ffee0f00000000001";
const MINUTE = 60_000;
const DAY = 86_400_000;

let keyCount = 0;

function row(overrides: Record<string, unknown> = {}) {
  keyCount += 1;
  return {
    key: `test-key-${keyCount}`,
    user: SOMCHAI,
    reward_kind: "giveaway",
    reason: "November campaign",
    amount: "100.00",
    currency: "THB",
    ...overrides,
  };
}

function request(
  method: string,
  path: string,
  body?: unknown,
  query: Record<string, string> = {},
  role = "super_admin",
) {
  const result = tryMockAdminV2RewardsRequest({
    method,
    path: path.split("/"),
    searchParams: new URLSearchParams(query),
    body,
    role,
  });
  expect(result, `the mock owns ${method} ${path}`).not.toBeNull();
  return result!;
}

const give = (rows: unknown, role = "super_admin") =>
  request("POST", "admin/rewards/give", { rows }, {}, role);

const cancel = (id: string, reason: unknown = "Sent to the wrong member.") =>
  request("POST", `admin/rewards/scheduled/${id}/cancel`, { reason });

function history(query: Record<string, string> = {}, role = "super_admin") {
  return request("GET", "admin/rewards", undefined, query, role);
}

function rowsOf(status: string, query: Record<string, string> = {}) {
  const result = history({ status, limit: "100", ...query });
  expect(result.status).toBe(200);
  return (result.body as AdminV2RewardHistoryResponse).data;
}

function results(rows: unknown) {
  const result = give(rows);
  expect(result.status, JSON.stringify(result.body)).toBe(200);
  return result.body as AdminV2RewardGiveResponse;
}

function refusal(result: { status: number; body: unknown }) {
  return result.body as { statusCode: number; message: string; code?: string };
}

const offset = (ms: number) => {
  // The +07:00 form an admin in Bangkok sends.
  const local = new Date(ms + 7 * 60 * MINUTE).toISOString();
  return `${local.slice(0, 19)}+07:00`;
};

beforeEach(() => {
  __resetMockAdminV2RewardsForTest();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("a list of rewards pays each reward on its own (decision A)", () => {
  it("pays a known member, and the reward shows in Given rewards", () => {
    const before = rowsOf("given").length;
    const answer = results([row({ amount: "0.29", reference: "  CAMP-11 " })]);
    expect(answer.counts).toEqual({ paid: 1, scheduled: 0, not_given: 0 });
    const [paid] = answer.results;
    expect(paid).toMatchObject({
      user: SOMCHAI,
      outcome: "paid",
      replayed: false,
    });
    expect(paid.record_id).toMatch(/^[0-9a-f]{24}$/);
    const given = rowsOf("given");
    expect(given).toHaveLength(before + 1);
    expect(given[0]).toMatchObject({
      status: "given",
      source: "wallet_adjustment",
      source_id: paid.record_id,
      user_id: SOMCHAI,
      username: "somchai.k",
      reward_kind: "giveaway",
      reason: "November campaign",
      reference: "CAMP-11",
      amount: 0.29,
      currency: "THB",
      given_by: "Super Admin",
    });
  });

  it("refuses a frozen wallet and an unknown member per row, and pays the rest", () => {
    const nokRows = () =>
      rowsOf("all").filter((entry) => entry.user_id === NOK_FROZEN).length;
    const nokBefore = nokRows();
    const answer = results([
      row({ user: NOK_FROZEN }),
      row({ user: UNKNOWN }),
      row({ user: TWIN_A, amount: "20.00", currency: "USD" }),
    ]);
    expect(
      answer.results.map(({ outcome, code }) => [outcome, code ?? null]),
    ).toEqual([
      ["not_given", "wallet_frozen"],
      ["not_given", "member_not_found"],
      ["paid", null],
    ]);
    expect(answer.counts).toEqual({ paid: 1, scheduled: 0, not_given: 2 });
    // Nothing is kept for a row that was not given: no record, no key.
    expect(nokRows()).toBe(nokBefore);
  });

  it("a row whose write fails is not_given/failed, and the same list again retries it", () => {
    const busy = row({ user: BUSY });
    const first = results([busy]);
    expect(first.results[0]).toMatchObject({
      outcome: "not_given",
      code: "failed",
      replayed: false,
    });
    const again = results([busy]);
    expect(again.results[0].replayed).toBe(false);
  });

  it("the same list again pays nothing new: every row answers replayed", () => {
    const list = [
      row(),
      row({ user: TWIN_B, amount: "5.5" }),
      row({ pay_at: offset(Date.now() + DAY) }),
    ];
    const first = results(list);
    const givenBefore = rowsOf("given").length;
    const scheduledBefore = rowsOf("scheduled").length;
    const second = results(list);
    expect(second.results.map((result) => result.replayed)).toEqual([
      true,
      true,
      true,
    ]);
    expect(
      second.results.map(({ record_id, scheduled_id }) => [
        record_id,
        scheduled_id,
      ]),
    ).toEqual(
      first.results.map(({ record_id, scheduled_id }) => [
        record_id,
        scheduled_id,
      ]),
    );
    expect(second.counts).toEqual(first.counts);
    expect(rowsOf("given")).toHaveLength(givenBefore);
    expect(rowsOf("scheduled")).toHaveLength(scheduledBefore);
  });

  it("a key used for another reward to that member is key_conflict; the same reward is replayed", () => {
    // The seed paid 500.00 THB to somchai.k under story-paid-1.
    const seed = rowsOf("given").find(
      (entry) => entry.source_id === SEED_RECORD,
    );
    expect(seed).toMatchObject({ amount: 500, reference: "QUEST-OCT-2" });
    const same = row({
      key: "story-paid-1",
      reward_kind: "prize",
      reason: "October quest, 2nd place",
      reference: "QUEST-OCT-2",
      amount: "500",
    });
    const outcome = (rows: unknown[]) => {
      const [first] = results(rows).results;
      return [
        first.outcome,
        first.code ?? null,
        first.replayed,
        first.record_id ?? null,
      ];
    };
    expect(outcome([{ ...same, amount: "499.99" }])).toEqual([
      "not_given",
      "key_conflict",
      false,
      null,
    ]);
    // "500" and "500.00" are the same amount: compared in whole satang.
    expect(outcome([same])).toEqual(["paid", null, true, SEED_RECORD]);
    // Keys are kept per member, as the reward record's index.
    expect(outcome([{ ...same, user: TWIN_A }])).toEqual([
      "paid",
      null,
      false,
      expect.stringMatching(/^[0-9a-f]{24}$/),
    ]);
  });

  it("checks the time only for a row whose key is new, so a replay never turns into a 400", () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.UTC(2026, 10, 1, 3, 0, 0));
    __resetMockAdminV2RewardsForTest();
    const later = row({ pay_at: "2026-11-01T10:30:00+07:00" });
    expect(results([later]).results[0].outcome).toBe("scheduled");
    vi.setSystemTime(Date.UTC(2026, 10, 1, 4, 20, 0));
    // The payout came due and the worker paid it; its pay_at is now 50
    // minutes behind, which a new row could not send.
    const replay = results([later]);
    expect(replay.results[0]).toMatchObject({
      outcome: "scheduled",
      replayed: true,
    });
    expect(
      rowsOf("given").find(
        (entry) => entry.scheduled_id === replay.results[0].scheduled_id,
      ),
    ).toMatchObject({ status: "given", late: true });
  });

  it("keeps a paid-now row's pay_at in its key: the list sent again replays, even 10 minutes later; the key without pay_at is key_conflict", () => {
    vi.useFakeTimers();
    const now = Date.UTC(2026, 10, 1, 3, 0, 0);
    vi.setSystemTime(now);
    __resetMockAdminV2RewardsForTest();
    const paidNow = row({ pay_at: offset(now - 4 * MINUTE) });
    const [first] = results([paidNow]).results;
    expect(first).toMatchObject({ outcome: "paid", replayed: false });
    expect(first.record_id).toMatch(/^[0-9a-f]{24}$/);
    const given = rowsOf("given").length;
    const again = {
      outcome: "paid",
      replayed: true,
      record_id: first.record_id,
    };
    // A lost response, then the same body: one reward, answered as paid.
    expect(results([paidNow]).results[0]).toMatchObject(again);
    // 14 minutes past now, which a new row could not send.
    vi.setSystemTime(now + 10 * MINUTE);
    expect(results([paidNow]).results[0]).toMatchObject(again);
    // The same instant written in UTC is the same pay_at: compared as the
    // instant, never as the text.
    const inUtc = {
      ...paidNow,
      pay_at: new Date(now - 4 * MINUTE).toISOString(),
    };
    expect(results([inUtc]).results[0]).toMatchObject(again);
    expect(rowsOf("given")).toHaveLength(given);
    expect(results([row({ key: paidNow.key })]).results[0]).toMatchObject({
      outcome: "not_given",
      code: "key_conflict",
      replayed: false,
    });
  });
});

describe("a later payout (S2)", () => {
  it("schedules a row with a later pay_at, stored in UTC, and moves no money", () => {
    const at = Date.now() + 3 * DAY;
    const givenBefore = rowsOf("given").length;
    const answer = results([row({ pay_at: offset(at) })]);
    expect(answer.counts).toEqual({ paid: 0, scheduled: 1, not_given: 0 });
    const [scheduled] = answer.results;
    expect(scheduled.outcome).toBe("scheduled");
    expect(scheduled.record_id).toBeUndefined();
    expect(scheduled.pay_at).toBe(
      new Date(Math.floor(at / 1000) * 1000).toISOString(),
    );
    expect(rowsOf("given")).toHaveLength(givenBefore);
    const waiting = rowsOf("scheduled").find(
      (entry) => entry.scheduled_id === scheduled.scheduled_id,
    );
    expect(waiting).toMatchObject({
      status: "scheduled",
      source: "scheduled_reward",
      source_id: scheduled.scheduled_id,
      given_at: null,
      pay_at: scheduled.pay_at,
      amount: 100,
    });
  });

  it("pays now a pay_at up to 5 minutes past, and refuses one earlier or more than 90 days ahead", () => {
    vi.useFakeTimers();
    const now = Date.UTC(2026, 10, 1, 3, 0, 0);
    vi.setSystemTime(now);
    __resetMockAdminV2RewardsForTest();
    expect(
      results([row({ pay_at: offset(now - 4 * MINUTE) })]).results[0].outcome,
    ).toBe("paid");
    const early = give([row(), row({ pay_at: offset(now - 6 * MINUTE) })]);
    expect(early.status).toBe(400);
    expect(refusal(early).message).toBe(
      adminV2RewardRowMessage(1, "pay_at must be now or later."),
    );
    const far = give([row({ pay_at: offset(now + 91 * DAY) })]);
    expect(refusal(far).message).toBe(
      adminV2RewardRowMessage(0, "pay_at must be at most 90 days ahead."),
    );
  });

  it("refuses a later payout to a frozen wallet or an unknown member at once", () => {
    const later = offset(Date.now() + DAY);
    const answer = results([
      row({ user: NOK_FROZEN, pay_at: later }),
      row({ user: UNKNOWN, pay_at: later }),
    ]);
    expect(answer.results.map((result) => result.code)).toEqual([
      "wallet_frozen",
      "member_not_found",
    ]);
    expect(answer.counts.scheduled).toBe(0);
  });

  it("the worker pays a due payout within 5 minutes; later than that it is marked late", () => {
    vi.useFakeTimers();
    const now = Date.UTC(2026, 11, 1, 3, 0, 0);
    vi.setSystemTime(now);
    __resetMockAdminV2RewardsForTest();
    const [onTime, busy] = results([
      row({ pay_at: offset(now + 2 * MINUTE) }),
      row({ pay_at: offset(now + 2 * MINUTE), user: BUSY }),
    ]).results;
    vi.setSystemTime(now + 3 * MINUTE);
    const first = rowsOf("given").find(
      (entry) => entry.scheduled_id === onTime.scheduled_id,
    );
    expect(first).toMatchObject({
      status: "given",
      late: false,
      given_at: new Date(now + 3 * MINUTE).toISOString(),
    });
    // Looked at only 16 minutes after its time: the worker was off.
    const [delayed] = results([
      row({ pay_at: offset(now + 4 * MINUTE), user: TWIN_B }),
    ]).results;
    vi.setSystemTime(now + 20 * MINUTE);
    expect(
      rowsOf("given").find(
        (entry) => entry.scheduled_id === delayed.scheduled_id,
      ),
    ).toMatchObject({ late: true });
    expect(
      rowsOf("failed").find(
        (entry) => entry.scheduled_id === busy.scheduled_id,
      ),
    ).toMatchObject({ status: "failed", given_at: null });
  });

  it("the seeded stories cover every status the list shows", () => {
    const all = rowsOf("all");
    const byId = (id: string) => all.find((entry) => entry.scheduled_id === id);
    expect(byId(SEED_SCHEDULED)).toMatchObject({ status: "scheduled" });
    expect(byId(SEED_CANCELLED)).toMatchObject({
      status: "cancelled",
      cancelled_by: "krit.n",
      cancel_reason: "Wrong amount; sent again as 57.00.",
    });
    expect(byId(SEED_NOT_GIVEN)).toMatchObject({
      status: "not_given",
      not_given_code: "wallet_frozen",
      user_id: NOK_FROZEN,
    });
    expect(byId(SEED_FAILED)).toMatchObject({ status: "failed" });
    expect(byId(SEED_PAID)).toMatchObject({ status: "given", late: false });
    expect(all.some((entry) => entry.late === true)).toBe(true);
  });
});

describe("cancel a later payout", () => {
  it("cancels a waiting payout with a reason; it never pays", () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.now());
    __resetMockAdminV2RewardsForTest();
    const answer = cancel(SEED_SCHEDULED, "  Sent to the wrong member.  ");
    expect(answer.status).toBe(200);
    expect(answer.body).toMatchObject({
      status: "cancelled",
      scheduled_id: SEED_SCHEDULED,
      cancel_reason: "Sent to the wrong member.",
      cancelled_by: "Super Admin",
      cancelled_at: new Date(Date.now()).toISOString(),
    } satisfies Partial<AdminV2RewardHistoryRow>);
    vi.setSystemTime(Date.now() + 30 * DAY);
    expect(
      rowsOf("given").some((entry) => entry.scheduled_id === SEED_SCHEDULED),
    ).toBe(false);
    expect(refusal(cancel(SEED_SCHEDULED))).toMatchObject({
      statusCode: 409,
      code: "REWARD_NOT_SCHEDULED",
      message: ADMIN_V2_REWARD_NOT_SCHEDULED_MESSAGE,
    });
  });

  it("answers 409 for a payout that is paid, refused or failed", () => {
    expect(refusal(cancel(SEED_PAID))).toMatchObject({
      statusCode: 409,
      code: "REWARD_ALREADY_PAID",
      message: ADMIN_V2_REWARD_ALREADY_PAID_MESSAGE,
    });
    for (const id of [SEED_CANCELLED, SEED_NOT_GIVEN, SEED_FAILED]) {
      expect(refusal(cancel(id)), id).toMatchObject({
        statusCode: 409,
        code: "REWARD_NOT_SCHEDULED",
      });
    }
  });

  it("answers 400 for a bad id or reason and 404 for an unknown payout", () => {
    expect(refusal(cancel("not-an-id"))).toMatchObject({
      statusCode: 400,
      message: ADMIN_V2_REWARD_BAD_SCHEDULED_ID_MESSAGE,
    });
    for (const body of [
      { reason: "   " },
      { reason: "x".repeat(201) },
      { reason: 42 },
      {},
      undefined,
    ]) {
      const result = request(
        "POST",
        `admin/rewards/scheduled/${SEED_SCHEDULED}/cancel`,
        body,
      );
      expect(refusal(result), JSON.stringify(body)).toMatchObject({
        statusCode: 400,
        message: ADMIN_V2_REWARD_CANCEL_REASON_MESSAGE,
      });
    }
    expect(cancel(SEED_SCHEDULED, "x".repeat(200)).status).toBe(200);
    expect(refusal(cancel(UNKNOWN))).toMatchObject({
      statusCode: 404,
      message: ADMIN_V2_REWARD_SCHEDULED_NOT_FOUND_MESSAGE,
    });
  });
});

describe("refusals: nothing in the list is given", () => {
  it("names the first row that fails, in row order", () => {
    const cases: [unknown[], number, string][] = [
      [[row(), row({ amount: "1.005" })], 1, "amount"],
      [[row({ amount: 5 })], 0, "amount"],
      [[row({ user: "u1" })], 0, "user"],
      [[row({ currency: "EUR" })], 0, "currency"],
      [[row({ reason: "  " })], 0, "reason"],
      [[row({ reference: "r".repeat(201) })], 0, "reference"],
      [[row({ pay_at: "2026-11-01T10:00:00" })], 0, "pay_at"],
      [[row({ key: "has space" })], 0, "key"],
      [[row({ note: "extra" })], 0, "note"],
    ];
    for (const [rows, index, field] of cases) {
      const result = give(rows);
      expect(result.status, field).toBe(400);
      expect(refusal(result).message, field).toMatch(
        new RegExp(`^Row ${index + 1}: .*${field}`),
      );
      expect(refusal(result).code, field).toBeUndefined();
    }
  });

  it("a repeated key names both rows; a compensation uses the single give's words", () => {
    const first = row();
    expect(
      refusal(give([first, row(), { ...first, user: TWIN_A }])).message,
    ).toBe(adminV2RewardRowMessage(2, "key is already used by row 1."));
    expect(refusal(give([row({ reward_kind: "compensation" })])).message).toBe(
      adminV2RewardRowMessage(0, ADMIN_V2_REWARD_COMPENSATION_MESSAGE),
    );
  });

  it("refuses an empty list, more than 50 rows and an unknown body key", () => {
    expect(refusal(give([])).message).toBe(ADMIN_V2_REWARD_LIST_ROWS_MESSAGE);
    expect(refusal(give(Array.from({ length: 51 }, () => row()))).message).toBe(
      ADMIN_V2_REWARD_LIST_ROWS_MESSAGE,
    );
    expect(give(Array.from({ length: 50 }, () => row())).status).toBe(200);
    const extra = request("POST", "admin/rewards/give", {
      rows: [row()],
      dryRun: true,
    });
    expect(refusal(extra)).toMatchObject({
      statusCode: 400,
      message: "property dryRun should not exist",
    });
  });

  it("an invalid list writes nothing, even its valid rows", () => {
    const before = rowsOf("all").length;
    expect(give([row(), row({ amount: "10000.01" })]).status).toBe(400);
    expect(rowsOf("all")).toHaveLength(before);
  });

  it("with the list switch off answers 503 and writes nothing", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "reward-give:off");
    const before = rowsOf("all").length;
    expect(refusal(give([row()]))).toMatchObject({
      statusCode: 503,
      code: "REWARD_BATCH_DISABLED",
      message: ADMIN_V2_REWARD_LIST_OFF_MESSAGE,
    });
    expect(rowsOf("all")).toHaveLength(before);
  });

  it("with the schedule switch off, a later row stops the whole list; a list paying now still pays", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "reward-give:schedule-off");
    const before = rowsOf("all").length;
    expect(
      refusal(give([row(), row({ pay_at: offset(Date.now() + DAY) })])),
    ).toMatchObject({
      statusCode: 503,
      code: "REWARD_SCHEDULE_DISABLED",
      message: ADMIN_V2_REWARD_SCHEDULE_OFF_MESSAGE,
    });
    expect(rowsOf("all")).toHaveLength(before);
    expect(results([row()]).counts.paid).toBe(1);
    // Cancel only stops a payout, so it works with the switch off.
    expect(cancel(SEED_SCHEDULED).status).toBe(200);
  });
});

describe("roles, states and the history list", () => {
  it("gives and cancels for a Super Admin or the Accountant only", async () => {
    for (const role of ["admin", "editor", "viewer", "support"]) {
      expect(refusal(give([row()], role)), role).toMatchObject({
        statusCode: 403,
        message: ADMIN_V2_REWARD_FORBIDDEN_MESSAGE,
      });
    }
    expect(give([row()], "accountant").status).toBe(200);
    // Through the core: its classic write check must not refuse the Accountant first.
    const viaCore = await handleMockApiRequest({
      method: "POST",
      path: ["admin", "rewards", "give"],
      searchParams: new URLSearchParams(),
      body: { rows: [row()] },
      role: "accountant",
    });
    expect(viaCore.status).toBe(200);
    const cancelViaCore = await handleMockApiRequest({
      method: "POST",
      path: ["admin", "rewards", "scheduled", SEED_SCHEDULED, "cancel"],
      searchParams: new URLSearchParams(),
      body: { reason: "Duplicate." },
      role: "editor",
    });
    expect(refusal(cancelViaCore)).toMatchObject({
      statusCode: 403,
      message: ADMIN_V2_REWARD_FORBIDDEN_MESSAGE,
    });
  });

  it("the drawn error and refused states answer in the API's envelope", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "*:error");
    expect(give([row()]).status).toBe(500);
    expect(cancel(SEED_SCHEDULED).status).toBe(500);
    expect(history({ status: "all" }).status).toBe(500);
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "*:refused");
    expect(refusal(give([row()])).message).toBe(
      ADMIN_V2_REWARD_HQ_ONLY_MESSAGE,
    );
    expect(refusal(cancel(SEED_SCHEDULED)).message).toBe(
      ADMIN_V2_REWARD_HQ_ONLY_MESSAGE,
    );
    expect(refusal(history({ status: "all" })).statusCode).toBe(403);
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "rewards-history:empty");
    expect(history({ status: "all" }).body).toEqual({
      data: [],
      meta: { total: 0, page: 1, limit: 20, totalPages: 0 },
    });
  });

  it("filters by status, member and kind; the waiting list is soonest first", () => {
    expect(refusal(history({ status: "paid" }))).toMatchObject({
      statusCode: 400,
      message: ADMIN_V2_REWARD_STATUS_MESSAGE,
    });
    const waiting = rowsOf("scheduled");
    expect(waiting.length).toBeGreaterThan(1);
    const times = waiting.map((entry) => Date.parse(entry.pay_at!));
    expect([...times].sort((a, b) => a - b)).toEqual(times);
    for (const status of ["given", "cancelled", "not_given", "failed"]) {
      expect(
        rowsOf(status).every((entry) => entry.status === status),
        status,
      ).toBe(true);
    }
    expect(
      rowsOf("all", { user: TWIN_A }).every(
        (entry) => entry.user_id === TWIN_A,
      ),
    ).toBe(true);
    expect(
      rowsOf("all", { kind: "prize" }).every(
        (entry) => entry.reward_kind === "prize",
      ),
    ).toBe(true);
    const page = history({ status: "all", page: "2", limit: "3" });
    expect((page.body as AdminV2RewardHistoryResponse).meta).toMatchObject({
      page: 2,
      limit: 3,
      total: rowsOf("all").length,
    });
    // A viewer reads the list; a custom role is refused, as on the API.
    expect(history({ status: "all" }, "viewer").status).toBe(200);
    expect(history({ status: "all" }, "custom_role_x").status).toBe(403);
  });

  it("owns the list with or without status, but not the givers, the summary or the single give", () => {
    const route = (path: string, query: Record<string, string> = {}) =>
      tryMockAdminV2RewardsRequest({
        method: "GET",
        path: path.split("/"),
        searchParams: new URLSearchParams(query),
        body: undefined,
        role: "super_admin",
      });
    // Without status the API answers `given`, its default; so does the mock.
    expect(route("admin/rewards")?.body).toEqual(
      route("admin/rewards", { status: "given" })?.body,
    );
    expect(route("admin/rewards/givers")).toBeNull();
    expect(route("admin/rewards/summary")).toBeNull();
    expect(
      tryMockAdminV2RewardsRequest({
        method: "POST",
        path: ["withdraw", "create-conversion-reward"],
        searchParams: new URLSearchParams(),
        body: {},
        role: "super_admin",
      }),
    ).toBeNull();
  });

  it("its members agree with the member lookup mock, so a found member pays and a frozen one does not", async () => {
    for (const [id, frozen] of [
      [SOMCHAI, false],
      [NOK_FROZEN, true],
      [TWIN_A, false],
      [TWIN_B, false],
    ] as const) {
      const lookup = await handleMockApiRequest({
        method: "GET",
        path: ["admin", "members", "lookup"],
        searchParams: new URLSearchParams({ q: id }),
        body: undefined,
        role: "super_admin",
      });
      const member = (lookup.body as { member: { walletFrozen: boolean } })
        .member;
      expect(member.walletFrozen, id).toBe(frozen);
      const [result] = results([row({ user: id })]).results;
      expect(result.code ?? null, id).toBe(frozen ? "wallet_frozen" : null);
    }
  });

  it("a row naming the mock admin's own member account is not given as own_account, now or later, and keeps nothing", () => {
    const now = results([row({ user: OWN_MEMBER })]);
    expect(now.results[0]).toMatchObject({
      outcome: "not_given",
      code: "own_account",
      replayed: false,
    });
    const later = results([
      row({
        user: OWN_MEMBER,
        pay_at: new Date(Date.now() + DAY).toISOString(),
      }),
    ]);
    expect(later.results[0]).toMatchObject({
      outcome: "not_given",
      code: "own_account",
    });
    expect(later.counts).toEqual({ paid: 0, scheduled: 0, not_given: 1 });
    const mixed = results([row({ user: OWN_MEMBER }), row()]);
    expect(mixed.results.map((r: { outcome: string }) => r.outcome)).toEqual([
      "not_given",
      "paid",
    ]);
  });

  it("the actor header words are the single give's", () => {
    expect(ADMIN_V2_REWARD_ACTOR_MESSAGE).toBe(
      "The signed-in admin changed after this reward was reviewed. Review it again before submitting.",
    );
  });
});

/** Seeded: somchai.k's payout that came due 30 minutes before the mock loaded. */
const SEED_DUE = "665f0c0ffee0e00000000008";
/** Seeded: nok.p's payout, scheduled before the wallet was frozen, due in a day. */
const SEED_FROZEN_LATER = "665f0c0ffee0e00000000009";

const findIn = (status: string, scheduledId: string | undefined) =>
  rowsOf(status).find((entry) => entry.scheduled_id === scheduledId);

describe("the schedule switch off: a due payout waits and stays cancellable", () => {
  it("a payout that comes due while the switch is off stays scheduled, and its cancel answers 200", () => {
    vi.useFakeTimers();
    const now = Date.UTC(2026, 11, 1, 3, 0, 0);
    vi.setSystemTime(now);
    __resetMockAdminV2RewardsForTest();
    const [due] = results([row({ pay_at: offset(now + 10 * MINUTE) })]).results;
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "reward-give:schedule-off");
    vi.setSystemTime(now + 60 * MINUTE);
    const waiting = findIn("scheduled", due.scheduled_id);
    expect(waiting).toMatchObject({ status: "scheduled", given_at: null });
    expect(Date.parse(waiting?.pay_at ?? "")).toBeLessThan(Date.now());
    expect(findIn("given", due.scheduled_id)).toBeUndefined();
    const cancelled = cancel(due.scheduled_id ?? "");
    expect(cancelled.status).toBe(200);
    expect(cancelled.body).toMatchObject({ status: "cancelled" });
  });

  it("once the switch is back on, the waiting payout pays at the next request, marked late", () => {
    vi.useFakeTimers();
    const now = Date.UTC(2026, 11, 1, 3, 0, 0);
    vi.setSystemTime(now);
    __resetMockAdminV2RewardsForTest();
    const [due] = results([row({ pay_at: offset(now + 10 * MINUTE) })]).results;
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "*:schedule-off");
    vi.setSystemTime(now + 60 * MINUTE);
    expect(findIn("scheduled", due.scheduled_id)).toBeDefined();
    vi.unstubAllEnvs();
    vi.setSystemTime(now + 61 * MINUTE);
    expect(findIn("given", due.scheduled_id)).toMatchObject({
      status: "given",
      late: true,
      given_at: new Date(now + 61 * MINUTE).toISOString(),
    });
    expect(findIn("scheduled", due.scheduled_id)).toBeUndefined();
  });

  it("the seeded payout that came due before the mock loaded waits while the switch is off", () => {
    // One server switch: set on any of the module's keys, it stops the worker.
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "rewards-history:schedule-off");
    const seed = findIn("scheduled", SEED_DUE);
    expect(seed).toMatchObject({ status: "scheduled", user_id: SOMCHAI });
    expect(Date.parse(seed?.pay_at ?? "")).toBeLessThan(Date.now());
    expect(cancel(SEED_DUE).status).toBe(200);
  });

  it("with the switch on, that seeded payout pays late at the first request", () => {
    expect(findIn("given", SEED_DUE)).toMatchObject({ late: true });
  });
});

describe("decision A and the time rules, pinned", () => {
  it("a payout to a wallet frozen after it was scheduled is never paid at its time", () => {
    vi.useFakeTimers();
    const now = Date.UTC(2026, 11, 1, 3, 0, 0);
    vi.setSystemTime(now);
    __resetMockAdminV2RewardsForTest();
    expect(findIn("scheduled", SEED_FROZEN_LATER)).toMatchObject({
      user_id: NOK_FROZEN,
    });
    vi.setSystemTime(now + 2 * DAY);
    expect(findIn("not_given", SEED_FROZEN_LATER)).toMatchObject({
      not_given_code: "wallet_frozen",
      given_at: null,
    });
    expect(findIn("given", SEED_FROZEN_LATER)).toBeUndefined();
  });

  it("a key names the whole reward: any changed field is key_conflict, so THB then USD never replays", () => {
    const paidThb = row({ key: "thb-then-usd" });
    expect(results([paidThb]).results[0].outcome).toBe("paid");
    const [usd] = results([{ ...paidThb, currency: "USD" }]).results;
    expect([usd.outcome, usd.code]).toEqual(["not_given", "key_conflict"]);

    const base = row({
      key: "per-field",
      reference: "REF-1",
      pay_at: offset(Date.now() + DAY),
    });
    expect(results([base]).results[0].outcome).toBe("scheduled");
    const changes: Record<string, Record<string, unknown>> = {
      amount: { amount: "100.01" },
      currency: { currency: "USD" },
      reward_kind: { reward_kind: "prize" },
      reason: { reason: "Another campaign" },
      reference: { reference: "REF-2" },
      "no reference": { reference: undefined },
      pay_at: { pay_at: offset(Date.now() + 2 * DAY) },
      "no pay_at": { pay_at: undefined },
    };
    for (const [label, change] of Object.entries(changes)) {
      const [result] = results([{ ...base, ...change }]).results;
      expect([result.outcome, result.code], label).toEqual([
        "not_given",
        "key_conflict",
      ]);
    }
    // The same reward written another way: whole satang, a trimmed reason.
    const [same] = results([
      { ...base, amount: "100", reason: "  November campaign  " },
    ]).results;
    expect(same).toMatchObject({ outcome: "scheduled", replayed: true });
  });

  it("late means paid more than 5 minutes after pay_at: exactly 5 minutes is on time", () => {
    vi.useFakeTimers();
    const now = Date.UTC(2026, 11, 1, 3, 0, 0);
    vi.setSystemTime(now);
    __resetMockAdminV2RewardsForTest();
    const settleAt = now + 10 * MINUTE;
    const [edge, over] = results([
      row({ pay_at: new Date(settleAt - 5 * MINUTE).toISOString() }),
      row({ pay_at: new Date(settleAt - 5 * MINUTE - 1).toISOString() }),
    ]).results;
    vi.setSystemTime(settleAt);
    expect(findIn("given", edge.scheduled_id)).toMatchObject({ late: false });
    expect(findIn("given", over.scheduled_id)).toMatchObject({ late: true });
  });

  it("pays now a pay_at of exactly now or 1 second past; only a later one is scheduled", () => {
    vi.useFakeTimers();
    const now = Date.UTC(2026, 10, 1, 3, 0, 0);
    vi.setSystemTime(now);
    __resetMockAdminV2RewardsForTest();
    const answer = results([
      row({ pay_at: new Date(now).toISOString() }),
      row({ pay_at: new Date(now - 1000).toISOString() }),
      row({ pay_at: new Date(now + 1000).toISOString() }),
    ]);
    expect(answer.results.map((result) => result.outcome)).toEqual([
      "paid",
      "paid",
      "scheduled",
    ]);
  });

  it("a cancel settles a due payout first: once its time has come it is paid, so the cancel is 409", () => {
    vi.useFakeTimers();
    const now = Date.UTC(2026, 11, 1, 3, 0, 0);
    vi.setSystemTime(now);
    __resetMockAdminV2RewardsForTest();
    const [due] = results([row({ pay_at: offset(now + 2 * MINUTE) })]).results;
    vi.setSystemTime(now + 3 * MINUTE);
    expect(refusal(cancel(due.scheduled_id ?? ""))).toMatchObject({
      statusCode: 409,
      code: "REWARD_ALREADY_PAID",
    });
  });

  it("an upper-case member ID is the same member", () => {
    const [result] = results([row({ user: SOMCHAI.toUpperCase() })]).results;
    expect(result).toMatchObject({ user: SOMCHAI, outcome: "paid" });
  });

  it("ties: newest first breaks by id descending, the waiting list by id ascending", () => {
    vi.useFakeTimers();
    const now = Date.UTC(2026, 11, 1, 3, 0, 0);
    vi.setSystemTime(now);
    __resetMockAdminV2RewardsForTest();
    const paid = results([row(), row()]).results;
    const paidIds = paid.map((result) => result.record_id);
    expect(
      rowsOf("given")
        .map((entry) => entry.source_id)
        .filter((id) => paidIds.includes(id)),
    ).toEqual([paidIds[1], paidIds[0]]);
    const at = offset(now + DAY);
    const waiting = results([row({ pay_at: at }), row({ pay_at: at })]).results;
    const waitingIds = waiting.map((result) => result.scheduled_id);
    expect(
      rowsOf("scheduled")
        .map((entry) => entry.source_id)
        .filter((id) => waitingIds.includes(id)),
    ).toEqual(waitingIds);
    expect(
      rowsOf("all")
        .map((entry) => entry.source_id)
        .filter((id) => waitingIds.includes(id)),
    ).toEqual([waitingIds[1], waitingIds[0]]);
  });
});

describe("what a list sent again answers", () => {
  it("a later payout sent again answers its first answer, scheduled, even after it was cancelled", () => {
    const list = [row({ pay_at: offset(Date.now() + DAY) })];
    const [first] = results(list).results;
    expect(cancel(first.scheduled_id ?? "").status).toBe(200);
    const again = results(list);
    expect(again.results[0]).toMatchObject({
      outcome: "scheduled",
      scheduled_id: first.scheduled_id,
      replayed: true,
    });
    expect(again.counts.scheduled).toBe(1);
    // Its state now is on the list.
    expect(findIn("cancelled", first.scheduled_id)).toBeDefined();
  });

  it("a row that was not given is checked again in full, its pay_at window included", () => {
    vi.useFakeTimers();
    const now = Date.UTC(2026, 11, 1, 3, 0, 0);
    vi.setSystemTime(now);
    __resetMockAdminV2RewardsForTest();
    const list = [
      row(),
      row({ user: NOK_FROZEN, pay_at: offset(now + MINUTE) }),
    ];
    expect(results(list).results.map((result) => result.outcome)).toEqual([
      "paid",
      "not_given",
    ]);
    vi.setSystemTime(now + 10 * MINUTE);
    expect(refusal(give(list)).message).toBe(
      adminV2RewardRowMessage(1, "pay_at must be now or later."),
    );
  });
});

describe("money approval set to Accountant only (WITHDRAW_APPROVAL_ACCOUNTANT_ONLY=1)", () => {
  it("admits only a holder of withdraw:approve; a Super Admin gets the money-approval words", () => {
    vi.stubEnv(
      "NEXT_PUBLIC_ADMIN_V2_MOCK",
      "reward-give:accountant-only,reward-cancel:accountant-only",
    );
    for (const role of ["super_admin", "admin", "editor"]) {
      expect(refusal(give([row()], role)), role).toMatchObject({
        statusCode: 403,
        message: ADMIN_V2_REWARD_MONEY_APPROVAL_MESSAGE,
      });
    }
    expect(give([row()], "accountant").status).toBe(200);
    expect(refusal(cancel(SEED_SCHEDULED)).message).toBe(
      ADMIN_V2_REWARD_MONEY_APPROVAL_MESSAGE,
    );
    const byAccountant = request(
      "POST",
      `admin/rewards/scheduled/${SEED_SCHEDULED}/cancel`,
      { reason: "Duplicate." },
      {},
      "accountant",
    );
    expect(byAccountant.status).toBe(200);
    // The list is a read, not a money approval.
    expect(history({ status: "all" }, "viewer").status).toBe(200);
  });
});

/** Anonymized: a closed account (#5124's `isAccountClosed`). */
const GONE = "665f0c0ffee00000000000c1";
/** Scheduled for deletion: also a closed account. */
const LEAVING = "665f0c0ffee00000000000c2";
/** Seeded: leaving.b's payout, scheduled before the deletion was, due in a day. */
const SEED_CLOSED_LATER = "665f0c0ffee0e0000000000a";

describe("one member's total in one list (founder, 1 Nov 2026, (a) A)", () => {
  it("pays two rows that add up to exactly 10,000.00 THB, and refuses the whole list at 10,000.01", () => {
    const before = rowsOf("all").length;
    const over = give([
      row({ amount: "6000.00" }),
      row({ user: TWIN_A }),
      row({ amount: "4000.01" }),
    ]);
    expect(refusal(over)).toMatchObject({
      statusCode: 400,
      code: "REWARD_OVER_CAP",
      message: `Rows 1 and 3: member ${SOMCHAI} would get 10,000.01 THB in this list, over the 10,000.00 THB one member can get in one list. Nothing in the list was given.`,
    });
    expect(rowsOf("all")).toHaveLength(before);
    // A later payout counts toward the same total.
    const exact = results([
      row({ amount: "6000.00" }),
      row({ amount: "4000.00", pay_at: offset(Date.now() + DAY) }),
    ]);
    expect(exact.counts).toEqual({ paid: 1, scheduled: 1, not_given: 0 });
  });

  it("the USD equivalent: 300.00 in total passes, 300.01 is refused", () => {
    const usd = (amount: string) => row({ amount, currency: "USD" });
    expect(refusal(give([usd("150.00"), usd("150.01")]))).toMatchObject({
      statusCode: 400,
      code: "REWARD_OVER_CAP",
    });
    expect(results([usd("150.00"), usd("150.00")]).counts.paid).toBe(2);
  });

  it("counts every row of the list whatever its outcome, and each list on its own", () => {
    // A row that would not be given still counts: the check runs before any row.
    expect(
      refusal(
        give([
          row({ user: NOK_FROZEN, amount: "10000.00" }),
          row({ user: NOK_FROZEN, amount: "0.01" }),
        ]),
      ).code,
    ).toBe("REWARD_OVER_CAP");
    // The cap is per list: a second list may give the member another 10,000.00 THB.
    expect(results([row({ amount: "10000.00" })]).counts.paid).toBe(1);
    expect(results([row({ amount: "10000.00" })]).counts.paid).toBe(1);
  });
});

describe("a closed account is never paid (founder, 1 Nov 2026, (b) A)", () => {
  it("refuses a row paying now or later to an anonymized account or one scheduled for deletion, and keeps nothing", () => {
    const later = offset(Date.now() + DAY);
    const answer = results([
      row({ user: GONE }),
      row({ user: LEAVING }),
      row({ user: GONE, pay_at: later }),
      row({ user: LEAVING, pay_at: later }),
    ]);
    expect(
      answer.results.map(({ outcome, code, replayed }) => [
        outcome,
        code,
        replayed,
      ]),
    ).toEqual(Array(4).fill(["not_given", "account_closed", false]));
    expect(answer.counts).toEqual({ paid: 0, scheduled: 0, not_given: 4 });
    expect(rowsOf("all").some((entry) => entry.user_id === GONE)).toBe(false);
  });

  it("a payout scheduled before the account closed is refused at its time: not_given, account_closed", () => {
    vi.useFakeTimers();
    const now = Date.UTC(2026, 11, 1, 3, 0, 0);
    vi.setSystemTime(now);
    __resetMockAdminV2RewardsForTest();
    expect(findIn("scheduled", SEED_CLOSED_LATER)).toMatchObject({
      user_id: LEAVING,
      status: "scheduled",
    });
    vi.setSystemTime(now + 2 * DAY);
    expect(findIn("not_given", SEED_CLOSED_LATER)).toMatchObject({
      not_given_code: "account_closed",
      given_at: null,
    });
    expect(findIn("given", SEED_CLOSED_LATER)).toBeUndefined();
    // Final, so a cancel now answers 409, as for any refused payout.
    expect(refusal(cancel(SEED_CLOSED_LATER))).toMatchObject({
      statusCode: 409,
      code: "REWARD_NOT_SCHEDULED",
    });
  });

  it("before its time that payout can still be cancelled", () => {
    expect(cancel(SEED_CLOSED_LATER).status).toBe(200);
  });
});

/** Merged into somchai.k (#4336): only `merged_into_user_id` is set. */
const MERGED = "665f0c0ffee00000000000c3";
/** Scheduled for deletion and wallet frozen: closed wins, as #5124 checks it. */
const CLOSED_FROZEN = "665f0c0ffee00000000000c4";
/** Seeded: merged.m's payout, scheduled before the merge, due in a day. */
const SEED_MERGED_LATER = "665f0c0ffee0e0000000000b";
/** Seeded: closed.frozen's payout, due in a day. */
const SEED_CLOSED_FROZEN_LATER = "665f0c0ffee0e0000000000c";
/** Seeded: twin.b's payout whose key the single give spent first, due in a day. */
const SEED_KEY_SPENT = "665f0c0ffee0e0000000000d";
const SEED_PAID_LATE = "665f0c0ffee0e00000000007";

describe("a member merged into another account is closed (round-2 review M1)", () => {
  it("refuses a row paying now or later to a merged account: account_closed, nothing kept", () => {
    const answer = results([
      row({ user: MERGED }),
      row({ user: MERGED, pay_at: offset(Date.now() + DAY) }),
    ]);
    expect(answer.results.map((result) => result.code)).toEqual([
      "account_closed",
      "account_closed",
    ]);
    expect(answer.counts).toEqual({ paid: 0, scheduled: 0, not_given: 2 });
  });

  it("a payout scheduled before the merge is refused at its time: not_given, account_closed", () => {
    vi.useFakeTimers();
    const now = Date.UTC(2026, 11, 1, 3, 0, 0);
    vi.setSystemTime(now);
    __resetMockAdminV2RewardsForTest();
    expect(findIn("scheduled", SEED_MERGED_LATER)).toMatchObject({
      user_id: MERGED,
    });
    vi.setSystemTime(now + 2 * DAY);
    expect(findIn("not_given", SEED_MERGED_LATER)).toMatchObject({
      not_given_code: "account_closed",
      given_at: null,
    });
    expect(findIn("given", SEED_MERGED_LATER)).toBeUndefined();
  });
});

describe("a closed account with a frozen wallet is account_closed, as #5124 checks closed first", () => {
  it("now and at its time", () => {
    vi.useFakeTimers();
    const now = Date.UTC(2026, 11, 1, 3, 0, 0);
    vi.setSystemTime(now);
    __resetMockAdminV2RewardsForTest();
    const [paidNow, later] = results([
      row({ user: CLOSED_FROZEN }),
      row({ user: CLOSED_FROZEN, pay_at: offset(now + DAY) }),
    ]).results;
    expect([paidNow.code, later.code]).toEqual([
      "account_closed",
      "account_closed",
    ]);
    vi.setSystemTime(now + 2 * DAY);
    expect(findIn("not_given", SEED_CLOSED_FROZEN_LATER)).toMatchObject({
      not_given_code: "account_closed",
    });
  });
});

/** The member lookup's disabled member (mockAdminV2Shared.ts): no username, cannot sign in. */
const DISABLED = "665f0c0ffee00000000000a3";

describe("a disabled account is never paid (#5376, founder 3 Nov 2026)", () => {
  it("refuses a row paying now or later to the lookup's disabled member: account_disabled, nothing kept, the other rows still pay", () => {
    const answer = results([
      row(),
      row({ user: DISABLED }),
      row({ user: DISABLED, pay_at: offset(Date.now() + DAY) }),
    ]);
    expect(
      answer.results.map(({ outcome, code, replayed }) => [
        outcome,
        code,
        replayed,
      ]),
    ).toEqual([
      ["paid", undefined, false],
      ["not_given", "account_disabled", false],
      ["not_given", "account_disabled", false],
    ]);
    expect(answer.counts).toEqual({ paid: 1, scheduled: 0, not_given: 2 });
    expect(rowsOf("all").some((entry) => entry.user_id === DISABLED)).toBe(
      false,
    );
  });

  it("an anonymized account, also disabled, is still account_closed: closed is checked first", () => {
    expect(results([row({ user: GONE })]).results[0].code).toBe(
      "account_closed",
    );
  });
});

describe("a payout whose key another reward record already holds (round-2 review L6)", () => {
  it("is not given at its time, key_conflict, and writes no record", () => {
    vi.useFakeTimers();
    const now = Date.UTC(2026, 11, 1, 3, 0, 0);
    vi.setSystemTime(now);
    __resetMockAdminV2RewardsForTest();
    expect(findIn("scheduled", SEED_KEY_SPENT)).toMatchObject({
      user_id: TWIN_B,
    });
    const twinBGiven = () =>
      rowsOf("given").filter((entry) => entry.user_id === TWIN_B).length;
    const before = twinBGiven();
    vi.setSystemTime(now + 2 * DAY);
    expect(findIn("not_given", SEED_KEY_SPENT)).toMatchObject({
      not_given_code: "key_conflict",
      given_at: null,
    });
    expect(twinBGiven()).toBe(before);
  });
});

describe("small rules, pinned (round-2 review L7)", () => {
  it("a cancel reads the payout id with its case ignored", () => {
    const answer = cancel(SEED_SCHEDULED.toUpperCase());
    expect(answer.status).toBe(200);
    expect(answer.body).toMatchObject({
      status: "cancelled",
      scheduled_id: SEED_SCHEDULED,
    });
  });

  it("the seeded payouts are paid on time (late false) and late (late true)", () => {
    expect(findIn("given", SEED_PAID)).toMatchObject({ late: false });
    expect(findIn("given", SEED_PAID_LATE)).toMatchObject({ late: true });
  });
});
