import mongoose, { Types } from 'mongoose';

import { buildMyCashbackLinkOwnerFilter } from 'src/user/mycashback-link';

import {
  buildConversionMaxCapExpression,
  buildConversionOfferLookupVariables,
  buildConversionPolicyResolvedExpression,
} from './conversion-offer-identity.util';
import { buildWithdrawableUserConversionsFilter } from './conversion-user-id.util';
import {
  fakeWithdrawReadModels,
  type FakeWithdrawReadModels,
} from './testing/fake-withdraw-read-models';
import { describeWithdrawReadSwitch } from './testing/withdraw-read-switch.scenarios';
import { upsizeMaxCapEnforceFromEnv } from './upsize-max-cap';
import { MongoWithdrawReadAdapter } from './withdraw-read.mongo.adapter';
import { describeWithdrawReadPortContract } from './withdraw-read.port.contract';
import { reservedWithdrawStatusMongoMatch } from './withdraw-status';

/**
 * #6405 Part 24: the withdraw read port's shared contract, run in CI on the
 * REAL MongoDB adapter over in-memory models whose filters Mongoose casts
 * with the real schemas. The same contract runs on a real replica set in
 * `withdraw-read.port.contract.mongo.spec.ts`.
 */
const { EJSON } = mongoose.mongo.BSON;

/**
 * The pipeline `WithdrawService.checkWithdraw` sends for the member's
 * withdrawable conversions (`withdraw.service.ts`, the `aggregate` in
 * `checkWithdraw`), key for key, built by the helpers main calls. The adapter
 * is compared with it in key order. (Written out in the fake spec too: a spec
 * file exports nothing, and a shared non-spec file would join the inventory.)
 */
const mainWithdrawableConversionsPipeline = (
  memberId: Types.ObjectId,
  paidOnlyFrom: Date | null,
  feeMaxCap: number,
  // Main's helper reads the same default; a test that pins the upsize branch
  // passes its date here so a copy that ignores it cannot match.
  upsizeEnforceFrom: Date | null = upsizeMaxCapEnforceFromEnv(),
): Array<Record<string, unknown>> => [
  { $match: buildWithdrawableUserConversionsFilter(memberId, paidOnlyFrom) },
  {
    $lookup: {
      from: 'offers',
      let: buildConversionOfferLookupVariables(),
      pipeline: [
        {
          $match: {
            $expr: {
              $and: [
                { $eq: [{ $ifNull: ['$source', 'involve'] }, '$$src'] },
                { $eq: ['$offer_id', '$$oid'] },
              ],
            },
          },
        },
        { $limit: 1 },
      ],
      as: 'offer',
    },
  },
  { $unwind: { path: '$offer', preserveNullAndEmptyArrays: true } },
  {
    $addFields: {
      max_cap: buildConversionMaxCapExpression(feeMaxCap, upsizeEnforceFrom),
      catalog_policy_resolved: buildConversionPolicyResolvedExpression(),
    },
  },
];

const adapterOn = (models: FakeWithdrawReadModels) =>
  new MongoWithdrawReadAdapter(
    models.users as never,
    models.feeRates as never,
    models.conversions as never,
    models.withdraws as never,
    models.walletAdjustments as never,
    models.myCashbackAccounts as never,
  );

const KINDS = [
  'users',
  'feeRates',
  'conversions',
  'offers',
  'withdraws',
  'walletAdjustments',
  'myCashbackAccounts',
] as const;

const inMemoryHarness = () => {
  let models = fakeWithdrawReadModels();
  return {
    port: () => adapterOn(models),
    reset: async () => {
      models = fakeWithdrawReadModels();
    },
    store: async (kind, ...rows) => {
      models[kind].docs.push(...rows.map((row) => ({ ...row })));
    },
    brokenPort: () => {
      const broken = fakeWithdrawReadModels();
      for (const kind of KINDS) broken[kind].failWith = new Error('store down');
      return adapterOn(broken);
    },
    // The evaluator has no `$switch`: the upsize branch is pinned below.
    runsUpsizeCap: false,
  };
};

describeWithdrawReadPortContract('in-memory models', inMemoryHarness);

// #6405 Part 25a: the balance gate run on this leg's port.
describeWithdrawReadSwitch('in-memory models', inMemoryHarness);

/**
 * What the shared contract cannot see: each method sends main's call shape
 * (`withdraw.service.ts` at #6405 Part 24's base), the same model, method,
 * filter or pipeline, chain and arguments after the first (main sends none:
 * no projection, no option, no sort). The pipeline and the status sets are
 * built by the helpers main calls, so a copy that drifts from them fails, and
 * the pipeline is compared as serialized text so a reordered key fails too.
 */
