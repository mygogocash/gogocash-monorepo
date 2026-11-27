import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  createFailingView,
  createSlowView,
  isMaxTimeMSExpired,
} from 'src/test-support/mongo-port-contract';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  UserMyCashback,
  UserMyCashbackSchema,
} from 'src/user/schemas/user-my-cashback.schema';

import { MongoAdminMyCashbackUsersAdapter } from './admin-mycashback-users.mongo.adapter';
import { describeAdminMyCashbackUsersPortContract } from './admin-mycashback-users.port.contract';

/**
 * #6402 Part 12: the admin MyCashback-users port on a REAL MongoDB replica
 * set. Skipped unless QA_LOCAL_MONGO_URI is a loopback URI
 * (`npm run test:mongo`).
 *
 * Both collections are made with their schemas' own indexes (the unique buyer
 * id, the members' unique sign-in fields and the unique link index), so every
 * stored row is one the server takes. The broken port runs on a second
 * database of the same client, in which each collection is a view that fails
 * every read (code 2), and each down case asserts that failure, not merely a
 * rejection. The slow port reads views of the two collections that spend
 * 150 ms of server time on each row (`createSlowView`), so a read with a
 * time limit of 100 ms stops at it (code 50) and one with no limit answers.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const MS_PER_ROW = 150;

const accountsOn = (connection: Connection, collection?: string) =>
  connection.model<UserMyCashback>(
    collection ? `${UserMyCashback.name}Slow` : UserMyCashback.name,
    UserMyCashbackSchema,
    collection,
  ) as Model<UserMyCashback>;
const membersOn = (connection: Connection, collection?: string) =>
  connection.model<User>(
    collection ? `${User.name}Slow` : User.name,
    UserSchema,
    collection,
  ) as Model<User>;

describeLocalMongo(
  'MongoAdminMyCashbackUsersAdapter on a real MongoDB (#6402 Part 12)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_admin_mycashback_users_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let brokenConnection: Connection;
    let accounts: Model<UserMyCashback>;
    let members: Model<User>;
    let brokenAccounts: Model<UserMyCashback>;
    let brokenMembers: Model<User>;
    let slowAccounts: Model<UserMyCashback>;
    let slowMembers: Model<User>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      accounts = accountsOn(connection);
      members = membersOn(connection);
      for (const model of [accounts, members] as Model<unknown>[]) {
        await model.createCollection();
        await model.createIndexes();
      }

      await createSlowView(
        connection,
        accounts.collection.collectionName,
        'usermycashbacks_slow',
        MS_PER_ROW,
      );
      await createSlowView(
        connection,
        members.collection.collectionName,
        'users_slow',
        MS_PER_ROW,
      );
      slowAccounts = accountsOn(connection, 'usermycashbacks_slow');
      slowMembers = membersOn(connection, 'users_slow');

      brokenConnection = connection.useDb(`${database}_broken`, {
        useCache: false,
      });
      brokenAccounts = accountsOn(brokenConnection);
      brokenMembers = membersOn(brokenConnection);
      await brokenConnection.db!.createCollection('failing_source');
      for (const model of [brokenAccounts, brokenMembers] as Model<unknown>[]) {
        await createFailingView(
          brokenConnection,
          'failing_source',
          model.collection.collectionName,
        );
      }
    });

    afterAll(async () => {
      // One client serves both databases: closing the working connection
      // closes it for the broken one too.
      await brokenConnection?.dropDatabase().catch(() => undefined);
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const insert = async (model: Model<unknown>, rows: unknown[]) => {
      if (rows.length === 0) return;
      await connection
        .collection(model.collection.collectionName)
        .insertMany(rows.map((row) => ({ ...(row as object) })) as never);
    };

    describeAdminMyCashbackUsersPortContract('MongoDB', () => ({
      port: () => new MongoAdminMyCashbackUsersAdapter(accounts, members),
      reset: async () => {
        await connection
          .collection(accounts.collection.collectionName)
          .deleteMany({});
        await connection
          .collection(members.collection.collectionName)
          .deleteMany({});
      },
      storeAccounts: (...rows) => insert(accounts as Model<unknown>, rows),
      storeMembers: (...rows) => insert(members as Model<unknown>, rows),
      brokenPort: () =>
        new MongoAdminMyCashbackUsersAdapter(brokenAccounts, brokenMembers),
      // The failing view: a read fails with code 2 (BadValue, its $divide by
      // zero), with its own text, so another server error with the code does
      // not pass.
      isStoreFailure: (error) =>
        error instanceof mongoose.mongo.MongoServerError &&
        error.code === 2 &&
        /can't \$divide by zero/.test(error.message),
      slowPort: () =>
        new MongoAdminMyCashbackUsersAdapter(slowAccounts, slowMembers),
      isTimeLimit: (error) => isMaxTimeMSExpired(error),
    }));

    it('reads the two collections the MyCashback-user methods always read', () => {
      expect(accounts.collection.collectionName).toBe('usermycashbacks');
      expect(members.collection.collectionName).toBe('users');
    });
  },
);
