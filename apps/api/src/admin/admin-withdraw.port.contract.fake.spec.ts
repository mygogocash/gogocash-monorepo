import { Types } from 'mongoose';

import { mongoSetUpdate } from 'src/common/mongo-query';
import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { liveCompanionMongoFilter } from 'src/withdraw/withdraw-dual-payout';

import { MongoAdminWithdrawAdapter } from './admin-withdraw.mongo.adapter';
import type { WithdrawUpdate } from './admin-withdraw.port';
import { describeAdminWithdrawPortContract } from './admin-withdraw.port.contract';
import {
  FakeAdminWithdrawStore,
  IN_THE_RUN,
  WITHDRAW_HIDDEN_PATHS,
  isFakeStoreFailure,
  withFrozenMongooseClock,
  withdrawAsRead,
} from './testing/fake-admin-withdraw-models';

/**
 * #6405 Part 32d: the admin withdraw port's contract in CI (the list and
 * summary reads). The REAL MongoDB adapter runs over in-memory stand-ins for
 * its two models, so the adapter's own calls are part of the CI gate;
 * `admin-withdraw.port.contract.mongo.spec.ts` runs the same contract on a
 * real replica set.
 *
 * The real `MongoTransactionAdapter` runs over the fake connection, so the
 * adapter's use of the transaction token (Part 32e1) is part of the gate.
 *
 * The in-memory models populate `user_id` themselves (through the real
 * member schema), so the populate cases run on both legs; the case after the
 * contract that pins the page call also pins the populate call shape.
 *
 * The cases after the contract pin each call the adapter sends against the
 * call `AdminService` sends today (`admin.service.ts` at `e91a2fe4fa`):
 * model, method, arguments and chain order.
 */
const store = FakeAdminWithdrawStore.working();
const broken = FakeAdminWithdrawStore.broken();

const adapterOn = (on: FakeAdminWithdrawStore) =>
  new MongoAdminWithdrawAdapter(
    on.withdrawModel as never,
    on.userModel as never,
  );

describeAdminWithdrawPortContract('fake models', () => ({
  port: () => adapterOn(store),
  reset: async () => store.reset(),
  store: async (kind, ...rows) => store.insert(kind, rows),
  asRead: (row) => withdrawAsRead(row),
  brokenPort: () => adapterOn(broken),
  isStoreFailure: (error) => isFakeStoreFailure(error),
  transactions: () => new MongoTransactionAdapter(store.connection as never),
  stored: async (kind) => store.rows(kind),
  withFrozenClock: (at, fn) => withFrozenMongooseClock(at, fn),
}));

