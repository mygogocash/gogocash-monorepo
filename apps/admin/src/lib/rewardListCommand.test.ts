// @vitest-environment happy-dom
/**
 * The durable list command (#4373 slice 2a): one key per reward, saved
 * before the request leaves and kept until the server proves that reward's
 * outcome; the per-row release table; whole-list refusals keeping every key.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AdminV2RewardGiveRow } from "@gogocash/contracts";

import {
  closeRewardList,
  readRewardListCommand,
  removeRewardListRow,
  rewardListFingerprint,
  sendRewardList,
  type RewardListCommand,
  type RewardListDraft,
  type RewardListIntent,
} from "./rewardListCommand";

const OWNER = "admin-1";
const LIST_KEY = "gogocash.admin.rewardList.v1";
const SINGLE_KEY = "gogocash.admin.pendingRewardGrant.v1";
const MEMBER_A = "665f0c0ffee00000000000a1";
const MEMBER_B = "665f0c0ffee00000000000a4";
const CHANGED =
  "This list changed in another tab. Check it below, then press Give again.";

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
    ).toEqual({
      kind: "blocked",
      words:
        "This reward may have been given: give the list again to get its answer. It cannot be removed.",
    });
    expect(saved(unclear)?.rows.map((row) => row.key)).toEqual([
      "admin-reward:k1",
    ]);
  });

  it("closes a list only once every reward has an answer", async () => {
    const storage = memoryStorage();
    const createKey = keys();
    await send(storage, [draft("r1", MEMBER_A)], lost, createKey);
    const close = () =>
      closeRewardList({
        storage,
        ownerId: OWNER,
        shown: rewardListFingerprint(saved(storage)),
      });
    expect(await close()).toEqual({
      kind: "blocked",
      words:
        "Some rewards have no clear answer yet. Give the list again to get their answers before you close it.",
    });
    await send(
      storage,
      [],
      async (rows) =>
        answer(rows, {
          [MEMBER_A]: { outcome: "not_given", code: "account_closed" },
        }),
      createKey,
    );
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

  it("a re-send refused before any write gives each row back its earlier answer, so a retried not given reward can still be removed", async () => {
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
      answer: { outcome: "not_given", code: "wallet_frozen" },
    });
    const removed = await removeRewardListRow({
      storage,
      ownerId: OWNER,
      shown: rewardListFingerprint(saved(storage)),
      rowId: "r1",
    });
    expect(removed.kind).toBe("saved");
  });
});
