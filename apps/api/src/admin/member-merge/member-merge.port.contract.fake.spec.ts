import { Types } from 'mongoose';

import { MongoMemberMergeAdapter } from './member-merge.mongo.adapter';
import { describeMemberMergePortContract } from './member-merge.port.contract';
import {
  fakeMemberMergeReadModels,
  type FakeMemberMergeReadModels,
} from './testing/fake-member-merge-read-models';

/**
 * #6405 Part 5: the member-merge port's shared contract, run in CI on the
 * REAL MongoDB adapter over in-memory models whose filters Mongoose casts
 * with the real schemas. The same contract runs on a real replica set in
 * `member-merge.port.contract.mongo.spec.ts`.
 */
const adapterOn = (models: FakeMemberMergeReadModels) =>
  new MongoMemberMergeAdapter(
    models.users as never,
    models.withdraws as never,
    models.withdrawMethods as never,
    models.conversions as never,
    models.points as never,
    models.memberships as never,
    models.tiers as never,
    models.admins as never,
  );

const KINDS = [
  'users',
  'withdraws',
  'withdrawMethods',
  'conversions',
  'points',
  'memberships',
  'tiers',
  'admins',
] as const;

describeMemberMergePortContract('in-memory models', () => {
  let models = fakeMemberMergeReadModels();
  return {
    port: () => adapterOn(models),
    reset: async () => {
      models = fakeMemberMergeReadModels();
    },
    store: async (kind, ...rows) => {
      models[kind].docs.push(...rows.map((row) => ({ ...row })));
    },
    brokenPort: () => {
      const broken = fakeMemberMergeReadModels();
      for (const kind of KINDS) broken[kind].failWith = new Error('store down');
      return adapterOn(broken);
    },
  };
});

/**
 * What the shared contract cannot see: each method sends main's call shape
 * (`member-merge-preview.service.ts` at #6405 Part 5's base), the same chain
 * in the same order with the same 5-second limit. The real MongoDB spec pins
 * the limit on the wire.
 */
describe('MongoMemberMergeAdapter: the calls main sends', () => {
  const MEMBER_HEX = '64050501000000000000abc1';
  const MEMBER_ID = new Types.ObjectId(MEMBER_HEX);
  const ID_FORMS = { $in: [MEMBER_ID, MEMBER_HEX] };
  const FROM = new Date('2026-10-31T17:00:00.000Z');
  const BEFORE = new Date('2026-11-30T17:00:00.000Z');
  const TIER_HEX = '640505030000000000000001';
  const ADMIN_HEX = '640505040000000000000001';

  const run = async (call: (adapter: MongoMemberMergeAdapter) => unknown) => {
    const models = fakeMemberMergeReadModels();
    await call(adapterOn(models));
    return models.calls.map(({ model, method, chain, filter, maxTimeMS }) => ({
      model,
      method,
      chain,
      filter,
      maxTimeMS,
    }));
  };

  it.each([
    [
      'findMember',
      (a: MongoMemberMergeAdapter) => a.findMember(MEMBER_HEX, 'scope'),
      {
        model: 'User',
        method: 'find',
        chain: ['select', 'lean', 'maxTimeMS', 'exec'],
        filter: { _id: { $in: [MEMBER_ID] } },
      },
    ],
    [
      'countConversions',
      (a: MongoMemberMergeAdapter) => a.countConversions(MEMBER_HEX),
      {
        model: 'Conversion',
        method: 'countDocuments',
        chain: ['maxTimeMS', 'exec'],
        filter: {
          $or: [{ user_id: ID_FORMS }, { aff_sub1: `user_id:${MEMBER_HEX}` }],
        },
      },
    ],
    [
      'countInvitedFriends',
      (a: MongoMemberMergeAdapter) => a.countInvitedFriends(MEMBER_HEX),
      {
        model: 'User',
        method: 'countDocuments',
        chain: ['maxTimeMS', 'exec'],
        filter: { referred_by: MEMBER_HEX },
      },
    ],
    [
      'withdrawalStatuses',
      (a: MongoMemberMergeAdapter) => a.withdrawalStatuses(MEMBER_HEX),
      {
        model: 'Withdraw',
        method: 'find',
        chain: ['select', 'lean', 'maxTimeMS', 'exec'],
        filter: { user_id: ID_FORMS },
      },
    ],
    [
      'countPayoutMethods',
      (a: MongoMemberMergeAdapter) => a.countPayoutMethods(MEMBER_HEX),
      {
        model: 'WithdrawMethod',
        method: 'countDocuments',
        chain: ['maxTimeMS', 'exec'],
        filter: { user_id: ID_FORMS },
      },
    ],
    [
      'pointMovements',
      (a: MongoMemberMergeAdapter) =>
        a.pointMovements(MEMBER_HEX, FROM, BEFORE),
      {
        model: 'Point',
        method: 'find',
        chain: ['select', 'lean', 'maxTimeMS', 'exec'],
        filter: { user_id: ID_FORMS, createdAt: { $gte: FROM, $lt: BEFORE } },
      },
    ],
    [
      'memberships',
      (a: MongoMemberMergeAdapter) => a.memberships(MEMBER_HEX),
      {
        model: 'Membership',
        method: 'find',
        chain: ['select', 'limit', 'lean', 'maxTimeMS', 'exec'],
        filter: { user_id: ID_FORMS },
      },
    ],
    [
      'membershipTierName',
      (a: MongoMemberMergeAdapter) => a.membershipTierName(TIER_HEX),
      {
        model: 'MembershipTier',
        method: 'findOne',
        chain: ['select', 'lean', 'maxTimeMS', 'exec'],
        filter: { _id: new Types.ObjectId(TIER_HEX) },
      },
    ],
    [
      'adminUsername',
      (a: MongoMemberMergeAdapter) => a.adminUsername(ADMIN_HEX),
      {
        model: 'UserAdmin',
        method: 'findById',
        chain: ['select', 'lean', 'maxTimeMS', 'exec'],
        filter: { _id: new Types.ObjectId(ADMIN_HEX) },
      },
    ],
  ])(
    '%s sends one read in main chain order with a 5-second limit',
    async (_name, call, expected) => {
      expect(await run(call)).toEqual([{ ...expected, maxTimeMS: 5_000 }]);
    },
  );

  it('the ids it builds are ObjectIds, not text, where main built ObjectIds', async () => {
    const calls = await run(async (a) => {
      await a.findMember(MEMBER_HEX, 'facts');
      await a.membershipTierName(TIER_HEX);
      await a.adminUsername(ADMIN_HEX);
    });

    const [member, tier, admin] = calls.map((call) => call.filter);
    expect((member._id as { $in: unknown[] }).$in[0]).toBeInstanceOf(
      Types.ObjectId,
    );
    expect(tier._id).toBeInstanceOf(Types.ObjectId);
    expect(admin._id).toBeInstanceOf(Types.ObjectId);
  });
});