describe('MongoAdminWithdrawAdapter: the calls main sends (#6405 Part 32d)', () => {
  const parent = new Types.ObjectId('6405d2c00000000000000a01');
  const member = new Types.ObjectId('6405d2b00000000000000b01');
  const scope = { market: 'TH', parent_withdraw_id: null };
  const callsAfter = async (act: () => Promise<unknown>) => {
    store.reset();
    await act();
    return store.calls;
  };

  it("withdrawerIds sends distinct('user_id', scope), awaited without exec, as buildWithdrawSearchClauses does", async () => {
    await expect(
      callsAfter(() => adapterOn(store).withdrawerIds(scope)),
    ).resolves.toEqual([
      {
        model: 'Withdraw',
        method: 'distinct',
        args: ['user_id', scope],
        chain: ['then'],
      },
    ]);
  });

  it("matchingWithdrawers sends find({ _id: { $in }, $or: [email, username] }).select('_id').lean().exec(), as buildWithdrawSearchClauses does", async () => {
    const pattern = { $regex: 'needle', $options: 'i' };
    const calls = await callsAfter(() =>
      adapterOn(store).matchingWithdrawers([member], pattern),
    );
    expect(calls).toEqual([
      {
        model: 'User',
        method: 'find',
        args: [
          {
            _id: { $in: [member] },
            $or: [{ email: pattern }, { username: pattern }],
          },
        ],
        chain: ['select', 'lean', 'exec'],
      },
    ]);
    expect(Object.keys(calls[0].args[0] as object)).toEqual(['_id', '$or']);
  });

  it("withdrawPage sends find(filter).select('+return_reason +return_evidence_file').populate('user_id', 'username email address _id').skip.limit.sort({ createdAt }).exec(), as getWithdrawAll does", async () => {
    const calls = await callsAfter(() =>
      adapterOn(store).withdrawPage(scope, {
        skip: 20,
        limit: 10,
        sortDirection: 1,
      }),
    );
    expect(calls).toEqual([
      {
        model: 'Withdraw',
        method: 'find',
        args: [scope],
        chain: ['select', 'populate', 'skip', 'limit', 'sort', 'exec'],
      },
    ]);
  });

  it('withdrawPage passes each chain step the value getWithdrawAll passes', async () => {
    const seen: Record<string, unknown[]> = {};
    const query: Record<string, unknown> = {};
    for (const step of ['select', 'populate', 'skip', 'limit', 'sort']) {
      query[step] = (...args: unknown[]) => {
        seen[step] = args;
        return query;
      };
    }
    query.exec = async () => [];
    const withdrawModel = { find: () => query };
    await new MongoAdminWithdrawAdapter(
      withdrawModel as never,
      store.userModel as never,
    ).withdrawPage(scope, { skip: 20, limit: 10, sortDirection: -1 });
    expect(seen).toEqual({
      select: ['+return_reason +return_evidence_file'],
      populate: ['user_id', 'username email address _id'],
      skip: [20],
      limit: [10],
      sort: [{ createdAt: -1 }],
    });
  });

  it('countWithdraws sends countDocuments(filter).exec(), as getWithdrawAll does', async () => {
    await expect(
      callsAfter(() => adapterOn(store).countWithdraws(scope)),
    ).resolves.toEqual([
      {
        model: 'Withdraw',
        method: 'countDocuments',
        args: [scope],
        chain: ['exec'],
      },
    ]);
  });

  it("liveCompanionsOf('all') sends find(liveCompanionMongoFilter({ $in })).lean().exec(), as getWithdrawAll does", async () => {
    await expect(
      callsAfter(() => adapterOn(store).liveCompanionsOf([parent], 'all')),
    ).resolves.toEqual([
      {
        model: 'Withdraw',
        method: 'find',
        args: [liveCompanionMongoFilter({ $in: [parent] })],
        chain: ['lean', 'exec'],
      },
    ]);
  });

  it("liveCompanionsOf('summary') sends find(liveCompanionMongoFilter({ $in })).select('parent_withdraw_id amount_total status').lean().exec(), as getWithdrawSummary does", async () => {
    const calls = await callsAfter(() =>
      adapterOn(store).liveCompanionsOf([parent], 'summary'),
    );
    expect(calls).toEqual([
      {
        model: 'Withdraw',
        method: 'find',
        args: [
          { parent_withdraw_id: { $in: [parent] }, mycashback_voided_at: null },
        ],
        chain: ['select', 'lean', 'exec'],
      },
    ]);
  });

  it("withdrawSummaryParents sends find(filter).select('_id status method amount_total percent_fee withdraw_fee_final currency bank_name createdAt').lean().exec(), as getWithdrawSummary does", async () => {
    const calls = await callsAfter(() =>
      adapterOn(store).withdrawSummaryParents(scope),
    );
    expect(calls).toEqual([
      {
        model: 'Withdraw',
        method: 'find',
        args: [scope],
        chain: ['select', 'lean', 'exec'],
      },
    ]);
  });

  it('passes the filter object the service built, not a copy, as main does', async () => {
    const given = { market: 'TH', parent_withdraw_id: null };
    const handed: unknown[] = [];
    const query = {
      then: (resolve: (value: unknown) => unknown) => resolve([]),
      exec: async () => 0,
    };
    const withdrawModel = {
      distinct: (_field: string, filter: unknown) => {
        handed.push(filter);
        return query;
      },
      countDocuments: (filter: unknown) => {
        handed.push(filter);
        return query;
      },
    };
    const adapter = new MongoAdminWithdrawAdapter(
      withdrawModel as never,
      store.userModel as never,
    );
    await adapter.withdrawerIds(given);
    await adapter.countWithdraws(given);
    expect(handed).toHaveLength(2);
    for (const filter of handed) expect(filter).toBe(given);
  });
});

