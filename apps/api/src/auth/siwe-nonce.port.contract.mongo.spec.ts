import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import {
  SiweNonce,
  SiweNonceSchema,
  type SiweNonceDocument,
} from './schemas/siwe-nonce.schema';
import { MongoSiweNonceAdapter } from './siwe-nonce.mongo.adapter';
import { describeSiweNoncePortContract } from './siwe-nonce.port.contract';

/**
 * #6399 Part 11: the SIWE nonce port's contract on a real replica set
 * (`npm run test:mongo -w gogocash-api`; skips without one). The unique
 * nonce and the TTL index are the server's own, and every write goes through
 * the schema, so its casts apply. The broken port reads and writes a view
 * that fails every read and refuses every write.
 */
const uri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeMongo = uri ? describe : describe.skip;
const COLLECTION = 'siwenonces';
const REFUSED = `${COLLECTION}_refused`;

describeMongo('MongoSiweNonceAdapter on a real replica set', () => {
  let connection: Connection;
  let model: Model<SiweNonceDocument>;
  let broken: Model<SiweNonceDocument>;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(
        localMongoDatabaseUri(uri!, `siwe_nonce_p11_${new Types.ObjectId()}`),
        { autoIndex: false, autoCreate: false },
      )
      .asPromise();
    model = connection.model<SiweNonceDocument>(
      SiweNonce.name,
      SiweNonceSchema,
    );
    await model.createCollection();
    await model.createIndexes();
    await createFailingView(connection, COLLECTION, REFUSED);
    broken = connection.model<SiweNonceDocument>(
      'RefusedSiweNonce',
      SiweNonceSchema,
      REFUSED,
    );
  });

  afterAll(async () => {
    await connection?.dropDatabase();
    await connection?.close();
  });

  describeSiweNoncePortContract('mongo', {
    port: () => new MongoSiweNonceAdapter(model),
    brokenPort: () => new MongoSiweNonceAdapter(broken),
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

  it('keeps the collection name, the unique nonce and the five-minute TTL', async () => {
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
          name: 'nonce_1',
          key: { nonce: 1 },
          unique: true,
          expireAfterSeconds: undefined,
        },
        {
          name: 'createdAt_1',
          key: { createdAt: 1 },
          unique: undefined,
          expireAfterSeconds: 300,
        },
      ]),
    );
  });
});
