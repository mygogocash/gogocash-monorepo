// @vitest-environment happy-dom
/**
 * The durable list command (#4373 slice 2a): one key per reward, saved
 * before the request leaves and kept until the server proves that reward's
 * outcome; the per-row release table; whole-list refusals keeping every key.
 * #5421: Pay now instead, and a retried reward not given that may have paid.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  ADMIN_V2_REWARD_PAY_AT_GRACE_MS,
  adminV2RewardPayAtWindowProblem,
  adminV2RewardRowMessage,
} from "@gogocash/contracts";
import type { AdminV2RewardGiveRow } from "@gogocash/contracts";

import {
  canPayRewardListRowNow,
  closeRewardList,
  isRewardListRowDone,
  isRewardListRowHeld,
  isRewardListRowKeptEarlier,
  isRewardListRowUnresolved,
  payRewardListRowNow,
  readRewardListCommand,
  removeRewardListRow,
  rewardListFingerprint,
  rewardListPastRowId,
  sendRewardList,
  type RewardListCommand,
  type RewardListDraft,
  type RewardListIntent,
  type RewardListRow,
} from "./rewardListCommand";

const OWNER = "admin-1";
const LIST_KEY = "gogocash.admin.rewardList.v1";
const SINGLE_KEY = "gogocash.admin.pendingRewardGrant.v1";
const MEMBER_A = "665f0c0ffee00000000000a1";
const MEMBER_B = "665f0c0ffee00000000000a4";
const MEMBER_C = "665f0c0ffee00000000000a7";
const CHANGED =
  "This list changed in another tab. Check it below, then press Give again.";
/**
 * #5421 review round 2, M1: a reward that may have paid is looked for in
 * Given rewards, where a key that holds nothing shows nothing, yet that key
 * still pays once sent: so it is never given again by hand.
 */
const MAY_HAVE_PAID =
  "This reward may have been given by an earlier send, so it cannot be removed. Send it again with the same key. To see whether it was given, look for it in Given rewards under More filters, with Status set to All statuses. If it is not there, it has not been given yet, but the key this browser keeps can still pay it. Unless it shows Cancelled, Not given or Failed there, do not give it again by hand.";
const STILL_UNRESOLVED =
  "Every reward in this list may have been given by an earlier send, so none can be cleared. Send each again with the same key. To see whether one was given, look for it in Given rewards under More filters, with Status set to All statuses. If one is not there, it has not been given yet, but the key this browser keeps can still pay it. Unless one shows Cancelled, Not given or Failed there, do not give it again by hand.";
/** #5421 review round 2, L1: held while paying later is off, or while this page cannot tell. */
const HELD_ONLY =
  "Every reward left in this list pays later and is held back until this page reads that paying later is on, so nothing was sent. Each keeps its key.";
const NOT_PAYABLE =
  "Pay now instead is only for a later reward sent with no clear answer whose paid time passed more than 5 minutes ago. Nothing was sent.";
/**
 * #5532 round 2 (its fresh review, M2): where Given rewards shows a reward an
 * earlier send may have given, and the guard.
 */
const CHECK_IT =
  "To see whether an earlier send gave it, look for it in Given rewards under More filters, with Status set to All statuses. If it is not there, it has not been given yet, but the key this browser keeps can still pay it. Unless it shows Cancelled, Not given or Failed there, do not give it again by hand.";
const CHECK_EACH =
  "To see whether an earlier send gave one, look for it in Given rewards under More filters, with Status set to All statuses. If one is not there, it has not been given yet, but the key this browser keeps can still pay it. Unless one shows Cancelled, Not given or Failed there, do not give it again by hand.";
/** NOT_PAYABLE for a reward an earlier send may have given: it stays on its key. */
const NOT_PAYABLE_KEPT = `${NOT_PAYABLE} The reward stays on its key. ${CHECK_IT}`;
const NOT_VERIFIED =
  "The saved reward list could not be verified. Reconcile it before giving another reward.";
/** A later reward's paid time: 20 Nov 2026, 10:00 in Bangkok, 03:00 UTC. */
const LATER = "2026-11-20T10:00:00+07:00";
const LATER_MS = Date.parse("2026-11-20T03:00:00.000Z");
/** The browser's clock 5 minutes and 1 ms after that time: Pay now may send it. */
const PAST_DUE = LATER_MS + 5 * 60_000 + 1;
/** What Pay now sends for member A's later reward: its key, and no pay_at. */
const PAID_NOW_ROW = {
  key: "admin-reward:k1",
  user: MEMBER_A,
  reward_kind: "giveaway",
  reason: "Quiz winner",
  amount: "30",
  currency: "THB",
};

type MemoryStorage = ReturnType<typeof memoryStorage>;
type ListRequest = (rows: AdminV2RewardGiveRow[]) => Promise<unknown>;

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    removeItem: (key: string) => {
      data.delete(key);
    },
  };
}

function intent(
  user: string,
  overrides: Partial<RewardListIntent> = {},
): RewardListIntent {
  return {
    user,
    reward_kind: "giveaway",
    reason: "Quiz winner",
    reference: "",
    amount: "30",
    currency: "THB",
    pay_at: null,
    ...overrides,
  };
}

function draft(
  id: string,
  user: string,
  overrides: Partial<RewardListIntent> = {},
): RewardListDraft {
  return { id, intent: intent(user, overrides) };
}

/** Keys admin-reward:k1, admin-reward:k2, ... in the order they are asked for. */
function keys(): () => string {
  let count = 0;
  return () => {
    count += 1;
    return `admin-reward:k${count}`;
  };
}

/** The proven answer: every row paid, unless a member's row says otherwise. */
function answer(
  rows: AdminV2RewardGiveRow[],
  outcomes: Record<string, Record<string, unknown>> = {},
) {
  const results = rows.map((row, index) => ({
    key: row.key,
    user: row.user,
    outcome: "paid",
    record_id: `rec-${index + 1}`,
    replayed: false,
    ...outcomes[row.user],
  }));
  return {
    results,
    counts: {
      paid: results.filter((result) => result.outcome === "paid").length,
      scheduled: results.filter((result) => result.outcome === "scheduled")
        .length,
      not_given: results.filter((result) => result.outcome === "not_given")
        .length,
    },
  };
}

/** A refusal of the whole list as the axios client rejects it. */
function refused(status: number, code?: string) {
  return {
    status,
    data: {
      statusCode: status,
      message: "Refused.",
      ...(code ? { code } : {}),
    },
  };
}

function sentRows(
  request: { mock: { calls: unknown[][] } },
  call = 0,
): AdminV2RewardGiveRow[] {
  return (request.mock.calls[call]?.[0] ?? []) as AdminV2RewardGiveRow[];
}

function saved(storage: MemoryStorage) {
  return readRewardListCommand(storage);
}

function send(
  storage: MemoryStorage,
  drafts: RewardListDraft[],
  request: ListRequest,
  createKey: () => string = keys(),
) {
  return sendRewardList({
    storage,
    ownerId: OWNER,
    shown: rewardListFingerprint(readRewardListCommand(storage)),
    drafts,
    request,
    createKey,
  });
}

const lost: ListRequest = () =>
  Promise.reject(new Error("Couldn't reach the server."));

/** Member A's later reward sent with no answer: its key k1 may have been kept. */
async function stuckLater(storage: MemoryStorage, createKey = keys()) {
  await send(
    storage,
    [draft("r1", MEMBER_A, { pay_at: LATER })],
    lost,
    createKey,
  );
  return createKey;
}

/** Pay now instead, pressed on the list this page shows. */
function payNow(
  storage: MemoryStorage,
  rowId: string,
  request: ListRequest,
  nowMs = PAST_DUE,
) {
  return payRewardListRowNow({
    storage,
    ownerId: OWNER,
    shown: rewardListFingerprint(readRewardListCommand(storage)),
    rowId,
    nowMs,
    request,
  });
}

/** Member A's reward retried: its first send lost, then answered not given with `code`. */
async function retriedNotGiven(
  storage: MemoryStorage,
  code: string,
  createKey = keys(),
) {
  await send(storage, [draft("r1", MEMBER_A)], lost, createKey);
  await send(
    storage,
    [],
    async (rows) =>
      answer(rows, { [MEMBER_A]: { outcome: "not_given", code } }),
    createKey,
  );
  return createKey;
}

/** A saved list of one reward to member A, as raw text, with the fields given. */
function oneRowList(fields: Record<string, unknown>): string {
  return JSON.stringify({
    version: 1,
    ownerId: OWNER,
    rows: [
      {
        id: "r1",
        intent: intent(MEMBER_A, { pay_at: LATER }),
        key: "admin-reward:k1",
        sent: true,
        answer: null,
        ...fields,
      },
    ],
  });
}

/** Every not-given code: [code] */
const NOT_GIVEN_CODES: ReadonlyArray<[string]> = [
  ["wallet_frozen"],
  ["member_not_found"],
  ["account_closed"],
  ["key_conflict"],
  ["own_account"],
  ["failed"],
];

const PRE_WRITE: ReadonlyArray<[string, unknown]> = [
  ["400 REWARD_OVER_CAP", refused(400, "REWARD_OVER_CAP")],
  ["401", refused(401)],
  ["403", refused(403)],
  [
    "409 ADMIN_ACTOR_PRECONDITION_FAILED",
    refused(409, "ADMIN_ACTOR_PRECONDITION_FAILED"),
  ],
  ["503 REWARD_BATCH_DISABLED", refused(503, "REWARD_BATCH_DISABLED")],
  ["503 REWARD_SCHEDULE_DISABLED", refused(503, "REWARD_SCHEDULE_DISABLED")],
];

const MAY_HAVE_WRITTEN: ReadonlyArray<[string, unknown]> = [
  ["no answer", new Error("Couldn't reach the server.")],
  ["500", refused(500)],
  ["502", refused(502)],
  ["503 with no code", refused(503)],
  ["504", refused(504)],
];

/** [code, a first send releases the key, a retry releases the key] */
const TABLE: ReadonlyArray<[string, boolean, boolean]> = [
  ["wallet_frozen", true, false],
  ["member_not_found", true, false],
  ["account_closed", true, false],
  ["key_conflict", true, false],
  // #5862 review round 1, L-3: the admin's own member account.
  ["own_account", true, false],
  ["failed", false, false],
];

