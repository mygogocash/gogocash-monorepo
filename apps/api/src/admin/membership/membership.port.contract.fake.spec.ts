import { Types } from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { exact } from 'src/offer/testing/exact-command-log';
import { captureEveryLog } from 'src/test-support/capture-every-log';

import { MongoMembershipAdapter } from './membership.mongo.adapter';
import { describeMembershipPortContract } from './membership.port.contract';
import {
  BROKEN_MEMBERSHIP_STORE_MESSAGE,
  IN_THE_RUN,
  brokenMembershipModel,
  fakeMembershipStores,
} from './testing/fake-membership-store';

/**
 * #6402 Part 21: the membership port's contract on the real adapter over
 * in-memory stores, so CI (which skips the replica-set spec) runs it too. The
 * stores compare values as MongoDB does and cast nothing (see the fake's
 * header). The tests after the contract pin, in CI, what the recordings and
 * the MongoDB spec's wire comparisons pin on a real server: the exact call
 * each method sends (its arguments in their key order, its options, its chain
 * and the run's session), and that no method logs.
 */

const stores = fakeMembershipStores();
const adapterOver = (users: unknown, tiers: unknown, memberships: unknown) =>
  new MongoMembershipAdapter(
    users as never,
    tiers as never,
    memberships as never,
  );
const adapter = () =>
  adapterOver(stores.userModel, stores.tierModel, stores.membershipModel);
const transactions = () =>
  new MongoTransactionAdapter(stores.connection as never);
const inRun = <T>(work: (tx: TransactionToken) => Promise<T>) =>
  transactions().run(work);

describeMembershipPortContract('in-memory fakes', () => ({
  port: adapter,
  transactions,
  reset: async () => {
    stores.clear();
  },
  insert: async (rows) => {
    stores.insert(rows);
  },
  storedTier: async (hex) => stores.storedTier(hex),
  storedTierIds: async () => stores.storedTierIds(),
  storedMembership: async (hex) => stores.storedMembership(hex),
  idOf: (hex) => new Types.ObjectId(hex),
  hexOf: (id) => (id as Types.ObjectId).toHexString(),
  idAt: (n) => n.toString(16).padStart(24, '0'),
  brokenPort: () =>
    adapterOver(
      brokenMembershipModel(),
      brokenMembershipModel(),
      brokenMembershipModel(),
    ),
  isStoreDownError: (error) =>
    error instanceof Error && error.message === BROKEN_MEMBERSHIP_STORE_MESSAGE,
}));

const hex = (n: number) => n.toString(16).padStart(24, '0');
const oid = (n: number) => new Types.ObjectId(hex(n));
/** A call's arguments as the fake keeps them: exact JSON in key order. */
const text = (...args: unknown[]) => JSON.stringify(exact(args));
const SINCE = new Date('2026-11-01T00:00:00.000Z');
const AT = new Date('2026-11-20T05:00:00.000Z');