describe('MongoAdminWithdrawAdapter: the approval transaction calls main sends (#6405 Part 32e1)', () => {
  const parent = new Types.ObjectId('6405e1c00000000000000a01');
  const withdraw = new Types.ObjectId('6405e1c00000000000000a02');
  const update: WithdrawUpdate = {
    $set: { status: 'approved' },
    $unset: { payout_correction_expires_at: '' },
  };
  const transactions = () =>
    new MongoTransactionAdapter(store.connection as never);
  const callsInRun = async (
    act: (tx: TransactionToken) => Promise<unknown>,
  ) => {
    store.reset();
    await transactions().run(act);
    return store.calls;
  };

  it('withdrawInRun sends findById(id).session(session).exec(), hydrated, as updateRequestWithdraw does', async () => {
    await expect(
      callsInRun((tx) => adapterOn(store).withdrawInRun(tx, withdraw)),
    ).resolves.toEqual([
      {
        model: 'Withdraw',
        method: 'findById',
        args: [withdraw],
        chain: ['session', 'exec'],
      },
    ]);
  });

  it('liveCompanionsInRun sends find(liveCompanionMongoFilter(parentId)).session(session).lean().exec(), as updateRequestWithdraw does', async () => {
    const calls = await callsInRun((tx) =>
      adapterOn(store).liveCompanionsInRun(tx, parent),
    );
    expect(calls).toEqual([
      {
        model: 'Withdraw',
        method: 'find',
        args: [{ parent_withdraw_id: parent, mycashback_voided_at: null }],
        chain: ['session', 'lean', 'exec'],
      },
    ]);
  });

  it("casWithdrawInRun sends findOneAndUpdate(cas, update, { returnDocument: 'after', session }).exec(), as updateRequestWithdraw does", async () => {
    const cas = { _id: withdraw, status: 'pending' };
    const calls = await callsInRun((tx) =>
      adapterOn(store).casWithdrawInRun(tx, cas, update),
    );
    expect(calls).toEqual([
      {
        model: 'Withdraw',
        method: 'findOneAndUpdate',
        args: [cas, update, { returnDocument: 'after', session: IN_THE_RUN }],
        chain: ['exec'],
      },
    ]);
    expect(Object.keys(calls[0].args[2] as object)).toEqual([
      'returnDocument',
      'session',
    ]);
  });

  it('correctCompanionPayoutsInRun and moveCompanionStatusInRun each send updateMany({ ...liveCompanionMongoFilter(parentId), status }, update, { session }).exec(), as updateRequestWithdraw does', async () => {
    const expected = {
      model: 'Withdraw',
      method: 'updateMany',
      args: [
        {
          parent_withdraw_id: parent,
          mycashback_voided_at: null,
          status: 'pending',
        },
        update,
        { session: IN_THE_RUN },
      ],
      chain: ['exec'],
    };
    for (const act of [
      (tx: TransactionToken) =>
        adapterOn(store).correctCompanionPayoutsInRun(
          tx,
          parent,
          'pending',
          update,
        ),
      (tx: TransactionToken) =>
        adapterOn(store).moveCompanionStatusInRun(
          tx,
          parent,
          'pending',
          update,
        ),
    ]) {
      const calls = await callsInRun(act);
      expect(calls).toEqual([expected]);
      expect(Object.keys(calls[0].args[0] as object)).toEqual([
        'parent_withdraw_id',
        'mycashback_voided_at',
        'status',
      ]);
    }
  });

  it('passes the compare-and-set and the update objects the service built, not copies, as main hands them', async () => {
    const handed: unknown[] = [];
    const query = { exec: async () => null };
    const withdrawModel = {
      findOneAndUpdate: (filter: unknown, given: unknown) => {
        handed.push(filter, given);
        return query;
      },
    };
    const cas = { _id: withdraw, status: 'pending' };
    const given = mongoSetUpdate({ status: 'approved' });
    await transactions().run((tx) =>
      new MongoAdminWithdrawAdapter(
        withdrawModel as never,
        store.userModel as never,
      ).casWithdrawInRun(tx, cas, given),
    );
    expect(handed).toHaveLength(2);
    expect(handed[0]).toBe(cas);
    expect(handed[1]).toBe(given);
  });

  it("moveCompanionStatusInRun answers the store's matched count, then its modified count, then zero, as main counts them", async () => {
    const answers: unknown[] = [
      { matchedCount: 3, modifiedCount: 1 },
      { modifiedCount: 2 },
      {},
    ];
    const counted: number[] = [];
    for (const answer of answers) {
      const withdrawModel = {
        updateMany: () => ({ exec: async () => answer }),
      };
      counted.push(
        await transactions().run((tx) =>
          new MongoAdminWithdrawAdapter(
            withdrawModel as never,
            store.userModel as never,
          ).moveCompanionStatusInRun(tx, parent, 'pending', update),
        ),
      );
    }
    expect(counted).toEqual([3, 2, 0]);
  });
});