const UNPROVEN: ReadonlyArray<
  [string, (rows: AdminV2RewardGiveRow[]) => unknown]
> = [
  [
    "a result for another key",
    (rows) => answer(rows, { [MEMBER_A]: { key: "admin-reward:other" } }),
  ],
  [
    "a missing result",
    (rows) => ({
      results: answer(rows).results.slice(1),
      counts: { paid: 1, scheduled: 0, not_given: 0 },
    }),
  ],
  [
    "counts that do not add up",
    (rows) => ({
      ...answer(rows),
      counts: { paid: 1, scheduled: 0, not_given: 0 },
    }),
  ],
  [
    "scheduled for a row that sent no pay_at",
    (rows) =>
      answer(rows, {
        [MEMBER_A]: {
          outcome: "scheduled",
          scheduled_id: "sch-1",
          pay_at: "2026-11-04T03:00:00.000Z",
        },
      }),
  ],
  [
    "a not given row marked replayed",
    (rows) =>
      answer(rows, {
        [MEMBER_A]: {
          outcome: "not_given",
          code: "wallet_frozen",
          replayed: true,
        },
      }),
  ],
  [
    "an unknown code",
    (rows) =>
      answer(rows, {
        [MEMBER_A]: { outcome: "not_given", code: "wallet_gone" },
      }),
  ],
  ["no results at all", () => ({ ok: true })],
];

const BAD_SAVES: ReadonlyArray<[string, string]> = [
  ["not JSON", "{"],
  ["another version", JSON.stringify({ version: 2, ownerId: OWNER, rows: [] })],
  [
    "a key that is not a key",
    JSON.stringify({
      version: 1,
      ownerId: OWNER,
      rows: [
        {
          id: "r1",
          intent: intent(MEMBER_A),
          key: "bad key",
          sent: true,
          answer: null,
        },
      ],
    }),
  ],
  [
    "a paid time that is not the contract's form",
    JSON.stringify({
      version: 1,
      ownerId: OWNER,
      rows: [
        {
          id: "r1",
          intent: intent(MEMBER_A, { pay_at: "2026-11-20 10:00" }),
          key: "admin-reward:k1",
          sent: true,
          answer: null,
        },
      ],
    }),
  ],
  [
    "a row marked sent with no key",
    JSON.stringify({
      version: 1,
      ownerId: OWNER,
      rows: [
        {
          id: "r1",
          intent: intent(MEMBER_A),
          key: null,
          sent: true,
          answer: null,
        },
      ],
    }),
  ],
  // #5421: the pay-now mark reads back exactly, or the list is refused.
  ["a pay-now mark that is not true or false", oneRowList({ payNow: "yes" })],
  [
    "a pay-now mark on a reward that pays now",
    oneRowList({ intent: intent(MEMBER_A), payNow: true }),
  ],
  [
    "a pay-now mark on a reward never sent",
    oneRowList({ sent: false, payNow: true }),
  ],
  [
    "a pay-now mark with a scheduled answer",
    oneRowList({
      payNow: true,
      answer: {
        outcome: "scheduled",
        scheduled_id: "sch-1",
        pay_at: "2026-11-20T03:00:00.000Z",
        replayed: false,
      },
    }),
  ],
];