describe('MongoMembershipAdapter on the in-memory fakes: the exact calls (#6402 Part 21)', () => {
  beforeEach(() => {
    stores.clear();
    stores.insert({
      tiers: [{ _id: oid(0x101), name: 'Gold', price: 199, currency: 'THB' }],
      members: [{ _id: oid(0x201), email: 'a@example.invalid', market: 'TH' }],
      memberships: [
        {
          _id: oid(0x301),
          user_id: oid(0x201),
          tier_id: oid(0x101),
          status: 'active',
          source: 'admin',
          createdAt: SINCE,
        },
      ],
    });
    stores.calls.length = 0;
  });

  /** The calls `run` sends, after the run's own `startSession`. */
  async function callsOf(run: () => Promise<unknown>) {
    stores.calls.length = 0;
    await run();
    return stores.calls.map(({ model, method, text: sent, chain }) => ({
      model,
      method,
      text: sent,
      chain,
    }));
  }

  it.each([
    [
      'the tier list',
      () => adapter().listTiersInOrder(),
      [
        {
          model: 'MembershipTier',
          method: 'find',
          text: text(),
          chain: [['sort', { sort_order: 1 }], ['lean'], ['exec']],
        },
      ],
    ],
    [
      'a tier create, in its run',
      () => inRun((tx) => adapter().createTier({ name: 'New', price: 5 }, tx)),
      [
        {
          model: 'MembershipTier',
          method: 'create',
          text: text([{ name: 'New', price: 5 }], { session: IN_THE_RUN }),
          chain: [],
        },
      ],
    ],
    [
      'a tier read, in its run',
      () => inRun((tx) => adapter().findTierById(hex(0x101), tx)),
      [
        {
          model: 'MembershipTier',
          method: 'findById',
          text: text(oid(0x101)),
          chain: [['session', IN_THE_RUN], ['lean'], ['exec']],
        },
      ],
    ],
    [
      'a tier read with no token',
      () => adapter().findTierById(hex(0x101)),
      [
        {
          model: 'MembershipTier',
          method: 'findById',
          text: text(oid(0x101)),
          chain: [['lean'], ['exec']],
        },
      ],
    ],
    [
      'a tier edit, in its run',
      () =>
        inRun((tx) =>
          adapter().findByIdAndUpdate(
            hex(0x101),
            { price: 0, name: 'Renamed' },
            tx,
          ),
        ),
      [
        {
          model: 'MembershipTier',
          method: 'findByIdAndUpdate',
          text: text(
            oid(0x101),
            { $set: { price: 0, name: 'Renamed' } },
            { returnDocument: 'after', session: IN_THE_RUN },
          ),
          chain: [['lean'], ['exec']],
        },
      ],
    ],
    [
      'a tier delete, in its run',
      () => inRun((tx) => adapter().deleteTierById(hex(0x101), tx)),
      [
        {
          model: 'MembershipTier',
          method: 'deleteOne',
          text: text({ _id: oid(0x101) }, { session: IN_THE_RUN }),
          chain: [['exec']],
        },
      ],
    ],
    [
      'the fence, in its run',
      () => inRun((tx) => adapter().bumpAssignmentFence(hex(0x101), tx)),
      [
        {
          model: 'MembershipTier',
          method: 'updateOne',
          text: text(
            { _id: oid(0x101) },
            { $inc: { assignment_fence: 1 } },
            { session: IN_THE_RUN, timestamps: false },
          ),
          chain: [['exec']],
        },
      ],
    ],
    [
      "the stats' count, bounded",
      () =>
        adapter().countDocuments(
          {
            memberIds: [hex(0x203), hex(0x201)],
            status: 'active',
            createdSince: SINCE,
          },
          { bounded: true },
        ),
      [
        {
          model: 'Membership',
          method: 'countDocuments',
          text: text({
            user_id: { $in: [oid(0x203), oid(0x201)] },
            status: 'active',
            createdAt: { $gte: SINCE },
          }),
          chain: [['maxTimeMS', 5000], ['exec']],
        },
      ],
    ],
    [
      "the tier delete's count, in its run",
      () =>
        inRun((tx) =>
          adapter().countDocuments(
            { tierId: hex(0x101), status: 'active' },
            { tx },
          ),
        ),
      [
        {
          model: 'Membership',
          method: 'countDocuments',
          text: text({ tier_id: oid(0x101), status: 'active' }),
          chain: [['session', IN_THE_RUN], ['exec']],
        },
      ],
    ],
    [
      "the list's count",
      () =>
        adapter().countDocuments({
          status: 'expired',
          renews: false,
          tierId: hex(0x101),
          memberIds: [hex(0x201)],
        }),
      [
        {
          model: 'Membership',
          method: 'countDocuments',
          text: text({
            status: 'expired',
            will_renew: { $ne: true },
            tier_id: oid(0x101),
            user_id: { $in: [oid(0x201)] },
          }),
          chain: [['exec']],
        },
      ],
    ],
    [
      'the list, renewing',
      () =>
        adapter().listNewestFirst({ renews: true }, { skip: 20, limit: 10 }),
      [
        {
          model: 'Membership',
          method: 'find',
          text: text({ will_renew: true }),
          chain: [
            ['populate', 'user_id', 'email username'],
            ['populate', 'tier_id', 'name price currency'],
            ['sort', { createdAt: -1 }],
            ['skip', 20],
            ['limit', 10],
            ['lean'],
            ['exec'],
          ],
        },
      ],
    ],
    [
      // The store sends the clauses in the order the criteria give them, at
      // the list as at the count.
      'the list, a member list given before a status',
      () =>
        adapter().listNewestFirst(
          { memberIds: [hex(0x201)], status: 'active' },
          { skip: 0, limit: 20 },
        ),
      [
        {
          model: 'Membership',
          method: 'find',
          text: text({ user_id: { $in: [oid(0x201)] }, status: 'active' }),
          chain: [
            ['populate', 'user_id', 'email username'],
            ['populate', 'tier_id', 'name price currency'],
            ['sort', { createdAt: -1 }],
            ['skip', 0],
            ['limit', 20],
            ['lean'],
            ['exec'],
          ],
        },
      ],
    ],
    [
      'an assignment, in its run',
      () => inRun((tx) => adapter().assignTier(hex(0x201), hex(0x102), tx)),
      [
        {
          model: 'Membership',
          method: 'findOneAndUpdate',
          text: text(
            { user_id: oid(0x201), source: { $in: ['admin', null] } },
            [
              {
                $set: {
                  tier_id: oid(0x102),
                  tier_assignment_started_at: {
                    $cond: [
                      { $eq: ['$tier_id', oid(0x102)] },
                      '$tier_assignment_started_at',
                      '$$NOW',
                    ],
                  },
                },
              },
            ],
            {
              returnDocument: 'after',
              updatePipeline: true,
              session: IN_THE_RUN,
            },
          ),
          chain: [
            ['populate', 'tier_id', 'name price currency'],
            ['lean'],
            ['exec'],
          ],
        },
      ],
    ],
    [
      'a cancel',
      () => adapter().cancel(hex(0x201), 'Moved away', AT),
      [
        {
          model: 'Membership',
          method: 'findOneAndUpdate',
          text: text(
            { user_id: oid(0x201), source: { $in: ['admin', null] } },
            {
              $set: {
                status: 'cancelled',
                cancelled_at: AT,
                cancellation_reason: 'Moved away',
              },
            },
            { returnDocument: 'after' },
          ),
          chain: [['lean'], ['exec']],
        },
      ],
    ],
    [
      'the managed-row check',
      () => adapter().hasMembership(hex(0x201)),
      [
        {
          model: 'Membership',
          method: 'exists',
          text: text({ user_id: oid(0x201) }),
          chain: [['exec']],
        },
      ],
    ],
    [
      'the members read, a search in Thailand, bounded',
      () => adapter().memberIdsInMarkets(' ann ', ['TH'], true),
      [
        {
          model: 'User',
          method: 'find',
          text: text({
            $or: [
              { email: { $regex: 'ann', $options: 'i' } },
              { username: { $regex: 'ann', $options: 'i' } },
            ],
            market: { $in: ['TH', null] },
          }),
          chain: [['select', '_id'], ['lean'], ['maxTimeMS', 5000], ['exec']],
        },
      ],
    ],
    [
      'the members read, no search in Vietnam, unbounded',
      () => adapter().memberIdsInMarkets(undefined, ['VN'], false),
      [
        {
          model: 'User',
          method: 'find',
          text: text({ market: { $in: ['VN'] } }),
          chain: [['select', '_id'], ['lean'], ['exec']],
        },
      ],
    ],
    [
      "a write's member check",
      () => adapter().memberInMarkets(hex(0x201), ['VN', 'TH']),
      [
        {
          model: 'User',
          method: 'exists',
          text: text({ _id: oid(0x201), market: { $in: ['VN', 'TH', null] } }),
          chain: [['exec']],
        },
      ],
    ],
  ] as Array<[string, () => Promise<unknown>, unknown[]]>)(
    '%s sends exactly the call the service sent',
    async (_label, run, expected) => {
      await expect(callsOf(run)).resolves.toStrictEqual(expected);
    },
  );

  it('no method logs, whether it answers or fails', async () => {
    const capture = captureEveryLog();
    try {
      const port = adapter();
      await port.listTiersInOrder();
      await port.findTierById(hex(0x101));
      await port.countDocuments({ status: 'active' }, { bounded: true });
      await port.listNewestFirst({}, { skip: 0, limit: 5 });
      await port.cancel(hex(0x201), 'Asked', AT);
      await port.hasMembership(hex(0x201));
      await port.memberIdsInMarkets('a', ['TH'], true);
      await port.memberInMarkets(hex(0x201), ['TH']);
      await inRun(async (tx) => {
        await port.findTierById(hex(0x101), tx);
        await port.findByIdAndUpdate(hex(0x101), { price: 2 }, tx);
        await port.bumpAssignmentFence(hex(0x101), tx);
        await port.assignTier(hex(0x201), hex(0x101), tx);
        await port.countDocuments({ tierId: hex(0x101) }, { tx });
        await port.createTier({ name: 'New' }, tx);
        await port.deleteTierById(hex(0x101), tx);
      });
      const broken = adapterOver(
        brokenMembershipModel(),
        brokenMembershipModel(),
        brokenMembershipModel(),
      );
      for (const call of [
        () => broken.listTiersInOrder(),
        () => broken.findTierById(hex(0x101)),
        () => broken.countDocuments({}),
        () => broken.listNewestFirst({}, { skip: 0, limit: 5 }),
        () => broken.cancel(hex(0x201), 'Asked', AT),
        () => broken.hasMembership(hex(0x201)),
        () => broken.memberIdsInMarkets(undefined, ['TH'], false),
        () => broken.memberInMarkets(hex(0x201), ['TH']),
        () => inRun((tx) => broken.createTier({ name: 'x' }, tx)),
        () => inRun((tx) => broken.findByIdAndUpdate(hex(0x101), {}, tx)),
        () => inRun((tx) => broken.deleteTierById(hex(0x101), tx)),
        () => inRun((tx) => broken.bumpAssignmentFence(hex(0x101), tx)),
        () => inRun((tx) => broken.assignTier(hex(0x201), hex(0x101), tx)),
      ]) {
        await expect(call()).rejects.toThrow(BROKEN_MEMBERSHIP_STORE_MESSAGE);
      }
    } finally {
      capture.restore();
    }
    expect(capture.dump()).toBe('');
  });

  describe('the fake itself can fail', () => {
    type Model = Record<string, (...args: unknown[]) => unknown>;
    const tiers = () => stores.tierModel as Model;
    const memberships = () => stores.membershipModel as Model;
    const users = () => stores.userModel as Model;

    it('refuses an option, an operator, a stage or an expression the adapter never sends', async () => {
      expect(() => tiers().find({ is_active: true })).toThrow(/tier filter/);
      expect(() =>
        tiers().findByIdAndUpdate(
          oid(0x101),
          { $inc: { price: 1 } },
          { returnDocument: 'after' },
        ),
      ).toThrow(/update but \$set/);
      expect(() =>
        tiers().findByIdAndUpdate(
          oid(0x101),
          { $set: { price: 1 } },
          { returnDocument: 'after', upsert: true },
        ),
      ).toThrow(/option "upsert"/);
      expect(() =>
        tiers().updateOne(
          { _id: oid(0x101) },
          { $set: { assignment_fence: 1 } },
          {},
        ),
      ).toThrow(/update but \$inc/);
      expect(() =>
        memberships().findOneAndUpdate(
          { user_id: oid(0x201) },
          [{ $set: { status: 'x' } }],
          { returnDocument: 'after' },
        ),
      ).toThrow(/update pipeline without updatePipeline/);
      await expect(
        (
          memberships().findOneAndUpdate(
            { user_id: oid(0x201) },
            [{ $set: { tier_assignment_started_at: '$$CLUSTER_TIME' } }],
            { returnDocument: 'after', updatePipeline: true },
          ) as { lean: () => { exec: () => Promise<unknown> } }
        )
          .lean()
          .exec(),
      ).rejects.toThrow(/variable \$\$CLUSTER_TIME/);
      await expect(
        (
          users().find({}) as {
            select: (f: string) => {
              lean: () => { exec: () => Promise<unknown> };
            };
          }
        )
          .select('_id email')
          .lean()
          .exec(),
      ).rejects.toThrow(/member read of more than _id/);
      await expect(tiers().create({ name: 'x' })).rejects.toThrow(
        /create from one document/,
      );
    });

    it('never answers a tier fence, and a fence write without timestamps: false moves updatedAt', async () => {
      const before = stores.storedTier(hex(0x101));
      await (
        tiers().updateOne(
          { _id: oid(0x101) },
          { $inc: { assignment_fence: 1 } },
          {},
        ) as {
          exec: () => Promise<unknown>;
        }
      ).exec();
      const after = stores.storedTier(hex(0x101));
      expect(after?.assignment_fence).toBe(1);
      expect(after?.updatedAt).not.toEqual(before?.updatedAt);
      const read = (await (
        tiers().findById(oid(0x101)) as {
          lean: () => { exec: () => Promise<Record<string, unknown>> };
        }
      )
        .lean()
        .exec()) as Record<string, unknown>;
      expect(read).not.toHaveProperty('assignment_fence');
    });
  });
});
