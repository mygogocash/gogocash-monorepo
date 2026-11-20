import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import { MongoClosedBetaInviteAdapter } from './closed-beta-invite.mongo.adapter';
import { describeClosedBetaInvitePortContract } from './closed-beta-invite.port.contract';

/**
 * #6402 Part 8: the closed-beta invite port on a REAL MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The members collection is made with the schema's own indexes, so every
 * seed obeys the unique ones. The broken port runs on a second database in
 * which `users` is a view that fails every read.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MongoClosedBetaInviteAdapter on a real MongoDB (#6402 Part 8)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_closed_beta_invite_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let brokenConnection: Connection;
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
      await users.createIndexes();

      brokenConnection = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, `${database}_broken`),
          { autoIndex: false, autoCreate: false },
        )
        .asPromise();
      brokenUsers = brokenConnection.model<User>(User.name, UserSchema);
      await brokenConnection.db!.createCollection('failing_source');
      await createFailingView(
        brokenConnection,
        'failing_source',
        users.collection.collectionName,
      );
    });

    afterAll(async () => {
      await brokenConnection?.dropDatabase().catch(() => undefined);
      await brokenConnection?.close();
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeClosedBetaInvitePortContract('MongoDB', () => ({
      port: () => new MongoClosedBetaInviteAdapter(users),
      reset: async () => {
        await connection.collection('users').deleteMany({});
      },
      storeMembers: async (...rows) => {
        if (rows.length === 0) return;
        await connection
          .collection('users')
          .insertMany(rows.map((row) => ({ ...row })) as never);
      },
      brokenPort: () => new MongoClosedBetaInviteAdapter(brokenUsers),
    }));

    it('reads the members collection the sender always read', () => {
      expect(users.collection.collectionName).toBe('users');
    });
  },
);