describe('FakeAdminWithdrawStore seeds (#6405 Part 32d)', () => {
  it('hides the two paths the withdrawal schema marks select: false, read from the schema', () => {
    expect([...WITHDRAW_HIDDEN_PATHS].sort()).toEqual([
      'return_evidence_file',
      'return_reason',
    ]);
  });

  it('refuses a seed the unique keys refuse, and stores nothing of it', () => {
    const own = FakeAdminWithdrawStore.working();
    const user = {
      _id: new Types.ObjectId('6405d2b00000000000000c01'),
      id_firebase: 'synthetic-firebase-c1',
      email: 'c1@example.test',
    };
    own.insert('users', [user]);
    expect(() =>
      own.insert('users', [
        { ...user, _id: new Types.ObjectId('6405d2b00000000000000c02') },
      ]),
    ).toThrow('E11000 duplicate key error index: id_firebase_1');
    own.insert('users', [
      { _id: new Types.ObjectId('6405d2b00000000000000c03') },
    ]);
    expect(() =>
      own.insert('users', [
        { _id: new Types.ObjectId('6405d2b00000000000000c04') },
      ]),
    ).toThrow('E11000 duplicate key error index: id_firebase_1');
    expect(() => own.insert('users', [user])).toThrow(
      'E11000 duplicate key error index: _id_',
    );
    expect(own.rows('users')).toEqual([
      user,
      { _id: new Types.ObjectId('6405d2b00000000000000c03') },
    ]);
  });

  it('refuses a second pending manual withdrawal of one member, as the partial unique key does, and stores nothing of it', () => {
    const own = FakeAdminWithdrawStore.working();
    const member = new Types.ObjectId('6405e1b00000000000000c01');
    const first = {
      _id: new Types.ObjectId('6405e1c00000000000000c01'),
      user_id: member,
      withdraw_mode: 'manual',
      status: 'pending',
    };
    own.insert('withdraws', [first]);
    // Not the key: another member, another mode, another status.
    const others = [
      {
        ...first,
        _id: new Types.ObjectId('6405e1c00000000000000c02'),
        user_id: new Types.ObjectId('6405e1b00000000000000c02'),
      },
      {
        ...first,
        _id: new Types.ObjectId('6405e1c00000000000000c03'),
        withdraw_mode: 'auto',
      },
      {
        ...first,
        _id: new Types.ObjectId('6405e1c00000000000000c04'),
        status: 'approved',
      },
    ];
    own.insert('withdraws', others);
    expect(() =>
      own.insert('withdraws', [
        { ...first, _id: new Types.ObjectId('6405e1c00000000000000c05') },
      ]),
    ).toThrow(
      'E11000 duplicate key error index: user_id_1_withdraw_mode_1_status_1',
    );
    expect(own.rows('withdraws')).toEqual([first, ...others]);
  });

  it('commits only the rows the run wrote, keeping a row stored outside the run meanwhile', async () => {
    const own = FakeAdminWithdrawStore.working();
    const written = {
      _id: new Types.ObjectId('6405e1c00000000000000d01'),
      status: 'pending',
    };
    const meanwhile = {
      _id: new Types.ObjectId('6405e1c00000000000000d02'),
      status: 'pending',
    };
    own.insert('withdraws', [written]);

    await new MongoTransactionAdapter(own.connection as never).run(
      async (tx) => {
        await adapterOn(own).casWithdrawInRun(
          tx,
          { _id: written._id, status: 'pending' },
          mongoSetUpdate({ status: 'approved' }),
        );
        own.insert('withdraws', [meanwhile]);
      },
    );

    const rows = own.rows('withdraws');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ _id: written._id, status: 'approved' });
    expect(rows[1]).toEqual(meanwhile);
  });

  it('runs again a run whose written withdrawal another run committed since its copy, so its compare-and-set misses and only one write lands', async () => {
    const own = FakeAdminWithdrawStore.working();
    const transactions = new MongoTransactionAdapter(own.connection as never);
    const id = new Types.ObjectId('6405e1c00000000000000e01');
    own.insert('withdraws', [{ _id: id, status: 'pending' }]);
    const cas = { _id: id, status: 'pending' };
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let wrote!: () => void;
    const firstWrote = new Promise<void>((resolve) => {
      wrote = resolve;
    });
    let firstAttempts = 0;

    // The first run writes, then waits while the second run commits.
    const first = transactions.run(async (tx) => {
      firstAttempts += 1;
      const row = await adapterOn(own).casWithdrawInRun(
        tx,
        cas,
        mongoSetUpdate({ status: 'approved' }),
      );
      wrote();
      await held;
      return row;
    });
    // Watched from the start: a first run that fails before its write fails
    // the case with its own error, not a time-out.
    const firstSettled = first.then(
      (value: unknown) => ({ settled: 'fulfilled', value }),
      (reason: unknown) => ({ settled: 'rejected', reason }),
    );
    try {
      await expect(
        Promise.race([firstWrote.then(() => 'wrote'), firstSettled]),
      ).resolves.toBe('wrote');
      const second = await transactions.run((tx) =>
        adapterOn(own).casWithdrawInRun(
          tx,
          cas,
          mongoSetUpdate({ status: 'rejected' }),
        ),
      );
      release();

      expect(second).toMatchObject({ _id: id, status: 'rejected' });
      await expect(first).resolves.toBeNull();
      expect(firstAttempts).toBe(2);
      expect(own.rows('withdraws')).toEqual([
        expect.objectContaining({ _id: id, status: 'rejected' }),
      ]);
    } finally {
      release();
      await Promise.allSettled([first]);
    }
  });

  it('stages no write for a matched companion the update leaves as it was, so a commit by another run meanwhile does not run it again', async () => {
    const own = FakeAdminWithdrawStore.working();
    const transactions = new MongoTransactionAdapter(own.connection as never);
    const stamp = new Date('2026-12-07T04:00:00.000Z');
    const parent = new Types.ObjectId('6405e1c00000000000000a01');
    const companion = {
      _id: new Types.ObjectId('6405e1c00000000000000a02'),
      parent_withdraw_id: parent,
      status: 'paid',
      updatedAt: stamp,
    };
    own.insert('withdraws', [companion]);
    let attempts = 0;

    const matched = await withFrozenMongooseClock(stamp, () =>
      transactions.run(async (tx) => {
        attempts += 1;
        const count = await adapterOn(own).moveCompanionStatusInRun(
          tx,
          parent,
          'paid',
          mongoSetUpdate({ status: 'paid' }),
        );
        // Another run changes the companion and commits before this one does.
        if (attempts === 1) {
          await transactions.run((other) =>
            adapterOn(own).casWithdrawInRun(
              other,
              { _id: companion._id },
              mongoSetUpdate({ approved_by: 'synthetic-admin-2' }),
            ),
          );
        }
        return count;
      }),
    );

    expect(matched).toBe(1);
    expect(attempts).toBe(1);
    expect(own.rows('withdraws')).toEqual([
      { ...companion, approved_by: 'synthetic-admin-2' },
    ]);
  });

  it('runs again a run whose commit would make a second pending manual withdrawal of one member with a row stored since its copy, and that run then meets the duplicate key', async () => {
    const own = FakeAdminWithdrawStore.working();
    const member = new Types.ObjectId('6405e1b00000000000000f01');
    const reopened = {
      _id: new Types.ObjectId('6405e1c00000000000000f01'),
      user_id: member,
      withdraw_mode: 'manual',
      status: 'rejected',
    };
    const meanwhile = {
      _id: new Types.ObjectId('6405e1c00000000000000f02'),
      user_id: member,
      withdraw_mode: 'manual',
      status: 'pending',
    };
    // Not the key: another member's pending manual withdrawal, stored meanwhile too.
    const otherMember = {
      ...meanwhile,
      _id: new Types.ObjectId('6405e1c00000000000000f03'),
      user_id: new Types.ObjectId('6405e1b00000000000000f02'),
    };
    own.insert('withdraws', [reopened]);
    let attempts = 0;

    const failure = await new MongoTransactionAdapter(own.connection as never)
      .run(async (tx) => {
        attempts += 1;
        await adapterOn(own).casWithdrawInRun(
          tx,
          { _id: reopened._id, status: 'rejected' },
          mongoSetUpdate({ status: 'pending' }),
        );
        if (attempts === 1) own.insert('withdraws', [meanwhile, otherMember]);
      })
      .then(
        () => 'committed',
        (error: unknown) => error,
      );

    expect(failure).toBeInstanceOf(DuplicateKeyError);
    expect(attempts).toBe(2);
    expect(own.rows('withdraws')).toEqual([reopened, meanwhile, otherMember]);
  });
});
