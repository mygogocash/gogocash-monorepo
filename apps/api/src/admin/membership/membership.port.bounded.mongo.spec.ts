import mongoose, { type Connection, type Model, Types } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  createSlowView,
  isMaxTimeMSExpired,
} from 'src/test-support/mongo-port-contract';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import { MongoMembershipAdapter } from './membership.mongo.adapter';
import {
  MembershipTier,
  MembershipTierSchema,
} from './schemas/membership-tier.schema';
import { Membership, MembershipSchema } from './schemas/membership.schema';

/**
 * #6402 Part 21: the reads `MembershipPort` bounds by the admin summaries'
 * time limit (5 s) stop at it on a real replica set; the same reads unbounded
 * answer. Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run
 * test:mongo`). A view whose every row costs 2.6 s of server time stands in
 * for a slow store (the test replica set refuses fail points), so each read
 * takes about 5.2 s. Kept apart from the contract's spec, whose mutant runs
 * should not pay these 20 seconds.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const MS_PER_ROW = 2600;

describeLocalMongo(
  'MongoMembershipAdapter bounded reads on a real MongoDB (#6402 Part 21)',
  () => {
    jest.setTimeout(120_000);
    const database = `membership_bounded_6402_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let slow: MongoMembershipAdapter;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      const users: Model<User> = connection.model(User.name, UserSchema);
      const tiers: Model<MembershipTier> = connection.model(
        MembershipTier.name,
        MembershipTierSchema,
      );
      const memberships: Model<Membership> = connection.model(
        Membership.name,
        MembershipSchema,
      );
      for (const model of [users, tiers, memberships] as Model<unknown>[]) {
        await model.createCollection();
      }
      await memberships.createIndexes();
      for (const n of [1, 2]) {
        const member = new Types.ObjectId();
        await users.collection.insertOne({
          _id: member,
          email: `m${n}@example.invalid`,
          market: 'TH',
        });
        await memberships.collection.insertOne({
          _id: new Types.ObjectId(),
          user_id: member,
          tier_id: new Types.ObjectId(),
          status: 'active',
          source: 'admin',
        });
      }
      await createSlowView(connection, 'users', 'users_slow', MS_PER_ROW);
      await createSlowView(
        connection,
        'memberships',
        'memberships_slow',
        MS_PER_ROW,
      );
      slow = new MongoMembershipAdapter(
        connection.model(`${User.name}Slow`, UserSchema, 'users_slow') as never,
        tiers,
        connection.model(
          `${Membership.name}Slow`,
          MembershipSchema,
          'memberships_slow',
        ) as never,
      );
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const failureOf = async (call: () => Promise<unknown>) => {
      try {
        await call();
      } catch (error) {
        return error;
      }
      throw new Error('the bounded read answered');
    };

    it('a bounded count stops at the time limit; the same count unbounded answers', async () => {
      const started = Date.now();
      expect(
        isMaxTimeMSExpired(
          await failureOf(() =>
            slow.countDocuments({ status: 'active' }, { bounded: true }),
          ),
        ),
      ).toBe(true);
      expect(Date.now() - started).toBeGreaterThanOrEqual(4_500);
      await expect(slow.countDocuments({ status: 'active' })).resolves.toBe(2);
    });

    it('a bounded member read stops at the time limit; the same read unbounded answers', async () => {
      expect(
        isMaxTimeMSExpired(
          await failureOf(() =>
            slow.memberIdsInMarkets(undefined, ['TH'], true),
          ),
        ),
      ).toBe(true);
      await expect(
        slow.memberIdsInMarkets(undefined, ['TH'], false),
      ).resolves.toHaveLength(2);
    });
  },
);
