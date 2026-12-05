import mongoose, { type Connection, type Model, Types } from 'mongoose';

import { createRevenueCatOptions } from 'src/customer-billing/revenuecat.options';
import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import {
  TransactionPort,
  type TransactionToken,
} from 'src/data-access/transaction.port';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import { MongoAdminActivityAdapter } from '../activity/admin-activity.mongo.adapter';
import { AdminActivityService } from '../activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from '../activity/schemas/admin-activity-event.schema';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { MongoMembershipAdapter } from './membership.mongo.adapter';
import { MembershipService } from './membership.service';
import {
  MembershipTier,
  MembershipTierSchema,
} from './schemas/membership-tier.schema';
import { Membership, MembershipSchema } from './schemas/membership.schema';

/**
 * #6402 Part 21: each of `MembershipService`'s four transaction sites
 * (`createTier`, `updateTier`, `deleteTier`, `changeTier`), on the
 * transaction port, on a real replica set. Skipped unless QA_LOCAL_MONGO_URI
 * is a loopback URI (`npm run test:mongo`).
 *
 * Per site, two failures, and in each nothing the site wrote is left:
 * - the site's last write fails: a view stands in for its collection (the
 *   activity events for a tier save or delete, the memberships for a tier
 *   change), because the test replica set refuses fail points. The writes
 *   before it roll back with it;
 * - the run fails after the site's work is done, every write and the
 *   activity event included. A write sent outside the run's session would
 *   survive it, so this fails when any one of them leaves the session.
 * Each has a control: the same call on the real collections commits.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const ACTOR = {
  id: '65f0c0ffee1234567890abce',
  label: 'ops',
  role: 'superadmin',
};
const SEEDED = new Date('2026-10-01T05:00:00.000Z');
const AFTER_THE_WORK = new Error('the run fails after its work is done');

/** A transaction port whose runs fail once `fn` has done all its work. */
class FailsAfterTheWork extends TransactionPort {
  constructor(private readonly inner: TransactionPort) {
    super();
  }

  run<T>(fn: (tx: TransactionToken) => Promise<T>): Promise<T> {
    return this.inner.run(async (tx) => {
      await fn(tx);
      throw AFTER_THE_WORK;
    });
  }
}