describe('MongoWithdrawReadAdapter: the calls main sends', () => {
  const MEMBER_HEX = '64052401000000000000abc1';
  const MEMBER_ID = new Types.ObjectId(MEMBER_HEX);
  const ACCOUNT = new Types.ObjectId('640524030000000000000001');
  const CUTOVER = new Date('2026-10-15T00:00:00.000Z');
  const UPSIZE_ENFORCE_FROM = '2026-09-01T00:00:00.000Z';

  const run = async (call: (adapter: MongoWithdrawReadAdapter) => unknown) => {
    const models = fakeWithdrawReadModels();
    await call(adapterOn(models));
    return models.calls.map(
      ({ model, method, chain, args, filter, pipeline }) => ({
        model,
        method,
        chain,
        args,
        ...(pipeline === undefined
          ? { filter }
          : { pipeline: EJSON.stringify(pipeline) }),
      }),
    );
  };

  it('findMember reads one hydrated member by its ObjectId, awaiting the query as main does', async () => {
    expect(await run((adapter) => adapter.findMember(MEMBER_HEX))).toEqual([
      {
        model: 'User',
        method: 'findOne',
        chain: [],
        args: [],
        filter: { _id: MEMBER_ID },
      },
    ]);
  });

  it('findFeeRate reads one fee row, hydrated, with no filter and no sort', async () => {
    expect(await run((adapter) => adapter.findFeeRate())).toEqual([
      {
        model: 'FeeRate',
        method: 'findOne',
        chain: ['exec'],
        args: [],
        filter: undefined,
      },
    ]);
  });

  it('withdrawableConversions sends main pipeline, built by main helpers', async () => {
    expect(
      await run((adapter) =>
        adapter.withdrawableConversions(MEMBER_ID, CUTOVER, 1000),
      ),
    ).toEqual([
      {
        model: 'Conversion',
        method: 'aggregate',
        chain: [],
        args: [],
        pipeline: EJSON.stringify(
          mainWithdrawableConversionsPipeline(MEMBER_ID, CUTOVER, 1000),
        ),
      },
    ]);
  });

  it('withdrawableConversions sends main pipeline with the upsize cap branch while the cap date is set', async () => {
    const saved = process.env.UPSIZE_MAX_CAP_ENFORCE_FROM;
    process.env.UPSIZE_MAX_CAP_ENFORCE_FROM = UPSIZE_ENFORCE_FROM;
    try {
      const expected = EJSON.stringify(
        mainWithdrawableConversionsPipeline(
          MEMBER_ID,
          CUTOVER,
          1000,
          new Date(UPSIZE_ENFORCE_FROM),
        ),
      );
      expect(expected).toContain('"$switch"');

      expect(
        await run((adapter) =>
          adapter.withdrawableConversions(MEMBER_ID, CUTOVER, 1000),
        ),
      ).toEqual([
        {
          model: 'Conversion',
          method: 'aggregate',
          chain: [],
          args: [],
          pipeline: expected,
        },
      ]);
    } finally {
      if (saved === undefined) delete process.env.UPSIZE_MAX_CAP_ENFORCE_FROM;
      else process.env.UPSIZE_MAX_CAP_ENFORCE_FROM = saved;
    }
  });

  it('withdrawableConversions answers the model aggregate itself, unwrapped', () => {
    const models = fakeWithdrawReadModels();
    const aggregate = { then: jest.fn() };
    jest
      .spyOn(models.conversions, 'aggregate')
      .mockReturnValue(aggregate as never);

    expect(
      adapterOn(models).withdrawableConversions(MEMBER_ID, null, 1000),
    ).toBe(aggregate);
    expect(aggregate.then).not.toHaveBeenCalled();
  });

  it('reservedWithdrawals reads lean GoGoCash withdrawals in the reserved statuses', async () => {
    expect(
      await run((adapter) => adapter.reservedWithdrawals(MEMBER_ID)),
    ).toEqual([
      {
        model: 'Withdraw',
        method: 'find',
        chain: ['lean'],
        args: [],
        filter: {
          user_id: MEMBER_ID,
          mycashback_id: [],
          status: reservedWithdrawStatusMongoMatch(),
        },
      },
    ]);
  });

  it('walletAdjustments reads the member adjustments, lean', async () => {
    expect(
      await run((adapter) => adapter.walletAdjustments(MEMBER_ID)),
    ).toEqual([
      {
        model: 'WalletAdjustment',
        method: 'find',
        chain: ['lean'],
        args: [],
        filter: { user_id: MEMBER_ID },
      },
    ]);
  });

  it('findMyCashbackAccount reads the account by id, lean, passing the text as main does', async () => {
    expect(
      await run((adapter) =>
        adapter.findMyCashbackAccount(ACCOUNT.toHexString()),
      ),
    ).toEqual([
      {
        model: 'UserMyCashback',
        method: 'findById',
        chain: ['lean'],
        args: [],
        filter: ACCOUNT.toHexString(),
      },
    ]);
  });

  it('findMyCashbackOwner reads the owner, hydrated, by the link filter, and reads nothing for a malformed id', async () => {
    expect(
      await run((adapter) => adapter.findMyCashbackOwner(ACCOUNT)),
    ).toEqual([
      {
        model: 'User',
        method: 'findOne',
        chain: ['exec'],
        args: [],
        filter: buildMyCashbackLinkOwnerFilter(ACCOUNT),
      },
    ]);
    expect(
      await run((adapter) => adapter.findMyCashbackOwner('not-an-id')),
    ).toEqual([]);
  });

  it('myCashbackAccounts reads the accounts by id, lean', async () => {
    expect(
      await run((adapter) => adapter.myCashbackAccounts([ACCOUNT])),
    ).toEqual([
      {
        model: 'UserMyCashback',
        method: 'find',
        chain: ['lean'],
        args: [],
        filter: { _id: { $in: [ACCOUNT] } },
      },
    ]);
  });

  it('myCashbackReservedWithdrawals reads by account, reserved and unvoided, with no member clause', async () => {
    expect(
      await run((adapter) => adapter.myCashbackReservedWithdrawals([ACCOUNT])),
    ).toEqual([
      {
        model: 'Withdraw',
        method: 'find',
        chain: ['lean'],
        args: [],
        filter: {
          mycashback_id: { $in: [ACCOUNT] },
          status: reservedWithdrawStatusMongoMatch(),
          mycashback_voided_at: null,
        },
      },
    ]);
  });
});
