import { Types } from 'mongoose';

import {
  MongoTransactionAdapter,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { MEMBER_MERGE_MEMBERSHIP_PROJECTION } from './member-merge-facts';
import { runMemberMerge } from './member-merge-write';
import { MongoMemberMergeWriteAdapter } from './member-merge-write.mongo.adapter';
import {
  describeMemberMergeWritePortContract,
  type MemberMergeWriteContractHarness,
} from './member-merge-write.port.contract';
import { describeMemberMergeWriteSwitch } from './testing/member-merge-write-switch.scenarios';
import {
  fakeMemberMergeWriteModels,
  type FakeMemberMergeWriteModels,
} from './testing/fake-member-merge-write-models';

/**
 * #6405 Part 5, PR B: the merge write port's shared contract, run in CI on
 * the REAL MongoDB adapter and the REAL `MongoTransactionAdapter` over
 * in-memory models with transactions (`fake-member-merge-tx.ts`). The same
 * contract runs on a real replica set in
 * `member-merge-write.port.contract.mongo.spec.ts`.
 */
const adapterOn = (models: FakeMemberMergeWriteModels) =>
  new MongoMemberMergeWriteAdapter(
    models.users as never,
    models.merges as never,
    models.withdraws as never,
    models.memberships as never,
  );
const transactionsOn = (models: FakeMemberMergeWriteModels) =>
  new MongoTransactionAdapter(models.connection as never);

const KINDS = ['users', 'merges', 'withdraws', 'memberships'] as const;

const harness = (): MemberMergeWriteContractHarness => {
  let models = fakeMemberMergeWriteModels();
  return {
    port: () => adapterOn(models),
    transactions: () => transactionsOn(models),
    reset: async () => {
      models = fakeMemberMergeWriteModels();
    },
    store: async (kind, ...rows) => {
      models[kind].collection.seed(...rows.map((row) => ({ ...row })));
    },
    storeIn: async (tx, kind, row) => {
      models[kind].collection.insert({ ...row }, mongoSessionOf(tx) as never);
    },
    stored: async (kind) => models[kind].collection.committed(),
    broken: () => {
      const broken = fakeMemberMergeWriteModels();
      for (const kind of KINDS) broken[kind].failWith = new Error('store down');
      return { port: adapterOn(broken), transactions: transactionsOn(broken) };
    },
  };
};

describeMemberMergeWritePortContract('in-memory models', harness);
describeMemberMergeWriteSwitch('in-memory models', harness, runMemberMerge);

/**
 * What the shared contract cannot see: each method sends the call
 * `member-merge-write.ts` sends at #6405 Part 5 PR B's base, with the same
 * filter, update and options in the same key order, the same chain in the
 * same order, and the run's session where main passed one.
 */
describe('MongoMemberMergeWriteAdapter: the calls main sends', () => {
  const KEPT_HEX = '6405b501000000000000000a';
  const CLOSED_HEX = '6405b501000000000000000b';
  const RECORD_HEX = '6405b502000000000000000c';
  const KEPT = new Types.ObjectId(KEPT_HEX);
  const CLOSED = new Types.ObjectId(CLOSED_HEX);
  const NOW = new Date('2026-12-05T08:00:00.000Z');

  /** The calls one method made, with the run's session as `'the run'`. */
  const callsOf = async (
    call: (
      adapter: MongoMemberMergeWriteAdapter,
      tx: TransactionToken,
    ) => Promise<unknown>,
  ) => {
    const models = fakeMemberMergeWriteModels();
    models.users.collection.seed({ _id: KEPT }, { _id: CLOSED });
    let session: unknown;
    await transactionsOn(models).run(async (tx) => {
      session = mongoSessionOf(tx);
      await call(adapterOn(models), tx);
    });
    return models.calls.map((one) => {
      const options = one.options
        ? Object.fromEntries(
            Object.entries(one.options).map(([key, value]) => [
              key,
              key === 'session' && value === session ? 'the run' : value,
            ]),
          )
        : undefined;
      return JSON.parse(
        JSON.stringify({ ...one, options, keys: keysOf(one) }),
      ) as Record<string, unknown>;
    });
  };

  /** The key order of the filter, the update and each update operator. */
  const keysOf = (one: { filter?: object; update?: object }) => ({
    filter: one.filter ? Object.keys(one.filter) : undefined,
    update: one.update
      ? Object.entries(one.update).map(([op, inner]) => [
          op,
          Object.keys(inner as object),
        ])
      : undefined,
  });

  const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as unknown;

  it('ensureRecordIndexes builds the merge records indexes and nothing else', async () => {
    expect(await callsOf((adapter) => adapter.ensureRecordIndexes())).toEqual([
      json({
        model: 'MemberMerge',
        method: 'createIndexes',
        chain: [],
        session: false,
        keys: {},
      }),
    ]);
  });

  it('findRecord sends one lean findOne by merge_id, outside the run', async () => {
    expect(await callsOf((adapter) => adapter.findRecord('merge-1'))).toEqual([
      json({
        model: 'MemberMerge',
        method: 'findOne',
        chain: ['lean', 'exec'],
        filter: { merge_id: 'merge-1' },
        session: false,
        keys: { filter: ['merge_id'] },
      }),
    ]);
  });

  it('replayScopeRows sends one lean find of both ids with _id and market, outside the run', async () => {
    expect(
      await callsOf((adapter) => adapter.replayScopeRows(KEPT_HEX, CLOSED_HEX)),
    ).toEqual([
      json({
        model: 'User',
        method: 'find',
        chain: ['select', 'lean', 'exec'],
        filter: { _id: { $in: [KEPT, CLOSED] } },
        select: { _id: 1, market: 1 },
        session: false,
        keys: { filter: ['_id'] },
      }),
    ]);
  });

  it('claimRecord sends one create of an array with the run session', async () => {
    const calls = await callsOf((adapter, tx) =>
      adapter.claimRecord(tx, {
        mergeId: 'merge-1',
        keptId: KEPT_HEX,
        closedId: CLOSED_HEX,
        mergedById: 'admin-1',
        mergedByLabel: 'super.admin',
        reason: 'Twice.',
        pictures: [],
        startedAt: NOW,
        moved: {} as never,
      }),
    );
    expect(calls).toEqual([
      json({
        model: 'MemberMerge',
        method: 'create',
        chain: [],
        options: { session: 'the run' },
        session: true,
        keys: {},
      }),
    ]);
  });

  it('lockMember sends one lean findOneAndUpdate with both counters, the run session, the row after and the lock projection', async () => {
    expect(
      await callsOf((adapter, tx) => adapter.lockMember(tx, KEPT_HEX)),
    ).toEqual([
      json({
        model: 'User',
        method: 'findOneAndUpdate',
        chain: ['lean', 'exec'],
        filter: { _id: KEPT },
        update: {
          $inc: { withdraw_lock_seq: 1, quest_task_award_lock_seq: 1 },
        },
        options: {
          session: 'the run',
          returnDocument: 'after',
          projection: {
            _id: 1,
            username: 1,
            market: 1,
            wallet_frozen: 1,
            disabled: 1,
            anonymized_at: 1,
            deletion_requested_at: 1,
            deletion_scheduled_for: 1,
            merged_into_user_id: 1,
            mycashback_linked_ids: 1,
          },
        },
        session: true,
        keys: {
          filter: ['_id'],
          update: [
            ['$inc', ['withdraw_lock_seq', 'quest_task_award_lock_seq']],
          ],
        },
      }),
    ]);
  });

  it('withdrawalStatusesIn sends one lean find of both id forms with the status only, in the run', async () => {
    expect(
      await callsOf((adapter, tx) =>
        adapter.withdrawalStatusesIn(tx, KEPT_HEX),
      ),
    ).toEqual([
      json({
        model: 'Withdraw',
        method: 'find',
        chain: ['select', 'session', 'lean', 'exec'],
        filter: { user_id: { $in: [KEPT, KEPT_HEX] } },
        select: { _id: 0, status: 1 },
        session: true,
        keys: { filter: ['user_id'] },
      }),
    ]);
  });

  it('membershipsIn sends one lean find of both id forms with the rule fields and 10 rows, in the run', async () => {
    expect(
      await callsOf((adapter, tx) => adapter.membershipsIn(tx, KEPT_HEX)),
    ).toEqual([
      json({
        model: 'Membership',
        method: 'find',
        chain: ['select', 'limit', 'session', 'lean', 'exec'],
        filter: { user_id: { $in: [KEPT, KEPT_HEX] } },
        select: MEMBER_MERGE_MEMBERSHIP_PROJECTION,
        limit: 10,
        session: true,
        keys: { filter: ['user_id'] },
      }),
    ]);
  });

  it('keptNameRowIn sends one lean find of the id with the naming fields, in the run', async () => {
    expect(
      await callsOf((adapter, tx) => adapter.keptNameRowIn(tx, KEPT_HEX)),
    ).toEqual([
      json({
        model: 'User',
        method: 'find',
        chain: ['select', 'session', 'lean', 'exec'],
        filter: { _id: { $in: [KEPT] } },
        select: { _id: 1, username: 1, anonymized_at: 1, market: 1 },
        session: true,
        keys: { filter: ['_id'] },
      }),
    ]);
  });

  it('inviterRowIn sends one lean find of the id with the loop-check fields and one row, in the run', async () => {
    expect(
      await callsOf((adapter, tx) => adapter.inviterRowIn(tx, KEPT_HEX)),
    ).toEqual([
      json({
        model: 'User',
        method: 'find',
        chain: ['select', 'limit', 'session', 'lean', 'exec'],
        filter: { _id: KEPT },
        select: { _id: 1, referred_by: 1, merged_into_user_id: 1 },
        limit: 1,
        session: true,
        keys: { filter: ['_id'] },
      }),
    ]);
  });

  it('pointClosedAtKept sends one updateOne guarded by the unset pointer, with the run session', async () => {
    expect(
      await callsOf((adapter, tx) =>
        adapter.pointClosedAtKept(tx, KEPT_HEX, CLOSED_HEX, NOW),
      ),
    ).toEqual([
      json({
        model: 'User',
        method: 'updateOne',
        chain: ['exec'],
        filter: { _id: CLOSED, merged_into_user_id: null },
        update: {
          $set: { merged_into_user_id: KEPT, sessions_revoked_at: NOW },
          $inc: { session_version: 1 },
        },
        options: { session: 'the run' },
        session: true,
        keys: {
          filter: ['_id', 'merged_into_user_id'],
          update: [
            ['$set', ['merged_into_user_id', 'sessions_revoked_at']],
            ['$inc', ['session_version']],
          ],
        },
      }),
    ]);
  });

  it('listClosedOnKept sends one $addToSet updateOne with the run session', async () => {
    expect(
      await callsOf((adapter, tx) =>
        adapter.listClosedOnKept(tx, KEPT_HEX, CLOSED_HEX),
      ),
    ).toEqual([
      json({
        model: 'User',
        method: 'updateOne',
        chain: ['exec'],
        filter: { _id: KEPT },
        update: { $addToSet: { merged_account_ids: CLOSED } },
        options: { session: 'the run' },
        session: true,
        keys: {
          filter: ['_id'],
          update: [['$addToSet', ['merged_account_ids']]],
        },
      }),
    ]);
  });

  it('finishRecord sends one updateOne guarded by running, in main key order, with the run session', async () => {
    const calls = await callsOf((adapter, tx) =>
      adapter.finishRecord(tx, RECORD_HEX, {
        mergedAt: NOW,
        moved: {} as never,
        result: {} as never,
        audit: {
          conversionHashesLeft: 0,
          moved: {},
          left: {},
          removed: {},
        },
        movedIds: {},
        removedIds: {},
        movedIdsTruncated: [],
      }),
    );
    expect(calls).toEqual([
      json({
        model: 'MemberMerge',
        method: 'updateOne',
        chain: ['exec'],
        filter: { _id: new Types.ObjectId(RECORD_HEX), status: 'running' },
        update: {
          $set: {
            status: 'done',
            merged_at: NOW,
            moved: {},
            result: {},
            audit: {
              conversionHashesLeft: 0,
              moved: {},
              left: {},
              removed: {},
            },
            moved_ids: {},
            removed_ids: {},
            moved_ids_truncated: [],
            late_sweep_due: true,
          },
        },
        options: { session: 'the run' },
        session: true,
        keys: {
          filter: ['_id', 'status'],
          update: [
            [
              '$set',
              [
                'status',
                'merged_at',
                'moved',
                'result',
                'audit',
                'moved_ids',
                'removed_ids',
                'moved_ids_truncated',
                'late_sweep_due',
              ],
            ],
          ],
        },
      }),
    ]);
  });

  it('the ids it builds are ObjectIds, not text, where main built ObjectIds', async () => {
    const models = fakeMemberMergeWriteModels();
    await transactionsOn(models).run(async (tx) => {
      const adapter = adapterOn(models);
      await adapter.replayScopeRows(KEPT_HEX, CLOSED_HEX);
      await adapter.lockMember(tx, KEPT_HEX);
      await adapter.keptNameRowIn(tx, KEPT_HEX);
      await adapter.inviterRowIn(tx, KEPT_HEX);
      await adapter.pointClosedAtKept(tx, KEPT_HEX, CLOSED_HEX, NOW);
      await adapter.listClosedOnKept(tx, KEPT_HEX, CLOSED_HEX);
      await adapter.finishRecord(tx, RECORD_HEX, {} as never);
    });
    const [replay, lock, name, hop, point, list, finish] = models.calls;
    const ids = [
      ...(replay.filter!._id as { $in: unknown[] }).$in,
      lock.filter!._id,
      ...(name.filter!._id as { $in: unknown[] }).$in,
      hop.filter!._id,
      point.filter!._id,
      (point.update!.$set as Record<string, unknown>).merged_into_user_id,
      list.filter!._id,
      (list.update!.$addToSet as Record<string, unknown>).merged_account_ids,
      finish.filter!._id,
    ];
    for (const id of ids) expect(id).toBeInstanceOf(Types.ObjectId);
  });
});