describe("rewardListCommand (#4373 slice 2a)", () => {
  beforeEach(() => {
    Object.defineProperty(window.navigator, "locks", {
      configurable: true,
      value: {
        request: (
          _name: string,
          _options: unknown,
          task: () => Promise<unknown>,
        ) => task(),
      },
    });
  });

  it("saves each reward's own key, marked as possibly sent, before the request leaves; a proven answer marks each row done", async () => {
    const storage = memoryStorage();
    const seen: { list: RewardListCommand | null } = { list: null };
    const result = await send(
      storage,
      [draft("r1", MEMBER_A), draft("r2", MEMBER_B)],
      async (rows) => {
        seen.list = saved(storage);
        return answer(rows);
      },
    );
    expect(
      seen.list?.rows.map((row) => [row.key, row.sent, row.answer]),
    ).toEqual([
      ["admin-reward:k1", true, null],
      ["admin-reward:k2", true, null],
    ]);
    expect(result.kind).toBe("answered");
    expect(saved(storage)?.rows.map((row) => row.answer)).toEqual([
      { outcome: "paid", record_id: "rec-1", replayed: false },
      { outcome: "paid", record_id: "rec-2", replayed: false },
    ]);
  });

  it("sends no pay_at for a reward that pays now, and a reference only when one was typed", async () => {
    const storage = memoryStorage();
    const request = vi.fn(async (rows: AdminV2RewardGiveRow[]) => answer(rows));
    await send(
      storage,
      [
        draft("r1", MEMBER_A),
        draft("r2", MEMBER_B, { reference: "Campaign LINE-1014" }),
      ],
      request,
    );
    const rows = sentRows(request);
    expect("pay_at" in (rows[0] ?? {})).toBe(false);
    expect("reference" in (rows[0] ?? {})).toBe(false);
    expect(rows[1]).toEqual({
      key: "admin-reward:k2",
      user: MEMBER_B,
      reward_kind: "giveaway",
      reason: "Quiz winner",
      reference: "Campaign LINE-1014",
      amount: "30",
      currency: "THB",
    });
  });

  it("keeps every key after a lost answer and sends the same keys again, as retries", async () => {
    const storage = memoryStorage();
    const createKey = keys();
    const first = await send(
      storage,
      [draft("r1", MEMBER_A), draft("r2", MEMBER_B)],
      lost,
      createKey,
    );
    expect(first.kind).toBe("unsure");
    expect(saved(storage)?.rows.map((row) => [row.key, row.sent])).toEqual([
      ["admin-reward:k1", true],
      ["admin-reward:k2", true],
    ]);
    const request = vi.fn(async (rows: AdminV2RewardGiveRow[]) => answer(rows));
    await send(storage, [], request, createKey);
    expect(sentRows(request).map((row) => row.key)).toEqual([
      "admin-reward:k1",
      "admin-reward:k2",
    ]);
  });

  it.each(PRE_WRITE)(
    "a first send refused %s keeps every key, still a first send",
    async (_name, error) => {
      const storage = memoryStorage();
      const result = await send(
        storage,
        [draft("r1", MEMBER_A), draft("r2", MEMBER_B)],
        () => Promise.reject(error),
      );
      expect(result.kind).toBe("refused");
      expect(saved(storage)?.rows.map((row) => [row.key, row.sent])).toEqual([
        ["admin-reward:k1", false],
        ["admin-reward:k2", false],
      ]);
    },
  );

  it.each(MAY_HAVE_WRITTEN)(
    "a send answered with %s keeps every key, marked as possibly sent",
    async (_name, error) => {
      const storage = memoryStorage();
      const result = await send(
        storage,
        [draft("r1", MEMBER_A), draft("r2", MEMBER_B)],
        () => Promise.reject(error),
      );
      expect(result.kind).toBe("unsure");
      expect(saved(storage)?.rows.map((row) => [row.key, row.sent])).toEqual([
        ["admin-reward:k1", true],
        ["admin-reward:k2", true],
      ]);
    },
  );

  it("nothing is sent when this browser cannot save the keys", async () => {
    const storage = memoryStorage();
    const full = {
      ...storage,
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    };
    const request = vi.fn(async (rows: AdminV2RewardGiveRow[]) => answer(rows));
    expect(await send(full, [draft("r1", MEMBER_A)], request)).toEqual({
      kind: "blocked",
      words:
        "This browser could not save the list's keys, so nothing was sent.",
    });
    expect(request).not.toHaveBeenCalled();
  });

  it("a retry refused before any row is written keeps every key, still a retry", async () => {
    const storage = memoryStorage();
    const createKey = keys();
    await send(storage, [draft("r1", MEMBER_A)], lost, createKey);
    const result = await send(
      storage,
      [],
      () => Promise.reject(refused(409, "ADMIN_ACTOR_PRECONDITION_FAILED")),
      createKey,
    );
    expect(result.kind).toBe("refused");
    expect(saved(storage)?.rows.map((row) => [row.key, row.sent])).toEqual([
      ["admin-reward:k1", true],
    ]);
  });

  it.each(TABLE)(
    "not_given %s: a first send releases the key: %s; a retry releases it: %s",
    async (code, first, retry) => {
      const notGiven = { [MEMBER_A]: { outcome: "not_given", code } };
      const fresh = memoryStorage();
      // One key maker for the whole branch: a released row's next key is k2.
      const freshKeys = keys();
      await send(
        fresh,
        [draft("r1", MEMBER_A)],
        async (rows) => answer(rows, notGiven),
        freshKeys,
      );
      expect(saved(fresh)?.rows[0]).toMatchObject(
        first
          ? { key: null, sent: false }
          : { key: "admin-reward:k1", sent: false },
      );
      const freshNext = vi.fn(async (rows: AdminV2RewardGiveRow[]) =>
        answer(rows),
      );
      await send(fresh, [], freshNext, freshKeys);
      expect(sentRows(freshNext)[0]?.key).toBe(
        first ? "admin-reward:k2" : "admin-reward:k1",
      );
      const again = memoryStorage();
      const createKey = keys();
      await send(again, [draft("r1", MEMBER_A)], lost, createKey);
      await send(again, [], async (rows) => answer(rows, notGiven), createKey);
      expect(saved(again)?.rows[0]).toMatchObject(
        retry
          ? { key: null, sent: false }
          : { key: "admin-reward:k1", sent: true },
      );
      expect(saved(again)?.rows[0]?.answer).toEqual({
        outcome: "not_given",
        code,
      });
      // The next Give sends a kept row under its old key (round 2, LOW-1).
      const next = vi.fn(async (rows: AdminV2RewardGiveRow[]) => answer(rows));
      await send(again, [], next, createKey);
      expect(sentRows(next)[0]?.key).toBe(
        retry ? "admin-reward:k2" : "admin-reward:k1",
      );
    },
  );

  it("a replayed reward is done, and a later send never sends a done reward again", async () => {
    const storage = memoryStorage();
    const createKey = keys();
    await send(
      storage,
      [draft("r1", MEMBER_A), draft("r2", MEMBER_B)],
      async (rows) =>
        answer(rows, {
          [MEMBER_A]: { replayed: true },
          [MEMBER_B]: { outcome: "not_given", code: "wallet_frozen" },
        }),
      createKey,
    );
    expect(saved(storage)?.rows[0]?.answer).toEqual({
      outcome: "paid",
      record_id: "rec-1",
      replayed: true,
    });
    const request = vi.fn(async (rows: AdminV2RewardGiveRow[]) => answer(rows));
    await send(storage, [], request, createKey);
    expect(sentRows(request).map((row) => [row.user, row.key])).toEqual([
      [MEMBER_B, "admin-reward:k3"],
    ]);
  });

  it.each(UNPROVEN)(
    "an answer with %s proves nothing: every key stays, marked as possibly sent",
    async (_name, build) => {
      const storage = memoryStorage();
      const result = await send(
        storage,
        [draft("r1", MEMBER_A), draft("r2", MEMBER_B)],
        async (rows) => build(rows),
      );
      expect(result.kind).toBe("unsure");
      expect(
        saved(storage)?.rows.map((row) => [row.key, row.sent, row.answer]),
      ).toEqual([
        ["admin-reward:k1", true, null],
        ["admin-reward:k2", true, null],
      ]);
    },
  );

  it("waits, sending nothing, for a single reward with no clear answer, another admin's list, or a list that changed in another tab", async () => {
    const request = vi.fn(async (rows: AdminV2RewardGiveRow[]) => answer(rows));
    const single = memoryStorage();
    single.setItem(
      SINGLE_KEY,
      JSON.stringify({
        ownerId: OWNER,
        intent: "{}",
        key: "admin-reward:single",
        status: "pending",
      }),
    );
    expect(await send(single, [draft("r1", MEMBER_A)], request)).toEqual({
      kind: "blocked",
      words:
        "A reward sent from this browser has no clear answer yet. Retry that exact reward before giving a list.",
    });
    const otherSingle = memoryStorage();
    otherSingle.setItem(
      SINGLE_KEY,
      JSON.stringify({
        ownerId: "admin-2",
        intent: "{}",
        key: "admin-reward:single",
        status: "pending",
      }),
    );
    expect(await send(otherSingle, [draft("r1", MEMBER_A)], request)).toEqual({
      kind: "blocked",
      words:
        "Another admin has a saved reward command in this browser. Reconcile it under that account first.",
    });
    const other = memoryStorage();
    await sendRewardList({
      storage: other,
      ownerId: "admin-2",
      shown: "",
      drafts: [draft("r9", MEMBER_B)],
      request: lost,
      createKey: keys(),
    });
    expect(await send(other, [draft("r1", MEMBER_A)], request)).toEqual({
      kind: "blocked",
      words:
        "Another admin has a saved reward list in this browser. Reconcile it under that account first.",
    });
    const changed = memoryStorage();
    await send(changed, [draft("r1", MEMBER_A)], lost);
    expect(
      await sendRewardList({
        storage: changed,
        ownerId: OWNER,
        shown: "",
        drafts: [draft("r2", MEMBER_B)],
        request,
        createKey: keys(),
      }),
    ).toEqual({ kind: "blocked", words: CHANGED });
    expect(request).not.toHaveBeenCalled();
  });

  it("runs the contract's own check before anything is saved or sent", async () => {
    const storage = memoryStorage();
    const request = vi.fn(async (rows: AdminV2RewardGiveRow[]) => answer(rows));
    expect(
      await send(
        storage,
        [draft("r1", MEMBER_A, { amount: "10000.01" })],
        request,
      ),
    ).toEqual({
      kind: "blocked",
      words:
        "Row 1: amount must be at most 10,000.00 THB per reward. Nothing in the list was given.",
    });
    expect(storage.getItem(LIST_KEY)).toBeNull();
    expect(request).not.toHaveBeenCalled();
  });

  it("removes a reward never sent or answered not given; never one that may have paid, or one that was given", async () => {
    const storage = memoryStorage();
    await send(
      storage,
      [draft("r1", MEMBER_A), draft("r2", MEMBER_B)],
      async (rows) =>
        answer(rows, {
          [MEMBER_B]: { outcome: "not_given", code: "wallet_frozen" },
        }),
    );
    const remove = (rowId: string) =>
      removeRewardListRow({
        storage,
        ownerId: OWNER,
        shown: rewardListFingerprint(saved(storage)),
        rowId,
      });
    expect(await remove("r1")).toEqual({
      kind: "blocked",
      words: "A given reward stays in the list until you start a new list.",
    });
    expect((await remove("r2")).kind).toBe("saved");
    const unclear = memoryStorage();
    await send(unclear, [draft("r3", MEMBER_A)], lost);
    expect(
      await removeRewardListRow({
        storage: unclear,
        ownerId: OWNER,
        shown: rewardListFingerprint(saved(unclear)),
        rowId: "r3",
      }),
    ).toEqual({ kind: "blocked", words: MAY_HAVE_PAID });
    expect(saved(unclear)?.rows.map((row) => row.key)).toEqual([
      "admin-reward:k1",
    ]);
  });

  it("closes a list only once every reward has an answer that proves it was given or never kept", async () => {
    const storage = memoryStorage();
    const createKey = keys();
    await send(storage, [draft("r1", MEMBER_A)], lost, createKey);
    const close = () =>
      closeRewardList({
        storage,
        ownerId: OWNER,
        shown: rewardListFingerprint(saved(storage)),
      });
    expect(await close()).toEqual({ kind: "blocked", words: STILL_UNRESOLVED });
    // #5421 (decision 2): a retry answered not given may still have paid, so
    // only a proven given answer closes this list.
    await send(storage, [], async (rows) => answer(rows), createKey);
    expect(await close()).toEqual({ kind: "saved", command: null });
    expect(storage.getItem(LIST_KEY)).toBeNull();
  });

  it("a list whose every reward was given gives way to the next list", async () => {
    const storage = memoryStorage();
    const createKey = keys();
    await send(
      storage,
      [draft("r1", MEMBER_A)],
      async (rows) => answer(rows),
      createKey,
    );
    const request = vi.fn(async (rows: AdminV2RewardGiveRow[]) => answer(rows));
    await send(storage, [draft("r2", MEMBER_A)], request, createKey);
    expect(sentRows(request).map((row) => row.key)).toEqual([
      "admin-reward:k2",
    ]);
    expect(saved(storage)?.rows.map((row) => row.id)).toEqual(["r2"]);
  });

  it.each(BAD_SAVES)(
    "a saved list with %s is never read as empty: it throws",
    (_name, raw) => {
      const storage = memoryStorage();
      storage.setItem(LIST_KEY, raw);
      expect(() => readRewardListCommand(storage)).toThrow(
        "The saved reward list could not be verified. Reconcile it before giving another reward.",
      );
    },
  );

  it("two sends at once, as from two tabs, send one request", async () => {
    let chain: Promise<unknown> = Promise.resolve();
    Object.defineProperty(window.navigator, "locks", {
      configurable: true,
      value: {
        request: (
          _name: string,
          _options: unknown,
          task: () => Promise<unknown>,
        ) => {
          const run = chain.then(task);
          chain = run.catch(() => undefined);
          return run;
        },
      },
    });
    const storage = memoryStorage();
    const request = vi.fn(async (rows: AdminV2RewardGiveRow[]) => answer(rows));
    const shown = rewardListFingerprint(null);
    const [one, two] = await Promise.all([
      sendRewardList({
        storage,
        ownerId: OWNER,
        shown,
        drafts: [draft("r1", MEMBER_A)],
        request,
        createKey: keys(),
      }),
      sendRewardList({
        storage,
        ownerId: OWNER,
        shown,
        drafts: [draft("r1", MEMBER_A)],
        request,
        createKey: keys(),
      }),
    ]);
    expect(one.kind).toBe("answered");
    expect(two).toEqual({ kind: "blocked", words: CHANGED });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("keeps a later reward's pay_at text with its key, and sends the same text on every retry", async () => {
    const later = "2026-11-20T10:00:00+07:00";
    const storage = memoryStorage();
    const createKey = keys();
    await send(
      storage,
      [draft("r1", MEMBER_A, { pay_at: later }), draft("r2", MEMBER_B)],
      lost,
      createKey,
    );
    expect(
      saved(storage)?.rows.map((row) => [row.key, row.sent, row.intent.pay_at]),
    ).toEqual([
      ["admin-reward:k1", true, later],
      ["admin-reward:k2", true, null],
    ]);
    const request = vi.fn(async (rows: AdminV2RewardGiveRow[]) =>
      answer(rows, {
        [MEMBER_A]: {
          outcome: "scheduled",
          scheduled_id: "sch-1",
          pay_at: "2026-11-20T03:00:00.000Z",
        },
      }),
    );
    await send(storage, [], request, createKey);
    expect(sentRows(request)).toEqual([
      {
        key: "admin-reward:k1",
        user: MEMBER_A,
        reward_kind: "giveaway",
        reason: "Quiz winner",
        amount: "30",
        currency: "THB",
        pay_at: later,
      },
      {
        key: "admin-reward:k2",
        user: MEMBER_B,
        reward_kind: "giveaway",
        reason: "Quiz winner",
        amount: "30",
        currency: "THB",
      },
    ]);
    expect(saved(storage)?.rows[0]?.answer).toEqual({
      outcome: "scheduled",
      scheduled_id: "sch-1",
      pay_at: "2026-11-20T03:00:00.000Z",
      replayed: false,
    });
  });

  it.each([
    ["503 REWARD_SCHEDULE_DISABLED", refused(503, "REWARD_SCHEDULE_DISABLED")],
    ["400, a row's pay_at outside the window", refused(400)],
  ])(
    "a list refused %s keeps every key and every pay_at text, and the next Give sends them unchanged",
    async (_name, error) => {
      const later = "2026-11-20T10:00:00+07:00";
      const storage = memoryStorage();
      const createKey = keys();
      await send(
        storage,
        [draft("r1", MEMBER_A, { pay_at: later }), draft("r2", MEMBER_B)],
        () => Promise.reject(error),
        createKey,
      );
      expect(
        saved(storage)?.rows.map((row) => [row.key, row.intent.pay_at]),
      ).toEqual([
        ["admin-reward:k1", later],
        ["admin-reward:k2", null],
      ]);
      const request = vi.fn(async (rows: AdminV2RewardGiveRow[]) =>
        answer(rows),
      );
      await send(storage, [], request, createKey);
      expect(
        sentRows(request).map((row) => [row.key, row.pay_at ?? null]),
      ).toEqual([
        ["admin-reward:k1", later],
        ["admin-reward:k2", null],
      ]);
    },
  );

  it("a scheduled answer proves a row only at the instant that row sent", async () => {
    const storage = memoryStorage();
    const result = await send(
      storage,
      [draft("r1", MEMBER_A, { pay_at: "2026-11-20T10:00:00+07:00" })],
      async (rows) =>
        answer(rows, {
          [MEMBER_A]: {
            outcome: "scheduled",
            scheduled_id: "sch-1",
            pay_at: "2026-11-21T03:00:00.000Z",
          },
        }),
    );
    expect(result.kind).toBe("unsure");
    expect(
      saved(storage)?.rows.map((row) => [row.key, row.sent, row.answer]),
    ).toEqual([["admin-reward:k1", true, null]]);
  });

  it("a re-send refused before any write gives each row back its earlier answer, and a retried not given reward still cannot be removed", async () => {
    const storage = memoryStorage();
    const createKey = keys();
    await send(storage, [draft("r1", MEMBER_A)], lost, createKey);
    await send(
      storage,
      [],
      async (rows) =>
        answer(rows, {
          [MEMBER_A]: { outcome: "not_given", code: "wallet_frozen" },
        }),
      createKey,
    );
    const result = await send(
      storage,
      [],
      () => Promise.reject(refused(503, "REWARD_BATCH_DISABLED")),
      createKey,
    );
    expect(result.kind).toBe("refused");
    expect(saved(storage)?.rows[0]).toEqual({
      id: "r1",
      intent: intent(MEMBER_A),
      key: "admin-reward:k1",
      sent: true,
      payNow: false,
      answer: { outcome: "not_given", code: "wallet_frozen" },
    });
    // #5421 (the #5410 review, LOW-2): it was sent again, so it may have paid.
    const removed = await removeRewardListRow({
      storage,
      ownerId: OWNER,
      shown: rewardListFingerprint(saved(storage)),
      rowId: "r1",
    });
    expect(removed).toEqual({ kind: "blocked", words: MAY_HAVE_PAID });
  });
});

describe("a retried reward not given may have paid (#5421, the #5410 review LOW-2)", () => {
  beforeEach(() => {
    Object.defineProperty(window.navigator, "locks", {
      configurable: true,
      value: {
        request: (
          _name: string,
          _options: unknown,
          task: () => Promise<unknown>,
        ) => task(),
      },
    });
  });

  it.each(NOT_GIVEN_CODES)(
    "a retry answered not given %s stays unresolved: Remove refuses it and its key stays",
    async (code) => {
      const storage = memoryStorage();
      await retriedNotGiven(storage, code);
      const row = saved(storage)?.rows[0];
      expect(row && isRewardListRowDone(row)).toBe(false);
      expect(row && isRewardListRowUnresolved(row)).toBe(true);
      expect(
        await removeRewardListRow({
          storage,
          ownerId: OWNER,
          shown: rewardListFingerprint(saved(storage)),
          rowId: "r1",
        }),
      ).toEqual({ kind: "blocked", words: MAY_HAVE_PAID });
      expect(saved(storage)?.rows.map((item) => [item.id, item.key])).toEqual([
        ["r1", "admin-reward:k1"],
      ]);
    },
  );

  it("a retry refused for good holds the list open: Clear is refused and its key stays", async () => {
    const storage = memoryStorage();
    await retriedNotGiven(storage, "account_closed");
    expect(
      await closeRewardList({
        storage,
        ownerId: OWNER,
        shown: rewardListFingerprint(saved(storage)),
      }),
    ).toEqual({ kind: "blocked", words: STILL_UNRESOLVED });
    expect(saved(storage)?.rows[0]?.key).toBe("admin-reward:k1");
  });

  it("a new list never drops or re-keys it: the next Give sends it again under the same key, with the new reward", async () => {
    const storage = memoryStorage();
    const createKey = await retriedNotGiven(storage, "wallet_frozen");
    const request = vi.fn(async (rows: AdminV2RewardGiveRow[]) => answer(rows));
    await send(storage, [draft("r2", MEMBER_B)], request, createKey);
    expect(sentRows(request).map((row) => [row.user, row.key])).toEqual([
      [MEMBER_A, "admin-reward:k1"],
      [MEMBER_B, "admin-reward:k2"],
    ]);
  });

  it("#5862 review round 1, L-3: a retry answered own_account stays on its key, and never stops the other rewards: the next Give sends it again beside a new reward, which the server pays", async () => {
    const storage = memoryStorage();
    const createKey = await retriedNotGiven(storage, "own_account");
    const request = vi.fn(async (rows: AdminV2RewardGiveRow[]) =>
      answer(rows, {
        [MEMBER_A]: { outcome: "not_given", code: "own_account" },
      }),
    );

    const result = await send(
      storage,
      [draft("r2", MEMBER_B)],
      request,
      createKey,
    );

    expect(result.kind).toBe("answered");
    expect(sentRows(request).map((row) => [row.user, row.key])).toEqual([
      [MEMBER_A, "admin-reward:k1"],
      [MEMBER_B, "admin-reward:k2"],
    ]);
    const rows = saved(storage)?.rows ?? [];
    expect(
      rows.map((row) => [row.id, row.key, isRewardListRowDone(row)]),
    ).toEqual([
      ["r1", "admin-reward:k1", false],
      ["r2", "admin-reward:k2", true],
    ]);
  });

  it("#5862 review round 1, L-3: a first send answered own_account was never kept: its key is released and Remove drops it", async () => {
    const storage = memoryStorage();
    await send(storage, [draft("r1", MEMBER_A)], async (rows) =>
      answer(rows, {
        [MEMBER_A]: { outcome: "not_given", code: "own_account" },
      }),
    );
    expect(saved(storage)?.rows[0]).toMatchObject({ key: null, sent: false });

    const removed = await removeRewardListRow({
      storage,
      ownerId: OWNER,
      shown: rewardListFingerprint(saved(storage)),
      rowId: "r1",
    });

    expect(removed).toEqual({ kind: "saved", command: null });
  });

  it("a first send answered not given was never kept, so it stays removable", async () => {
    const storage = memoryStorage();
    await send(storage, [draft("r1", MEMBER_A)], async (rows) =>
      answer(rows, {
        [MEMBER_A]: { outcome: "not_given", code: "account_closed" },
      }),
    );
    const row = saved(storage)?.rows[0];
    expect(row && isRewardListRowUnresolved(row)).toBe(false);
    expect(
      (
        await removeRewardListRow({
          storage,
          ownerId: OWNER,
          shown: rewardListFingerprint(saved(storage)),
          rowId: "r1",
        })
      ).kind,
    ).toBe("saved");
  });

  it("an answer at the same instant, written another way, proves nothing (the 2b-1 review, INFO-1)", async () => {
    const storage = memoryStorage();
    const result = await send(
      storage,
      [draft("r1", MEMBER_A, { pay_at: LATER })],
      async (rows) =>
        answer(rows, {
          [MEMBER_A]: {
            outcome: "scheduled",
            scheduled_id: "sch-1",
            pay_at: LATER,
          },
        }),
    );
    expect(result.kind).toBe("unsure");
    expect(
      saved(storage)?.rows.map((row) => [row.key, row.sent, row.answer]),
    ).toEqual([["admin-reward:k1", true, null]]);
  });
});

describe("Pay now instead (#5421)", () => {
  beforeEach(() => {
    Object.defineProperty(window.navigator, "locks", {
      configurable: true,
      value: {
        request: (
          _name: string,
          _options: unknown,
          task: () => Promise<unknown>,
        ) => task(),
      },
    });
  });

  it("sends that reward alone, under its own key and with no pay_at, saved as pay now before the request leaves", async () => {
    const storage = memoryStorage();
    await send(
      storage,
      [draft("r1", MEMBER_A, { pay_at: LATER }), draft("r2", MEMBER_B)],
      lost,
    );
    const seen: { list: RewardListCommand | null } = { list: null };
    const request = vi.fn(async (rows: AdminV2RewardGiveRow[]) => {
      seen.list = saved(storage);
      return answer(rows);
    });
    const result = await payNow(storage, "r1", request);
    expect(request).toHaveBeenCalledTimes(1);
    expect(sentRows(request)).toEqual([PAID_NOW_ROW]);
    expect(
      seen.list?.rows.map((row) => [
        row.id,
        row.key,
        row.sent,
        row.payNow,
        row.answer,
      ]),
    ).toEqual([
      ["r1", "admin-reward:k1", true, true, null],
      ["r2", "admin-reward:k2", true, false, null],
    ]);
    expect(result.kind).toBe("answered");
    expect(saved(storage)?.rows[0]).toEqual({
      id: "r1",
      intent: intent(MEMBER_A, { pay_at: LATER }),
      key: "admin-reward:k1",
      sent: true,
      payNow: true,
      answer: { outcome: "paid", record_id: "rec-1", replayed: false },
    });
  });

  it("a key never kept pays once, then neither Give nor Pay now sends it again", async () => {
    const storage = memoryStorage();
    const createKey = await stuckLater(storage);
    await payNow(storage, "r1", async (rows) => answer(rows));
    const row = saved(storage)?.rows[0];
    expect(row && isRewardListRowDone(row)).toBe(true);
    const request = vi.fn(async (rows: AdminV2RewardGiveRow[]) => answer(rows));
    expect(await send(storage, [], request, createKey)).toEqual({
      kind: "blocked",
      words: "Add a reward to the list first.",
    });
    expect(await payNow(storage, "r1", request)).toEqual({
      kind: "blocked",
      words: NOT_PAYABLE,
    });
    expect(request).not.toHaveBeenCalled();
  });

  it("key_conflict on a pay-now reward is kept earlier: done, its key kept, never sent again or re-keyed", async () => {
    const storage = memoryStorage();
    const createKey = await stuckLater(storage);
    await payNow(storage, "r1", async (rows) =>
      answer(rows, {
        [MEMBER_A]: { outcome: "not_given", code: "key_conflict" },
      }),
    );
    const row = saved(storage)?.rows[0];
    expect(row).toMatchObject({
      key: "admin-reward:k1",
      sent: true,
      payNow: true,
      answer: { outcome: "not_given", code: "key_conflict" },
    });
    expect(row && isRewardListRowKeptEarlier(row)).toBe(true);
    expect(row && isRewardListRowDone(row)).toBe(true);
    expect(row && isRewardListRowUnresolved(row)).toBe(false);
    const request = vi.fn(async (rows: AdminV2RewardGiveRow[]) => answer(rows));
    expect((await send(storage, [], request, createKey)).kind).toBe("blocked");
    expect((await payNow(storage, "r1", request)).kind).toBe("blocked");
    expect(request).not.toHaveBeenCalled();
    expect(saved(storage)?.rows[0]?.key).toBe("admin-reward:k1");
  });

  it("a key_conflict on a retried reward that does not pay now is not kept earlier: it stays unresolved", async () => {
    const storage = memoryStorage();
    await retriedNotGiven(storage, "key_conflict");
    const row = saved(storage)?.rows[0];
    expect(row && isRewardListRowKeptEarlier(row)).toBe(false);
    expect(row && isRewardListRowDone(row)).toBe(false);
  });

  it("kept earlier counts as done: a list whose rewards are all done or kept earlier gives way to the next list", async () => {
    const storage = memoryStorage();
    const createKey = await stuckLater(storage);
    await payNow(storage, "r1", async (rows) =>
      answer(rows, {
        [MEMBER_A]: { outcome: "not_given", code: "key_conflict" },
      }),
    );
    const request = vi.fn(async (rows: AdminV2RewardGiveRow[]) => answer(rows));
    await send(storage, [draft("r2", MEMBER_B)], request, createKey);
    expect(sentRows(request).map((row) => [row.user, row.key])).toEqual([
      [MEMBER_B, "admin-reward:k2"],
    ]);
    expect(saved(storage)?.rows.map((row) => row.id)).toEqual(["r2"]);
  });

  it.each([
    ["wallet_frozen"],
    ["account_closed"],
    ["member_not_found"],
    ["failed"],
  ])(
    "a pay-now reward answered %s keeps its key, unresolved, and the next Give sends it again with no pay_at",
    async (code) => {
      const storage = memoryStorage();
      const createKey = await stuckLater(storage);
      await payNow(storage, "r1", async (rows) =>
        answer(rows, { [MEMBER_A]: { outcome: "not_given", code } }),
      );
      const row = saved(storage)?.rows[0];
      expect(row).toMatchObject({
        key: "admin-reward:k1",
        sent: true,
        payNow: true,
        answer: { outcome: "not_given", code },
      });
      expect(row && isRewardListRowUnresolved(row)).toBe(true);
      const request = vi.fn(async (rows: AdminV2RewardGiveRow[]) =>
        answer(rows),
      );
      await send(storage, [], request, createKey);
      expect(sentRows(request)).toEqual([PAID_NOW_ROW]);
    },
  );

  it("a lost Pay now answer keeps the mark: the next Give and the next Pay now both send the same key with no pay_at", async () => {
    const storage = memoryStorage();
    const createKey = await stuckLater(storage);
    expect((await payNow(storage, "r1", lost)).kind).toBe("unsure");
    expect(saved(storage)?.rows[0]).toMatchObject({
      key: "admin-reward:k1",
      sent: true,
      payNow: true,
      answer: null,
    });
    const give = vi.fn(lost);
    await send(storage, [], give, createKey);
    const again = vi.fn(async (rows: AdminV2RewardGiveRow[]) => answer(rows));
    await payNow(storage, "r1", again);
    expect(sentRows(give)).toEqual([PAID_NOW_ROW]);
    expect(sentRows(again)).toEqual([PAID_NOW_ROW]);
  });

  it.each([["wallet_frozen"], ["key_conflict"]])(
    "a lost Pay now on a retry answered %s is saved with no answer while it is out and stays unresolved, never with the earlier answer (#5532, the #5515 review round 3, P41)",
    async (code) => {
      const storage = memoryStorage();
      await retriedLaterNotGiven(storage, code);
      expect(saved(storage)?.rows[0]).toMatchObject({
        sent: true,
        payNow: false,
        answer: { outcome: "not_given", code },
      });
      const seen: { row: RewardListRow | undefined } = { row: undefined };
      const result = await payNow(storage, "r1", async () => {
        seen.row = saved(storage)?.rows[0];
        throw new Error("Couldn't reach the server.");
      });
      const waiting = {
        key: "admin-reward:k1",
        sent: true,
        payNow: true,
        answer: null,
      };
      expect(seen.row).toMatchObject(waiting);
      expect(result.kind).toBe("unsure");
      const row = result.kind === "unsure" ? result.command.rows[0] : undefined;
      expect(row).toMatchObject(waiting);
      expect(row && isRewardListRowUnresolved(row)).toBe(true);
      expect(row && isRewardListRowDone(row)).toBe(false);
      expect(saved(storage)?.rows[0]).toEqual(row);
    },
  );

  it("a Pay now an earlier Pay now already wrote is done: already given by an earlier send", async () => {
    const storage = memoryStorage();
    await stuckLater(storage);
    await payNow(storage, "r1", lost);
    await payNow(storage, "r1", async (rows) =>
      answer(rows, { [MEMBER_A]: { replayed: true } }),
    );
    const row = saved(storage)?.rows[0];
    expect(row?.answer).toEqual({
      outcome: "paid",
      record_id: "rec-1",
      replayed: true,
    });
    expect(row && isRewardListRowDone(row)).toBe(true);
  });

  it.each(PRE_WRITE)(
    "a Pay now refused %s before any write changes nothing",
    async (_name, error) => {
      const storage = memoryStorage();
      await stuckLater(storage);
      const before = storage.getItem(LIST_KEY);
      const result = await payNow(storage, "r1", () => Promise.reject(error));
      expect(result.kind).toBe("refused");
      expect(storage.getItem(LIST_KEY)).toBe(before);
      expect(saved(storage)?.rows[0]?.payNow).toBe(false);
    },
  );

  it.each(MAY_HAVE_WRITTEN)(
    "a Pay now answered with %s keeps its key and its mark, marked as possibly sent",
    async (_name, error) => {
      const storage = memoryStorage();
      await stuckLater(storage);
      const result = await payNow(storage, "r1", () => Promise.reject(error));
      expect(result.kind).toBe("unsure");
      expect(saved(storage)?.rows[0]).toMatchObject({
        key: "admin-reward:k1",
        sent: true,
        payNow: true,
        answer: null,
      });
    },
  );

  it("scheduled never proves a pay-now send, even at the reward's own paid time", async () => {
    const storage = memoryStorage();
    await stuckLater(storage);
    const result = await payNow(storage, "r1", async (rows) =>
      answer(rows, {
        [MEMBER_A]: {
          outcome: "scheduled",
          scheduled_id: "sch-1",
          pay_at: "2026-11-20T03:00:00.000Z",
        },
      }),
    );
    expect(result.kind).toBe("unsure");
    expect(saved(storage)?.rows[0]).toMatchObject({
      key: "admin-reward:k1",
      sent: true,
      payNow: true,
      answer: null,
    });
  });

  it.each<
    [string, (storage: MemoryStorage) => Promise<unknown>, number, string]
  >([
    [
      "a reward that pays now",
      (storage) => send(storage, [draft("r1", MEMBER_A)], lost),
      PAST_DUE,
      NOT_PAYABLE_KEPT,
    ],
    [
      "a later reward never sent",
      (storage) =>
        send(storage, [draft("r1", MEMBER_A, { pay_at: LATER })], () =>
          Promise.reject(refused(503, "REWARD_SCHEDULE_DISABLED")),
        ),
      PAST_DUE,
      NOT_PAYABLE,
    ],
    [
      "a later reward whose paid time passed only 5 minutes ago",
      (storage) => stuckLater(storage),
      LATER_MS + 5 * 60_000,
      NOT_PAYABLE_KEPT,
    ],
    [
      "a later reward whose paid time has not come",
      (storage) => stuckLater(storage),
      LATER_MS - 1,
      NOT_PAYABLE_KEPT,
    ],
    [
      "a later reward the server kept",
      (storage) =>
        send(
          storage,
          [draft("r1", MEMBER_A, { pay_at: LATER })],
          async (rows) =>
            answer(rows, {
              [MEMBER_A]: {
                outcome: "scheduled",
                scheduled_id: "sch-1",
                pay_at: "2026-11-20T03:00:00.000Z",
              },
            }),
        ),
      PAST_DUE,
      NOT_PAYABLE,
    ],
  ])("Pay now is never sent for %s", async (_name, setUp, nowMs, words) => {
    const storage = memoryStorage();
    await setUp(storage);
    const before = storage.getItem(LIST_KEY);
    const request = vi.fn(async (rows: AdminV2RewardGiveRow[]) => answer(rows));
    expect(await payNow(storage, "r1", request, nowMs)).toEqual({
      kind: "blocked",
      words,
    });
    expect(request).not.toHaveBeenCalled();
    expect(storage.getItem(LIST_KEY)).toBe(before);
  });

  it("offers Pay now only for a later reward sent and not done, once its paid time is more than 5 minutes past by this clock", () => {
    const base: RewardListRow = {
      id: "r1",
      intent: intent(MEMBER_A, { pay_at: LATER }),
      key: "admin-reward:k1",
      sent: true,
      payNow: false,
      answer: null,
    };
    expect(canPayRewardListRowNow(base, PAST_DUE)).toBe(true);
    expect(canPayRewardListRowNow(base, LATER_MS + 5 * 60_000)).toBe(false);
    expect(
      canPayRewardListRowNow(
        { ...base, answer: { outcome: "not_given", code: "wallet_frozen" } },
        PAST_DUE,
      ),
    ).toBe(true);
    expect(canPayRewardListRowNow({ ...base, sent: false }, PAST_DUE)).toBe(
      false,
    );
    expect(
      canPayRewardListRowNow({ ...base, intent: intent(MEMBER_A) }, PAST_DUE),
    ).toBe(false);
    expect(
      canPayRewardListRowNow(
        {
          ...base,
          payNow: true,
          answer: { outcome: "not_given", code: "key_conflict" },
        },
        PAST_DUE,
      ),
    ).toBe(false);
  });

  it("two Pay now presses at once, as from two tabs, send one request", async () => {
    let chain: Promise<unknown> = Promise.resolve();
    Object.defineProperty(window.navigator, "locks", {
      configurable: true,
      value: {
        request: (
          _name: string,
          _options: unknown,
          task: () => Promise<unknown>,
        ) => {
          const run = chain.then(task);
          chain = run.catch(() => undefined);
          return run;
        },
      },
    });
    const storage = memoryStorage();
    await stuckLater(storage);
    const shown = rewardListFingerprint(saved(storage));
    const request = vi.fn(async (rows: AdminV2RewardGiveRow[]) => answer(rows));
    const press = () =>
      payRewardListRowNow({
        storage,
        ownerId: OWNER,
        shown,
        rowId: "r1",
        nowMs: PAST_DUE,
        request,
      });
    const [one, two] = await Promise.all([press(), press()]);
    expect(one.kind).toBe("answered");
    expect(two).toEqual({ kind: "blocked", words: CHANGED });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("waits, sending nothing, for a single reward with no clear answer, another admin's list, or a list that changed in another tab", async () => {
    const request = vi.fn(async (rows: AdminV2RewardGiveRow[]) => answer(rows));
    const single = memoryStorage();
    await stuckLater(single);
    single.setItem(
      SINGLE_KEY,
      JSON.stringify({
        ownerId: OWNER,
        intent: "{}",
        key: "admin-reward:single",
        status: "pending",
      }),
    );
    expect(await payNow(single, "r1", request)).toEqual({
      kind: "blocked",
      words:
        "A reward sent from this browser has no clear answer yet. Retry that exact reward before giving a list.",
    });
    const other = memoryStorage();
    await sendRewardList({
      storage: other,
      ownerId: "admin-2",
      shown: "",
      drafts: [draft("r1", MEMBER_A, { pay_at: LATER })],
      request: lost,
      createKey: keys(),
    });
    expect(await payNow(other, "r1", request)).toEqual({
      kind: "blocked",
      words:
        "Another admin has a saved reward list in this browser. Reconcile it under that account first.",
    });
    const changed = memoryStorage();
    await stuckLater(changed);
    expect(
      await payRewardListRowNow({
        storage: changed,
        ownerId: OWNER,
        shown: "",
        rowId: "r1",
        nowMs: PAST_DUE,
        request,
      }),
    ).toEqual({ kind: "blocked", words: CHANGED });
    expect(await payNow(changed, "r9", request)).toEqual({
      kind: "blocked",
      words: CHANGED,
    });
    expect(request).not.toHaveBeenCalled();
  });

  it("the pay-now mark reads back exactly, and a list saved before it reads with none", async () => {
    const storage = memoryStorage();
    await stuckLater(storage);
    const before = rewardListFingerprint(saved(storage));
    await payNow(storage, "r1", lost);
    const raw: unknown = JSON.parse(storage.getItem(LIST_KEY) ?? "null");
    expect(raw).toMatchObject({ rows: [{ id: "r1", payNow: true }] });
    expect(saved(storage)?.rows[0]?.payNow).toBe(true);
    expect(rewardListFingerprint(saved(storage))).not.toBe(before);
    const older = memoryStorage();
    older.setItem(LIST_KEY, oneRowList({}));
    expect(saved(older)?.rows[0]?.payNow).toBe(false);
  });

  it("a saved list whose pay-now mark does not read back refuses Give and Pay now, sending nothing", async () => {
    const storage = memoryStorage();
    storage.setItem(LIST_KEY, oneRowList({ payNow: 1 }));
    const request = vi.fn(async (rows: AdminV2RewardGiveRow[]) => answer(rows));
    expect(
      await sendRewardList({
        storage,
        ownerId: OWNER,
        shown: "",
        drafts: [draft("r2", MEMBER_B)],
        request,
        createKey: keys(),
      }),
    ).toEqual({ kind: "blocked", words: NOT_VERIFIED });
    expect(
      await payRewardListRowNow({
        storage,
        ownerId: OWNER,
        shown: "",
        rowId: "r1",
        nowMs: PAST_DUE,
        request,
      }),
    ).toEqual({ kind: "blocked", words: NOT_VERIFIED });
    expect(request).not.toHaveBeenCalled();
  });

  it("nothing is sent when this browser cannot save Pay now", async () => {
    const storage = memoryStorage();
    await stuckLater(storage);
    const shown = rewardListFingerprint(saved(storage));
    const full = {
      ...storage,
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    };
    const request = vi.fn(async (rows: AdminV2RewardGiveRow[]) => answer(rows));
    expect(
      await payRewardListRowNow({
        storage: full,
        ownerId: OWNER,
        shown,
        rowId: "r1",
        nowMs: PAST_DUE,
        request,
      }),
    ).toEqual({
      kind: "blocked",
      words: `This browser could not save Pay now, so nothing was sent, and the reward stays on its key. ${CHECK_IT}`,
    });
    expect(request).not.toHaveBeenCalled();
    expect(saved(storage)?.rows[0]?.payNow).toBe(false);
  });

  it("a Give refused before any write keeps a reward's pay-now mark, so the next send still has no pay_at", async () => {
    const storage = memoryStorage();
    const createKey = await stuckLater(storage);
    await payNow(storage, "r1", lost);
    const refusedGive = await send(
      storage,
      [],
      () => Promise.reject(refused(503, "REWARD_BATCH_DISABLED")),
      createKey,
    );
    expect(refusedGive.kind).toBe("refused");
    expect(saved(storage)?.rows[0]).toMatchObject({
      key: "admin-reward:k1",
      sent: true,
      payNow: true,
      answer: null,
    });
    const request = vi.fn(async (rows: AdminV2RewardGiveRow[]) => answer(rows));
    await send(storage, [], request, createKey);
    expect(sentRows(request)).toEqual([PAID_NOW_ROW]);
  });

  it("after a lost Pay now, a Give answered key_conflict is kept earlier too: done, and never sent again", async () => {
    const storage = memoryStorage();
    const createKey = await stuckLater(storage);
    await payNow(storage, "r1", lost);
    await send(
      storage,
      [],
      async (rows) =>
        answer(rows, {
          [MEMBER_A]: { outcome: "not_given", code: "key_conflict" },
        }),
      createKey,
    );
    const row = saved(storage)?.rows[0];
    expect(row && isRewardListRowKeptEarlier(row)).toBe(true);
    const request = vi.fn(async (rows: AdminV2RewardGiveRow[]) => answer(rows));
    expect((await send(storage, [], request, createKey)).kind).toBe("blocked");
    expect(request).not.toHaveBeenCalled();
    expect(saved(storage)?.rows[0]?.key).toBe("admin-reward:k1");
  });

  it("an unproven Pay now answer gives back the list exactly as it is saved: the key, the mark, possibly sent (#5421 review round 1, L6)", async () => {
    const storage = memoryStorage();
    await stuckLater(storage);
    const result = await payNow(storage, "r1", async () => ({ ok: true }));
    expect(result.kind).toBe("unsure");
    expect(result.kind === "unsure" ? result.command : null).toEqual(
      saved(storage),
    );
    expect(saved(storage)?.rows[0]).toMatchObject({
      key: "admin-reward:k1",
      sent: true,
      payNow: true,
      answer: null,
    });
  });

  it("a Pay now answer this browser cannot save is unsure, never answered, and the list stays as it was sent (#5421 review round 1, L6)", async () => {
    const storage = memoryStorage();
    await stuckLater(storage);
    const shown = rewardListFingerprint(saved(storage));
    let writes = 0;
    // The first write (Pay now, before the request) lands; the answer's fails.
    const fullAfterOne = {
      ...storage,
      setItem: (key: string, value: string) => {
        writes += 1;
        if (writes > 1) throw new Error("QuotaExceededError");
        storage.setItem(key, value);
      },
    };
    const request = vi.fn(async (rows: AdminV2RewardGiveRow[]) => answer(rows));
    const result = await payRewardListRowNow({
      storage: fullAfterOne,
      ownerId: OWNER,
      shown,
      rowId: "r1",
      nowMs: PAST_DUE,
      request,
    });
    expect(request).toHaveBeenCalledTimes(1);
    expect(result.kind).toBe("unsure");
    expect(result.kind === "unsure" ? result.command : null).toEqual(
      saved(storage),
    );
    expect(saved(storage)?.rows[0]).toMatchObject({
      key: "admin-reward:k1",
      sent: true,
      payNow: true,
      answer: null,
    });
  });

  it("a Pay now refused before any write says it sent that reward alone", async () => {
    const storage = memoryStorage();
    await stuckLater(storage);
    const result = await payNow(storage, "r1", () =>
      Promise.reject(refused(503, "REWARD_BATCH_DISABLED")),
    );
    expect(result).toMatchObject({ kind: "refused", sent: ["r1"] });
  });
});

/** Member A's later reward retried before its paid time: its first send lost, then answered not given. */
async function retriedLaterNotGiven(
  storage: MemoryStorage,
  code = "wallet_frozen",
  createKey = keys(),
) {
  await send(
    storage,
    [draft("r1", MEMBER_A, { pay_at: LATER })],
    lost,
    createKey,
  );
  await send(
    storage,
    [],
    async (rows) =>
      answer(rows, { [MEMBER_A]: { outcome: "not_given", code } }),
    createKey,
  );
  return createKey;
}

/** Give while the server does not report paying later on. */
function sendScheduleOff(
  storage: MemoryStorage,
  drafts: RewardListDraft[],
  request: ListRequest,
  createKey: () => string,
) {
  return sendRewardList({
    storage,
    ownerId: OWNER,
    shown: rewardListFingerprint(readRewardListCommand(storage)),
    drafts,
    request,
    createKey,
    scheduleOff: true,
  });
}

describe("a reward that may have paid never stops this browser giving (#5421 review round 1, L4)", () => {
  beforeEach(() => {
    Object.defineProperty(window.navigator, "locks", {
      configurable: true,
      value: {
        request: (
          _name: string,
          _options: unknown,
          task: () => Promise<unknown>,
        ) => task(),
      },
    });
  });

  it("while paying later is off, a later reward sent again and answered not given before its paid time is held back: Give sends the others, and it stays exactly as it was", async () => {
    const storage = memoryStorage();
    const createKey = await retriedLaterNotGiven(storage);
    const before = saved(storage)?.rows[0];
    expect(before && isRewardListRowUnresolved(before)).toBe(true);
    expect(before && isRewardListRowHeld(before, true)).toBe(true);
    expect(before && isRewardListRowHeld(before, false)).toBe(false);
    const request = vi.fn(async (rows: AdminV2RewardGiveRow[]) => answer(rows));
    const result = await sendScheduleOff(
      storage,
      [draft("r2", MEMBER_B)],
      request,
      createKey,
    );
    expect(result.kind).toBe("answered");
    expect(
      sentRows(request).map((row) => [row.user, row.key, row.pay_at ?? null]),
    ).toEqual([[MEMBER_B, "admin-reward:k2", null]]);
    expect(saved(storage)?.rows[0]).toEqual(before);
    expect(saved(storage)?.rows[1]).toMatchObject({
      id: "r2",
      key: "admin-reward:k2",
      answer: { outcome: "paid" },
    });
  });

  it.each(NOT_GIVEN_CODES)(
    "a held reward retried and answered %s is never removed or re-keyed",
    async (code) => {
      const storage = memoryStorage();
      const createKey = await retriedLaterNotGiven(storage, code);
      await sendScheduleOff(
        storage,
        [draft("r2", MEMBER_B)],
        async (rows) => answer(rows),
        createKey,
      );
      expect(
        await removeRewardListRow({
          storage,
          ownerId: OWNER,
          shown: rewardListFingerprint(saved(storage)),
          rowId: "r1",
        }),
      ).toEqual({ kind: "blocked", words: MAY_HAVE_PAID });
      expect(saved(storage)?.rows[0]?.key).toBe("admin-reward:k1");
    },
  );

  it("once paying later is back on, the held reward is sent with the same key and its pay_at, never re-keyed", async () => {
    const storage = memoryStorage();
    const createKey = await retriedLaterNotGiven(storage);
    await sendScheduleOff(
      storage,
      [draft("r2", MEMBER_B)],
      async (rows) => answer(rows),
      createKey,
    );
    const request = vi.fn(async (rows: AdminV2RewardGiveRow[]) =>
      answer(rows, {
        [MEMBER_A]: {
          outcome: "scheduled",
          scheduled_id: "sch-1",
          pay_at: "2026-11-20T03:00:00.000Z",
        },
      }),
    );
    await send(storage, [], request, createKey);
    expect(sentRows(request)).toEqual([
      {
        key: "admin-reward:k1",
        user: MEMBER_A,
        reward_kind: "giveaway",
        reason: "Quiz winner",
        amount: "30",
        currency: "THB",
        pay_at: LATER,
      },
    ]);
    expect(saved(storage)?.rows[0]?.answer).toMatchObject({
      outcome: "scheduled",
    });
  });

  it("with only held rewards left, Give sends nothing, saves nothing and says why", async () => {
    const storage = memoryStorage();
    const createKey = await retriedLaterNotGiven(storage);
    const before = storage.getItem(LIST_KEY);
    const request = vi.fn(async (rows: AdminV2RewardGiveRow[]) => answer(rows));
    expect(await sendScheduleOff(storage, [], request, createKey)).toEqual({
      kind: "blocked",
      words: HELD_ONLY,
    });
    expect(request).not.toHaveBeenCalled();
    expect(storage.getItem(LIST_KEY)).toBe(before);
  });

  it("a reward marked Pay now instead sends no pay_at, so it is never held", async () => {
    const storage = memoryStorage();
    const createKey = await stuckLater(storage);
    await payNow(storage, "r1", lost);
    const request = vi.fn(async (rows: AdminV2RewardGiveRow[]) => answer(rows));
    await sendScheduleOff(storage, [], request, createKey);
    expect(sentRows(request)).toEqual([PAID_NOW_ROW]);
  });

  it("a later reward added while paying later was on is saved, not sent and given no key, while it is off", async () => {
    const storage = memoryStorage();
    const request = vi.fn(async (rows: AdminV2RewardGiveRow[]) => answer(rows));
    await sendScheduleOff(
      storage,
      [draft("r1", MEMBER_A, { pay_at: LATER }), draft("r2", MEMBER_B)],
      request,
      keys(),
    );
    expect(sentRows(request).map((row) => [row.user, row.key])).toEqual([
      [MEMBER_B, "admin-reward:k1"],
    ]);
    expect(
      saved(storage)?.rows.map((row) => [
        row.id,
        row.key,
        row.sent,
        row.answer?.outcome ?? null,
      ]),
    ).toEqual([
      ["r1", null, false, null],
      ["r2", "admin-reward:k1", true, "paid"],
    ]);
  });

  it("a refused list says which rows it sent, in the order sent, leaving out done and held ones", async () => {
    const storage = memoryStorage();
    const createKey = await retriedLaterNotGiven(storage);
    await sendScheduleOff(
      storage,
      [draft("r2", MEMBER_B)],
      async (rows) => answer(rows),
      createKey,
    );
    const result = await sendScheduleOff(
      storage,
      [draft("r3", MEMBER_C)],
      () => Promise.reject(refused(400, "REWARD_OVER_CAP")),
      createKey,
    );
    expect(result).toMatchObject({ kind: "refused", sent: ["r3"] });
    const both = memoryStorage();
    expect(
      await send(both, [draft("r1", MEMBER_A), draft("r2", MEMBER_B)], () =>
        Promise.reject(refused(400)),
      ),
    ).toMatchObject({ kind: "refused", sent: ["r1", "r2"] });
  });

  it("Clear list keeps each reward that may have paid, with its key, mark and answer, and clears the rest; a member cleared can be given again", async () => {
    const storage = memoryStorage();
    const createKey = await retriedLaterNotGiven(storage);
    await sendScheduleOff(
      storage,
      [draft("r2", MEMBER_B)],
      async (rows) => answer(rows),
      createKey,
    );
    // A refused Give saves r3 with its key, never sent.
    await sendScheduleOff(
      storage,
      [draft("r3", MEMBER_C)],
      () => Promise.reject(refused(400, "REWARD_OVER_CAP")),
      createKey,
    );
    const kept = saved(storage)?.rows[0];
    expect(saved(storage)?.rows.map((row) => row.id)).toEqual([
      "r1",
      "r2",
      "r3",
    ]);
    const change = await closeRewardList({
      storage,
      ownerId: OWNER,
      shown: rewardListFingerprint(saved(storage)),
    });
    expect(change).toEqual({
      kind: "saved",
      command: { ownerId: OWNER, rows: [kept] },
    });
    expect(saved(storage)?.rows).toEqual([kept]);
    const request = vi.fn(async (rows: AdminV2RewardGiveRow[]) => answer(rows));
    await sendScheduleOff(storage, [draft("r4", MEMBER_B)], request, createKey);
    expect(sentRows(request).map((row) => row.user)).toEqual([MEMBER_B]);
    expect(saved(storage)?.rows.map((row) => [row.id, row.key])).toEqual([
      ["r1", "admin-reward:k1"],
      ["r4", "admin-reward:k4"],
    ]);
  });

  it("Clear list on a list with no reward that may have paid closes it, as before", async () => {
    const storage = memoryStorage();
    await send(storage, [draft("r1", MEMBER_A)], async (rows) => answer(rows));
    expect(
      await closeRewardList({
        storage,
        ownerId: OWNER,
        shown: rewardListFingerprint(saved(storage)),
      }),
    ).toEqual({ kind: "saved", command: null });
    expect(storage.getItem(LIST_KEY)).toBeNull();
  });
});

/**
 * #5532: the server's 400 for row `index` (from 0) whose paid time is more
 * than 5 minutes past, in the contract's own words: a paid time at 0 ms, read
 * 5 minutes and 1 ms later.
 */
function pastRefusal(index: number) {
  return {
    status: 400,
    data: {
      statusCode: 400,
      message: adminV2RewardRowMessage(
        index,
        adminV2RewardPayAtWindowProblem(
          0,
          ADMIN_V2_REWARD_PAY_AT_GRACE_MS + 1,
        ) ?? "",
      ),
    },
  };
}

describe("the server's refusal shows a paid time passed, whatever this browser's clock says (#5532, the #5515 review round 3, L2)", () => {
  beforeEach(() => {
    Object.defineProperty(window.navigator, "locks", {
      configurable: true,
      value: {
        request: (
          _name: string,
          _options: unknown,
          task: () => Promise<unknown>,
        ) => task(),
      },
    });
  });

  it("names the row the server refused as past, counting the rows sent", () => {
    expect(pastRefusal(0).data.message).toBe(
      "Row 1: pay_at must be now or later. Nothing in the list was given.",
    );
    expect(rewardListPastRowId(pastRefusal(0), ["r1", "r2"])).toBe("r1");
    expect(rewardListPastRowId(pastRefusal(1), ["r1", "r2"])).toBe("r2");
    // A row number past the rows sent proves nothing.
    expect(rewardListPastRowId(pastRefusal(2), ["r1", "r2"])).toBeNull();
  });

  it("reads no other refusal as past: the 90-day limit, another problem, another status, or no server words", () => {
    const sent = ["r1", "r2"];
    const tooFar = {
      status: 400,
      data: {
        statusCode: 400,
        message: adminV2RewardRowMessage(
          0,
          adminV2RewardPayAtWindowProblem(91 * 86_400_000, 0) ?? "",
        ),
      },
    };
    expect(tooFar.data.message).toBe(
      "Row 1: pay_at must be at most 90 days ahead. Nothing in the list was given.",
    );
    expect(rewardListPastRowId(tooFar, sent)).toBeNull();
    expect(
      rewardListPastRowId(refused(400, "REWARD_OVER_CAP"), sent),
    ).toBeNull();
    for (const status of [409, 422, 503]) {
      expect(
        rewardListPastRowId({ ...pastRefusal(0), status }, sent),
      ).toBeNull();
    }
    expect(
      rewardListPastRowId(new Error(pastRefusal(0).data.message), sent),
    ).toBeNull();
    expect(
      rewardListPastRowId(
        { status: 400, data: { message: [pastRefusal(0).data.message] } },
        sent,
      ),
    ).toBeNull();
  });

  it("Pay now sends a later reward the server refused as past while this browser's clock is 2 minutes behind: one request, the same key, no pay_at", async () => {
    const storage = memoryStorage();
    const createKey = await stuckLater(storage);
    // This browser reads 3 minutes past the paid time; the server, 2 minutes
    // ahead, reads more than 5 and refuses it.
    const behind = LATER_MS + 3 * 60_000;
    const give = await send(
      storage,
      [],
      () => Promise.reject(pastRefusal(0)),
      createKey,
    );
    expect(give).toMatchObject({ kind: "refused", sent: ["r1"] });
    const pastId =
      give.kind === "refused"
        ? rewardListPastRowId(give.error, give.sent)
        : null;
    expect(pastId).toBe("r1");
    const row = saved(storage)?.rows[0];
    expect(row && canPayRewardListRowNow(row, behind)).toBe(false);
    expect(row && canPayRewardListRowNow(row, behind, true)).toBe(true);
    const request = vi.fn(async (rows: AdminV2RewardGiveRow[]) => answer(rows));
    // This browser's clock alone still refuses, and sends nothing.
    expect(await payNow(storage, "r1", request, behind)).toEqual({
      kind: "blocked",
      words: NOT_PAYABLE_KEPT,
    });
    expect(request).not.toHaveBeenCalled();
    const result = await payRewardListRowNow({
      storage,
      ownerId: OWNER,
      shown: rewardListFingerprint(saved(storage)),
      rowId: "r1",
      nowMs: behind,
      serverPast: true,
      request,
    });
    expect(result.kind).toBe("answered");
    expect(request).toHaveBeenCalledTimes(1);
    expect(sentRows(request)).toEqual([PAID_NOW_ROW]);
  });

  it("the server's refusal never lets Pay now send a reward it cannot: never sent, one that pays now, or one done", async () => {
    const base: RewardListRow = {
      id: "r1",
      intent: intent(MEMBER_A, { pay_at: LATER }),
      key: "admin-reward:k1",
      sent: true,
      payNow: false,
      answer: null,
    };
    const before = LATER_MS - 60_000;
    expect(canPayRewardListRowNow(base, before)).toBe(false);
    expect(canPayRewardListRowNow(base, before, true)).toBe(true);
    const cannot: RewardListRow[] = [
      { ...base, sent: false },
      { ...base, key: null, sent: false },
      { ...base, intent: intent(MEMBER_A) },
      {
        ...base,
        answer: { outcome: "paid", record_id: "rec-1", replayed: false },
      },
      {
        ...base,
        payNow: true,
        answer: { outcome: "not_given", code: "key_conflict" },
      },
    ];
    for (const row of cannot) {
      expect(canPayRewardListRowNow(row, before, true)).toBe(false);
    }
    const storage = memoryStorage();
    await send(storage, [draft("r1", MEMBER_A, { pay_at: LATER })], () =>
      Promise.reject(refused(503, "REWARD_SCHEDULE_DISABLED")),
    );
    const request = vi.fn(async (rows: AdminV2RewardGiveRow[]) => answer(rows));
    expect(
      await payRewardListRowNow({
        storage,
        ownerId: OWNER,
        shown: rewardListFingerprint(saved(storage)),
        rowId: "r1",
        nowMs: before,
        serverPast: true,
        request,
      }),
    ).toEqual({ kind: "blocked", words: NOT_PAYABLE });
    expect(request).not.toHaveBeenCalled();
  });
});

describe("a blocked Give or Pay now leaves a reward an earlier send may have given on its key, and says where Given rewards shows it (#5532 round 2, M2)", () => {
  beforeEach(() => {
    Object.defineProperty(window.navigator, "locks", {
      configurable: true,
      value: {
        request: (
          _name: string,
          _options: unknown,
          task: () => Promise<unknown>,
        ) => task(),
      },
    });
  });

  /** The same storage, except that nothing can be saved. */
  function full(storage: MemoryStorage) {
    return {
      ...storage,
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    };
  }

  it("every blocked message about a reward that may still pay says where Given rewards shows it and ends with the guard", async () => {
    const storage = memoryStorage();
    const createKey = await stuckLater(storage);
    const request = vi.fn(async (rows: AdminV2RewardGiveRow[]) => answer(rows));
    // Give, with r1 sent before with no clear answer: the keys cannot be saved.
    const notSaved = await send(
      full(storage),
      [draft("r2", MEMBER_B)],
      request,
      createKey,
    );
    // Pay now before r1's paid time.
    const notPayable = await payNow(storage, "r1", request, LATER_MS - 1);
    // Pay now this browser cannot save.
    const payNowNotSaved = await payRewardListRowNow({
      storage: full(storage),
      ownerId: OWNER,
      shown: rewardListFingerprint(saved(storage)),
      rowId: "r1",
      nowMs: PAST_DUE,
      request,
    });
    // Give, with r1 retried and answered not given: the earlier send of its
    // key may still pay it, and the keys cannot be saved (the round 3
    // review, R3-L1).
    const retried = memoryStorage();
    const retriedKeys = await retriedNotGiven(retried, "wallet_frozen");
    expect(saved(retried)?.rows).toMatchObject([
      {
        id: "r1",
        key: "admin-reward:k1",
        sent: true,
        answer: { outcome: "not_given", code: "wallet_frozen" },
      },
    ]);
    const retriedNotSaved = await send(
      full(retried),
      [draft("r2", MEMBER_B)],
      request,
      retriedKeys,
    );
    expect(notSaved).toEqual({
      kind: "blocked",
      words: `This browser could not save the list's keys, so nothing was sent. Each reward that may have been given keeps its key. ${CHECK_EACH}`,
    });
    expect(retriedNotSaved).toEqual(notSaved);
    expect(notPayable).toEqual({ kind: "blocked", words: NOT_PAYABLE_KEPT });
    expect(payNowNotSaved).toEqual({
      kind: "blocked",
      words: `This browser could not save Pay now, so nothing was sent, and the reward stays on its key. ${CHECK_IT}`,
    });
    for (const result of [
      notSaved,
      retriedNotSaved,
      notPayable,
      payNowNotSaved,
    ]) {
      const words = result.kind === "blocked" ? result.words : "";
      expect(words).toContain(
        "Given rewards under More filters, with Status set to All statuses",
      );
      expect(words).toMatch(
        /Unless (it|one) shows Cancelled, Not given or Failed there, do not give it again by hand\.$/,
      );
    }
    expect(request).not.toHaveBeenCalled();
    for (const store of [storage, retried]) {
      expect(saved(store)?.rows.map((row) => [row.id, row.key])).toEqual([
        ["r1", "admin-reward:k1"],
      ]);
    }
  });

  it("a blocked message about rewards no earlier send gave says nothing of one: a list of new rewards, a reward never sent, or one done", async () => {
    const request = vi.fn(async (rows: AdminV2RewardGiveRow[]) => answer(rows));
    expect(
      await send(full(memoryStorage()), [draft("r1", MEMBER_A)], request),
    ).toEqual({
      kind: "blocked",
      words:
        "This browser could not save the list's keys, so nothing was sent.",
    });
    const neverSent = memoryStorage();
    await send(neverSent, [draft("r1", MEMBER_A, { pay_at: LATER })], () =>
      Promise.reject(refused(503, "REWARD_SCHEDULE_DISABLED")),
    );
    expect(await payNow(neverSent, "r1", request)).toEqual({
      kind: "blocked",
      words: NOT_PAYABLE,
    });
    expect(request).not.toHaveBeenCalled();
  });

  it("a list whose rewards no send may have given says only what was not sent when this browser cannot save the keys, though some hold a key: a draft a refused Give saved, a first send answered failed, or a given reward beside a released one (round 3, N2)", async () => {
    const request = vi.fn(async (rows: AdminV2RewardGiveRow[]) => answer(rows));
    const plain = {
      kind: "blocked",
      words:
        "This browser could not save the list's keys, so nothing was sent.",
    };
    // A draft a refused Give saved keeps the key it was refused with.
    const refusedDraft = memoryStorage();
    await send(refusedDraft, [draft("r1", MEMBER_A)], () =>
      Promise.reject(refused(409, "ADMIN_ACTOR_PRECONDITION_FAILED")),
    );
    // A first send answered failed kept nothing, and keeps its key.
    const firstFailed = memoryStorage();
    await send(firstFailed, [draft("r1", MEMBER_A)], async (rows) =>
      answer(rows, { [MEMBER_A]: { outcome: "not_given", code: "failed" } }),
    );
    for (const storage of [refusedDraft, firstFailed]) {
      expect(saved(storage)?.rows.map((row) => [row.key, row.sent])).toEqual([
        ["admin-reward:k1", false],
      ]);
      expect(await send(full(storage), [], request)).toEqual(plain);
    }
    // A given reward, sent and keyed, beside one released with no key.
    const givenAndReleased = memoryStorage();
    const createKey = keys();
    await send(
      givenAndReleased,
      [draft("r1", MEMBER_A), draft("r2", MEMBER_B)],
      async (rows) =>
        answer(rows, {
          [MEMBER_B]: { outcome: "not_given", code: "wallet_frozen" },
        }),
      createKey,
    );
    expect(
      saved(givenAndReleased)?.rows.map((row) => [row.key, row.sent]),
    ).toEqual([
      ["admin-reward:k1", true],
      [null, false],
    ]);
    expect(await send(full(givenAndReleased), [], request, createKey)).toEqual(
      plain,
    );
    // A reward kept earlier (done: its key holds what the earlier send kept)
    // beside a draft a refused Give saved, with a new draft. The saved draft
    // keeps the list open, so the kept-earlier row is in it (the round 3
    // review, R3-L1).
    const keptEarlier = memoryStorage();
    const keptKeys = await stuckLater(keptEarlier);
    await send(
      keptEarlier,
      [draft("r2", MEMBER_B)],
      () => Promise.reject(refused(409, "ADMIN_ACTOR_PRECONDITION_FAILED")),
      keptKeys,
    );
    await payNow(keptEarlier, "r1", async (rows) =>
      answer(rows, {
        [MEMBER_A]: { outcome: "not_given", code: "key_conflict" },
      }),
    );
    expect(
      saved(keptEarlier)?.rows.map((row) => [
        row.id,
        row.key,
        row.sent,
        isRewardListRowKeptEarlier(row),
      ]),
    ).toEqual([
      ["r1", "admin-reward:k1", true, true],
      ["r2", "admin-reward:k2", false, false],
    ]);
    expect(
      await send(full(keptEarlier), [draft("r3", MEMBER_C)], request, keptKeys),
    ).toEqual(plain);
    expect(request).not.toHaveBeenCalled();
  });
});
