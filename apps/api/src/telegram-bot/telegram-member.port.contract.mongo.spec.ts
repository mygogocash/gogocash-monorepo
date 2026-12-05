import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import { MongoTelegramMemberAdapter } from './telegram-member.mongo.adapter';
import { describeTelegramMemberPortContract } from './telegram-member.port.contract';

/**
 * #6399 Part 10: the Telegram login's member read on a real replica set
 * (`npm run test:mongo -w gogocash-api`; skips without one). The unique
 * login indexes are the server's own. The broken port reads a view that
 * fails every read.
 */
const uri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeMongo = uri ? describe : describe.skip;
const REFUSED = 'users_refused';

describeMongo('MongoTelegramMemberAdapter on a real replica set', () => {
  let connection: Connection;
  let model: Model<User>;
  let broken: Model<User>;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(
        localMongoDatabaseUri(
          uri!,
          `telegram_member_p10_${new Types.ObjectId()}`,
        ),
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

  describeTelegramMemberPortContract('mongo', {
    port: () => new MongoTelegramMemberAdapter(model),
    brokenPort: () => new MongoTelegramMemberAdapter(broken),
    reset: async () => {
      await model.collection.deleteMany({});
    },
    seed: async (rows) => {
      await model.collection.insertMany(rows.map((row) => ({ ...row })));
    },
  });

  it('reads the users collection', () => {
    expect(model.collection.name).toBe('users');
  });
});
