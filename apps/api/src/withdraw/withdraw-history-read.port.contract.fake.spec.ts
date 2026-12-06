import { Types } from 'mongoose';

import { escapeRegexLiteral } from 'src/common/escape-regex';

import {
  fakeWithdrawHistoryModels,
  type FakeWithdrawHistoryModels,
} from './testing/fake-withdraw-history-models';
import { describeWithdrawHistorySwitch } from './testing/withdraw-history-switch.scenarios';
import { describeWithdrawHistoryReadPortContract } from './withdraw-history-read.port.contract';
import { MongoWithdrawReadAdapter } from './withdraw-read.mongo.adapter';
import {
  WITHDRAW_RELEASED_STATUSES,
  settledWithdrawStatusMongoMatch,
} from './withdraw-status';

/**
 * #6405 Part 25b: the withdraw read port's history contract, run in CI on the
 * REAL MongoDB adapter over in-memory models whose filters Mongoose casts
 * with the real schemas. The same contract runs on a real replica set in
 * `withdraw-history-read.port.contract.mongo.spec.ts`.
 */

/** A model the history never reads: any method throws, naming it. */
const unreadModel = (name: string): never =>
  new Proxy(
    {},
    {
      get: (_target, prop) =>
        prop === 'then'
          ? undefined
          : () => {
              throw new Error(`the history read the ${name} model`);
            },
    },
  ) as never;

const adapterOn = (models: FakeWithdrawHistoryModels) =>
  new MongoWithdrawReadAdapter(
    models.users as never,
    unreadModel('FeeRate'),
    unreadModel('Conversion'),
    models.withdraws as never,
    unreadModel('WalletAdjustment'),
    unreadModel('UserMyCashback'),
  );

const inMemoryHarness = () => {
  let models = fakeWithdrawHistoryModels();
  return {
    port: () => adapterOn(models),
    reset: async () => {
      models = fakeWithdrawHistoryModels();
    },
    store: async (
      kind: 'users' | 'withdraws',
      ...rows: Array<Record<string, unknown>>
    ) => {
      models[kind].docs.push(...rows.map((row) => ({ ...row })));
    },
    brokenPort: () => {
      const broken = fakeWithdrawHistoryModels();
      broken.users.failWith = new Error('store down');
      broken.withdraws.failWith = new Error('store down');
      return adapterOn(broken);
    },
  };
};

describeWithdrawHistoryReadPortContract('in-memory models', inMemoryHarness);

describeWithdrawHistorySwitch('in-memory models', inMemoryHarness);

/**
 * What the shared contract cannot see: each method sends main's call shape
 * (`withdraw.service.ts` `findAll` and `detailWithdraw` at #6405 Part 25b's
 * base), the same model, method, filter, chain in the same order with the
 * same arguments, and nothing after the filter (main sends no projection and
 * no option). The filters are written out here as main wrote them, and the
 * status sets come from the helpers main calls.
 */
