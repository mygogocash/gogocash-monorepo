import { Logger } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Types } from 'mongoose';

import { fakeRewardKeyStore } from 'src/test-support/reward-key-store';
import { ScheduledRewardPayoutService } from './scheduled-reward-payout.service';
import { MongoScheduledRewardPayoutAdapter } from './scheduled-reward-payout.mongo.adapter';

/**
 * #3504 S2 (BE-12): the worker that pays a later payout at its time, against
 * packages/contracts/src/admin-v2-rewards.ts. The fakes keep the real writer
 * (commitWalletAdjustmentWithOutcome) in the loop. A transaction undoes its
 * writes when its body throws, as Mongo does, and a read made inside a
 * transaction also sees rows another writer committed after the worker's own
 * read (`late*`). `afterClaim` changes the payout right after the worker took
 * it, as a cancel or another worker would.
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
type FindOptions = {
  session?: FakeSession;
  sort?: Row;
  returnDocument?: 'before' | 'after';
};

const NOW = new Date('2026-11-03T03:00:00.000Z');
const MINUTE = 60_000;
const PAY_AT = new Date(NOW.getTime() - MINUTE);
const REASON = 'October quest, 2nd place';
const NOTHING = { paid: 0, not_given: 0, failed: 0, retried: 0, skipped: 0 };
const ENV_NAMES = [
  'REWARD_SCHEDULE_ENABLED',
  'REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED',
  'REWARD_CONVERSION_IDEMPOTENCY_INDEX_READY',
  'PAYOUT_RECORD_DUAL_WRITE_ENABLED',
] as const;

function hashOf(canonical: Row): string {
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

/** The key's effect the reward list kept for a 500.00 THB prize paying at `payAt`. */
function listHash(payAt: Date): string {
  return hashOf({
    amount: 500,
    currency: 'THB',
    pay_at: payAt.getTime(),
    reason: REASON,
    reference: null,
    reward_kind: 'prize',
    type: 'credit',
  });
}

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

/** The filter shapes the worker sends: equality, $lte, $exists, $nin and $or. */
function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([field, wanted]) => {
    if (field === '$or') {
      return (wanted as Row[]).some((branch) => matches(row, branch));
    }
    const value = row[field];
    if (
      wanted !== null &&
      typeof wanted === 'object' &&
      !(wanted instanceof Types.ObjectId)
    ) {
      const op = wanted as Row;
      if ('$lte' in op) {
        return (
          value instanceof Date &&
          value.getTime() <= (op.$lte as Date).getTime()
        );
      }
      if ('$exists' in op) return (value !== undefined) === op.$exists;
      if ('$nin' in op) {
        return !(op.$nin as unknown[]).some(
          (item) => String(item) === String(value),
        );
      }
      throw new Error(`the fake does not read ${JSON.stringify(op)}`);
    }
    return String(value) === String(wanted);
  });
}

function apply(row: Row, update: Row): void {
  Object.assign(row, (update.$set as Row | undefined) ?? {});
  for (const field of Object.keys((update.$unset as Row | undefined) ?? {})) {
    delete row[field];
  }
  for (const [field, step] of Object.entries(
    (update.$inc as Row | undefined) ?? {},
  )) {
    row[field] = Number(row[field] ?? 0) + Number(step);
  }
}