describeLocalMongo(
  'MembershipService transactions on a real MongoDB (#6402 Part 21)',
  () => {
    jest.setTimeout(120_000);
    const database = `membership_transactions_6402_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let users: Model<User>;
    let tiers: Model<MembershipTier>;
    let memberships: Model<Membership>;
    let events: Model<AdminActivityEvent>;
    let failingEvents: Model<AdminActivityEvent>;
    let failingMemberships: Model<Membership>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      users = connection.model(User.name, UserSchema);
      tiers = connection.model(MembershipTier.name, MembershipTierSchema);
      memberships = connection.model(Membership.name, MembershipSchema);
      events = connection.model(
        AdminActivityEvent.name,
        AdminActivityEventSchema,
      );
      for (const model of [
        users,
        tiers,
        memberships,
        events,
      ] as Model<unknown>[]) {
        await model.createCollection();
      }
      await memberships.createIndexes();
      await createFailingView(
        connection,
        events.collection.name,
        `${events.collection.name}_failing`,
      );
      failingEvents = connection.model(
        `${AdminActivityEvent.name}Failing`,
        AdminActivityEventSchema,
        `${events.collection.name}_failing`,
      ) as unknown as Model<AdminActivityEvent>;
      await createFailingView(
        connection,
        memberships.collection.name,
        `${memberships.collection.name}_failing`,
      );
      failingMemberships = connection.model(
        `${Membership.name}Failing`,
        MembershipSchema,
        `${memberships.collection.name}_failing`,
      ) as unknown as Model<Membership>;
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    beforeEach(async () => {
      for (const model of [
        users,
        tiers,
        memberships,
        events,
      ] as Model<unknown>[]) {
        await model.deleteMany({});
      }
      await tiers.collection.insertMany([
        {
          _id: new Types.ObjectId(TIER_1),
          name: 'Gold',
          price: 199,
          currency: 'THB',
          benefits: [],
          cashback_bonus_percent: 2,
          is_active: true,
          sort_order: 1,
          assignment_fence: 4,
          createdAt: SEEDED,
          updatedAt: SEEDED,
          __v: 0,
        },
        {
          _id: new Types.ObjectId(TIER_2),
          name: 'Platinum',
          price: 399,
          currency: 'THB',
          createdAt: SEEDED,
          updatedAt: SEEDED,
          __v: 0,
        },
      ]);
      await memberships.collection.insertOne({
        _id: new Types.ObjectId(),
        user_id: new Types.ObjectId(MEMBER),
        tier_id: new Types.ObjectId(TIER_1),
        tier_assignment_started_at: SEEDED,
        status: 'active',
        start_date: SEEDED,
        end_date: new Date('2026-11-01T05:00:00.000Z'),
        source: 'admin',
        createdAt: SEEDED,
        updatedAt: SEEDED,
        __v: 0,
      });
    });

    const TIER_1 = '6402210000000000000000a1';
    const TIER_2 = '6402210000000000000000a2';
    const MEMBER = '6402210000000000000000b1';

    /** The service as the module builds it, over these models and this port. */
    const serviceOver = (
      options: {
        memberships?: Model<Membership>;
        events?: Model<AdminActivityEvent>;
        transactions?: TransactionPort;
      } = {},
    ) =>
      new MembershipService(
        new MongoMembershipAdapter(
          users,
          tiers,
          options.memberships ?? memberships,
        ),
        new AdminActivityService(
          new MongoAdminActivityAdapter(options.events ?? events),
        ),
        createRevenueCatOptions({}),
        options.transactions ?? new MongoTransactionAdapter(connection),
      );
    const failingAfterTheWork = () =>
      serviceOver({
        transactions: new FailsAfterTheWork(
          new MongoTransactionAdapter(connection),
        ),
      });

    /** Everything the four sites write, as stored. */
    const snapshot = async () => ({
      tiers: await tiers.collection.find().sort({ _id: 1 }).toArray(),
      memberships: await memberships.collection
        .find()
        .sort({ _id: 1 })
        .toArray(),
      events: await events.collection.find().toArray(),
    });

    /** The error `call` fails with; it must fail. */
    const failureOf = async (call: () => Promise<unknown>) => {
      try {
        await call();
      } catch (error) {
        return error;
      }
      throw new Error('the call answered instead of failing');
    };
    /** A write refused because its collection is a view (code 166). */
    const isRefusedByTheView = (error: unknown) =>
      (error as { code?: unknown } | null)?.code === 166;

    describe('createTier', () => {
      const tier = { name: 'Basic', price: 99 } as never;

      it('commits the tier and its event together (the control)', async () => {
        const row = await serviceOver().createTier(tier, ACTOR);
        expect(
          await tiers.collection.countDocuments({ _id: row._id as never }),
        ).toBe(1);
        expect(
          await events.collection.countDocuments({
            entity_id: String(row._id),
          }),
        ).toBe(1);
      });

      it('leaves no tier when its event, the last write, fails', async () => {
        const before = await snapshot();
        const error = await failureOf(() =>
          serviceOver({ events: failingEvents }).createTier(tier, ACTOR),
        );
        expect(isRefusedByTheView(error)).toBe(true);
        expect(await snapshot()).toEqual(before);
      });

      it('leaves no tier and no event when the run fails after them', async () => {
        const before = await snapshot();
        await expect(
          failingAfterTheWork().createTier(tier, ACTOR),
        ).rejects.toBe(AFTER_THE_WORK);
        expect(await snapshot()).toEqual(before);
      });
    });

    describe('updateTier', () => {
      it('commits the edit and its event together (the control)', async () => {
        await serviceOver().updateTier(TIER_1, { price: 249 } as never, ACTOR);
        expect((await tiers.collection.findOne({ name: 'Gold' }))?.price).toBe(
          249,
        );
        expect(
          await events.collection.countDocuments({ entity_id: TIER_1 }),
        ).toBe(1);
      });

      it('keeps the tier as it was when its event, the last write, fails', async () => {
        const before = await snapshot();
        const error = await failureOf(() =>
          serviceOver({ events: failingEvents }).updateTier(
            TIER_1,
            { price: 249 } as never,
            ACTOR,
          ),
        );
        expect(isRefusedByTheView(error)).toBe(true);
        expect(await snapshot()).toEqual(before);
      });

      it('keeps the tier as it was, with no event, when the run fails after them', async () => {
        const before = await snapshot();
        await expect(
          failingAfterTheWork().updateTier(
            TIER_1,
            { price: 249 } as never,
            ACTOR,
          ),
        ).rejects.toBe(AFTER_THE_WORK);
        expect(await snapshot()).toEqual(before);
      });
    });

    describe('deleteTier', () => {
      it('commits the delete and its event together (the control)', async () => {
        await expect(serviceOver().deleteTier(TIER_2, ACTOR)).resolves.toEqual({
          deleted: true,
        });
        expect(
          await tiers.collection.countDocuments({ name: 'Platinum' }),
        ).toBe(0);
        expect(
          await events.collection.countDocuments({ entity_id: TIER_2 }),
        ).toBe(1);
      });

      it('keeps the tier when its event, the last write, fails', async () => {
        const before = await snapshot();
        const error = await failureOf(() =>
          serviceOver({ events: failingEvents }).deleteTier(TIER_2, ACTOR),
        );
        expect(isRefusedByTheView(error)).toBe(true);
        expect(await snapshot()).toEqual(before);
      });

      it('keeps the tier, with no event, when the run fails after them', async () => {
        const before = await snapshot();
        await expect(
          failingAfterTheWork().deleteTier(TIER_2, ACTOR),
        ).rejects.toBe(AFTER_THE_WORK);
        expect(await snapshot()).toEqual(before);
      });
    });

    describe('changeTier', () => {
      it('commits the fence and the move together (the control)', async () => {
        const moved = await serviceOver().changeTier(MEMBER, TIER_2, HQ_ACCESS);
        expect(
          String((moved as { tier_id: { _id: unknown } }).tier_id._id),
        ).toBe(TIER_2);
        expect(
          (await tiers.collection.findOne({ name: 'Platinum' }))
            ?.assignment_fence,
        ).toBe(1);
        expect(
          String((await memberships.collection.findOne({}))?.tier_id),
        ).toBe(TIER_2);
      });

      it('leaves the fence as it was when the move, the last write, fails', async () => {
        const before = await snapshot();
        const error = await failureOf(() =>
          serviceOver({ memberships: failingMemberships }).changeTier(
            MEMBER,
            TIER_2,
            HQ_ACCESS,
          ),
        );
        expect(isRefusedByTheView(error)).toBe(true);
        expect(await snapshot()).toEqual(before);
      });

      it('leaves the fence and the membership as they were when the run fails after them', async () => {
        const before = await snapshot();
        await expect(
          failingAfterTheWork().changeTier(MEMBER, TIER_2, HQ_ACCESS),
        ).rejects.toBe(AFTER_THE_WORK);
        expect(await snapshot()).toEqual(before);
      });
    });
  },
);
