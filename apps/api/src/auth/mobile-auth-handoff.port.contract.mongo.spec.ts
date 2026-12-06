import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoMobileAuthHandoffAdapter } from './mobile-auth-handoff.mongo.adapter';
import { describeMobileAuthHandoffPortContract } from './mobile-auth-handoff.port.contract';
import {
  MobileAuthHandoff,
  MobileAuthHandoffSchema,
  type MobileAuthHandoffDocument,
} from './schemas/mobile-auth-handoff.schema';

/**
 * #6399 Part 11: the native sign-in hand-off port's contract on a real
 * replica set (`npm run test:mongo -w gogocash-api`; skips without one). The
 * unique code hash and the TTL index are the server's own. The broken port
 * reads and writes a view that fails every read and refuses every write.
 */
const uri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeMongo = uri ? describe : describe.skip;
const COLLECTION = 'mobileauthhandoffs';
const REFUSED = `${COLLECTION}_refused`;

describeMongo('MongoMobileAuthHandoffAdapter on a real replica set', () => {
  let connection: Connection;
  let model: Model<MobileAuthHandoffDocument>;
  let broken: Model<MobileAuthHandoffDocument>;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(
        localMongoDatabaseUri(
          uri!,
          `mobile_handoff_p11_${new Types.ObjectId()}`,
        ),
        { autoIndex: false, autoCreate: false },
      )
      .asPromise();
    model = connection.model<MobileAuthHandoffDocument>(
      MobileAuthHandoff.name,
      MobileAuthHandoffSchema,
    );
    await model.createCollection();
    await model.createIndexes();
    await createFailingView(connection, COLLECTION, REFUSED);
    broken = connection.model<MobileAuthHandoffDocument>(
      'RefusedMobileAuthHandoff',
      MobileAuthHandoffSchema,
      REFUSED,
    );
  });

  afterAll(async () => {
    await connection?.dropDatabase();
    await connection?.close();
  });

  describeMobileAuthHandoffPortContract('mongo', {
    port: () => new MongoMobileAuthHandoffAdapter(model),
    brokenPort: () => new MongoMobileAuthHandoffAdapter(broken),
    reset: async () => {
      await model.collection.deleteMany({});
    },
    seed: async (rows) => {
      await model.collection.insertMany(rows.map((row) => ({ ...row })));
    },
    stored: async () =>
      (await model.collection.find().sort({ _id: 1 }).toArray()).map(
        ({ updatedAt: _u, __v: _v, ...row }) => row,
      ),
  });

  it('keeps the collection name, the unique code hash and the two-minute TTL', async () => {
    expect(model.collection.name).toBe(COLLECTION);
    const indexes = (await model.collection.indexes()).map(
      ({ name, key, unique, expireAfterSeconds }) => ({
        name,
        key,
        unique,
        expireAfterSeconds,
      }),
    );
    expect(indexes).toEqual(
      expect.arrayContaining([
        {
          name: 'code_hash_1',
          key: { code_hash: 1 },
          unique: true,
          expireAfterSeconds: undefined,
        },
        {
          name: 'createdAt_1',
          key: { createdAt: 1 },
          unique: undefined,
          expireAfterSeconds: 120,
        },
      ]),
    );
  });
});
