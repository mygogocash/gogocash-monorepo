import { HttpException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Types } from 'mongoose';

import {
  ADMIN_V2_REWARD_COMPENSATION_MESSAGE,
  ADMIN_V2_REWARD_LIST_OFF_MESSAGE,
  ADMIN_V2_REWARD_LIST_ROWS_MESSAGE,
  ADMIN_V2_REWARD_LIST_SWITCH,
  ADMIN_V2_REWARD_SCHEDULE_OFF_MESSAGE,
  ADMIN_V2_REWARD_SCHEDULE_SWITCH,
} from '@gogocash/contracts';

import { fakeRewardKeyStore } from 'src/test-support/reward-key-store';
import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import { REWARD_BATCH_ENABLED_ENV } from './reward-list-switch';
import { REWARD_SCHEDULE_ENABLED_ENV } from './reward-schedule-switch';
import { RewardListService } from './reward-list.service';
import { MongoRewardListAdapter } from './reward-list.mongo.adapter';

/**
 * #3504 S1 (BE-12): POST /admin/rewards/give, against
 * packages/contracts/src/admin-v2-rewards.ts. The fakes below keep the real
 * writer (commitWalletAdjustment) in the loop: a transaction undoes its writes
 * when its body throws, and a read made inside a transaction also sees rows
 * another writer committed after the plan read (`late*`).
 */

type Row = Record<string, unknown>;
type FakeSession = {
  inTransaction: boolean;
  withTransaction: (body: () => Promise<void>) => Promise<void>;
  endSession: () => Promise<void>;
};
type FakeQuery = {
  lean: () => FakeQuery;
  session: (session: unknown) => FakeQuery;
  exec: () => Promise<unknown>;
};

const ACTOR = { id: 'admin-7', label: 'Admin A', role: 'superadmin' };
const NOW = new Date('2026-11-03T03:00:00.000Z');
const MINUTE = 60_000;
const REASON = 'October quest, 2nd place';
const ENV_NAMES = [
  'REWARD_BATCH_ENABLED',
  'REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED',
  'REWARD_CONVERSION_IDEMPOTENCY_INDEX_READY',
  'PAYOUT_RECORD_DUAL_WRITE_ENABLED',
  'REWARD_SCHEDULE_ENABLED',
] as const;
const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

/** `.lean()` and `.session()` return the query; `.exec()` reads in or out of a transaction. */
function query(read: (inSession: boolean) => unknown): FakeQuery {
  let inSession = false;
  const chain: FakeQuery = {
    lean: () => chain,
    session: (session) => {
      inSession = session !== undefined && session !== null;
      return chain;
    },
    exec: async () => read(inSession),
  };
  return chain;
}