describe('MongoWithdrawReadAdapter history: the calls main sends', () => {
  const MEMBER_HEX = '64052b01000000000000abc1';
  const MEMBER_ID = new Types.ObjectId(MEMBER_HEX);
  const WITHDRAWAL_HEX = '64052b020000000000000301';

  const run = async (call: (adapter: MongoWithdrawReadAdapter) => unknown) => {
    const models = fakeWithdrawHistoryModels();
    await call(adapterOn(models));
    return models.calls;
  };

  /** Main's `findAll` query, key for key. */
  const mainQuery = (search?: string): Record<string, unknown> => {
    const query: Record<string, unknown> = {
      user_id: new Types.ObjectId(MEMBER_ID),
    };
    if (search) {
      const escaped = escapeRegexLiteral(search);
      query.$or = [
        { address: { $regex: escaped, $options: 'i' } },
        { account_name: { $regex: escaped, $options: 'i' } },
        { bank_name: { $regex: escaped, $options: 'i' } },
        { account_number: { $regex: escaped, $options: 'i' } },
      ];
    }
    return query;
  };

  it('memberWithdrawals reads lean, with skip, limit and the newest-first sort chained as main chains them', async () => {
    const calls = await run((adapter) =>
      adapter.memberWithdrawals(MEMBER_ID, {
        search: 'a.c(',
        skip: 20,
        limit: 10,
      }),
    );

    expect(calls).toEqual([
      {
        model: 'Withdraw',
        method: 'find',
        chain: [
          ['skip', 20],
          ['limit', 10],
          ['sort', { createdAt: -1 }],
          ['lean'],
        ],
        args: [],
        filter: mainQuery('a.c('),
      },
    ]);
    // Key order too: the member first, then the search.
    expect(Object.keys(calls[0].filter as object)).toEqual(['user_id', '$or']);
  });

  it('memberWithdrawals sends no search clause for an empty or absent search', async () => {
    for (const search of [undefined, '']) {
      const calls = await run((adapter) =>
        adapter.memberWithdrawals(MEMBER_ID, { search, skip: 0, limit: 10 }),
      );
      expect(calls.map((call) => call.filter)).toEqual([mainQuery()]);
    }
  });

  it('countMemberWithdrawals counts by the same query as the page, with no option', async () => {
    expect(
      await run((adapter) => adapter.countMemberWithdrawals(MEMBER_ID, 'kiwi')),
    ).toEqual([
      {
        model: 'Withdraw',
        method: 'countDocuments',
        chain: [],
        args: [],
        filter: mainQuery('kiwi'),
      },
    ]);
    for (const search of [undefined, '']) {
      expect(
        (
          await run((adapter) =>
            adapter.countMemberWithdrawals(MEMBER_ID, search),
          )
        ).map((call) => call.filter),
      ).toEqual([mainQuery()]);
    }
  });

  it('countMemberWithdrawalsIn counts each group by main status clause', async () => {
    const filterOf = async (bucket: 'pending' | 'settled' | 'released') =>
      (
        await run((adapter) =>
          adapter.countMemberWithdrawalsIn(MEMBER_ID, bucket),
        )
      ).map(({ method, chain, args, filter }) => ({
        method,
        chain,
        args,
        filter,
      }));
    const count = (status: unknown) => [
      {
        method: 'countDocuments',
        chain: [],
        args: [],
        filter: { user_id: MEMBER_ID, status },
      },
    ];

    expect(await filterOf('pending')).toEqual(count('pending'));
    expect(await filterOf('settled')).toEqual(
      count(settledWithdrawStatusMongoMatch()),
    );
    expect(await filterOf('released')).toEqual(
      count({ $in: [...WITHDRAW_RELEASED_STATUSES] }),
    );
  });

  it('findWithdrawalDetail reads one withdrawal, owner-scoped when asked, with the owner contact populated, lean', async () => {
    const owned = await run((adapter) =>
      adapter.findWithdrawalDetail(WITHDRAWAL_HEX, MEMBER_HEX),
    );
    const any = await run((adapter) =>
      adapter.findWithdrawalDetail(WITHDRAWAL_HEX),
    );

    const chain = [['populate', 'user_id', 'email mobile'], ['lean']];
    expect(owned).toEqual([
      {
        model: 'Withdraw',
        method: 'findOne',
        chain,
        args: [],
        filter: {
          _id: new Types.ObjectId(WITHDRAWAL_HEX),
          user_id: MEMBER_ID,
        },
      },
    ]);
    expect(any).toEqual([
      {
        model: 'Withdraw',
        method: 'findOne',
        chain,
        args: [],
        filter: { _id: new Types.ObjectId(WITHDRAWAL_HEX) },
      },
    ]);
  });

  it('findWithdrawalDetail reads nothing for an id that is not an id', async () => {
    const models = fakeWithdrawHistoryModels();
    await expect(
      adapterOn(models).findWithdrawalDetail('not-an-id', MEMBER_HEX),
    ).rejects.toThrow();
    expect(models.calls).toEqual([]);
  });
});
