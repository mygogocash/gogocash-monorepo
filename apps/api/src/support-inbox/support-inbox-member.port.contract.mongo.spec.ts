import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { User, UserSchema } from '../user/schemas/user.schema';

import { MongoSupportInboxMemberAdapter } from './support-inbox-member.mongo.adapter';
import { describeSupportInboxMemberPortContract } from './support-inbox-member.port.contract';
import { storedMemberRow } from './testing/fake-support-inbox-member-store';

/**
 * #6468 Part 10a: the support inbox member port on a REAL MongoDB replica
 * set. Skipped unless QA_LOCAL_MONGO_URI is a loopback URI
 * (`npm run test:mongo`). Members are written with the raw driver, so a
 * value of another type is stored as it is.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const FAILING_SOURCE = 'users_failing_source';
const FAILING_USERS = 'users_failing';

describeLocalMongo(
  'MongoSupportInboxMemberAdapter on a real MongoDB (#6468)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_support_inbox_member_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let users: Model<User>;
    let brokenUsers: Model<User>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      users = connection.model<User>(User.name, UserSchema);
      await users.createCollection();
      await connection.db!.createCollection(FAILING_SOURCE);
      await createFailingView(connection, FAILING_SOURCE, FAILING_USERS);
      const failingSchema = UserSchema.clone();
      failingSchema.set('collection', FAILING_USERS);
      brokenUsers = connection.model<User>(
        'UserFailing',
        failingSchema,
        FAILING_USERS,
      );
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeSupportInboxMemberPortContract('MongoDB', () => ({
      port: () => new MongoSupportInboxMemberAdapter(users),
      reset: async () => {
        await connection.collection(users.collection.name).deleteMany({});
      },
      storeMember: async (row) => {
        await connection
          .collection(users.collection.name)
          .insertOne({ ...storedMemberRow(row), __v: 0 });
      },
      brokenPort: () => new MongoSupportInboxMemberAdapter(brokenUsers),
    }));

    it('reads the collection the services always read', () => {
      expect(users.collection.name).toBe('users');
    });
  },
);