function hashOf(canonical: Row): string {
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

function harness() {
  const members = new Map<string, Row>();
  const adjustments: Row[] = [];
  const conversions: Row[] = [];
  const lateAdjustments: Row[] = [];
  const lateConversions: Row[] = [];
  const scheduled: Row[] = [];
  const lateScheduled: Row[] = [];
  const activity: Array<{ row: Row; inTransaction: boolean }> = [];
  const keys = fakeRewardKeyStore();
  const failures: {
    nextWrite: unknown;
    commitUnknown: boolean;
    /** Runs once after a transaction rolled back: another writer committing meanwhile. */
    afterAbort?: () => void;
    /** The next later-payout insert throws this. */
    nextSchedule?: unknown;
    /** createIndexes on scheduled_rewards rejects with this. */
    indexes?: unknown;
  } = {
    nextWrite: undefined,
    commitUnknown: false,
  };

  const userModel = {
    findOneAndUpdate: jest.fn((filter: Row) => ({
      lean: () => ({
        exec: async () => {
          const stored = members.get(String(filter._id));
          if (!stored) return null;
          // Mongo's `{ merged_into_user_id: null }` matches no stored pointer.
          if (
            filter.merged_into_user_id === null &&
            stored.merged_into_user_id != null
          ) {
            return null;
          }
          return { _id: filter._id, ...stored };
        },
      }),
    })),
    // The read after a lock that matched nothing (`refuseIfMerged`).
    findOne: jest.fn(async (filter: Row) => {
      const stored = members.get(String(filter._id));
      return stored ? { _id: filter._id, ...stored } : null;
    }),
  };
  const findAdjustment = (filter: Row, pool: Row[]) => {
    const hit = pool.find(
      (row) =>
        String(row.user_id) === String(filter.user_id) &&
        row.idempotency_key === filter.idempotency_key,
    );
    return hit ? { ...hit, toObject: () => ({ ...hit }) } : null;
  };
  const walletAdjustmentModel = {
    findOne: jest.fn((filter: Row) =>
      query((inSession) =>
        findAdjustment(
          filter,
          inSession ? [...adjustments, ...lateAdjustments] : adjustments,
        ),
      ),
    ),
    create: jest.fn(async (docs: Row[]) => {
      if (failures.nextWrite !== undefined) {
        const error = failures.nextWrite;
        failures.nextWrite = undefined;
        throw error;
      }
      const row = { _id: new Types.ObjectId(), createdAt: NOW, ...docs[0] };
      adjustments.push(row);
      return [{ ...row, toObject: () => ({ ...row }) }];
    }),
  };
  const conversionModel = {
    findOne: jest.fn((filter: Row) =>
      query(
        (inSession) =>
          (inSession ? [...conversions, ...lateConversions] : conversions).find(
            (row) =>
              row.reward_idempotency_key === filter.reward_idempotency_key,
          ) ?? null,
      ),
    ),
  };
  const findScheduled = (filter: Row, pool: Row[]) =>
    pool.find(
      (row) =>
        String(row.user_id) === String(filter.user_id) &&
        row.idempotency_key === filter.idempotency_key,
    ) ?? null;
  const scheduledRewardModel = {
    findOne: jest.fn((filter: Row) =>
      query((inSession) =>
        findScheduled(
          filter,
          inSession ? [...scheduled, ...lateScheduled] : scheduled,
        ),
      ),
    ),
    create: jest.fn(async (docs: Row[]) => {
      if (failures.nextSchedule !== undefined) {
        const error = failures.nextSchedule;
        failures.nextSchedule = undefined;
        throw error;
      }
      const row = { createdAt: NOW, ...docs[0] };
      scheduled.push(row);
      return [row];
    }),
    createIndexes: jest.fn(async () => {
      if (failures.indexes !== undefined) throw failures.indexes;
    }),
  };
  const adminActivity = {
    appendRequired: jest.fn(async (row: Row, session?: FakeSession) => {
      activity.push({ row, inTransaction: session?.inTransaction === true });
    }),
  };
  const connection = {
    db: undefined,
    startSession: jest.fn(async () => {
      const session: FakeSession = {
        inTransaction: false,
        withTransaction: async (body) => {
          const sizes = [
            adjustments.length,
            activity.length,
            scheduled.length,
          ] as const;
          session.inTransaction = true;
          try {
            await body();
          } catch (error) {
            adjustments.length = sizes[0];
            activity.length = sizes[1];
            scheduled.length = sizes[2];
            const meanwhile = failures.afterAbort;
            failures.afterAbort = undefined;
            meanwhile?.();
            throw error;
          } finally {
            session.inTransaction = false;
          }
          if (failures.commitUnknown) {
            failures.commitUnknown = false;
            throw new Error('Transaction commit result unknown');
          }
        },
        endSession: async () => undefined,
      };
      return session;
    }),
  };
  const service = new RewardListService(
    new MongoRewardListAdapter(
      userModel as never,
      walletAdjustmentModel as never,
      conversionModel as never,
      connection as never,
      adminActivity as never,
      scheduledRewardModel as never,
      keys.refusalModel as never,
      keys.releaseModel as never,
    ),
  );
  const member = (fields: Row = {}): string => {
    const id = new Types.ObjectId().toHexString();
    members.set(id, { market: 'TH', ...fields });
    return id;
  };
  return {
    service,
    member,
    members,
    adjustments,
    conversions,
    lateAdjustments,
    lateConversions,
    activity,
    failures,
    userModel,
    walletAdjustmentModel,
    connection,
    scheduled,
    lateScheduled,
    scheduledRewardModel,
    keys,
  };
}

let keySeq = 0;
function row(user: string, patch: Row = {}): Row {
  keySeq += 1;
  return {
    key: `key-${keySeq}`,
    user,
    reward_kind: 'prize',
    reason: REASON,
    amount: '500.00',
    currency: 'THB',
    ...patch,
  };
}

const give = (
  h: ReturnType<typeof harness>,
  rows: unknown,
  access: AdminGeoAccess = HQ_ACCESS,
  now: Date = NOW,
) => h.service.give(rows, ACTOR, access, now);

async function refusalOf(run: Promise<unknown>): Promise<HttpException> {
  const outcome = await run.then(
    () => null,
    (error: unknown) => error,
  );
  if (!(outcome instanceof HttpException)) {
    throw new Error(
      outcome === null
        ? 'expected the list to be refused, but it was answered'
        : `expected an HTTP refusal, got ${String(outcome)}`,
    );
  }
  return outcome;
}

const codeOf = (refusal: HttpException) => (refusal.getResponse() as Row).code;

const saved: Record<string, string | undefined> = {};
beforeAll(() => {
  for (const name of ENV_NAMES) saved[name] = process.env[name];
});
beforeEach(() => {
  process.env.REWARD_BATCH_ENABLED = '1';
  process.env.REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED = '1';
  process.env.REWARD_CONVERSION_IDEMPOTENCY_INDEX_READY = 'true';
  delete process.env.PAYOUT_RECORD_DUAL_WRITE_ENABLED;
  delete process.env.REWARD_SCHEDULE_ENABLED;
});
afterAll(() => {
  for (const name of ENV_NAMES) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
});

describe('POST /admin/rewards/give: switches and gates (#3504 S1)', () => {
  it('names the switch as the contract does', () => {
    expect(REWARD_BATCH_ENABLED_ENV).toBe(ADMIN_V2_REWARD_LIST_SWITCH);
  });

  it.each<[string, string | undefined]>([
    ['unset', undefined],
    ['"0"', '0'],
    ['"true"', 'true'],
    ['" 1"', ' 1'],
    ['"1 "', '1 '],
  ])(
    'REWARD_BATCH_ENABLED %s > 503 REWARD_BATCH_DISABLED, nothing read or written',
    async (_label, value) => {
      if (value === undefined) delete process.env.REWARD_BATCH_ENABLED;
      else process.env.REWARD_BATCH_ENABLED = value;
      const h = harness();

      const refusal = await refusalOf(give(h, [row(h.member())]));

      expect(refusal.getStatus()).toBe(503);
      expect(refusal.getResponse()).toEqual({
        code: 'REWARD_BATCH_DISABLED',
        message: ADMIN_V2_REWARD_LIST_OFF_MESSAGE,
      });
      expect(h.walletAdjustmentModel.findOne).not.toHaveBeenCalled();
      expect(h.connection.startSession).not.toHaveBeenCalled();
      expect(h.adjustments).toEqual([]);
      expect(h.activity).toEqual([]);
    },
  );

  it('the list switch on but the reward record switch off > 503 REWARD_BATCH_DISABLED', async () => {
    delete process.env.REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED;
    const h = harness();

    const refusal = await refusalOf(give(h, [row(h.member())]));

    expect(refusal.getStatus()).toBe(503);
    expect(codeOf(refusal)).toBe('REWARD_BATCH_DISABLED');
    expect(h.adjustments).toEqual([]);
  });

  it('the idempotency index not ready > 503, nothing read or written', async () => {
    delete process.env.REWARD_CONVERSION_IDEMPOTENCY_INDEX_READY;
    const h = harness();

    const refusal = await refusalOf(give(h, [row(h.member())]));

    expect(refusal.getStatus()).toBe(503);
    expect(codeOf(refusal)).toBe(
      'REWARD_CONVERSION_IDEMPOTENCY_INDEX_NOT_READY',
    );
    expect(h.walletAdjustmentModel.findOne).not.toHaveBeenCalled();
  });

  it('a country-scoped admin > 403 "Minting stays HQ-only." with nothing read; with the switch off the 503 comes first', async () => {
    const h = harness();

    const refusal = await refusalOf(give(h, [row(h.member())], TH_ACCESS));
    expect(refusal.getStatus()).toBe(403);
    expect(refusal.message).toBe('Minting stays HQ-only.');
    expect(h.walletAdjustmentModel.findOne).not.toHaveBeenCalled();

    process.env.REWARD_BATCH_ENABLED = '0';
    const first = await refusalOf(give(h, [row(h.member())], TH_ACCESS));
    expect(first.getStatus()).toBe(503);
  });
});

describe('POST /admin/rewards/give: the 400s, before anything is written (#3504 S1)', () => {
  it.each<[string, (member: string) => unknown]>([
    ['missing', () => undefined],
    ['not a list', () => 'rows'],
    ['empty', () => []],
    ['51 rows', (member) => Array.from({ length: 51 }, () => row(member))],
  ])('rows %s > 400 with the rows message', async (_label, rowsFor) => {
    const h = harness();

    const refusal = await refusalOf(give(h, rowsFor(h.member())));

    expect(refusal.getStatus()).toBe(400);
    expect(refusal.message).toBe(ADMIN_V2_REWARD_LIST_ROWS_MESSAGE);
    expect(codeOf(refusal)).toBeUndefined();
    expect(h.walletAdjustmentModel.findOne).not.toHaveBeenCalled();
  });

  it('a malformed row > 400 naming the row, nothing read or written', async () => {
    const h = harness();
    const a = h.member();

    const refusal = await refusalOf(
      give(h, [row(a), row(a, { amount: '1.005' })]),
    );

    expect(refusal.message).toBe(
      'Row 2: amount must be above 0 with at most 2 decimals, written as text like 100 or 100.50. Nothing in the list was given.',
    );
    expect(h.walletAdjustmentModel.findOne).not.toHaveBeenCalled();
    expect(h.adjustments).toEqual([]);
  });

  it("a compensation row > 400 with the single give's words", async () => {
    const h = harness();

    const refusal = await refusalOf(
      give(h, [row(h.member(), { reward_kind: 'compensation' })]),
    );

    expect(refusal.message).toBe(
      `Row 1: ${ADMIN_V2_REWARD_COMPENSATION_MESSAGE} Nothing in the list was given.`,
    );
  });

  it.each<[string, string, string]>([
    ['THB', '10000.01', '10,000.00'],
    ['USD', '300.01', '300.00'],
  ])(
    'a %s row of %s > 400 REWARD_OVER_CAP',
    async (currency, amount, capText) => {
      const h = harness();

      const refusal = await refusalOf(
        give(h, [row(h.member(), { amount, currency })]),
      );

      expect(refusal.getResponse()).toEqual({
        code: 'REWARD_OVER_CAP',
        message: `Row 1: amount must be at most ${capText} ${currency} per reward. Nothing in the list was given.`,
      });
      expect(h.adjustments).toEqual([]);
    },
  );

  it.each<[string, string, number]>([
    ['THB', '10000.00', 10000],
    ['USD', '300.00', 300],
  ])(
    'a %s row of %s > paid (the cap itself is allowed)',
    async (currency, amount, stored) => {
      const h = harness();

      const answer = await give(h, [row(h.member(), { amount, currency })]);

      expect(answer.results[0]).toMatchObject({ outcome: 'paid' });
      expect(h.adjustments).toEqual([
        expect.objectContaining({ amount: stored, currency }),
      ]);
    },
  );

  it("a member's rows over 10,000.00 THB in one list > 400 REWARD_OVER_CAP naming the member and the rows, nothing written", async () => {
    const h = harness();
    const a = h.member();

    const refusal = await refusalOf(
      give(h, [row(a, { amount: '6000.00' }), row(a, { amount: '4000.01' })]),
    );

    expect(refusal.getResponse()).toEqual({
      code: 'REWARD_OVER_CAP',
      message: `Rows 1 and 2: member ${a} would get 10,000.01 THB in this list, over the 10,000.00 THB one member can get in one list. Nothing in the list was given.`,
    });
    expect(h.adjustments).toEqual([]);
  });

  it('the member cap is per currency: 10,000.00 THB and 300.00 USD to one member both pay', async () => {
    const h = harness();
    const a = h.member();

    const answer = await give(h, [
      row(a, { amount: '10000.00' }),
      row(a, { amount: '300.00', currency: 'USD' }),
    ]);

    expect(answer.counts).toEqual({ paid: 2, scheduled: 0, not_given: 0 });
    expect(h.adjustments).toHaveLength(2);
  });

  it("the member cap ignores the ID's case", async () => {
    const h = harness();
    const a = h.member();

    const refusal = await refusalOf(
      give(h, [
        row(a.toUpperCase(), { amount: '6000.00' }),
        row(a, { amount: '4000.01' }),
      ]),
    );

    expect(codeOf(refusal)).toBe('REWARD_OVER_CAP');
  });

  it('a repeated key > 400 naming the earlier row', async () => {
    const h = harness();

    const refusal = await refusalOf(
      give(h, [
        row(h.member(), { key: 'dup' }),
        row(h.member(), { key: 'dup' }),
      ]),
    );

    expect(refusal.message).toBe(
      'Row 2: key is already used by row 1. Nothing in the list was given.',
    );
  });
});

describe('POST /admin/rewards/give: pay_at (S2 pays later; S1 refuses a later row) (#3504 S1)', () => {
  const at = (offsetMs: number) =>
    new Date(NOW.getTime() + offsetMs).toISOString();

  it('a new row that pays later > 503 REWARD_SCHEDULE_DISABLED, nothing in the list written', async () => {
    const h = harness();

    const refusal = await refusalOf(
      give(h, [row(h.member()), row(h.member(), { pay_at: at(10 * MINUTE) })]),
    );

    expect(refusal.getStatus()).toBe(503);
    expect(refusal.getResponse()).toEqual({
      code: 'REWARD_SCHEDULE_DISABLED',
      message: ADMIN_V2_REWARD_SCHEDULE_OFF_MESSAGE,
    });
    expect(h.connection.startSession).not.toHaveBeenCalled();
    expect(h.adjustments).toEqual([]);
  });

  it.each<[string, number, string]>([
    ['more than 5 minutes past', -6 * MINUTE, 'pay_at must be now or later.'],
    [
      'more than 90 days ahead',
      91 * 24 * 60 * MINUTE,
      'pay_at must be at most 90 days ahead.',
    ],
  ])(
    'a new row with pay_at %s > 400 naming the row',
    async (_label, offset, problem) => {
      const h = harness();

      const refusal = await refusalOf(
        give(h, [row(h.member(), { pay_at: at(offset) })]),
      );

      expect(refusal.message).toBe(
        `Row 1: ${problem} Nothing in the list was given.`,
      );
      expect(h.adjustments).toEqual([]);
    },
  );

  it("a row with pay_at up to 5 minutes past pays now, and its pay_at is in the key's effect", async () => {
    const h = harness();
    const payAtMs = NOW.getTime() - 2 * MINUTE;

    const answer = await give(h, [
      row(h.member(), { pay_at: new Date(payAtMs).toISOString() }),
    ]);

    expect(answer.results[0]).toMatchObject({
      outcome: 'paid',
      replayed: false,
    });
    expect(h.adjustments[0].idempotency_effect_hash).toBe(
      hashOf({
        amount: 500,
        currency: 'THB',
        pay_at: payAtMs,
        reason: REASON,
        reference: null,
        reward_kind: 'prize',
        type: 'credit',
      }),
    );
  });

  it('the same list sent again after its pay_at passed replays instead of answering 400', async () => {
    const h = harness();
    const rows = [row(h.member(), { pay_at: at(-2 * MINUTE) })];
    const first = await give(h, rows);

    const later = await give(
      h,
      rows,
      HQ_ACCESS,
      new Date(NOW.getTime() + 60 * MINUTE),
    );

    expect(later.results[0]).toEqual({ ...first.results[0], replayed: true });
    expect(h.adjustments).toHaveLength(1);
  });

  it('the same key sent with a pay_at after being paid without one is key_conflict', async () => {
    const h = harness();
    const a = h.member();
    await give(h, [row(a, { key: 'k-pay-at' })]);

    const again = await give(h, [
      row(a, { key: 'k-pay-at', pay_at: at(-1 * MINUTE) }),
    ]);

    expect(again.results[0]).toMatchObject({
      outcome: 'not_given',
      code: 'key_conflict',
      replayed: false,
    });
    expect(h.adjustments).toHaveLength(1);
  });
});

describe('POST /admin/rewards/give: outcomes, in the order sent (#3504 S1)', () => {
  it('pays each row on its own, with counts that add up', async () => {
    const h = harness();
    const a = h.member();
    const frozen = h.member({ wallet_frozen: true });
    const closed = h.member({
      anonymized_at: new Date('2026-10-30T00:00:00.000Z'),
    });
    const unknown = new Types.ObjectId().toHexString();

    const answer = await give(h, [
      row(a),
      row(frozen),
      row(unknown),
      row(closed),
      row(a, { amount: '50.50' }),
    ]);

    expect(answer.results.map((r) => [r.outcome, r.code ?? null])).toEqual([
      ['paid', null],
      ['not_given', 'wallet_frozen'],
      ['not_given', 'member_not_found'],
      ['not_given', 'account_closed'],
      ['paid', null],
    ]);
    expect(answer.counts).toEqual({ paid: 2, scheduled: 0, not_given: 3 });
    expect(answer.results.every((r) => r.replayed === false)).toBe(true);
    expect([answer.results[0].record_id, answer.results[4].record_id]).toEqual(
      h.adjustments.map((adjustment) => String(adjustment._id)),
    );
  });

  it.each<[string, Row]>([
    ['anonymized', { anonymized_at: new Date('2026-10-30T00:00:00.000Z') }],
    [
      'scheduled for deletion',
      { deletion_scheduled_for: new Date('2026-11-30T00:00:00.000Z') },
    ],
    [
      'merged into another account',
      { merged_into_user_id: new Types.ObjectId() },
    ],
  ])(
    'a member whose account is %s > account_closed, nothing written',
    async (_label, fields) => {
      const h = harness();

      const answer = await give(h, [row(h.member(fields))]);

      expect(answer.results[0]).toMatchObject({
        outcome: 'not_given',
        code: 'account_closed',
      });
      expect(h.adjustments).toEqual([]);
    },
  );

  it('a closed account with a frozen wallet is account_closed, not wallet_frozen', async () => {
    const h = harness();
    const closedFrozen = h.member({
      deletion_scheduled_for: new Date('2026-11-30T00:00:00.000Z'),
      wallet_frozen: true,
    });

    const answer = await give(h, [row(closedFrozen)]);

    expect(answer.results[0].code).toBe('account_closed');
  });

  // #5376 (founder, 3 Nov 2026): every admin credit refuses a disabled
  // account, read from the row the writer locks; the other rows still pay.
  it('a disabled member is account_disabled, nothing written, and the other rows still pay (#5376)', async () => {
    const h = harness();
    const a = h.member();
    const disabled = h.member({ disabled: true });

    const answer = await give(h, [row(a), row(disabled), row(a)]);

    expect(answer.results.map((r) => [r.outcome, r.code ?? null])).toEqual([
      ['paid', null],
      ['not_given', 'account_disabled'],
      ['paid', null],
    ]);
    expect(answer.results[1].replayed).toBe(false);
    expect(answer.counts).toEqual({ paid: 2, scheduled: 0, not_given: 1 });
    expect(
      h.adjustments.map((adjustment) => String(adjustment.user_id)),
    ).toEqual([a, a]);
    expect(
      h.activity.find((entry) => entry.row.action === 'reward.list_given')?.row
        .metadata,
    ).toMatchObject({ not_given_codes: { account_disabled: 1 } });
  });

  it.each<[string, string, Row]>([
    [
      'anonymized and disabled',
      'account_closed',
      {
        anonymized_at: new Date('2026-10-30T00:00:00.000Z'),
        disabled: true,
      },
    ],
    [
      'merged and disabled',
      'account_closed',
      { merged_into_user_id: new Types.ObjectId(), disabled: true },
    ],
    [
      'disabled and frozen',
      'account_disabled',
      { disabled: true, wallet_frozen: true },
    ],
    ['disabled: false', 'paid', { disabled: false }],
    ['disabled: "true" (not the literal true)', 'paid', { disabled: 'true' }],
  ])(
    'a member %s > %s (closed, then disabled, then frozen) (#5376)',
    async (_label, expected, fields) => {
      const h = harness();

      const answer = await give(h, [row(h.member(fields))]);

      expect(answer.results[0].code ?? answer.results[0].outcome).toBe(
        expected,
      );
    },
  );

  it('answers the member ID in lower case', async () => {
    const h = harness();
    const a = h.member();

    const answer = await give(h, [row(a.toUpperCase())]);

    expect(answer.results[0]).toMatchObject({ user: a, outcome: 'paid' });
  });
});

describe('POST /admin/rewards/give: idempotency (#3504 S1)', () => {
  it('the same list again: every paid row replayed with its first record id, nothing written, no member lock taken', async () => {
    const h = harness();
    const rows = [row(h.member()), row(h.member())];
    const first = await give(h, rows);
    const locks = h.userModel.findOneAndUpdate.mock.calls.length;
    const sessions = h.connection.startSession.mock.calls.length;

    const again = await give(h, rows);

    expect(again.results).toEqual(
      first.results.map((result) => ({ ...result, replayed: true })),
    );
    expect(again.counts).toEqual(first.counts);
    expect(h.adjustments).toHaveLength(2);
    expect(h.userModel.findOneAndUpdate.mock.calls.length).toBe(locks);
    // Only the list's own Platform activity transaction.
    expect(h.connection.startSession.mock.calls.length).toBe(sessions + 1);
  });

  it('a row that was not given is checked again in full, never replayed', async () => {
    const h = harness();
    const frozen = h.member({ wallet_frozen: true });
    const rows = [row(frozen)];
    await give(h, rows);
    h.members.set(frozen, { market: 'TH', wallet_frozen: false });

    const again = await give(h, rows);

    expect(again.results[0]).toMatchObject({
      outcome: 'paid',
      replayed: false,
    });
  });

  it.each<[string, Row]>([
    ['another amount', { amount: '51.00' }],
    ['another kind', { reward_kind: 'giveaway' }],
    ['another reason', { reason: 'Other reason' }],
    ['another reference', { reference: 'QUEST-OCT-3' }],
    ['another currency', { currency: 'USD' }],
  ])(
    'a key this member holds for %s > key_conflict, nothing written',
    async (_label, patch) => {
      const h = harness();
      const a = h.member();
      await give(h, [row(a, { key: 'k-held', amount: '50.00' })]);

      const again = await give(h, [
        row(a, { key: 'k-held', amount: '50.00', ...patch }),
      ]);

      expect(again.results[0]).toMatchObject({
        outcome: 'not_given',
        code: 'key_conflict',
        replayed: false,
      });
      expect(h.adjustments).toHaveLength(1);
    },
  );

  it('a key a reward conversion holds, for any member > key_conflict, no member lock taken', async () => {
    const h = harness();
    h.conversions.push({
      _id: new Types.ObjectId(),
      reward_idempotency_key: 'k-conversion',
      user_id: new Types.ObjectId(h.member()),
    });

    const answer = await give(h, [row(h.member(), { key: 'k-conversion' })]);

    expect(answer.results[0].code).toBe('key_conflict');
    expect(h.userModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(h.adjustments).toEqual([]);
  });

  it('a key a conversion takes between the plan and the write > key_conflict, rolled back', async () => {
    const h = harness();
    h.lateConversions.push({ reward_idempotency_key: 'k-late-conversion' });

    const answer = await give(h, [
      row(h.member(), { key: 'k-late-conversion' }),
    ]);

    expect(answer.results[0].code).toBe('key_conflict');
    expect(h.adjustments).toEqual([]);
    expect(
      h.activity.filter(
        (entry) => entry.row.action === 'conversion.reward_granted',
      ),
    ).toEqual([]);
  });

  it('a key a single Create Reward used for this member > key_conflict (that effect has no pay_at)', async () => {
    const h = harness();
    const a = h.member();
    h.adjustments.push({
      _id: new Types.ObjectId(),
      user_id: new Types.ObjectId(a),
      type: 'credit',
      amount: 500,
      currency: 'THB',
      reason: REASON,
      reward_kind: 'prize',
      idempotency_key: 'k-single',
      idempotency_effect_hash: hashOf({
        amount: 500,
        currency: 'THB',
        reason: REASON,
        reference: null,
        reward_kind: 'prize',
        type: 'credit',
      }),
    });

    const answer = await give(h, [row(a, { key: 'k-single' })]);

    expect(answer.results[0].code).toBe('key_conflict');
    expect(h.adjustments).toHaveLength(1);
  });

  it('a row another list paid between the plan and the write > paid, replayed, nothing written', async () => {
    const h = harness();
    const a = h.member();
    const raced = {
      _id: new Types.ObjectId(),
      user_id: new Types.ObjectId(a),
      idempotency_key: 'k-race',
      idempotency_effect_hash: hashOf({
        amount: 500,
        currency: 'THB',
        pay_at: null,
        reason: REASON,
        reference: null,
        reward_kind: 'prize',
        type: 'credit',
      }),
    };
    h.lateAdjustments.push(raced);

    const answer = await give(h, [row(a, { key: 'k-race' })]);

    expect(answer.results[0]).toMatchObject({
      outcome: 'paid',
      record_id: String(raced._id),
      replayed: true,
    });
    expect(h.walletAdjustmentModel.create).not.toHaveBeenCalled();
  });
});

describe('POST /admin/rewards/give: a write that fails (#3504 S1)', () => {
  it('a write that throws and left nothing > failed, and the next rows still pay', async () => {
    const h = harness();
    h.failures.nextWrite = new Error('lock timed out');

    const answer = await give(h, [row(h.member()), row(h.member())]);

    expect(answer.results.map((r) => [r.outcome, r.code ?? null])).toEqual([
      ['not_given', 'failed'],
      ['paid', null],
    ]);
    expect(h.adjustments).toHaveLength(1);
  });

  it('a write whose commit result is unknown but that did commit > paid', async () => {
    const h = harness();
    h.failures.commitUnknown = true;

    const answer = await give(h, [row(h.member())]);

    expect(answer.results[0]).toMatchObject({
      outcome: 'paid',
      replayed: false,
    });
    expect(answer.results[0].record_id).toBe(String(h.adjustments[0]._id));
  });
});

/**
 * #3504 S2 C0, from the S1 money review: the in-transaction key_conflict path
 * (LOW-1(a)), conflict rows skip the pay_at window and the schedule check
 * (LOW-1(b)), and `replayed` after a failed write (INFO-1).
 */
describe('POST /admin/rewards/give: the S1 review carryover (#3504 S2 C0)', () => {
  const otherHash = hashOf({
    amount: 999,
    currency: 'THB',
    pay_at: null,
    reason: REASON,
    reference: null,
    reward_kind: 'prize',
    type: 'credit',
  });
  const sameHash = hashOf({
    amount: 500,
    currency: 'THB',
    pay_at: null,
    reason: REASON,
    reference: null,
    reward_kind: 'prize',
    type: 'credit',
  });
  const at = (offsetMs: number) =>
    new Date(NOW.getTime() + offsetMs).toISOString();

  it('LOW-1(a): a key another list took for another amount between the plan and the write > key_conflict, nothing written', async () => {
    const h = harness();
    const a = h.member();
    h.lateAdjustments.push({
      _id: new Types.ObjectId(),
      user_id: new Types.ObjectId(a),
      idempotency_key: 'k-late-other',
      idempotency_effect_hash: otherHash,
    });

    const answer = await give(h, [row(a, { key: 'k-late-other' })]);

    expect(answer.results[0]).toEqual({
      key: 'k-late-other',
      user: a,
      outcome: 'not_given',
      code: 'key_conflict',
      replayed: false,
    });
    expect(h.walletAdjustmentModel.create).not.toHaveBeenCalled();
    expect(
      h.activity.filter(
        (entry) => entry.row.action === 'conversion.reward_granted',
      ),
    ).toEqual([]);
  });

  it("LOW-1(a): a key another list took for another amount while this row's own write failed > key_conflict, never paid", async () => {
    const h = harness();
    const a = h.member();
    h.failures.nextWrite = new Error('connection reset');
    h.failures.afterAbort = () => {
      h.adjustments.push({
        _id: new Types.ObjectId(),
        user_id: new Types.ObjectId(a),
        idempotency_key: 'k-failed-other',
        idempotency_effect_hash: otherHash,
      });
    };

    const answer = await give(h, [row(a, { key: 'k-failed-other' })]);

    expect(answer.results[0]).toEqual({
      key: 'k-failed-other',
      user: a,
      outcome: 'not_given',
      code: 'key_conflict',
      replayed: false,
    });
    expect(h.adjustments).toHaveLength(1);
  });

  it('LOW-1(b): a conflict row with pay_at 10 minutes ahead skips the schedule check: key_conflict while the other row pays', async () => {
    const h = harness();
    const a = h.member();
    await give(h, [row(a, { key: 'k-conflict-ahead', amount: '50.00' })]);

    const answer = await give(h, [
      row(a, {
        key: 'k-conflict-ahead',
        amount: '51.00',
        pay_at: at(10 * MINUTE),
      }),
      row(h.member()),
    ]);

    expect(answer.results.map((r) => [r.outcome, r.code ?? null])).toEqual([
      ['not_given', 'key_conflict'],
      ['paid', null],
    ]);
    expect(h.adjustments).toHaveLength(2);
  });

  it('LOW-1(b): a conflict row with pay_at 6 minutes past skips the window check: key_conflict while the other row pays', async () => {
    const h = harness();
    const a = h.member();
    await give(h, [row(a, { key: 'k-conflict-past', amount: '50.00' })]);

    const answer = await give(h, [
      row(a, {
        key: 'k-conflict-past',
        amount: '51.00',
        pay_at: at(-6 * MINUTE),
      }),
      row(h.member()),
    ]);

    expect(answer.results.map((r) => [r.outcome, r.code ?? null])).toEqual([
      ['not_given', 'key_conflict'],
      ['paid', null],
    ]);
    expect(h.adjustments).toHaveLength(2);
  });

  it("INFO-1: a row another identical list paid while this row's own write failed > paid, replayed", async () => {
    const h = harness();
    const a = h.member();
    const raced = {
      _id: new Types.ObjectId(),
      user_id: new Types.ObjectId(a),
      idempotency_key: 'k-failed-same',
      idempotency_effect_hash: sameHash,
    };
    h.failures.nextWrite = new Error('write conflict retries spent');
    h.failures.afterAbort = () => {
      h.adjustments.push(raced);
    };

    const answer = await give(h, [row(a, { key: 'k-failed-same' })]);

    expect(answer.results[0]).toEqual({
      key: 'k-failed-same',
      user: a,
      outcome: 'paid',
      record_id: String(raced._id),
      replayed: true,
    });
    expect(h.adjustments).toEqual([raced]);
  });
});

describe('POST /admin/rewards/give: Platform activity (#3504 S1)', () => {
  it("one conversion.reward_granted row per paid row, in that row's own transaction", async () => {
    const h = harness();
    const a = h.member();

    const answer = await give(h, [
      row(a),
      row(h.member({ wallet_frozen: true })),
    ]);

    expect(
      h.activity.filter(
        (entry) => entry.row.action === 'conversion.reward_granted',
      ),
    ).toEqual([
      {
        row: expect.objectContaining({
          actor_type: 'admin',
          actor_id: 'admin-7',
          entity_type: 'wallet_adjustment',
          entity_id: answer.results[0].record_id,
          metadata: expect.objectContaining({
            source: 'reward_list',
            user_id: a,
            amount: 500,
            currency: 'THB',
            reward_kind: 'prize',
            reason: REASON,
            reference: null,
          }),
        }),
        inTransaction: true,
      },
    ]);
  });

  it('one reward.list_given row per list with the counts, in its own transaction', async () => {
    const h = harness();
    const unknown = new Types.ObjectId().toHexString();

    await give(h, [row(h.member()), row(unknown)]);

    expect(
      h.activity.filter((entry) => entry.row.action === 'reward.list_given'),
    ).toEqual([
      {
        row: expect.objectContaining({
          actor_type: 'admin',
          actor_id: 'admin-7',
          actor_label: 'Admin A',
          entity_type: 'reward_list',
          metadata: {
            rows: 2,
            paid: 1,
            scheduled: 0,
            not_given: 1,
            replayed: 0,
            not_given_codes: { member_not_found: 1 },
          },
        }),
        inTransaction: true,
      },
    ]);
  });

  it('no list row on a 503 or a 400', async () => {
    const h = harness();
    process.env.REWARD_BATCH_ENABLED = '0';
    await refusalOf(give(h, [row(h.member())]));
    process.env.REWARD_BATCH_ENABLED = '1';
    await refusalOf(give(h, []));

    expect(h.activity).toEqual([]);
  });
});

/**
 * #3504 S2 (BE-12): a new row whose pay_at is later than now is kept as a
 * later payout (scheduled_rewards) while REWARD_SCHEDULE_ENABLED is on. The
 * worker pays it (scheduled-reward-payout.service.spec.ts).
 */
describe('POST /admin/rewards/give: a row that pays later (#3504 S2)', () => {
  const at = (offsetMs: number) =>
    new Date(NOW.getTime() + offsetMs).toISOString();
  /** A row paying 10 minutes after NOW. */
  const later = (user: string, patch: Row = {}) =>
    row(user, { pay_at: at(10 * MINUTE), ...patch });
  const scheduledActions = (h: ReturnType<typeof harness>) =>
    h.activity.filter((entry) => entry.row.action === 'reward.scheduled');
  const keptHash = (payAtMs: number) =>
    hashOf({
      amount: 500,
      currency: 'THB',
      pay_at: payAtMs,
      reason: REASON,
      reference: null,
      reward_kind: 'prize',
      type: 'credit',
    });

  beforeEach(() => {
    process.env.REWARD_SCHEDULE_ENABLED = '1';
  });

  it('names the switch as the contract does', () => {
    expect(REWARD_SCHEDULE_ENABLED_ENV).toBe(ADMIN_V2_REWARD_SCHEDULE_SWITCH);
  });

  it.each<[string, string | undefined]>([
    ['unset', undefined],
    ['"0"', '0'],
    ['"true"', 'true'],
    ['" 1"', ' 1'],
  ])(
    'REWARD_SCHEDULE_ENABLED %s > a new later row is 503 REWARD_SCHEDULE_DISABLED, nothing in the list written',
    async (_label, value) => {
      if (value === undefined) delete process.env.REWARD_SCHEDULE_ENABLED;
      else process.env.REWARD_SCHEDULE_ENABLED = value;
      const h = harness();

      const refusal = await refusalOf(
        give(h, [row(h.member()), later(h.member())]),
      );

      expect(refusal.getStatus()).toBe(503);
      expect(refusal.getResponse()).toEqual({
        code: 'REWARD_SCHEDULE_DISABLED',
        message: ADMIN_V2_REWARD_SCHEDULE_OFF_MESSAGE,
      });
      expect(h.connection.startSession).not.toHaveBeenCalled();
      expect(h.adjustments).toEqual([]);
      expect(h.scheduled).toEqual([]);
    },
  );

  it('a new later row is kept: scheduled_id and pay_at in UTC, no reward record, no balance change, one reward.scheduled row in its transaction', async () => {
    const h = harness();
    const a = h.member();
    const payAtMs = NOW.getTime() + 10 * MINUTE;

    const answer = await give(h, [
      row(a, {
        key: 'k-later',
        amount: '250.50',
        pay_at: new Date(payAtMs).toISOString(),
      }),
    ]);

    expect(h.scheduled).toHaveLength(1);
    const [kept] = h.scheduled;
    expect(answer.results).toEqual([
      {
        key: 'k-later',
        user: a,
        outcome: 'scheduled',
        scheduled_id: String(kept._id),
        pay_at: '2026-11-03T03:10:00.000Z',
        replayed: false,
      },
    ]);
    expect(answer.counts).toEqual({ paid: 0, scheduled: 1, not_given: 0 });
    expect(h.adjustments).toEqual([]);
    expect(String(kept.user_id)).toBe(a);
    expect(kept).toMatchObject({
      idempotency_key: 'k-later',
      idempotency_effect_hash: hashOf({
        amount: 250.5,
        currency: 'THB',
        pay_at: payAtMs,
        reason: REASON,
        reference: null,
        reward_kind: 'prize',
        type: 'credit',
      }),
      reward_kind: 'prize',
      reason: REASON,
      amount_minor: 25_050,
      currency: 'THB',
      pay_at: new Date(payAtMs),
      status: 'scheduled',
      admin_id: 'admin-7',
      admin_name: 'Admin A',
      attempts: 0,
    });
    expect(kept).not.toHaveProperty('reference');
    expect(scheduledActions(h)).toEqual([
      {
        row: expect.objectContaining({
          actor_type: 'admin',
          actor_id: 'admin-7',
          actor_label: 'Admin A',
          entity_type: 'scheduled_reward',
          entity_id: String(kept._id),
          metadata: expect.objectContaining({
            source: 'reward_list',
            user_id: a,
            amount: 250.5,
            currency: 'THB',
            pay_at: '2026-11-03T03:10:00.000Z',
          }),
        }),
        inTransaction: true,
      },
    ]);
  });

  it('a pay_at written with an offset is answered and kept in UTC', async () => {
    const h = harness();

    const answer = await give(h, [
      row(h.member(), { pay_at: '2026-11-03T10:30:00+07:00' }),
    ]);

    expect(answer.results[0]).toMatchObject({
      outcome: 'scheduled',
      pay_at: '2026-11-03T03:30:00.000Z',
    });
    expect(h.scheduled[0].pay_at).toEqual(new Date('2026-11-03T03:30:00.000Z'));
  });

  it('rows paying now and later settle on their own, in order, and the list row counts the kept one', async () => {
    const h = harness();
    const a = h.member();
    const frozen = h.member({ wallet_frozen: true });

    const answer = await give(h, [row(a), later(a), later(frozen)]);

    expect(answer.results.map((r) => [r.outcome, r.code ?? null])).toEqual([
      ['paid', null],
      ['scheduled', null],
      ['not_given', 'wallet_frozen'],
    ]);
    expect(answer.counts).toEqual({ paid: 1, scheduled: 1, not_given: 1 });
    expect(h.adjustments).toHaveLength(1);
    expect(h.scheduled).toHaveLength(1);
    expect(
      h.activity.find((entry) => entry.row.action === 'reward.list_given')?.row
        .metadata,
    ).toMatchObject({ rows: 3, paid: 1, scheduled: 1, not_given: 1 });
  });

  it.each<[string, Row | null, string]>([
    ['whose wallet is frozen', { wallet_frozen: true }, 'wallet_frozen'],
    [
      'whose account is anonymized',
      { anonymized_at: new Date('2026-10-30T00:00:00.000Z') },
      'account_closed',
    ],
    [
      'whose account is scheduled for deletion',
      { deletion_scheduled_for: new Date('2026-11-30T00:00:00.000Z') },
      'account_closed',
    ],
    [
      'whose account was merged into another',
      { merged_into_user_id: new Types.ObjectId() },
      'account_closed',
    ],
    [
      'whose account is disabled (#5376)',
      { disabled: true },
      'account_disabled',
    ],
    ['that does not exist', null, 'member_not_found'],
  ])(
    'a later row to a member %s > not_given %s, nothing kept',
    async (_label, fields, code) => {
      const h = harness();
      const user =
        fields === null ? new Types.ObjectId().toHexString() : h.member(fields);

      const answer = await give(h, [later(user)]);

      expect(answer.results[0]).toMatchObject({
        outcome: 'not_given',
        code,
        replayed: false,
      });
      expect(h.scheduled).toEqual([]);
      expect(scheduledActions(h)).toEqual([]);
    },
  );

  it('a later row to a closed account with a frozen wallet is account_closed (closed is checked first)', async () => {
    const h = harness();
    const closedFrozen = h.member({
      deletion_scheduled_for: new Date('2026-11-30T00:00:00.000Z'),
      wallet_frozen: true,
    });

    const answer = await give(h, [later(closedFrozen)]);

    expect(answer.results[0].code).toBe('account_closed');
  });

  it.each<[string, string, Row]>([
    [
      'anonymized and disabled',
      'account_closed',
      {
        anonymized_at: new Date('2026-10-30T00:00:00.000Z'),
        disabled: true,
      },
    ],
    [
      'disabled and frozen',
      'account_disabled',
      { disabled: true, wallet_frozen: true },
    ],
  ])(
    'a later row to a member %s > %s (closed, then disabled, then frozen) (#5376)',
    async (_label, code, fields) => {
      const h = harness();

      const answer = await give(h, [later(h.member(fields))]);

      expect(answer.results[0].code).toBe(code);
      expect(h.scheduled).toEqual([]);
    },
  );

  it('the same list again before its time: replayed as scheduled with its first scheduled_id, nothing written, no member lock taken', async () => {
    const h = harness();
    const rows = [later(h.member())];
    const first = await give(h, rows);
    const locks = h.userModel.findOneAndUpdate.mock.calls.length;

    const again = await give(
      h,
      rows,
      HQ_ACCESS,
      new Date(NOW.getTime() + 5 * MINUTE),
    );

    expect(again.results).toEqual([{ ...first.results[0], replayed: true }]);
    expect(again.counts).toEqual({ paid: 0, scheduled: 1, not_given: 0 });
    expect(h.scheduled).toHaveLength(1);
    expect(h.userModel.findOneAndUpdate.mock.calls.length).toBe(locks);
  });

  it('the same list again after the payout paid: still scheduled with its first scheduled_id, never paid again (the contract)', async () => {
    const h = harness();
    const a = h.member();
    const rows = [later(a)];
    const first = await give(h, rows);
    // The worker paid it: a record under the same key and effect, and the
    // payout marked paid.
    const [kept] = h.scheduled;
    h.adjustments.push({
      _id: new Types.ObjectId(),
      user_id: new Types.ObjectId(a),
      idempotency_key: kept.idempotency_key,
      idempotency_effect_hash: kept.idempotency_effect_hash,
    });
    kept.status = 'paid';

    const again = await give(
      h,
      rows,
      HQ_ACCESS,
      new Date(NOW.getTime() + 60 * MINUTE),
    );

    expect(again.results).toEqual([{ ...first.results[0], replayed: true }]);
    expect(h.adjustments).toHaveLength(1);
    expect(h.scheduled).toHaveLength(1);
  });

  it.each<[string, Row]>([
    ['another pay_at', { pay_at: at(20 * MINUTE) }],
    ['another amount', { amount: '501.00' }],
    ['no pay_at (paying now)', { pay_at: undefined }],
  ])(
    'a key a later payout holds, sent with %s > key_conflict, nothing written',
    async (_label, patch) => {
      const h = harness();
      const a = h.member();
      await give(h, [later(a, { key: 'k-kept' })]);

      const again = await give(h, [
        { ...later(a, { key: 'k-kept' }), ...patch },
      ]);

      expect(again.results[0]).toMatchObject({
        outcome: 'not_given',
        code: 'key_conflict',
        replayed: false,
      });
      expect(h.scheduled).toHaveLength(1);
      expect(h.adjustments).toEqual([]);
    },
  );

  it('a row another list kept between the plan and the write > scheduled, replayed, nothing written', async () => {
    const h = harness();
    const a = h.member();
    const payAtMs = NOW.getTime() + 10 * MINUTE;
    const raced = {
      _id: new Types.ObjectId(),
      user_id: new Types.ObjectId(a),
      idempotency_key: 'k-raced-keep',
      idempotency_effect_hash: keptHash(payAtMs),
      pay_at: new Date(payAtMs),
    };
    h.lateScheduled.push(raced);

    const answer = await give(h, [
      row(a, { key: 'k-raced-keep', pay_at: new Date(payAtMs).toISOString() }),
    ]);

    expect(answer.results[0]).toEqual({
      key: 'k-raced-keep',
      user: a,
      outcome: 'scheduled',
      scheduled_id: String(raced._id),
      pay_at: '2026-11-03T03:10:00.000Z',
      replayed: true,
    });
    expect(h.scheduledRewardModel.create).not.toHaveBeenCalled();
    expect(scheduledActions(h)).toEqual([]);
  });

  it('a later row whose key another list paid now, for another effect, between the plan and the write > key_conflict, nothing kept', async () => {
    const h = harness();
    const a = h.member();
    h.lateAdjustments.push({
      _id: new Types.ObjectId(),
      user_id: new Types.ObjectId(a),
      idempotency_key: 'k-raced-paid',
      idempotency_effect_hash: hashOf({
        amount: 500,
        currency: 'THB',
        pay_at: null,
        reason: REASON,
        reference: null,
        reward_kind: 'prize',
        type: 'credit',
      }),
    });

    const answer = await give(h, [later(a, { key: 'k-raced-paid' })]);

    expect(answer.results[0]).toMatchObject({
      outcome: 'not_given',
      code: 'key_conflict',
    });
    expect(h.scheduled).toEqual([]);
  });

  it('a later row whose key a reward conversion took between the plan and the write > key_conflict, nothing kept', async () => {
    const h = harness();
    h.lateConversions.push({ reward_idempotency_key: 'k-raced-conversion' });

    const answer = await give(h, [
      later(h.member(), { key: 'k-raced-conversion' }),
    ]);

    expect(answer.results[0]).toMatchObject({
      outcome: 'not_given',
      code: 'key_conflict',
    });
    expect(h.scheduled).toEqual([]);
  });

  it('a payout write that throws and left nothing > failed, and the next rows still settle', async () => {
    const h = harness();
    h.failures.nextSchedule = new Error('lock timed out');

    const answer = await give(h, [later(h.member()), later(h.member())]);

    expect(answer.results.map((r) => [r.outcome, r.code ?? null])).toEqual([
      ['not_given', 'failed'],
      ['scheduled', null],
    ]);
    expect(h.scheduled).toHaveLength(1);
  });

  it("a row another identical list kept while this row's own write failed > scheduled, replayed", async () => {
    const h = harness();
    const a = h.member();
    const payAtMs = NOW.getTime() + 10 * MINUTE;
    const raced = {
      _id: new Types.ObjectId(),
      user_id: new Types.ObjectId(a),
      idempotency_key: 'k-raced-failed-keep',
      idempotency_effect_hash: keptHash(payAtMs),
      pay_at: new Date(payAtMs),
    };
    h.failures.nextSchedule = new Error('write conflict retries spent');
    h.failures.afterAbort = () => {
      h.scheduled.push(raced);
    };

    const answer = await give(h, [
      row(a, {
        key: 'k-raced-failed-keep',
        pay_at: new Date(payAtMs).toISOString(),
      }),
    ]);

    expect(answer.results[0]).toEqual({
      key: 'k-raced-failed-keep',
      user: a,
      outcome: 'scheduled',
      scheduled_id: String(raced._id),
      pay_at: '2026-11-03T03:10:00.000Z',
      replayed: true,
    });
    expect(h.scheduled).toEqual([raced]);
  });

  it('builds the payouts indexes before the first one is kept; when that fails nothing in the list is written', async () => {
    const h = harness();
    h.failures.indexes = new Error('index build failed');

    await expect(give(h, [row(h.member()), later(h.member())])).rejects.toThrow(
      'index build failed',
    );

    expect(h.adjustments).toEqual([]);
    expect(h.scheduled).toEqual([]);
    expect(h.activity).toEqual([]);
  });

  it('a list with no later row builds no payouts index', async () => {
    const h = harness();

    await give(h, [row(h.member())]);

    expect(h.scheduledRewardModel.createIndexes).not.toHaveBeenCalled();
  });

  it("the member cap counts a later row with the rows paying now in the same list (the contract's adminV2RewardListProblem)", async () => {
    const h = harness();
    const a = h.member();

    const refusal = await refusalOf(
      give(h, [row(a, { amount: '6000.00' }), later(a, { amount: '4000.01' })]),
    );

    expect(refusal.getResponse()).toEqual({
      code: 'REWARD_OVER_CAP',
      message: `Rows 1 and 2: member ${a} would get 10,000.01 THB in this list, over the 10,000.00 THB one member can get in one list. Nothing in the list was given.`,
    });
    expect(h.scheduled).toEqual([]);
  });

  it('each list is counted on its own: what an earlier list kept for a member does not count in the next list', async () => {
    const h = harness();
    const a = h.member();
    await give(h, [later(a, { amount: '10000.00' })]);

    const answer = await give(h, [row(a, { amount: '10000.00' })]);

    expect(answer.results[0]).toMatchObject({ outcome: 'paid' });
    expect(h.scheduled).toHaveLength(1);
    expect(h.adjustments).toHaveLength(1);
  });
});

/**
 * #3504 S2b C0, from the S2a money review: the read-again after a failed
 * keep tells a payout another list kept for another effect (LOW-2(a)), and a
 * row paying now reads the payouts inside its transaction (INFO-1).
 */
describe('POST /admin/rewards/give: the S2a review carryover (#3504 S2b C0)', () => {
  const payAtMs = NOW.getTime() + 10 * MINUTE;
  const effectHash = (ms: number | null) =>
    hashOf({
      amount: 500,
      currency: 'THB',
      pay_at: ms,
      reason: REASON,
      reference: null,
      reward_kind: 'prize',
      type: 'credit',
    });

  beforeEach(() => {
    process.env.REWARD_SCHEDULE_ENABLED = '1';
  });

  it("LOW-2(a): a key another list kept for another effect while this row's own keep failed > key_conflict, not replayed, nothing kept by this list", async () => {
    const h = harness();
    const a = h.member();
    const other = {
      _id: new Types.ObjectId(),
      user_id: new Types.ObjectId(a),
      idempotency_key: 'k-failed-keep-other',
      idempotency_effect_hash: effectHash(payAtMs + MINUTE),
      pay_at: new Date(payAtMs + MINUTE),
    };
    h.failures.nextSchedule = new Error('write conflict retries spent');
    h.failures.afterAbort = () => {
      h.scheduled.push(other);
    };

    const answer = await give(h, [
      row(a, {
        key: 'k-failed-keep-other',
        pay_at: new Date(payAtMs).toISOString(),
      }),
    ]);

    expect(answer.results[0]).toEqual({
      key: 'k-failed-keep-other',
      user: a,
      outcome: 'not_given',
      code: 'key_conflict',
      replayed: false,
    });
    expect(h.scheduled).toEqual([other]);
    expect(
      h.activity.filter((entry) => entry.row.action === 'reward.scheduled'),
    ).toEqual([]);
  });

  it('INFO-1: a row paying now whose key another list kept as a later payout for another effect since the plan > key_conflict, nothing paid', async () => {
    const h = harness();
    const a = h.member();
    h.lateScheduled.push({
      _id: new Types.ObjectId(),
      user_id: new Types.ObjectId(a),
      idempotency_key: 'k-kept-meanwhile',
      idempotency_effect_hash: effectHash(payAtMs),
      pay_at: new Date(payAtMs),
    });

    const answer = await give(h, [row(a, { key: 'k-kept-meanwhile' })]);

    expect(answer.results[0]).toEqual({
      key: 'k-kept-meanwhile',
      user: a,
      outcome: 'not_given',
      code: 'key_conflict',
      replayed: false,
    });
    expect(h.walletAdjustmentModel.create).not.toHaveBeenCalled();
    expect(h.adjustments).toEqual([]);
  });

  it('INFO-1: a row paying now whose key another list kept for the same effect since the plan pays once; that payout finds this record at its time', async () => {
    const h = harness();
    const a = h.member();
    const pastMs = NOW.getTime() - MINUTE;
    h.lateScheduled.push({
      _id: new Types.ObjectId(),
      user_id: new Types.ObjectId(a),
      idempotency_key: 'k-kept-same',
      idempotency_effect_hash: effectHash(pastMs),
      pay_at: new Date(pastMs),
    });

    const answer = await give(h, [
      row(a, { key: 'k-kept-same', pay_at: new Date(pastMs).toISOString() }),
    ]);

    expect(answer.results[0]).toMatchObject({
      outcome: 'paid',
      replayed: false,
    });
    expect(h.adjustments).toHaveLength(1);
  });
});

/**
 * #5484 (founder answer 4 Nov 2026, option B): a list row refused for a
 * reason that is final for its key is recorded after its own transaction
 * aborted (the key, the member, the admin from the session, the row code),
 * the first refusal only, so a money approver can later release the key. A
 * released key never pays or schedules again: the row answers key_conflict.
 */
describe('POST /admin/rewards/give: refused keys are recorded, released keys never pay (#5484)', () => {
  const at = (offsetMs: number) =>
    new Date(NOW.getTime() + offsetMs).toISOString();
  const OTHER_ACTOR = { id: 'admin-9', label: 'Admin B', role: 'superadmin' };

  it('records each row refused for a closed account, a frozen wallet or a missing member, and nothing for the rest', async () => {
    const h = harness();
    const a = h.member();
    const frozen = h.member({ wallet_frozen: true });
    const closed = h.member({
      anonymized_at: new Date('2026-10-30T00:00:00.000Z'),
    });
    const merged = h.member({ merged_into_user_id: new Types.ObjectId() });
    const unknown = new Types.ObjectId().toHexString();
    const rows = [row(a), row(frozen), row(unknown), row(closed), row(merged)];

    const answer = await give(h, rows);

    expect(answer.results.map((r) => r.code ?? r.outcome)).toEqual([
      'paid',
      'wallet_frozen',
      'member_not_found',
      'account_closed',
      'account_closed',
    ]);
    const recorded = (key: unknown, user: string, code: string) => ({
      _id: expect.any(Types.ObjectId),
      idempotency_key: key,
      user_id: new Types.ObjectId(user),
      actor_id: ACTOR.id,
      actor_label: ACTOR.label,
      code,
      source: 'list',
      createdAt: expect.any(Date),
    });
    expect(h.keys.refusals).toEqual([
      recorded(rows[1].key, frozen, 'wallet_frozen'),
      recorded(rows[2].key, unknown, 'member_not_found'),
      recorded(rows[3].key, closed, 'account_closed'),
      recorded(rows[4].key, merged, 'account_closed'),
    ]);
    // Upserts with no session: never part of a row's transaction.
    expect(h.keys.refusalWrites.map((write) => write.options)).toEqual(
      Array.from({ length: 4 }, () => ({ upsert: true })),
    );
  });

  it('records a row refused for a disabled account, paying now or later, as account_disabled (#5376)', async () => {
    process.env.REWARD_SCHEDULE_ENABLED = '1';
    const h = harness();
    const disabled = h.member({ disabled: true });
    const rows = [row(disabled), row(disabled, { pay_at: at(10 * MINUTE) })];

    const answer = await give(h, rows);

    expect(answer.results.map((r) => r.code)).toEqual([
      'account_disabled',
      'account_disabled',
    ]);
    expect(
      h.keys.refusals.map((r) => [r.idempotency_key, r.code, r.source]),
    ).toEqual([
      [rows[0].key, 'account_disabled', 'list'],
      [rows[1].key, 'account_disabled', 'list'],
    ]);
  });

  it('records a later row refused when it is kept (closed, frozen, missing member)', async () => {
    process.env.REWARD_SCHEDULE_ENABLED = '1';
    const h = harness();
    const closed = h.member({
      deletion_scheduled_for: new Date('2026-11-30T00:00:00.000Z'),
    });
    const frozen = h.member({ wallet_frozen: true });
    const unknown = new Types.ObjectId().toHexString();
    const rows = [closed, frozen, unknown].map((user) =>
      row(user, { pay_at: at(10 * MINUTE) }),
    );

    const answer = await give(h, rows);

    expect(answer.results.map((r) => r.code)).toEqual([
      'account_closed',
      'wallet_frozen',
      'member_not_found',
    ]);
    expect(h.keys.refusals.map((r) => [r.idempotency_key, r.code])).toEqual([
      [rows[0].key, 'account_closed'],
      [rows[1].key, 'wallet_frozen'],
      [rows[2].key, 'member_not_found'],
    ]);
  });

  it('never records a paid row, a replayed row, a key_conflict or a failed row', async () => {
    const h = harness();
    const a = h.member();
    const paid = row(a);
    await give(h, [paid]);
    h.conversions.push({
      _id: new Types.ObjectId(),
      reward_idempotency_key: 'key-held-by-conversion',
    });
    h.failures.nextWrite = new Error('lock timed out');

    const answer = await give(h, [
      row(h.member()),
      paid,
      row(a, { key: 'key-held-by-conversion' }),
    ]);

    expect(answer.results.map((r) => r.code ?? r.outcome)).toEqual([
      'failed',
      'paid',
      'key_conflict',
    ]);
    expect(h.keys.refusals).toEqual([]);
    expect(h.keys.refusalWrites).toEqual([]);
  });

  it('when a record cannot be written, every row is answered exactly as without it', async () => {
    const h = harness();
    const reference = harness();
    h.keys.failures.refusalWrite = new Error('connection reset');
    const frozenA = h.member({ wallet_frozen: true });
    const frozenB = reference.member({ wallet_frozen: true });

    const answer = await give(h, [row(frozenA), row(h.member())]);
    const plain = await give(reference, [
      row(frozenB),
      row(reference.member()),
    ]);

    const shape = (results: typeof answer.results) =>
      results.map(({ outcome, code, replayed }) => ({
        outcome,
        code,
        replayed,
      }));
    expect(shape(answer.results)).toEqual(shape(plain.results));
    expect(answer.counts).toEqual(plain.counts);
    expect(h.keys.refusals).toEqual([]);
    expect(reference.keys.refusals).toHaveLength(1);
  });

  it('a later refusal of the same key by another admin never overwrites the first record', async () => {
    const h = harness();
    const frozen = h.member({ wallet_frozen: true });
    const first = row(frozen);

    await give(h, [first]);
    await h.service.give([first], OTHER_ACTOR, HQ_ACCESS, NOW);

    expect(h.keys.refusals).toHaveLength(1);
    expect(h.keys.refusals[0]).toMatchObject({
      idempotency_key: first.key,
      actor_id: ACTOR.id,
      user_id: new Types.ObjectId(frozen),
    });
  });

  it('a released key paying now > key_conflict, read under the member lock, nothing paid and nothing recorded', async () => {
    const h = harness();
    const a = h.member();
    const released = row(a);
    h.keys.seedRelease(String(released.key), a);

    const answer = await give(h, [released, row(a)]);

    expect(answer.results.map((r) => r.code ?? r.outcome)).toEqual([
      'key_conflict',
      'paid',
    ]);
    expect(h.adjustments).toHaveLength(1);
    expect(h.keys.refusals).toEqual([]);
    expect(h.keys.releaseReads).toEqual(
      expect.arrayContaining([{ key: released.key, inSession: true }]),
    );
  });

  it('a released key paying later > key_conflict, nothing kept', async () => {
    process.env.REWARD_SCHEDULE_ENABLED = '1';
    const h = harness();
    const a = h.member();
    const released = row(a, { pay_at: at(10 * MINUTE) });
    h.keys.seedRelease(String(released.key), a);

    const answer = await give(h, [released]);

    expect(answer.results[0]).toMatchObject({
      outcome: 'not_given',
      code: 'key_conflict',
      replayed: false,
    });
    expect(h.scheduled).toEqual([]);
    expect(h.keys.releaseReads).toEqual([
      { key: released.key, inSession: true },
    ]);
  });
});

/**
 * #5484 review LOW-2: a list row whose key the server recorded as refused for
 * another member is key_conflict, read under the row's member lock, paying
 * now or later. The same member's retry pays.
 */
describe('POST /admin/rewards/give: a key recorded as refused for another member (#5484 review)', () => {
  const at = (offsetMs: number) =>
    new Date(NOW.getTime() + offsetMs).toISOString();

  it('paying now > key_conflict, nothing paid, read in the transaction', async () => {
    const h = harness();
    const a = h.member();
    const other = row(a);
    h.keys.seedRefusal(String(other.key), new Types.ObjectId().toHexString());

    const answer = await give(h, [other]);

    expect(answer.results[0]).toMatchObject({
      outcome: 'not_given',
      code: 'key_conflict',
    });
    expect(h.adjustments).toEqual([]);
    expect(h.keys.refusalReads).toEqual([{ key: other.key, inSession: true }]);
  });

  it('paying later > key_conflict, nothing kept', async () => {
    process.env.REWARD_SCHEDULE_ENABLED = '1';
    const h = harness();
    const a = h.member();
    const other = row(a, { pay_at: at(10 * MINUTE) });
    h.keys.seedRefusal(String(other.key), new Types.ObjectId().toHexString());

    const answer = await give(h, [other]);

    expect(answer.results[0]).toMatchObject({
      outcome: 'not_given',
      code: 'key_conflict',
    });
    expect(h.scheduled).toEqual([]);
  });

  it("the same member's retry of a refused row pays", async () => {
    const h = harness();
    const a = h.member();
    const retry = row(a);
    h.keys.seedRefusal(String(retry.key), a, { code: 'wallet_frozen' });

    const answer = await give(h, [retry]);

    expect(answer.results[0].outcome).toBe('paid');
    expect(h.adjustments).toHaveLength(1);
  });
});

/**
 * #5862 R-M1: no admin credit goes to the acting admin's own member account.
 * Review round 1, L-3: a new row to that account is that row's `not_given`
 * `own_account`, final for its key, and the other rows pay. Each row's own
 * transaction checks the locked member row again, so a change between the
 * read and the write pays nothing and answers the same code, never `failed`
 * (which the browser would send again, under the same key, forever).
 */
describe('POST /admin/rewards/give: a row to the admin own member account (#5862 R-M1)', () => {
  const ADMIN = { ...ACTOR, email: 'owner@gogocash.co' };
  const giveAs = (
    h: ReturnType<typeof harness>,
    rows: unknown,
    actor: Row = ADMIN,
  ) => h.service.give(rows, actor as never, HQ_ACCESS, NOW);
  /** The fake reads members for the list's own-account check. */
  function withFind(h: ReturnType<typeof harness>, after?: () => void) {
    const find = jest.fn((filter: Row) => ({
      lean: () => ({
        exec: async () => {
          const ids = (filter._id as { $in: unknown[] }).$in.map(String);
          const found = ids
            .filter((id) => h.members.has(id))
            .map((id) => ({ _id: id, email: h.members.get(id)?.email }));
          after?.();
          return found;
        },
      }),
    }));
    (h.userModel as unknown as Row).find = find;
    return find;
  }

  it('a new row to the admin own member account, beside another member > that row is not_given own_account with nothing written for it, and the other row pays', async () => {
    const h = harness();
    withFind(h);
    const own = h.member({ email: '  Owner@GoGoCash.co ' });
    const other = h.member({ email: 'member@example.com' });

    const answer = await giveAs(h, [row(other), row(own)]);

    expect(answer.results.map((r) => [r.outcome, r.code ?? null])).toEqual([
      ['paid', null],
      ['not_given', 'own_account'],
    ]);
    expect(answer.results[1].replayed).toBe(false);
    expect(answer.counts).toEqual({ paid: 1, scheduled: 0, not_given: 1 });
    expect(h.adjustments).toHaveLength(1);
    expect(String(h.adjustments[0].user_id)).toBe(other);
    // The own row never opens a transaction, and is never recorded as a
    // refused key (#5484 records member-state refusals only).
    expect(h.connection.startSession).toHaveBeenCalledTimes(2);
    expect(h.keys.refusals).toEqual([]);
    const list = h.activity.find(
      (event) => event.row.action === 'reward.list_given',
    );
    expect(list?.row.metadata).toMatchObject({
      not_given: 1,
      not_given_codes: { own_account: 1 },
    });
  });

  it('a later row to the admin own member account > not_given own_account, nothing kept, and the schedule switch is not asked', async () => {
    delete process.env.REWARD_SCHEDULE_ENABLED;
    const h = harness();
    withFind(h);
    const own = h.member({ email: 'owner@gogocash.co' });

    const answer = await giveAs(h, [
      row(own, {
        pay_at: new Date(NOW.getTime() + 10 * MINUTE).toISOString(),
      }),
    ]);

    expect(answer.results[0]).toMatchObject({
      outcome: 'not_given',
      code: 'own_account',
      replayed: false,
    });
    expect(h.scheduled).toEqual([]);
    expect(h.adjustments).toEqual([]);
  });

  it('rows to other members only > paid as before', async () => {
    const h = harness();
    withFind(h);
    const a = h.member({ email: 'a@example.com' });
    const b = h.member();

    const answer = await giveAs(h, [row(a), row(b)]);

    expect(answer.counts).toEqual({ paid: 2, scheduled: 0, not_given: 0 });
    expect(h.adjustments).toHaveLength(2);
  });

  it('the same list sent again after a row to that account was paid (before this rule) > replayed, not refused', async () => {
    const h = harness();
    const own = h.member({ email: 'owner@gogocash.co' });
    const rows = [row(own)];
    // Paid before the rule, by an admin session with no email.
    const first = await giveAs(h, rows, ACTOR);
    withFind(h);

    const again = await giveAs(h, rows);

    expect(again.results).toEqual(
      first.results.map((result) => ({ ...result, replayed: true })),
    );
    expect(h.adjustments).toHaveLength(1);
  });

  it('the member becomes the admin own account between the read and the write > the row is not paid and answers own_account, never failed (its own transaction refuses it)', async () => {
    const h = harness();
    const own = h.member({ email: 'member@example.com' });
    withFind(h, () => {
      h.members.set(own, { ...h.members.get(own), email: 'owner@gogocash.co' });
    });

    const answer = await giveAs(h, [row(own)]);

    expect(answer.counts).toEqual({ paid: 0, scheduled: 0, not_given: 1 });
    expect(answer.results[0]).toMatchObject({
      outcome: 'not_given',
      code: 'own_account',
      replayed: false,
    });
    expect(h.adjustments).toEqual([]);
  });

  it('L-3, the stuck list: a row whose member became the admin own account mid-request, and the same list sent again > own_account both times, never a refusal of the whole list, and the other row pays once', async () => {
    const h = harness();
    const other = h.member({ email: 'member@example.com' });
    const own = h.member({ email: 'member2@example.com' });
    let reads = 0;
    withFind(h, () => {
      reads += 1;
      if (reads === 1) {
        h.members.set(own, {
          ...h.members.get(own),
          email: 'owner@gogocash.co',
        });
      }
    });
    // The browser keeps both keys and sends the same rows again.
    const rows = [row(other), row(own)];

    const first = await giveAs(h, rows);
    const again = await giveAs(h, rows);

    expect(first.results.map((r) => [r.outcome, r.code ?? null])).toEqual([
      ['paid', null],
      ['not_given', 'own_account'],
    ]);
    expect(again.results).toEqual([
      { ...first.results[0], replayed: true },
      first.results[1],
    ]);
    expect(h.adjustments).toHaveLength(1);
    expect(String(h.adjustments[0].user_id)).toBe(other);
  });

  it('a later row whose member becomes the admin own account between the read and the write > not kept (keepPayout refuses it)', async () => {
    process.env.REWARD_SCHEDULE_ENABLED = '1';
    const h = harness();
    const own = h.member({ email: 'member@example.com' });
    withFind(h, () => {
      h.members.set(own, { ...h.members.get(own), email: 'owner@gogocash.co' });
    });

    const answer = await giveAs(h, [
      row(own, { pay_at: new Date(NOW.getTime() + 10 * MINUTE).toISOString() }),
    ]);

    expect(answer.counts).toEqual({ paid: 0, scheduled: 0, not_given: 1 });
    expect(answer.results[0]).toMatchObject({
      outcome: 'not_given',
      code: 'own_account',
    });
    expect(h.scheduled).toEqual([]);
  });

  it('an admin session with no email > no member read, the list pays as before', async () => {
    const h = harness();
    const find = withFind(h);
    const a = h.member({ email: 'owner@gogocash.co' });

    await giveAs(h, [row(a)], ACTOR);

    expect(find).not.toHaveBeenCalled();
    expect(h.adjustments).toHaveLength(1);
  });
});
