import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import { MongoMemberGuardAccountsAdapter } from './member-guard-accounts.mongo.adapter';
import { describeMemberGuardAccountsPortContract } from './member-guard-accounts.port.contract';

/**
 * #6399 Part 10: the member guard's account reads on a real replica set
 * (`npm run test:mongo -w gogocash-api`; skips without one). The unique
 * login indexes are the server's own, so every seed obeys them. The broken
 * port reads a view that fails every read.
 */
const uri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeMongo = uri ? describe : describe.skip;
const REFUSED = 'users_refused';

describeMongo('MongoMemberGuardAccountsAdapter on a real replica set', () => {
  let connection: Connection;
  let model: Model<User>;
  let broken: Model<User>;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(
        localMongoDatabaseUri(uri!, `member_guard_p10_${new Types.ObjectId()}`),
        { autoIndex: false, autoCreate: false },
      )
      .asPromise();
    model = connection.model<User>(User.name, UserSchema);
    await model.createCollection();
    await model.createIndexes();
    await createFailingView(connection, 'users', REFUSED);
    broken = connection.model<User>('RefusedUser', UserSchema, REFUSED);
  });

  afterAll(async () => {
    await connection?.dropDatabase();
    await connection?.close();
  });

  describeMemberGuardAccountsPortContract('mongo', {
    port: () => new MongoMemberGuardAccountsAdapter(model),
    brokenPort: () => new MongoMemberGuardAccountsAdapter(broken),
    reset: async () => {
      await model.collection.deleteMany({});
    },
    seed: async (rows) => {
      await model.collection.insertMany(rows.map((row) => ({ ...row })));
    },
  });

  it('reads the users collection, under its unique login indexes', async () => {
    expect(model.collection.name).toBe('users');
    const names = (await model.collection.indexes()).map(({ name }) => name);
    expect(names).toEqual(
      expect.arrayContaining([
        'id_firebase_1',
        'uniq_user_id_google',
        'uniq_user_id_facebook',
        'uniq_user_id_password',
        'uniq_user_verified_phone_e164',
      ]),
    );
  });
});