function harness() {
  const members = new Map<string, Row>();
  const payouts: Row[] = [];
  const adjustments: Row[] = [];
  const lateAdjustments: Row[] = [];
  const conversions: Row[] = [];
  const lateConversions: Row[] = [];
  const activity: Array<{ row: Row; inTransaction: boolean }> = [];
  const payoutWrites: Array<{ update: Row; inTransaction: boolean }> = [];
  const failures: {
    /** The next reward record insert throws this. */
    nextWrite?: unknown;
    /** Every reward record insert throws this. */
    everyWrite?: unknown;
    /** The next transaction commits, then reports an unknown result. */
    commitUnknown?: boolean;
    /** createIndexes rejects with this. */
    indexes?: unknown;
    /** Runs once on the stored payout right after the worker took it. */
    afterClaim?: (stored: Row) => void;
  } = {};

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
      const failure = failures.everyWrite ?? failures.nextWrite;
      if (failure !== undefined) {
        failures.nextWrite = undefined;
        throw failure;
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
  const scheduledRewardModel = {
    createIndexes: jest.fn(async () => {
      if (failures.indexes !== undefined) throw failures.indexes;
    }),
    findOneAndUpdate: jest.fn(
      (filter: Row, update: Row, options: FindOptions = {}) => ({
        lean: () => ({
          exec: async () => {
            const found = payouts.filter((row) => matches(row, filter));
            if (options.sort) {
              found.sort(
                (a, b) =>
                  (a.pay_at as Date).getTime() - (b.pay_at as Date).getTime() ||
                  String(a._id).localeCompare(String(b._id)),
              );
            }
            payoutWrites.push({
              update,
              inTransaction: options.session?.inTransaction === true,
            });
            const stored = found[0];
            if (!stored) return null;
            const before = { ...stored };
            apply(stored, update);
            const after = { ...stored };
            // Only the worker's claim sorts.
            if (options.sort && failures.afterClaim) {
              const meanwhile = failures.afterClaim;
              failures.afterClaim = undefined;
              meanwhile(stored);
            }
            return options.returnDocument === 'after' ? after : before;
          },
        }),
      }),
    ),
    updateOne: jest.fn((filter: Row, update: Row) => ({
      exec: async () => {
        const stored = payouts.find((row) => matches(row, filter));
        if (stored) apply(stored, update);
        return { matchedCount: stored ? 1 : 0 };
      },
    })),
    findOne: jest.fn((filter: Row) =>
      query(() => {
        const hit = payouts.find((row) => matches(row, filter));
        return hit ? { ...hit } : null;
      }),
    ),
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
          const saved = {
            adjustments: adjustments.length,
            activity: activity.length,
            payouts: payouts.map((row) => ({ ...row })),
          };
          session.inTransaction = true;
          try {
            await body();
          } catch (error) {
            adjustments.length = saved.adjustments;
            activity.length = saved.activity;
            payouts.splice(0, payouts.length, ...saved.payouts);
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
  const keys = fakeRewardKeyStore();
  const service = new ScheduledRewardPayoutService(
    new MongoScheduledRewardPayoutAdapter(
      scheduledRewardModel as never,
      userModel as never,
      walletAdjustmentModel as never,
      conversionModel as never,
      connection as never,
      adminActivity as never,
      keys.releaseModel as never,
    ),
  );
  const member = (fields: Row = {}): string => {
    const id = new Types.ObjectId().toHexString();
    members.set(id, { market: 'TH', ...fields });
    return id;
  };
  let keySeq = 0;
  /** A later payout as the reward list keeps it: 500.00 THB, a prize, due a minute ago. */
  const payout = (user: string, fields: Row = {}): Row => {
    keySeq += 1;
    const payAt = (fields.pay_at as Date | undefined) ?? PAY_AT;
    const stored: Row = {
      _id: new Types.ObjectId(),
      user_id: new Types.ObjectId(user),
      idempotency_key: `payout-key-${keySeq}`,
      idempotency_effect_hash: listHash(payAt),
      reward_kind: 'prize',
      reason: REASON,
      amount_minor: 50_000,
      currency: 'THB',
      pay_at: payAt,
      status: 'scheduled',
      admin_id: 'admin-7',
      admin_name: 'Admin A',
      attempts: 0,
      ...fields,
    };
    payouts.push(stored);
    return stored;
  };
  return {
    service,
    member,
    payout,
    payouts,
    adjustments,
    lateAdjustments,
    conversions,
    lateConversions,
    activity,
    payoutWrites,
    failures,
    userModel,
    walletAdjustmentModel,
    scheduledRewardModel,
    keys,
  };
}

/** The payout as stored now (a rollback replaces the stored objects). */
const stateOf = (h: ReturnType<typeof harness>, row: Row) =>
  h.payouts.find((stored) => String(stored._id) === String(row._id));
const actions = (h: ReturnType<typeof harness>, action: string) =>
  h.activity.filter((entry) => entry.row.action === action);

const saved: Record<string, string | undefined> = {};
beforeAll(() => {
  for (const name of ENV_NAMES) saved[name] = process.env[name];
});
/**
 * #3504 S2b C0 (S2a review LOW-1): the worker reads Date.now() for how long
 * its tick has run. Held still here, so every test keeps its injected `now`;
 * a test moves `wallMs` to make the tick take time.
 */
let wallMs = NOW.getTime();
beforeEach(() => {
  wallMs = NOW.getTime();
  jest.spyOn(Date, 'now').mockImplementation(() => wallMs);
  process.env.REWARD_SCHEDULE_ENABLED = '1';
  process.env.REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED = '1';
  process.env.REWARD_CONVERSION_IDEMPOTENCY_INDEX_READY = 'true';
  delete process.env.PAYOUT_RECORD_DUAL_WRITE_ENABLED;
});
afterEach(() => {
  jest.restoreAllMocks();
});
afterAll(() => {
  for (const name of ENV_NAMES) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
});

describe('ScheduledRewardPayoutService.payDue: when it may pay (#3504 S2)', () => {
  it.each<[string, Record<string, string | undefined>]>([
    ['REWARD_SCHEDULE_ENABLED unset', { REWARD_SCHEDULE_ENABLED: undefined }],
    ['REWARD_SCHEDULE_ENABLED "0"', { REWARD_SCHEDULE_ENABLED: '0' }],
    ['REWARD_SCHEDULE_ENABLED "true"', { REWARD_SCHEDULE_ENABLED: 'true' }],
    ['REWARD_SCHEDULE_ENABLED " 1"', { REWARD_SCHEDULE_ENABLED: ' 1' }],
    [
      'the reward record switch off',
      { REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED: undefined },
    ],
    [
      'the idempotency index not ready',
      { REWARD_CONVERSION_IDEMPOTENCY_INDEX_READY: undefined },
    ],
  ])(
    '%s > pays nothing and claims nothing, so a due payout waits',
    async (_label, env) => {
      for (const [name, value] of Object.entries(env)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
      const h = harness();
      const due = h.payout(h.member());

      await expect(h.service.payDue(NOW)).resolves.toEqual(NOTHING);

      expect(h.scheduledRewardModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(h.scheduledRewardModel.createIndexes).not.toHaveBeenCalled();
      expect(stateOf(h, due)).toMatchObject({
        status: 'scheduled',
        attempts: 0,
      });
      expect(h.adjustments).toEqual([]);
    },
  );

  it('builds the payout indexes once before the first claim; when that fails it claims nothing and the next tick tries again', async () => {
    const h = harness();
    h.payout(h.member());
    h.failures.indexes = new Error('index build failed');

    await expect(h.service.payDue(NOW)).rejects.toThrow('index build failed');
    expect(h.scheduledRewardModel.findOneAndUpdate).not.toHaveBeenCalled();

    h.failures.indexes = undefined;
    await h.service.payDue(NOW);
    await h.service.payDue(NOW);

    expect(h.scheduledRewardModel.createIndexes).toHaveBeenCalledTimes(2);
    expect(h.adjustments).toHaveLength(1);
  });
});

describe('payDue: paying a due payout (#3504 S2)', () => {
  it('nothing pays before its pay_at', async () => {
    const h = harness();
    const early = h.payout(h.member(), {
      pay_at: new Date(NOW.getTime() + 1),
    });

    await expect(h.service.payDue(NOW)).resolves.toEqual(NOTHING);

    expect(stateOf(h, early)).toMatchObject({
      status: 'scheduled',
      attempts: 0,
    });
    expect(h.adjustments).toEqual([]);
  });

  it("pays once through the reward record writer, under the payout's key and the same effect hash, given by the scheduling admin", async () => {
    const h = harness();
    const a = h.member();
    const due = h.payout(a);

    const counts = await h.service.payDue(NOW);

    expect(counts).toEqual({ ...NOTHING, paid: 1 });
    expect(h.adjustments).toHaveLength(1);
    const [record] = h.adjustments;
    expect(String(record.user_id)).toBe(a);
    expect(record).toMatchObject({
      type: 'credit',
      amount: 500,
      currency: 'THB',
      reason: REASON,
      reward_kind: 'prize',
      admin_id: 'admin-7',
      admin_name: 'Admin A',
      idempotency_key: due.idempotency_key,
      idempotency_effect_hash: due.idempotency_effect_hash,
    });
    expect(record.reference).toBeUndefined();
  });

  it('stores scheduled_id, pay_at and late on the reward record, and flips the payout to paid with that record, in the same transaction', async () => {
    const h = harness();
    const due = h.payout(h.member());

    await h.service.payDue(NOW);

    const [record] = h.adjustments;
    expect(String(record.scheduled_id)).toBe(String(due._id));
    expect(record).toMatchObject({ pay_at: PAY_AT, late: false });
    expect(stateOf(h, due)).toMatchObject({
      status: 'paid',
      late: false,
      settled_at: NOW,
      attempts: 1,
    });
    expect(String(stateOf(h, due)?.record_id)).toBe(String(record._id));
    expect(stateOf(h, due)?.lease_token).toBeUndefined();
    expect(stateOf(h, due)?.lease_expires_at).toBeUndefined();
    expect(
      h.payoutWrites.filter(
        (write) => (write.update.$set as Row | undefined)?.status === 'paid',
      ),
    ).toEqual([expect.objectContaining({ inTransaction: true })]);
  });

  it.each<[string, number, boolean]>([
    ['exactly 5 minutes after pay_at', 5 * MINUTE, false],
    ['5 minutes and 1 ms after pay_at', 5 * MINUTE + 1, true],
  ])('paid %s > late is %p', async (_label, delay, late) => {
    const h = harness();
    const due = h.payout(h.member(), {
      pay_at: new Date(NOW.getTime() - delay),
    });

    await h.service.payDue(NOW);

    expect(h.adjustments[0].late).toBe(late);
    expect(stateOf(h, due)?.late).toBe(late);
  });

  it("writes one conversion.reward_granted row with actor_type system, naming the scheduling admin, in the credit's transaction", async () => {
    const h = harness();
    const a = h.member();
    const due = h.payout(a);

    await h.service.payDue(NOW);

    expect(actions(h, 'conversion.reward_granted')).toEqual([
      {
        row: expect.objectContaining({
          actor_type: 'system',
          actor_id: 'system:reward-schedule',
          entity_type: 'wallet_adjustment',
          entity_id: String(h.adjustments[0]._id),
          metadata: expect.objectContaining({
            source: 'reward_schedule',
            scheduled_id: String(due._id),
            user_id: a,
            amount: 500,
            currency: 'THB',
            late: false,
            given_by_id: 'admin-7',
            given_by: 'Admin A',
          }),
        }),
        inTransaction: true,
      },
    ]);
  });

  it('a second tick pays nothing again', async () => {
    const h = harness();
    h.payout(h.member());
    await h.service.payDue(NOW);

    await expect(
      h.service.payDue(new Date(NOW.getTime() + MINUTE)),
    ).resolves.toEqual(NOTHING);

    expect(h.adjustments).toHaveLength(1);
  });

  it('pays the payout that fell due first, first', async () => {
    const h = harness();
    const a = h.member();
    const second = h.payout(a, { pay_at: new Date(NOW.getTime() - MINUTE) });
    const first = h.payout(a, {
      pay_at: new Date(NOW.getTime() - 2 * MINUTE),
    });

    await h.service.payDue(NOW);

    expect(h.adjustments.map((row) => String(row.scheduled_id))).toEqual([
      String(first._id),
      String(second._id),
    ]);
  });
});

describe('payDue: not given at its time (#3504 S2)', () => {
  it.each<[string, Row | null, string]>([
    ['a frozen wallet', { wallet_frozen: true }, 'wallet_frozen'],
    [
      'an anonymized account',
      { anonymized_at: new Date('2026-10-30T00:00:00.000Z') },
      'account_closed',
    ],
    [
      'an account scheduled for deletion',
      { deletion_scheduled_for: new Date('2026-11-30T00:00:00.000Z') },
      'account_closed',
    ],
    [
      'an account merged into another',
      { merged_into_user_id: new Types.ObjectId() },
      'account_closed',
    ],
    // #5376 (founder, 3 Nov 2026): every admin credit refuses a disabled account.
    ['a disabled account', { disabled: true }, 'account_disabled'],
    ['a member that no longer exists', null, 'member_not_found'],
  ])(
    '%s at its time > not_given %s: no money, one not-given row in its transaction, never tried again',
    async (_label, fields, code) => {
      const h = harness();
      const user =
        fields === null ? new Types.ObjectId().toHexString() : h.member(fields);
      const due = h.payout(user);

      const counts = await h.service.payDue(NOW);

      expect(counts).toEqual({ ...NOTHING, not_given: 1 });
      expect(h.adjustments).toEqual([]);
      expect(stateOf(h, due)).toMatchObject({
        status: 'not_given',
        not_given_code: code,
        settled_at: NOW,
      });
      expect(stateOf(h, due)?.lease_token).toBeUndefined();
      expect(actions(h, 'reward.schedule_not_given')).toEqual([
        {
          row: expect.objectContaining({
            actor_type: 'system',
            actor_id: 'system:reward-schedule',
            entity_type: 'scheduled_reward',
            entity_id: String(due._id),
            metadata: expect.objectContaining({ code, user_id: user }),
          }),
          inTransaction: true,
        },
      ]);
      expect(actions(h, 'conversion.reward_granted')).toEqual([]);

      await expect(
        h.service.payDue(new Date(NOW.getTime() + MINUTE)),
      ).resolves.toEqual(NOTHING);
    },
  );

  it('a closed account with a frozen wallet is account_closed (closed is checked first)', async () => {
    const h = harness();
    const due = h.payout(
      h.member({
        deletion_scheduled_for: new Date('2026-11-30T00:00:00.000Z'),
        wallet_frozen: true,
      }),
    );

    await h.service.payDue(NOW);

    expect(stateOf(h, due)?.not_given_code).toBe('account_closed');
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
    'an account %s at its time > %s (closed, then disabled, then frozen) (#5376)',
    async (_label, code, fields) => {
      const h = harness();
      const due = h.payout(h.member(fields));

      await h.service.payDue(NOW);

      expect(stateOf(h, due)?.not_given_code).toBe(code);
      expect(h.adjustments).toEqual([]);
    },
  );

  it("a key another reward record already holds for this member > key_conflict, read before the member checks, and that record is never taken as this payout's", async () => {
    const h = harness();
    // Through the writer a merged account would be account_closed; the key comes first.
    const user = h.member({ merged_into_user_id: new Types.ObjectId() });
    const due = h.payout(user, { idempotency_key: 'spent-key' });
    const single = {
      _id: new Types.ObjectId(),
      user_id: new Types.ObjectId(user),
      idempotency_key: 'spent-key',
      idempotency_effect_hash: due.idempotency_effect_hash,
    };
    h.adjustments.push(single);

    const counts = await h.service.payDue(NOW);

    expect(counts).toEqual({ ...NOTHING, not_given: 1 });
    expect(stateOf(h, due)).toMatchObject({
      status: 'not_given',
      not_given_code: 'key_conflict',
    });
    expect(stateOf(h, due)?.record_id).toBeUndefined();
    expect(h.adjustments).toEqual([single]);
    expect(h.userModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('a key a reward conversion holds > key_conflict, no money', async () => {
    const h = harness();
    const due = h.payout(h.member(), { idempotency_key: 'conversion-key' });
    h.conversions.push({
      _id: new Types.ObjectId(),
      reward_idempotency_key: 'conversion-key',
    });

    await expect(h.service.payDue(NOW)).resolves.toEqual({
      ...NOTHING,
      not_given: 1,
    });

    expect(stateOf(h, due)?.not_given_code).toBe('key_conflict');
    expect(h.adjustments).toEqual([]);
  });

  it.each<[string, (due: Row) => string]>([
    ['the same effect', (due) => String(due.idempotency_effect_hash)],
    [
      'another effect',
      () =>
        hashOf({
          amount: 1,
          currency: 'THB',
          reason: 'Given by hand',
          reference: null,
          reward_kind: 'giveaway',
          type: 'credit',
        }),
    ],
  ])(
    'a key another writer takes with %s between the read and the credit > key_conflict, nothing credited by this payout',
    async (_label, hashFor) => {
      const h = harness();
      const user = h.member();
      const due = h.payout(user, { idempotency_key: 'raced-key' });
      h.lateAdjustments.push({
        _id: new Types.ObjectId(),
        user_id: new Types.ObjectId(user),
        idempotency_key: 'raced-key',
        idempotency_effect_hash: hashFor(due),
      });

      const counts = await h.service.payDue(NOW);

      expect(counts).toEqual({ ...NOTHING, not_given: 1 });
      expect(stateOf(h, due)).toMatchObject({
        status: 'not_given',
        not_given_code: 'key_conflict',
      });
      expect(h.walletAdjustmentModel.create).not.toHaveBeenCalled();
      expect(actions(h, 'conversion.reward_granted')).toEqual([]);
    },
  );

  it('a key a reward conversion takes between the read and the credit > key_conflict, rolled back', async () => {
    const h = harness();
    const due = h.payout(h.member(), { idempotency_key: 'raced-conversion' });
    h.lateConversions.push({ reward_idempotency_key: 'raced-conversion' });

    await expect(h.service.payDue(NOW)).resolves.toEqual({
      ...NOTHING,
      not_given: 1,
    });

    expect(stateOf(h, due)?.not_given_code).toBe('key_conflict');
    expect(h.walletAdjustmentModel.create).not.toHaveBeenCalled();
  });
});

describe('payDue: a credit that fails (#3504 S2)', () => {
  it('a credit that throws and left nothing > tried again at the next tick, with the try counted', async () => {
    const h = harness();
    const due = h.payout(h.member());
    h.failures.nextWrite = new Error('lock timed out');

    await expect(h.service.payDue(NOW)).resolves.toEqual({
      ...NOTHING,
      retried: 1,
    });

    expect(stateOf(h, due)).toMatchObject({
      status: 'scheduled',
      attempts: 1,
    });
    expect(stateOf(h, due)?.lease_token).toBeUndefined();
    expect(h.adjustments).toEqual([]);

    await expect(
      h.service.payDue(new Date(NOW.getTime() + MINUTE)),
    ).resolves.toEqual({ ...NOTHING, paid: 1 });

    expect(stateOf(h, due)).toMatchObject({ status: 'paid', attempts: 2 });
    expect(h.adjustments).toHaveLength(1);
  });

  it('five failed tries > failed, with one reward.schedule_failed row, and it never pays by itself', async () => {
    const h = harness();
    const due = h.payout(h.member());
    h.failures.everyWrite = new Error('lock timed out');

    for (let tick = 0; tick < 4; tick += 1) {
      await expect(
        h.service.payDue(new Date(NOW.getTime() + tick * MINUTE)),
      ).resolves.toEqual({ ...NOTHING, retried: 1 });
    }
    expect(stateOf(h, due)).toMatchObject({
      status: 'scheduled',
      attempts: 4,
    });

    await expect(
      h.service.payDue(new Date(NOW.getTime() + 4 * MINUTE)),
    ).resolves.toEqual({ ...NOTHING, failed: 1 });

    expect(stateOf(h, due)).toMatchObject({ status: 'failed', attempts: 5 });
    expect(actions(h, 'reward.schedule_failed')).toEqual([
      {
        row: expect.objectContaining({
          actor_type: 'system',
          entity_type: 'scheduled_reward',
          entity_id: String(due._id),
          metadata: expect.objectContaining({ attempts: 5 }),
        }),
        inTransaction: true,
      },
    ]);

    h.failures.everyWrite = undefined;
    await expect(
      h.service.payDue(new Date(NOW.getTime() + 5 * MINUTE)),
    ).resolves.toEqual(NOTHING);
    expect(h.adjustments).toEqual([]);
  });

  it('a credit whose commit result is unknown but that did commit > paid, never tried again', async () => {
    const h = harness();
    const due = h.payout(h.member());
    h.failures.commitUnknown = true;

    await expect(h.service.payDue(NOW)).resolves.toEqual({
      ...NOTHING,
      paid: 1,
    });

    expect(stateOf(h, due)).toMatchObject({ status: 'paid', attempts: 1 });
    expect(h.adjustments).toHaveLength(1);
    await expect(
      h.service.payDue(new Date(NOW.getTime() + MINUTE)),
    ).resolves.toEqual(NOTHING);
    expect(h.adjustments).toHaveLength(1);
  });

  it('a payout taken five times by workers that died before settling it > failed without another try', async () => {
    const h = harness();
    const due = h.payout(h.member(), {
      attempts: 5,
      lease_token: 'dead-worker',
      lease_expires_at: new Date(NOW.getTime() - 1),
    });

    await expect(h.service.payDue(NOW)).resolves.toEqual({
      ...NOTHING,
      failed: 1,
    });

    expect(stateOf(h, due)).toMatchObject({ status: 'failed', attempts: 6 });
    expect(h.userModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(h.adjustments).toEqual([]);
  });
});

describe('payDue: two workers, leases and a cancel (#3504 S2)', () => {
  it('a payout another worker holds (its lease not run out) is left alone', async () => {
    const h = harness();
    const held = h.payout(h.member(), {
      attempts: 1,
      lease_token: 'live-worker',
      lease_expires_at: new Date(NOW.getTime() + 1),
    });

    await expect(h.service.payDue(NOW)).resolves.toEqual(NOTHING);

    expect(stateOf(h, held)).toMatchObject({
      status: 'scheduled',
      attempts: 1,
      lease_token: 'live-worker',
    });
    expect(h.adjustments).toEqual([]);
  });

  it('a payout whose holder died (its lease ran out) is taken again and paid once', async () => {
    const h = harness();
    const orphan = h.payout(h.member(), {
      attempts: 1,
      lease_token: 'dead-worker',
      lease_expires_at: NOW,
    });

    await expect(h.service.payDue(NOW)).resolves.toEqual({
      ...NOTHING,
      paid: 1,
    });

    expect(stateOf(h, orphan)).toMatchObject({ status: 'paid', attempts: 2 });
    expect(h.adjustments).toHaveLength(1);
  });

  it.each(['cancelled', 'paid', 'not_given', 'failed'])(
    'a %s payout is never taken',
    async (status) => {
      const h = harness();
      const done = h.payout(h.member(), { status });

      await expect(h.service.payDue(NOW)).resolves.toEqual(NOTHING);

      expect(stateOf(h, done)).toMatchObject({ status, attempts: 0 });
      expect(h.adjustments).toEqual([]);
    },
  );

  it("a payout cancelled after the worker took it, before the credit's flip > not paid, nothing written, left cancelled", async () => {
    const h = harness();
    const due = h.payout(h.member());
    h.failures.afterClaim = (stored) => {
      stored.status = 'cancelled';
    };

    await expect(h.service.payDue(NOW)).resolves.toEqual({
      ...NOTHING,
      skipped: 1,
    });

    expect(stateOf(h, due)).toMatchObject({ status: 'cancelled' });
    expect(h.adjustments).toEqual([]);
    expect(h.activity).toEqual([]);
  });

  it('a payout another worker took over (a new lease) after this one took it > this worker credits nothing', async () => {
    const h = harness();
    const due = h.payout(h.member());
    h.failures.afterClaim = (stored) => {
      stored.lease_token = 'other-worker';
    };

    await expect(h.service.payDue(NOW)).resolves.toEqual({
      ...NOTHING,
      skipped: 1,
    });

    expect(stateOf(h, due)).toMatchObject({
      status: 'scheduled',
      lease_token: 'other-worker',
    });
    expect(h.adjustments).toEqual([]);
    expect(h.activity).toEqual([]);
  });
});

/**
 * #3504 S2b C0, from the S2a money review: each lease and each credit's
 * `late` read the time of that claim or credit (LOW-1), close-out is fenced
 * on the lease (LOW-2(b)), the tick's size and the lease length are pinned
 * (LOW-2(d)), a rebuilt hash that differs from the stored one pays nothing
 * (INFO-2), one payout that throws never stops the tick (INFO-3), and the
 * dead-workers row counts the tries that ran (INFO-4(a)).
 */
describe('payDue: the S2a review carryover (#3504 S2b C0)', () => {
  /** The leases the claims wrote, in order (the last claim may have found nothing). */
  const leases = (h: ReturnType<typeof harness>) =>
    h.payoutWrites
      .map((write) => write.update.$set as Row | undefined)
      .filter((set) => set?.lease_token !== undefined)
      .map((set) => set?.lease_expires_at);

  it('LOW-1: a payout claimed 61 s into the tick still gets a full 60 s lease', async () => {
    const h = harness();
    const a = h.member();
    h.payout(a, { pay_at: new Date(NOW.getTime() - 2 * MINUTE) });
    h.payout(a, { pay_at: new Date(NOW.getTime() - MINUTE) });
    h.failures.afterClaim = () => {
      wallMs += 61_000;
    };

    await expect(h.service.payDue(NOW)).resolves.toEqual({
      ...NOTHING,
      paid: 2,
    });

    expect(leases(h).slice(0, 2)).toEqual([
      new Date(NOW.getTime() + 60_000),
      new Date(NOW.getTime() + 61_000 + 60_000),
    ]);
  });

  it('LOW-1: a lease that runs out while the tick runs is taken in the same tick', async () => {
    const h = harness();
    const a = h.member();
    h.payout(a, { pay_at: new Date(NOW.getTime() - 2 * MINUTE) });
    const held = h.payout(a, {
      pay_at: new Date(NOW.getTime() - MINUTE),
      attempts: 1,
      lease_token: 'other-worker',
      lease_expires_at: new Date(NOW.getTime() + 30_000),
    });
    h.failures.afterClaim = () => {
      wallMs += 61_000;
    };

    await expect(h.service.payDue(NOW)).resolves.toEqual({
      ...NOTHING,
      paid: 2,
    });

    expect(stateOf(h, held)).toMatchObject({ status: 'paid', attempts: 2 });
  });

  it('LOW-1: late and settled_at read the time of the credit, not the start of the tick', async () => {
    const h = harness();
    const a = h.member();
    h.payout(a, { pay_at: new Date(NOW.getTime() - 10 * MINUTE) });
    const second = h.payout(a, {
      pay_at: new Date(NOW.getTime() - 4 * MINUTE),
    });
    h.failures.afterClaim = () => {
      wallMs += 61_001;
    };

    await h.service.payDue(NOW);

    expect(stateOf(h, second)).toMatchObject({
      status: 'paid',
      late: true,
      settled_at: new Date(NOW.getTime() + 61_001),
    });
    const record = h.adjustments.find(
      (row) => String(row.scheduled_id) === String(second._id),
    );
    expect(record?.late).toBe(true);
  });

  it('LOW-2(b): a worker whose lease another worker took before its close-out writes nothing: skipped, the payout untouched, no not-given row', async () => {
    const h = harness();
    const user = h.member();
    const due = h.payout(user, { idempotency_key: 'taken-key' });
    h.adjustments.push({
      _id: new Types.ObjectId(),
      user_id: new Types.ObjectId(user),
      idempotency_key: 'taken-key',
      idempotency_effect_hash: due.idempotency_effect_hash,
    });
    h.failures.afterClaim = (stored) => {
      stored.lease_token = 'other-worker';
    };

    await expect(h.service.payDue(NOW)).resolves.toEqual({
      ...NOTHING,
      skipped: 1,
    });

    expect(stateOf(h, due)).toMatchObject({
      status: 'scheduled',
      lease_token: 'other-worker',
    });
    expect(stateOf(h, due)?.not_given_code).toBeUndefined();
    expect(actions(h, 'reward.schedule_not_given')).toEqual([]);
  });

  it('LOW-2(d): one tick settles at most 50 payouts; the 51st waits, untried, for the next tick', async () => {
    const h = harness();
    const a = h.member();
    const due = Array.from({ length: 51 }, (_, index) =>
      h.payout(a, { pay_at: new Date(NOW.getTime() - MINUTE - (51 - index)) }),
    );

    await expect(h.service.payDue(NOW)).resolves.toEqual({
      ...NOTHING,
      paid: 50,
    });
    expect(stateOf(h, due[50])).toMatchObject({
      status: 'scheduled',
      attempts: 0,
    });

    await expect(
      h.service.payDue(new Date(NOW.getTime() + MINUTE)),
    ).resolves.toEqual({ ...NOTHING, paid: 1 });
    expect(h.adjustments).toHaveLength(51);
  });

  it('LOW-2(d): a claim holds the payout for 60 s', async () => {
    const h = harness();
    h.payout(h.member());

    await h.service.payDue(NOW);

    expect(leases(h)[0]).toEqual(new Date(NOW.getTime() + 60_000));
  });

  it('INFO-2: a payout whose rebuilt effect hashes differently from its stored hash pays nothing: failed, one failed row, nothing credited', async () => {
    const h = harness();
    const due = h.payout(h.member(), {
      idempotency_effect_hash: 'f'.repeat(64),
    });

    await expect(h.service.payDue(NOW)).resolves.toEqual({
      ...NOTHING,
      failed: 1,
    });

    expect(stateOf(h, due)).toMatchObject({
      status: 'failed',
      settled_at: NOW,
    });
    expect(h.walletAdjustmentModel.create).not.toHaveBeenCalled();
    expect(h.userModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(actions(h, 'reward.schedule_failed')).toEqual([
      {
        row: expect.objectContaining({
          entity_id: String(due._id),
          metadata: expect.objectContaining({ cause: 'effect_mismatch' }),
        }),
        inTransaction: true,
      },
    ]);
  });

  it('INFO-3: a payout that throws outside the credit is counted retried, and the tick goes on to the next payout', async () => {
    const h = harness();
    const a = h.member();
    const broken = h.payout(a, {
      pay_at: new Date(NOW.getTime() - 2 * MINUTE),
    });
    const next = h.payout(a, { pay_at: new Date(NOW.getTime() - MINUTE) });
    const errors = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    h.walletAdjustmentModel.findOne.mockImplementationOnce(() => {
      throw new Error('read failed');
    });

    await expect(h.service.payDue(NOW)).resolves.toEqual({
      ...NOTHING,
      paid: 1,
      retried: 1,
    });

    expect(stateOf(h, broken)).toMatchObject({
      status: 'scheduled',
      attempts: 1,
    });
    expect(stateOf(h, next)).toMatchObject({ status: 'paid' });
    expect(errors).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'reward_schedule_payout_failed',
        scheduled_id: String(broken._id),
      }),
    );
  });

  it('INFO-4(a): the dead-workers failed row counts the 5 tries that ran, not the 6th claim', async () => {
    const h = harness();
    const due = h.payout(h.member(), {
      attempts: 5,
      lease_token: 'dead-worker',
      lease_expires_at: new Date(NOW.getTime() - 1),
    });

    await h.service.payDue(NOW);

    expect(stateOf(h, due)).toMatchObject({ status: 'failed', attempts: 6 });
    expect(actions(h, 'reward.schedule_failed')).toEqual([
      {
        row: expect.objectContaining({
          summary:
            'Scheduled reward failed after 5 tries; it will not pay by itself',
          metadata: expect.objectContaining({ attempts: 5, cause: 'tries' }),
        }),
        inTransaction: true,
      },
    ]);
  });
});

/**
 * #5484 review LOW-3: the contract says a released key never pays on any
 * route. The payout run reads the release inside the credit's transaction,
 * after the member lock, and a released key ends not_given key_conflict.
 */
describe('payDue: a released reward key (#5484)', () => {
  it('a payout whose key a money approver released > not_given key_conflict, no money, read under the member lock', async () => {
    const h = harness();
    const user = h.member();
    const due = h.payout(user, { idempotency_key: 'released-key' });
    h.keys.seedRelease('released-key', user);
    const read = jest.spyOn(h.keys.releaseModel, 'findOne');

    await expect(h.service.payDue(NOW)).resolves.toEqual({
      ...NOTHING,
      not_given: 1,
    });

    expect(stateOf(h, due)).toMatchObject({
      status: 'not_given',
      not_given_code: 'key_conflict',
    });
    expect(h.walletAdjustmentModel.create).not.toHaveBeenCalled();
    expect(actions(h, 'conversion.reward_granted')).toEqual([]);
    expect(h.keys.releaseReads).toEqual([
      { key: 'released-key', inSession: true },
    ]);
    expect(read.mock.invocationCallOrder[0]).toBeGreaterThan(
      h.userModel.findOneAndUpdate.mock.invocationCallOrder[0],
    );
  });

  it('a payout whose key is not released pays as before, after one in-session read of the release', async () => {
    const h = harness();
    const user = h.member();
    h.keys.seedRelease('another-key', user);
    h.payout(user, { idempotency_key: 'open-key' });

    await expect(h.service.payDue(NOW)).resolves.toEqual({
      ...NOTHING,
      paid: 1,
    });

    expect(h.adjustments).toHaveLength(1);
    expect(h.keys.releaseReads).toEqual([{ key: 'open-key', inSession: true }]);
  });
});
