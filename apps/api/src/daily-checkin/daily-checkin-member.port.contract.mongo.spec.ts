import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import { MongoDailyCheckinMemberAdapter } from './daily-checkin-member.mongo.adapter';
import { describeDailyCheckinMemberPortContract } from './daily-checkin-member.port.contract';

/**
 * #6403 Part 8r: the check-in member port on a REAL MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MongoDailyCheckinMemberAdapter on a real MongoDB (#6403 Part 8r)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_checkin_member_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let users: Model<User>;
    let broken: Model<User>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      users = connection.model(User.name, UserSchema) as never;
      await users.createCollection();
      await createFailingView(
        connection,
        users.collection.name,
        'users_failing',
      );
      broken = connection.model(
        `${User.name}Failing`,
        UserSchema,
        'users_failing',
      ) as never;
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeDailyCheckinMemberPortContract('MongoDB', () => ({
      port: () => new MongoDailyCheckinMemberAdapter(users as never),
      reset: async () => {
        await connection.collection(users.collection.name).deleteMany({});
      },
      storeMember: async (row) => {
        await connection
          .collection(users.collection.name)
          .insertOne({ ...row });
      },
      brokenPort: () => new MongoDailyCheckinMemberAdapter(broken as never),
    }));

    it('reads the users collection', () => {
      expect(users.collection.name).toBe('users');
    });
  },
);
