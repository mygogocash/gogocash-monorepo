import { Types } from 'mongoose';

import { liveCompanionMongoFilter } from 'src/withdraw/withdraw-dual-payout';

import { MongoAdminWithdrawAdapter } from './admin-withdraw.mongo.adapter';
import { describeAdminWithdrawPortContract } from './admin-withdraw.port.contract';
import {
  FakeAdminWithdrawStore,
  WITHDRAW_HIDDEN_PATHS,
  isFakeStoreFailure,
  withdrawAsRead,
} from './testing/fake-admin-withdraw-models';

/**
 * #6405 Part 32d: the admin withdraw port's contract in CI (the list and
 * summary reads). The REAL MongoDB adapter runs over in-memory stand-ins for
 * its two models, so the adapter's own calls are part of the CI gate;
 * `admin-withdraw.port.contract.mongo.spec.ts` runs the same contract on a
 * real replica set.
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
});
