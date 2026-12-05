import { randomUUID } from 'node:crypto';

import { createConnection, type Connection, type Model } from 'mongoose';
import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';

import { MongoLegacyPurchaseAdapter } from './legacy-purchase.mongo.adapter';
import { describeLegacyPurchasePortContract } from './legacy-purchase.port.contract';

const uri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeMongo = uri ? describe : describe.skip;

const BROKEN_CONVERSIONS = 'broken_conversions';
const BROKEN_USERS = 'broken_users';

describeMongo('LegacyPurchasePort on real MongoDB', () => {
  let connection: Connection;
  let conversions: Model<Conversion>;
  let users: Model<User>;
  let brokenConversions: Model<Conversion>;
  let brokenUsers: Model<User>;

  beforeAll(async () => {
    connection = await createConnection(uri!, {
      dbName: `lp_contract_${randomUUID()}`,
      autoCreate: false,
      autoIndex: false,
    }).asPromise();
    conversions = connection.model(Conversion.name, ConversionSchema);
    users = connection.model(User.name, UserSchema);
    await conversions.createCollection();
    await conversions.createIndexes();
    await users.createCollection();
    await createFailingView(
      connection,
      conversions.collection.name,
      BROKEN_CONVERSIONS,
    );
    await createFailingView(connection, users.collection.name, BROKEN_USERS);
    brokenConversions = connection.model(
      BROKEN_CONVERSIONS,
      ConversionSchema,
      BROKEN_CONVERSIONS,
    );
    brokenUsers = connection.model(BROKEN_USERS, UserSchema, BROKEN_USERS);
  });

  afterAll(async () => {
    if (!connection) return;
    try {
      await connection.dropDatabase();
    } finally {
      await connection.close();
    }
  });

  it('reads and writes the conversions and users collections', () => {
    expect(conversions.collection.name).toBe('conversions');
    expect(users.collection.name).toBe('users');
  });

  describeLegacyPurchasePortContract('MongoLegacyPurchaseAdapter', () => ({
    port: () =>
      new MongoLegacyPurchaseAdapter(conversions as never, users as never),
    brokenPort: () =>
      new MongoLegacyPurchaseAdapter(
        brokenConversions as never,
        brokenUsers as never,
      ),
    async reset() {
      await conversions.collection.deleteMany({});
      await users.collection.deleteMany({});
    },
    async storePurchases(...rows) {
      if (rows.length > 0)
        await conversions.collection.insertMany(rows as never);
    },
    async storeMembers(...rows) {
      if (rows.length > 0) await users.collection.insertMany(rows as never);
    },
    async storedPurchases() {
      return (await conversions.collection
        .find({})
        .sort({ _id: 1 })
        .toArray()) as Array<Record<string, unknown>>;
    },
  }));
});
